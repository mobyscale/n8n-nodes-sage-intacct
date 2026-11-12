import type {
	IDataObject,
	ILoadOptionsFunctions,
	INodeListSearchItems,
	INodeListSearchResult,
} from 'n8n-workflow';

import { getLabelField, getObject, LABEL_FIELDS } from '../catalog';
import { getObjectModel } from '../discovery/rest';
import { createTtlCache } from '../shared/cache';
import {
	DISCOVERY_CACHE_MAX_ENTRIES,
	QUERY_PATH,
	RECORD_PICKER_CACHE_TTL_MS,
	REST_CREDENTIAL_TYPE,
} from '../shared/constants';
import { entityCacheKey } from '../shared/entity';
import { PICKER_PAGE_SIZE } from '../shared/paging';
import { getPickerRestPath } from '../shared/restObject';
import { getCredentialId } from '../transport/common';
import { restRequest } from '../transport/rest';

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
			labelField: getLabelField(catalog),
		};
	}
	const model = await getObjectModel(ctx, path);
	const names = new Set(model.fields.map((field) => field.path));
	return {
		idField: names.has('id') ? 'id' : undefined,
		labelField: LABEL_FIELDS.find((field) => names.has(field)),
	};
}

export interface RecordSearchOptions {
	/** The ID and label fields. By default they come from the catalog or the model. */
	fields?: RecordSearchFields;
	/** The field that gives the value of a list entry. The default is `key`. */
	valueField?: string;
	/** Conditions that each record must also match, for example the customer of an invoice. */
	filters?: IDataObject[];
}

/**
 * The query of one picker page, or undefined when no field can match the search text. The search
 * conditions match with "or". The extra filters must all match.
 */
export function buildRecordSearchBody(
	path: string,
	{ idField, labelField }: RecordSearchFields,
	text: string,
	start: number,
	{ valueField = 'key', filters: extraFilters = [] }: Omit<RecordSearchOptions, 'fields'> = {},
): IDataObject | undefined {
	const fields = [
		...new Set(
			['key', valueField, idField, labelField].filter((field): field is string => !!field),
		),
	];
	const searchFilters: IDataObject[] = [];
	if (text) {
		if (labelField) searchFilters.push({ $contains: { [labelField]: text } });
		if (idField) searchFilters.push({ $contains: { [idField]: text } });
		if (/^\d+$/.test(text)) searchFilters.push({ $eq: { key: text } });
		if (searchFilters.length === 0) return undefined;
	}
	const filters = [...searchFilters, ...extraFilters];
	const body: IDataObject = {
		object: path,
		fields,
		orderBy: [{ [labelField ?? idField ?? 'key']: 'asc' }],
		filterParameters: { caseSensitiveComparison: false },
		start,
		size: PICKER_PAGE_SIZE,
	};
	if (filters.length > 0) body.filters = filters;
	if (filters.length > 1) {
		const search = searchFilters.map((_, index) => index + 1).join(' or ');
		const extra = extraFilters.map((_, index) => searchFilters.length + index + 1).join(' and ');
		if (!extra) body.filterExpression = search;
		else if (!search) body.filterExpression = extra;
		else
			body.filterExpression = `${searchFilters.length > 1 ? `(${search})` : search} and ${extra}`;
	}
	return body;
}

export function toRecordItem(
	record: IDataObject,
	{ idField, labelField }: RecordSearchFields,
	valueField = 'key',
): INodeListSearchItems {
	const key = String(record.key ?? '');
	const id = idField ? String(record[idField] ?? '').trim() : '';
	const label = labelField ? String(record[labelField] ?? '').trim() : '';
	let name = label || id || `Key ${key}`;
	if (label && id && label !== id) name = `${label} (${id})`;
	return { name, value: String(record[valueField] ?? '') };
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
	return await searchObjectRecords(this, path, filter, paginationToken);
}

/** A record picker page of a known object. Other pickers, for example of the Payment resource, use it. */
export async function searchObjectRecords(
	ctx: ILoadOptionsFunctions,
	path: string,
	filter?: string,
	paginationToken?: string,
	options: RecordSearchOptions = {},
): Promise<INodeListSearchResult> {
	const text = filter?.trim() ?? '';
	const token = Number(paginationToken);
	const start = Number.isInteger(token) && token > 1 ? token : 1;
	const valueField = options.valueField ?? 'key';
	const key = [
		getCredentialId(ctx, REST_CREDENTIAL_TYPE) + entityCacheKey(ctx),
		path,
		start,
		text,
		valueField,
		JSON.stringify(options.fields ?? null),
		JSON.stringify(options.filters ?? []),
	].join('|');
	return await cache.get(key, async () => {
		const fields = options.fields ?? (await searchFields(ctx, path));
		const body = buildRecordSearchBody(path, fields, text, start, {
			valueField,
			filters: options.filters,
		});
		if (!body) return { results: [] };
		const response = await restRequest.call(ctx, {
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
			results: records.map((record) => toRecordItem(record, fields, valueField)),
			paginationToken:
				records.length > 0 && Number.isInteger(next) && next > start ? String(next) : undefined,
		};
	});
}
