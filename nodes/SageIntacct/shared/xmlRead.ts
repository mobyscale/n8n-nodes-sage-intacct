import { randomUUID } from 'node:crypto';
import type { IDataObject, IExecuteFunctions, INodeProperties } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { getObjectFields, toFieldTypes } from '../discovery/xml';
import { getResult, xmlRequest } from '../transport/xml';
import { applyFieldTypes } from '../xml/convert';
import type { QueryFilter, QueryOptions } from '../xml/functions';
import { MAX_PAGE_SIZE, query, readByQuery, readMore } from '../xml/functions';

export const DEFAULT_PAGE_SIZE = 1000;

/** A guard against a loop when Intacct keeps sending pages. */
const MAX_PAGES = 100000;

export interface PagingOptions {
	pageSize: number;
	/** Undefined means all records. */
	limit?: number;
	itemIndex: number;
}

function pageSizeFor(pageSize: number, remaining: number): number {
	return Math.max(1, Math.min(pageSize, remaining, MAX_PAGE_SIZE));
}

/** Runs the `query` function and reads the pages with an offset. */
export async function queryRecords(
	ctx: IExecuteFunctions,
	options: Omit<QueryOptions, 'controlId' | 'offset' | 'pagesize'>,
	paging: PagingOptions,
): Promise<IDataObject[]> {
	const { itemIndex, limit } = paging;
	const records: IDataObject[] = [];
	let offset = 0;
	for (let page = 0; page < MAX_PAGES; page++) {
		const remaining = limit === undefined ? Infinity : limit - records.length;
		if (remaining <= 0) break;
		const pagesize = pageSizeFor(paging.pageSize, remaining);
		const response = await xmlRequest.call(ctx, {
			functions: [query({ ...options, pagesize, offset, controlId: randomUUID() })],
			itemIndex,
		});
		const result = getResult(ctx, response, 0, itemIndex);
		const pageRecords = result.data?.records ?? [];
		records.push(...pageRecords.slice(0, remaining));
		const numremaining = result.data?.attributes.numremaining;
		if (pageRecords.length === 0) break;
		if (numremaining !== undefined ? numremaining <= 0 : pageRecords.length < pagesize) break;
		offset += pageRecords.length;
	}
	return records;
}

export interface ReadByQueryPagingOptions {
	object: string;
	query: string;
	fields: string[];
	docparid?: string;
}

/** Runs the legacy `readByQuery` function and reads the next pages with `readMore`. */
export async function readByQueryRecords(
	ctx: IExecuteFunctions,
	options: ReadByQueryPagingOptions,
	paging: PagingOptions,
): Promise<IDataObject[]> {
	const { itemIndex, limit } = paging;
	if (limit !== undefined && limit <= 0) return [];
	const pagesize = pageSizeFor(paging.pageSize, limit ?? Infinity);
	const records: IDataObject[] = [];
	let fn = readByQuery({ ...options, pagesize, controlId: randomUUID() });
	for (let page = 0; page < MAX_PAGES; page++) {
		const response = await xmlRequest.call(ctx, { functions: [fn], itemIndex });
		const result = getResult(ctx, response, 0, itemIndex);
		const pageRecords = result.data?.records ?? [];
		const remaining = limit === undefined ? Infinity : limit - records.length;
		records.push(...pageRecords.slice(0, remaining));
		if (limit !== undefined && records.length >= limit) break;
		const { numremaining, resultId } = result.data?.attributes ?? {};
		if (pageRecords.length === 0 || !resultId) break;
		if (numremaining !== undefined ? numremaining <= 0 : pageRecords.length < pagesize) break;
		fn = readMore(resultId, randomUUID());
	}
	return records;
}

/** Converts the values of records to numbers, booleans and ISO dates with the types from `lookup`. */
export async function convertRecords(
	ctx: IExecuteFunctions,
	object: string,
	docparid: string | undefined,
	records: IDataObject[],
): Promise<IDataObject[]> {
	if (records.length === 0) return records;
	const { fields } = await getObjectFields(ctx, object, docparid);
	const types = toFieldTypes(fields);
	return records.map((record) => applyFieldTypes(record, types));
}

/** A field list from a multi-select or from an expression with a comma-separated list. */
export function toFieldList(value: unknown): string[] {
	const entries = Array.isArray(value) ? value : String(value ?? '').split(',');
	return [...new Set(entries.map((entry) => String(entry).trim()).filter(Boolean))];
}

export function parseFilterJson(
	ctx: IExecuteFunctions,
	value: unknown,
	itemIndex: number,
	parameter = 'Filter (JSON)',
): QueryFilter | undefined {
	let parsed = value;
	if (typeof value === 'string') {
		if (!value.trim()) return undefined;
		try {
			parsed = JSON.parse(value);
		} catch {
			throw new NodeOperationError(ctx.getNode(), `The "${parameter}" value is not valid JSON`, {
				itemIndex,
			});
		}
	}
	if (parsed === undefined || parsed === null) return undefined;
	if (typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new NodeOperationError(ctx.getNode(), `The "${parameter}" value must be an object`, {
			itemIndex,
		});
	}
	if (Object.keys(parsed).length === 0) return undefined;
	return parsed as QueryFilter;
}

interface SortRule {
	field?: string;
	direction?: string;
}

export function readSort(value: unknown): Array<{ field: string; descending: boolean }> {
	const rules = ((value as { rules?: SortRule[] } | undefined)?.rules ?? []).filter(
		(rule) => typeof rule.field === 'string' && rule.field.trim() !== '',
	);
	return rules.map((rule) => ({
		field: String(rule.field).trim(),
		descending: rule.direction === 'descending',
	}));
}

/** The Sort property of Get Many and Query. It applies to the `query` function only. */
export function sortProperty(displayOptions: INodeProperties['displayOptions']): INodeProperties {
	return {
		displayName: 'Sort',
		name: 'sort',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true, sortable: true },
		placeholder: 'Add Sort Rule',
		default: {},
		description: 'The order of the records. Only the Query function supports a sort.',
		displayOptions,
		options: [
			{
				displayName: 'Rule',
				name: 'rules',
				values: [
					{
						displayName: 'Field Name or ID',
						name: 'field',
						type: 'options',
						typeOptions: {
							loadOptionsMethod: 'getXmlFieldOptions',
							loadOptionsDependsOn: ['xmlObject.value'],
						},
						default: '',
						description:
							'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
					},
					{
						displayName: 'Direction',
						name: 'direction',
						type: 'options',
						options: [
							{ name: 'Ascending', value: 'ascending' },
							{ name: 'Descending', value: 'descending' },
						],
						default: 'ascending',
					},
				],
			},
		],
	};
}

export function returnAllProperties(
	displayOptions: INodeProperties['displayOptions'],
): INodeProperties[] {
	return [
		{
			displayName: 'Return All',
			name: 'returnAll',
			type: 'boolean',
			default: false,
			description: 'Whether to return all results or only up to a given limit',
			displayOptions,
		},
		{
			displayName: 'Limit',
			name: 'limit',
			type: 'number',
			typeOptions: { minValue: 1 },
			default: 50,
			description: 'Max number of results to return',
			displayOptions: {
				...displayOptions,
				show: { ...displayOptions?.show, returnAll: [false] },
			},
		},
	];
}

export function readLimit(ctx: IExecuteFunctions, itemIndex: number): number | undefined {
	if (ctx.getNodeParameter('returnAll', itemIndex, false) as boolean) return undefined;
	const value = ctx.getNodeParameter('limit', itemIndex, 50);
	const limit = Number(value);
	if (!Number.isInteger(limit) || limit < 1) {
		throw new NodeOperationError(
			ctx.getNode(),
			`The Limit must be a whole number of 1 or more, not "${String(value)}"`,
			{ itemIndex },
		);
	}
	return limit;
}

export function readPageSize(value: unknown): number {
	const size = Number(value ?? DEFAULT_PAGE_SIZE);
	if (!Number.isInteger(size) || size < 1) return DEFAULT_PAGE_SIZE;
	return Math.min(size, MAX_PAGE_SIZE);
}
