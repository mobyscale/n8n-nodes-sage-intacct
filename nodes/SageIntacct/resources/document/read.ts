import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { runQuery } from '../../shared/restQuery';
import { readLimit } from '../../shared/xmlRead';
import { buildQueryBody, getByKey, readRecord, readRestOptions } from '../rest/operations';
import type { OperationContext, OperationResult } from '../types';
import type { DocumentTarget, LineOptions } from './lines';
import { getDocumentTarget, nestLines, queryLines, selectLineFields } from './lines';

/** The key of the Record parameter. The "By ID" mode finds the key with one query. */
export async function readDocumentKey(
	ctx: IExecuteFunctions,
	target: DocumentTarget,
	itemIndex: number,
): Promise<string> {
	const record = readRecord(ctx, itemIndex);
	if (record.by === 'key') return record.value;
	if (!target.catalog.idField) {
		throw new NodeOperationError(
			ctx.getNode(),
			`The object ${target.path} has no ID field. Use the key of the record.`,
			{ itemIndex },
		);
	}
	const found = await runQuery(
		ctx,
		{ object: target.path, fields: ['key'], filters: [{ $eq: { id: record.value } }] },
		{ limit: 1, itemIndex },
	);
	if (found.length === 0) {
		throw new NodeOperationError(
			ctx.getNode(),
			`No ${target.path} record was found with ID "${record.value}"`,
			{ itemIndex },
		);
	}
	return String(found[0].key);
}

/**
 * Reads the full document by key. The response of GET by key has the lines. When it has no line
 * list, the node reads the lines with a query on the key of the header.
 */
export async function readDocument(
	ctx: IExecuteFunctions,
	target: DocumentTarget,
	key: string,
	itemIndex: number,
): Promise<IDataObject> {
	const document = await getByKey(ctx, target.path, key, itemIndex);
	if (Array.isArray(document[target.lines.field])) return document;
	const fields = await selectLineFields(
		ctx,
		target.lines,
		{ returnAllLineFields: true },
		itemIndex,
	);
	const byHeader = await queryLines(ctx, target.lines, [key], fields, itemIndex);
	return { ...document, [target.lines.field]: byHeader.get(key) ?? [] };
}

export async function get(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const target = getDocumentTarget(this, itemIndex);
	const key = await readDocumentKey(this, target, itemIndex);
	return await readDocument(this, target, key, itemIndex);
}

/** Reads the headers like REST Get Many, then the lines of each page of headers with one query. */
export async function getMany(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const target = getDocumentTarget(this, itemIndex);
	const body = await buildQueryBody(this, target, itemIndex);
	if (!body.fields.includes('key')) body.fields = ['key', ...body.fields];
	const headers = await runQuery(this, body, { limit: readLimit(this, itemIndex), itemIndex });
	if (headers.length === 0) return [];
	const options = readRestOptions(this, itemIndex) as LineOptions;
	const fields = await selectLineFields(this, target.lines, options, itemIndex);
	const keys = headers.map((header) => String(header.key ?? '')).filter(Boolean);
	const byHeader = await queryLines(this, target.lines, keys, fields, itemIndex);
	return nestLines(headers, target.lines, byHeader);
}
