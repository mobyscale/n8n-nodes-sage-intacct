import type { IDataObject, INodePropertyOptions } from 'n8n-workflow';

import { getLabelField, getObject } from '../catalog';
import { createTtlCache } from '../shared/cache';
import {
	DISCOVERY_CACHE_MAX_ENTRIES,
	DISCOVERY_CACHE_TTL_MS,
	QUERY_PATH,
	REST_CREDENTIAL_TYPE,
} from '../shared/constants';
import { entityCacheKey } from '../shared/entity';
import { getCredentialId } from '../transport/common';
import type { RestContext } from '../transport/rest';
import { restRequest } from '../transport/rest';
import type { RestModelField } from './rest';

/** A reference with more values than this stays a text field in the mapper. */
export const MAX_REFERENCE_VALUES = 200;

const DIMENSIONS_PATH = '/services/company-config/dimensions/list';

/** Small standard dimensions. The node uses them also when the dimension list is not available. */
const STANDARD_DIMENSIONS = [
	'company-config/class',
	'company-config/department',
	'company-config/location',
];

// Each call is an API transaction, so the results are kept as long as the models.
const cache = createTtlCache(DISCOVERY_CACHE_TTL_MS, DISCOVERY_CACHE_MAX_ENTRIES);

export function clearReferenceCache(): void {
	cache.clear();
}

/** The object paths of the dimensions in a dimension list, for example `company-config/department`. */
export function toDimensionPaths(result: unknown): string[] {
	if (!Array.isArray(result)) return [];
	return result
		.map((entry) =>
			typeof entry === 'object' && entry !== null
				? String((entry as IDataObject).dimensionEndpoint ?? '')
				: '',
		)
		.map((endpoint) => endpoint.replace(/^\/?objects\//, ''))
		.filter((path) => path.split('/').length === 2);
}

/**
 * The dimension objects of the company: the standard dimensions and the dimensions of the list
 * service, also user-defined dimensions. One API transaction every 10 minutes for each credential.
 * When the list fails, for example without permission, the standard dimensions stay.
 */
export async function getDimensionObjects(ctx: RestContext): Promise<string[]> {
	const key = `${getCredentialId(ctx, REST_CREDENTIAL_TYPE)}${entityCacheKey(ctx)}|#dimensions`;
	return await cache.get(key, async () => {
		let listed: string[] = [];
		try {
			const response = await restRequest.call(ctx, { method: 'GET', path: DIMENSIONS_PATH });
			listed = toDimensionPaths(response['ia::result']);
		} catch {
			listed = [];
		}
		return [...new Set([...STANDARD_DIMENSIONS, ...listed])];
	});
}

export function toReferenceOptions(
	records: IDataObject[],
	labelField: string | undefined,
): INodePropertyOptions[] {
	return records
		.map((record) => {
			const id = String(record.id ?? '').trim();
			const label = labelField ? String(record[labelField] ?? '').trim() : '';
			return { name: label && label !== id ? `${label} (${id})` : id, value: id };
		})
		.filter((option) => option.value !== '');
}

/**
 * The values of a reference object for a mapper list: one query with up to 200 records. Undefined
 * when the object has more records, or when the query fails. One API transaction every 10 minutes
 * for each credential and object.
 */
export async function getReferenceValues(
	ctx: RestContext,
	path: string,
): Promise<INodePropertyOptions[] | undefined> {
	const key = `${getCredentialId(ctx, REST_CREDENTIAL_TYPE)}${entityCacheKey(ctx)}|#values|${path}`;
	return await cache.get(key, async () => {
		const catalog = getObject(path);
		if (catalog && catalog.idField !== 'id') return undefined;
		const labelField = catalog ? getLabelField(catalog) : undefined;
		try {
			const response = await restRequest.call(ctx, {
				method: 'POST',
				path: QUERY_PATH,
				body: {
					object: path,
					fields: labelField ? ['id', labelField] : ['id'],
					orderBy: [{ id: 'asc' }],
					start: 1,
					size: MAX_REFERENCE_VALUES,
				},
				idempotent: true,
			});
			const next = (response['ia::meta'] as IDataObject | undefined)?.next;
			if (next !== null && next !== undefined && next !== '') return undefined;
			const result = response['ia::result'];
			if (!Array.isArray(result)) return undefined;
			return toReferenceOptions(result as IDataObject[], labelField);
		} catch {
			return undefined;
		}
	});
}

/**
 * The value lists of the dimension reference fields, for example `department.id`, by object path.
 * The node reads each dimension object once. It reads the dimension list only for a reference that
 * is not a standard dimension.
 */
export async function getReferenceOptions(
	ctx: RestContext,
	fields: RestModelField[],
): Promise<Map<string, INodePropertyOptions[]>> {
	const candidates = [
		...new Set(
			fields
				.filter((field) => field.path.endsWith('.id') && !field.enum?.length)
				.map((field) => field.reference)
				.filter((reference): reference is string => !!reference),
		),
	];
	const dimensions = candidates.every((reference) => STANDARD_DIMENSIONS.includes(reference))
		? new Set(STANDARD_DIMENSIONS)
		: new Set(await getDimensionObjects(ctx));
	const lists = new Map<string, INodePropertyOptions[]>();
	for (const reference of candidates.filter((candidate) => dimensions.has(candidate))) {
		const values = await getReferenceValues(ctx, reference);
		if (values) lists.set(reference, values);
	}
	return lists;
}
