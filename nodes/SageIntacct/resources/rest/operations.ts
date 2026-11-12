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
import { readMappedBody, toRestDate } from '../../shared/restValues';
import { toFieldList } from '../../shared/values';
import { readLimit } from '../../shared/xmlRead';
import { restRequest } from '../../transport/rest';
import type { OperationContext, OperationResult } from '../types';

// Used for objects that the catalog does not list. Only the names that the model has are used.
const FALLBACK_DEFAULT_FIELDS = ['key', 'id', 'name', 'description', 'status'];

export interface RestOptions {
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

export function readKey(ctx: IExecuteFunctions, itemIndex: number): string {
	const key = String(ctx.getNodeParameter('key', itemIndex, '') ?? '').trim();
	if (!key) throw new NodeOperationError(ctx.getNode(), 'Set the key of the record', { itemIndex });
	return key;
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
	const byId = this.getNodeParameter('restGetBy', itemIndex, 'key') === 'id';

	if (!byId) {
		const key = readKey(this, itemIndex);
		if (options.returnAllFields) return await getByKey(this, target.path, key, itemIndex);
		const fields = await selectFields(this, target, options, itemIndex);
		return await findOne(this, target, 'key', key, fields, itemIndex);
	}

	const id = String(this.getNodeParameter('recordId', itemIndex, '') ?? '').trim();
	if (!id) throw new NodeOperationError(this.getNode(), 'Set the ID of the record', { itemIndex });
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
				rules?: Array<{ field?: string; direction?: string }>;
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
		const date = toRestDate(options.asOfDate);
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

async function withFullRecord(
	ctx: IExecuteFunctions,
	path: string,
	reference: IDataObject,
	itemIndex: number,
): Promise<IDataObject> {
	if (!readRestOptions(ctx, itemIndex).returnFullRecord) return reference;
	const key = reference.key;
	if (key === undefined || key === null || key === '') return reference;
	return await getByKey(ctx, path, String(key), itemIndex);
}

export async function create(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const target = getRestTarget(this, itemIndex);
	assertOperationSupported(this, target, 'create', itemIndex);
	const body = readWriteBody(this, itemIndex, 'restFields');
	const response = await restRequest.call(this, {
		method: 'POST',
		path: objectPath(target.path),
		body,
		itemIndex,
	});
	return await withFullRecord(this, target.path, resultOf(response), itemIndex);
}

export async function update(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const target = getRestTarget(this, itemIndex);
	assertOperationSupported(this, target, 'update', itemIndex);
	const key = readKey(this, itemIndex);
	const body = readWriteBody(this, itemIndex, 'restFields');
	const response = await restRequest.call(this, {
		method: 'PATCH',
		path: objectPath(target.path, key),
		body,
		itemIndex,
	});
	return await withFullRecord(this, target.path, resultOf(response), itemIndex);
}

export async function deleteRecord(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const target = getRestTarget(this, itemIndex);
	assertOperationSupported(this, target, 'delete', itemIndex);
	const key = readKey(this, itemIndex);
	await restRequest.call(this, { method: 'DELETE', path: objectPath(target.path, key), itemIndex });
	return { deleted: true, key };
}
