import type {
	IDataObject,
	ILoadOptionsFunctions,
	INodeListSearchItems,
	INodeListSearchResult,
} from 'n8n-workflow';

import { getObject } from '../catalog';
import { getObjectModel } from '../discovery/rest';
import { createTtlCache } from '../shared/cache';
import {
	DISCOVERY_CACHE_MAX_ENTRIES,
	QUERY_PATH,
	RECORD_PICKER_CACHE_TTL_MS,
	REST_CREDENTIAL_TYPE,
} from '../shared/constants';
import { PICKER_PAGE_SIZE } from '../shared/paging';
import { getPickerRestPath } from '../shared/restObject';
import { getCredentialId } from '../transport/common';
import { restRequest } from '../transport/rest';

const LABEL_FIELDS = ['name', 'description', 'title'];

const cache = createTtlCache(RECORD_PICKER_CACHE_TTL_MS, DISCOVERY_CACHE_MAX_ENTRIES);

export function clearRestRecordSearchCache(): void {
	cache.clear();
}

export interface RecordSearchFields {
	idField?: string;
	labelField?: string;
}

/**
 * The ID and label fields of an object. A catalog object needs no API call, because its default
 * fields already hold the first name field of the spec. Other objects use the model.
 */
async function searchFields(ctx: ILoadOptionsFunctions, path: string): Promise<RecordSearchFields> {
	const catalog = getObject(path);
	if (catalog) {
		return {
			idField: catalog.idField,
			labelField: LABEL_FIELDS.find((field) => catalog.defaultFields.includes(field)),
		};
	}
	const model = await getObjectModel(ctx, path);
	const names = new Set(model.fields.map((field) => field.path));
	return {
		idField: names.has('id') ? 'id' : undefined,
		labelField: LABEL_FIELDS.find((field) => names.has(field)),
	};
}

/** The query of one picker page, or undefined when no field can match the search text. */
export function buildRecordSearchBody(
	path: string,
	{ idField, labelField }: RecordSearchFields,
	text: string,
	start: number,
): IDataObject | undefined {
	const fields = [
		...new Set(['key', idField, labelField].filter((field): field is string => !!field)),
	];
	const filters: IDataObject[] = [];
	if (text) {
		if (labelField) filters.push({ $contains: { [labelField]: text } });
		if (idField) filters.push({ $contains: { [idField]: text } });
		if (/^\d+$/.test(text)) filters.push({ $eq: { key: text } });
		if (filters.length === 0) return undefined;
	}
	const body: IDataObject = {
		object: path,
		fields,
		orderBy: [{ [labelField ?? idField ?? 'key']: 'asc' }],
		filterParameters: { caseSensitiveComparison: false },
		start,
		size: PICKER_PAGE_SIZE,
	};
	if (filters.length > 0) body.filters = filters;
	if (filters.length > 1) body.filterExpression = filters.map((_, index) => index + 1).join(' or ');
	return body;
}

export function toRecordItem(
	record: IDataObject,
	{ idField, labelField }: RecordSearchFields,
): INodeListSearchItems {
	const key = String(record.key ?? '');
	const id = idField ? String(record[idField] ?? '').trim() : '';
	const label = labelField ? String(record[labelField] ?? '').trim() : '';
	let name = label || id || `Key ${key}`;
	if (label && id && label !== id) name = `${label} (${id})`;
	return { name, value: key };
}

/**
 * Records of the selected object from the query service, 50 for each page. The search text matches
 * the label and the ID field, and a number also matches the key. Each page is one API transaction,
 * so a page is kept for 2 minutes for each credential, object and search text.
 */
export async function searchRestRecords(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const path = getPickerRestPath(this);
	if (!path) return { results: [] };
	const text = filter?.trim() ?? '';
	const token = Number(paginationToken);
	const start = Number.isInteger(token) && token > 1 ? token : 1;
	const key = `${getCredentialId(this, REST_CREDENTIAL_TYPE)}|${path}|${start}|${text}`;
	return await cache.get(key, async () => {
		const fields = await searchFields(this, path);
		const body = buildRecordSearchBody(path, fields, text, start);
		if (!body) return { results: [] };
		const response = await restRequest.call(this, {
			method: 'POST',
			path: QUERY_PATH,
			body,
			idempotent: true,
		});
		const result = response['ia::result'];
		const records = Array.isArray(result)
			? (result.filter((entry) => typeof entry === 'object' && entry !== null) as IDataObject[])
			: [];
		const next = Number((response['ia::meta'] as IDataObject | undefined)?.next);
		return {
			results: records.map((record) => toRecordItem(record, fields)),
			paginationToken:
				records.length > 0 && Number.isInteger(next) && next > start ? String(next) : undefined,
		};
	});
}
