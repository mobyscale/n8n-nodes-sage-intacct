import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import type { CatalogLines, CatalogObject } from '../../catalog';
import { getObject } from '../../catalog';
import { getObjectModel } from '../../discovery/rest';
import { getRestTarget } from '../../shared/restObject';
import { chunk } from '../../shared/bulk';
import { MAX_QUERY_SIZE, runQuery } from '../../shared/restQuery';
import { toFieldList } from '../../shared/values';

export const DOCUMENT_RESOURCE = 'document';

export interface DocumentTarget {
	path: string;
	catalog: CatalogObject;
	lines: CatalogLines;
}

/** The object of an item. It must be a catalog object with lines. */
export function getDocumentTarget(ctx: IExecuteFunctions, itemIndex: number): DocumentTarget {
	const target = getRestTarget(ctx, itemIndex);
	const lines = target.catalog?.lines;
	if (!target.catalog || !lines) {
		throw new NodeOperationError(
			ctx.getNode(),
			`The object ${target.path} has no lines in the catalog`,
			{
				itemIndex,
				description:
					'The Document resource supports only standard objects with lines, for example accounts-receivable/invoice. Use the module resource for other objects.',
			},
		);
	}
	return { path: target.path, catalog: target.catalog, lines };
}

export interface LineOptions {
	lineFieldNames?: string;
	returnAllLineFields?: boolean;
}

/**
 * The fields of a line query: the default fields of the line object and the additional names, or
 * all fields of its model. The field with the key of the header is always in the list.
 */
export async function selectLineFields(
	ctx: IExecuteFunctions,
	lines: CatalogLines,
	options: LineOptions,
	itemIndex: number,
): Promise<string[]> {
	if (options.returnAllLineFields) {
		const model = await getObjectModel(ctx, lines.object, itemIndex);
		return toFieldList([...model.fields.map((field) => field.path), lines.headerField]);
	}
	const defaults = getObject(lines.object)?.defaultFields ?? ['key'];
	return toFieldList([...defaults, ...toFieldList(options.lineFieldNames), lines.headerField]);
}

/**
 * Reads the lines of the headers with one query for each 4000 header keys, the page size of the
 * query service. A query with more than 4000 lines reads more pages.
 */
export async function queryLines(
	ctx: IExecuteFunctions,
	lines: CatalogLines,
	keys: string[],
	fields: string[],
	itemIndex: number,
): Promise<Map<string, IDataObject[]>> {
	const byHeader = new Map<string, IDataObject[]>();
	const unique = [...new Set(keys)];
	for (const part of chunk(unique, MAX_QUERY_SIZE)) {
		const filter =
			part.length === 1
				? { $eq: { [lines.headerField]: part[0] } }
				: { $in: { [lines.headerField]: part } };
		const records = await runQuery(
			ctx,
			{ object: lines.object, fields, filters: [filter] },
			{ itemIndex },
		);
		for (const record of records) {
			const key = String(record[lines.headerField] ?? '');
			const list = byHeader.get(key);
			if (list) list.push(record);
			else byHeader.set(key, [record]);
		}
	}
	return byHeader;
}

/** Puts the lines of each header under the line field, for example `lines`. */
export function nestLines(
	headers: IDataObject[],
	lines: CatalogLines,
	byHeader: Map<string, IDataObject[]>,
): IDataObject[] {
	return headers.map((header) => ({
		...header,
		[lines.field]: byHeader.get(String(header.key ?? '')) ?? [],
	}));
}
