import { randomUUID } from 'node:crypto';
import type {
	IDataObject,
	ILoadOptionsFunctions,
	INodeListSearchItems,
	INodeListSearchResult,
} from 'n8n-workflow';

import type { XmlFieldDefinition } from '../discovery/xml';
import { cacheScope, getObjectFields } from '../discovery/xml';
import { createTtlCache } from '../shared/cache';
import { DISCOVERY_CACHE_MAX_ENTRIES, RECORD_PICKER_CACHE_TTL_MS } from '../shared/constants';
import { parseOffset, PICKER_PAGE_SIZE } from '../shared/paging';
import { getPickerDocparid, getPickerObject } from '../shared/xmlObject';
import { getResult, xmlRequest } from '../transport/xml';
import type { QueryFilter } from '../xml/functions';
import { query } from '../xml/functions';

const RECORD_NUMBER = 'RECORDNO';
const LABEL_FIELDS = ['NAME', 'TITLE', 'DESCRIPTION'];

const cache = createTtlCache(RECORD_PICKER_CACHE_TTL_MS, DISCOVERY_CACHE_MAX_ENTRIES);

export function clearXmlRecordSearchCache(): void {
	cache.clear();
}

export interface XmlSearchFields {
	idField?: string;
	labelField?: string;
}

/** The ID field (`<OBJECT>ID`) and the label field (NAME, TITLE or DESCRIPTION) of an object. */
export function findSearchFields(object: string, fields: XmlFieldDefinition[]): XmlSearchFields {
	const ids = new Map(fields.map((field) => [field.id.toUpperCase(), field.id]));
	return {
		idField: ids.get(`${object.toUpperCase()}ID`),
		labelField: LABEL_FIELDS.map((name) => ids.get(name)).find(Boolean),
	};
}

/** The filter of one picker page. Undefined means all records, null means no record can match. */
export function buildSearchFilter(
	{ idField, labelField }: XmlSearchFields,
	text: string,
): QueryFilter | undefined | null {
	if (!text) return undefined;
	const filters: QueryFilter[] = [labelField, idField]
		.filter((field): field is string => !!field)
		.map((field) => ({ field, op: 'like', value: `%${text}%` }));
	if (/^\d+$/.test(text)) filters.push({ field: RECORD_NUMBER, op: 'equalto', value: text });
	if (filters.length === 0) return null;
	return filters.length === 1 ? filters[0] : { or: filters };
}

export function toXmlRecordItem(
	record: IDataObject,
	{ idField, labelField }: XmlSearchFields,
): INodeListSearchItems {
	const recordNo = String(record[RECORD_NUMBER] ?? '');
	const id = idField ? String(record[idField] ?? '').trim() : '';
	const label = labelField ? String(record[labelField] ?? '').trim() : '';
	let name = label || id || `Record ${recordNo}`;
	if (label && id && label !== id) name = `${label} (${id})`;
	return { name, value: recordNo };
}

/**
 * Records of the selected object from the `query` function, 50 for each page. The search text
 * matches the ID and label fields with `like`, and a number also matches RECORDNO. Each page is one
 * API transaction, so a page is kept for 2 minutes for each credential, object and search text.
 */
export async function searchXmlRecords(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const object = getPickerObject(this);
	if (!object) return { results: [] };
	const docparid = getPickerDocparid(this);
	const text = filter?.trim() ?? '';
	const offset = parseOffset(paginationToken);
	const key = `${await cacheScope(this)}|${object}|${docparid ?? ''}|${offset}|${text}`;
	return await cache.get(key, async () => {
		const { fields } = await getObjectFields(this, object, docparid);
		const searchFields = findSearchFields(object, fields);
		const searchFilter = buildSearchFilter(searchFields, text);
		if (searchFilter === null) return { results: [] };
		const select = [
			...new Set(
				[RECORD_NUMBER, searchFields.idField, searchFields.labelField].filter(
					(field): field is string => !!field,
				),
			),
		];
		const sortField = searchFields.labelField ?? searchFields.idField ?? RECORD_NUMBER;
		const response = await xmlRequest.call(this, {
			functions: [
				query({
					object,
					select,
					filter: searchFilter,
					orderBy: [{ field: sortField }],
					options: { caseInsensitive: true },
					pagesize: PICKER_PAGE_SIZE,
					offset,
					docparid,
					controlId: randomUUID(),
				}),
			],
		});
		const data = getResult(this, response).data;
		const records = data?.records ?? [];
		const remaining = data?.attributes.numremaining;
		const more =
			records.length > 0 &&
			(remaining !== undefined ? remaining > 0 : records.length >= PICKER_PAGE_SIZE);
		return {
			results: records.map((record) => toXmlRecordItem(record, searchFields)),
			paginationToken: more ? String(offset + records.length) : undefined,
		};
	});
}
