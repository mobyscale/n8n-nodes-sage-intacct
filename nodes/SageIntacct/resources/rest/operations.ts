import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { getObjectModel } from '../../discovery/rest';
import type { RestTarget } from '../../shared/restObject';
import { assertOperationSupported, encodeKey, getRestTarget } from '../../shared/restObject';
import type { FilterCondition, QueryBody } from '../../shared/restQuery';
import {
	buildOrderBy,
	buildQueryFilter,
	parseRestFilterJson,
	runQuery,
} from '../../shared/restQuery';
import { readMappedBody } from '../../shared/restValues';
import { locatorMode, locatorValue, toFieldList, toIsoDate } from '../../shared/values';
import { readLimit } from '../../shared/xmlRead';
import { restRequest } from '../../transport/rest';
import type { OperationContext, OperationResult } from '../types';

// Used for objects that the catalog does not list. Only the names that the model has are used.
const FALLBACK_DEFAULT_FIELDS = ['key', 'id', 'name', 'description', 'status'];

export interface RestOptions {
	additionalFieldNames?: string;
	additionalFields?: string[] | string;
	asOfDate?: string;
	caseSensitive?: boolean;
	filterExpression?: string;
	filterJson?: unknown;
	includeHierarchyFields?: boolean;
	includePrivate?: boolean;
	returnAllFields?: boolean;
	returnFullRecord?: boolean;
}

export function readRestOptions(ctx: IExecuteFunctions, itemIndex: number): RestOptions {
	return ctx.getNodeParameter('restOptions', itemIndex, {}) as RestOptions;
}

export function objectPath(path: string, key?: string): string {
	return key === undefined ? `/objects/${path}` : `/objects/${path}/${encodeKey(key)}`;
}

/** The record locator of an item: the key, or the ID in the "By ID" mode of Get. */
export function readRecord(
	ctx: IExecuteFunctions,
	itemIndex: number,
): { by: 'key' | 'id'; value: string } {
	const raw = ctx.getNodeParameter('key', itemIndex, '');
	const by = locatorMode(raw) === 'id' ? 'id' : 'key';
	const value = locatorValue(raw);
	if (!value) {
		throw new NodeOperationError(
			ctx.getNode(),
			by === 'id' ? 'Set the ID of the record' : 'Set the key of the record',
			{ itemIndex },
		);
	}
	return { by, value };
}

export function readKey(ctx: IExecuteFunctions, itemIndex: number): string {
	return readRecord(ctx, itemIndex).value;
}

export function resultOf(response: IDataObject): IDataObject {
	const result = response['ia::result'];
	return result && typeof result === 'object' && !Array.isArray(result)
		? (result as IDataObject)
		: response;
}

async function defaultFields(
	ctx: IExecuteFunctions,
	target: RestTarget,
	itemIndex: number,
): Promise<string[]> {
	if (target.catalog) return target.catalog.defaultFields;
	const model = await getObjectModel(ctx, target.path, itemIndex);
	const paths = new Set(model.fields.map((field) => field.path));
	const fields = FALLBACK_DEFAULT_FIELDS.filter((name) => paths.has(name));
	return fields.length > 0 ? fields : ['key'];
}

/** The fields to query: the default fields and the additional fields, or all fields of the model. */
export async function selectFields(
	ctx: IExecuteFunctions,
	target: RestTarget,
	options: RestOptions,
	itemIndex: number,
): Promise<string[]> {
	if (options.returnAllFields) {
		const model = await getObjectModel(ctx, target.path, itemIndex);
		return model.fields.map((field) => field.path);
	}
	return toFieldList([
		...(await defaultFields(ctx, target, itemIndex)),
		...toFieldList(options.additionalFields),
		...toFieldList(options.additionalFieldNames),
	]);
}

export async function getByKey(
	ctx: IExecuteFunctions,
	path: string,
	key: string,
	itemIndex: number,
): Promise<IDataObject> {
	const response = await restRequest.call(ctx, {
		method: 'GET',
		path: objectPath(path, key),
		itemIndex,
	});
	return resultOf(response);
}

async function findOne(
	ctx: IExecuteFunctions,
	target: RestTarget,
	field: 'key' | 'id',
	value: string,
	fields: string[],
	itemIndex: number,
): Promise<IDataObject> {
	const records = await runQuery(
		ctx,
		{ object: target.path, fields, filters: [{ $eq: { [field]: value } }] },
		{ limit: 1, itemIndex },
	);
	if (records.length === 0) {
		throw new NodeOperationError(
			ctx.getNode(),
			`No ${target.path} record was found with ${field} "${value}"`,
			{ itemIndex },
		);
	}
	return records[0];
}

/**
 * Get by key returns the full record with "Return All Fields". Otherwise Get uses the query service,
 * so that it returns only the default and additional fields.
 */
export async function get(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const target = getRestTarget(this, itemIndex);
	assertOperationSupported(this, target, 'get', itemIndex);
	const options = readRestOptions(this, itemIndex);
	const record = readRecord(this, itemIndex);

	if (record.by === 'key') {
		const key = record.value;
		if (options.returnAllFields) return await getByKey(this, target.path, key, itemIndex);
		const fields = await selectFields(this, target, options, itemIndex);
		return await findOne(this, target, 'key', key, fields, itemIndex);
	}

	const id = record.value;
	if (target.catalog && !target.catalog.idField) {
		throw new NodeOperationError(
			this.getNode(),
			`The object ${target.path} has no ID field. Get the record by key.`,
			{ itemIndex },
		);
	}
	if (options.returnAllFields) {
		const found = await findOne(this, target, 'id', id, ['key'], itemIndex);
		return await getByKey(this, target.path, String(found.key), itemIndex);
	}
	const fields = await selectFields(this, target, options, itemIndex);
	return await findOne(this, target, 'id', id, fields, itemIndex);
}

export async function buildQueryBody(
	ctx: IExecuteFunctions,
	target: RestTarget,
	itemIndex: number,
): Promise<QueryBody> {
	const options = readRestOptions(ctx, itemIndex);
	const conditions =
		(ctx.getNodeParameter('restFilters', itemIndex, {}) as { conditions?: FilterCondition[] })
			.conditions ?? [];
	const match = ctx.getNodeParameter('restFilterMatch', itemIndex, 'and') as string;
	const rules =
		(
			ctx.getNodeParameter('restSort', itemIndex, {}) as {
				rules?: Array<{ field?: unknown; direction?: string }>;
			}
		).rules ?? [];

	const json = parseRestFilterJson(ctx, options.filterJson, itemIndex);
	let filter;
	try {
		filter = buildQueryFilter(conditions, match, options.filterExpression, json);
	} catch (error) {
		throw new NodeOperationError(ctx.getNode(), (error as Error).message, { itemIndex });
	}

	const body: QueryBody = {
		object: target.path,
		fields: await selectFields(ctx, target, options, itemIndex),
	};
	if (filter) {
		body.filters = filter.filters;
		if (filter.filterExpression) body.filterExpression = filter.filterExpression;
	}

	const parameters: IDataObject = { ...json?.filterParameters };
	if (options.caseSensitive === false) parameters.caseSensitiveComparison = false;
	if (options.includePrivate) parameters.includePrivate = true;
	if (options.includeHierarchyFields) parameters.includeHierarchyFields = true;
	if (options.asOfDate) {
		const date = toIsoDate(options.asOfDate);
		if (!date) {
			throw new NodeOperationError(ctx.getNode(), 'The "As Of Date" value is not a valid date', {
				itemIndex,
			});
		}
		parameters.asOfDate = date;
	}
	if (Object.keys(parameters).length > 0) body.filterParameters = parameters;

	const orderBy = buildOrderBy(rules);
	if (orderBy.length > 0) body.orderBy = orderBy;
	return body;
}

export async function getMany(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const target = getRestTarget(this, itemIndex);
	assertOperationSupported(this, target, 'getMany', itemIndex);
	const body = await buildQueryBody(this, target, itemIndex);
	return await runQuery(this, body, { limit: readLimit(this, itemIndex), itemIndex });
}

export function readWriteBody(
	ctx: IExecuteFunctions,
	itemIndex: number,
	mapperParameter: string,
): IDataObject {
	const body = readMappedBody(ctx, itemIndex, mapperParameter);
	if (Object.keys(body).length === 0) {
		throw new NodeOperationError(ctx.getNode(), 'Set at least one field', { itemIndex });
	}
	return body;
}
