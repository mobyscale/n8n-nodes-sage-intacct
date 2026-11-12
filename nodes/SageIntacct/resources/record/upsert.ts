import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { RECORD_KEY_FIELD } from '../../methods/xmlResourceMapping';
import type { MatchValue, UpsertItem, UpsertPlan, UpsertResult } from '../../shared/upsert';
import {
	distinctValueSets,
	readMatchColumns,
	readMatchValues,
	readSeveralMatches,
	runUpsert,
	withoutPaths,
} from '../../shared/upsert';
import type { Values } from '../../shared/values';
import { getXmlObject } from '../../shared/xmlObject';
import { queryRecords } from '../../shared/xmlRead';
import type { QueryFilter } from '../../xml/functions';
import { create, MAX_PAGE_SIZE, update } from '../../xml/functions';
import type { IntacctResult } from '../../xml/response';
import { XmlBuildError } from '../../xml/writer';
import type { BulkItemOutcome, BulkOperationContext, OperationResult } from '../types';
import type { PreparedFunction } from './write';
import { readRecordBatchSize, readRecordValues, sendFunctions, writeOutput } from './write';

const MAPPER = 'recordFields';

interface XmlUpsertItem extends UpsertItem {
	object: string;
	docparid?: string;
	fields: Values;
}

function buildError(ctx: IExecuteFunctions, error: unknown, itemIndex: number): unknown {
	return error instanceof XmlBuildError
		? new NodeOperationError(ctx.getNode(), error.message, { itemIndex })
		: error;
}

function readItem(ctx: IExecuteFunctions, itemIndex: number): XmlUpsertItem {
	const object = getXmlObject(ctx, itemIndex);
	const options = ctx.getNodeParameter('recordOptions', itemIndex, {}) as {
		docparid?: unknown;
		severalMatches?: unknown;
	};
	const docparid = typeof options.docparid === 'string' ? options.docparid.trim() : '';
	const columns = readMatchColumns(ctx, itemIndex, MAPPER);
	const fields = readRecordValues(ctx, itemIndex);
	return {
		itemIndex,
		object,
		docparid: docparid || undefined,
		columns,
		values: readMatchValues(ctx, itemIndex, fields, columns),
		fields,
		severalMatches: readSeveralMatches(options.severalMatches),
	};
}

const filterValue = (value: MatchValue) => (typeof value === 'boolean' ? String(value) : value);

/**
 * The filter that finds the records of all value sets. One match field gives one `in` condition.
 * More match fields give one `and` group for each value set.
 */
export function buildXmlMatchFilter(columns: string[], sets: MatchValue[][]): QueryFilter {
	const distinct = distinctValueSets(sets);
	if (columns.length === 1) {
		return { field: columns[0], op: 'in', values: distinct.map((set) => filterValue(set[0])) };
	}
	const groups: QueryFilter[] = distinct.map((set) => ({
		and: columns.map((field, index) => ({ field, op: 'equalto' as const, value: set[index] })),
	}));
	return groups.length === 1 ? groups[0] : { or: groups };
}

const withOperation =
	(operation: UpsertResult) =>
	(result: IntacctResult): OperationResult => ({
		...(writeOutput(result) as IDataObject),
		operation,
	});

function plan(
	ctx: IExecuteFunctions,
	item: XmlUpsertItem,
	matches: IDataObject[],
): UpsertPlan<PreparedFunction> {
	const { itemIndex, object } = item;
	const controlId = `item-${itemIndex}`;
	if (matches.length === 0) {
		const fn = create(object, item.fields, controlId);
		return { writes: [{ itemIndex, controlId, fn, output: withOperation('created') }] };
	}
	// The match fields already have these values. RECORDNO comes from the query.
	const rest = withoutPaths(item.fields, [...item.columns, RECORD_KEY_FIELD]);
	if (Object.keys(rest).length === 0) {
		return { result: matches.map((match) => ({ ...match, operation: 'unchanged' })) };
	}
	return {
		writes: matches.map((match, index) => {
			const key = String(match[RECORD_KEY_FIELD] ?? '').trim();
			if (!key) {
				throw new NodeOperationError(
					ctx.getNode(),
					`The query returned a record without ${RECORD_KEY_FIELD}`,
					{ itemIndex },
				);
			}
			const id = matches.length === 1 ? controlId : `${controlId}-${index + 1}`;
			return {
				itemIndex,
				controlId: id,
				fn: update(object, { [RECORD_KEY_FIELD]: key, ...rest }, id),
				output: withOperation('updated'),
			};
		}),
	};
}

/**
 * Create or Update. For each batch of input items, one `query` finds the records that match. Then
 * the node sends the `create` and `update` functions in batched XML requests.
 */
export async function upsertMany(
	this: IExecuteFunctions,
	{ itemIndexes }: BulkOperationContext,
): Promise<BulkItemOutcome[]> {
	const outcomes: BulkItemOutcome[] = [];
	const items: XmlUpsertItem[] = [];
	for (const itemIndex of itemIndexes) {
		try {
			items.push(readItem(this, itemIndex));
		} catch (error) {
			outcomes.push({ itemIndex, error });
		}
	}
	if (items.length === 0) return outcomes;

	const batchSize = readRecordBatchSize(this, items[0].itemIndex);
	const written = await runUpsert(this, items, batchSize, {
		groupKey: (item) => `${item.object}\n${item.docparid ?? ''}\n${item.columns.join('\n')}`,
		find: async (group) => {
			const [{ object, docparid, columns, itemIndex }] = group;
			try {
				const filter = buildXmlMatchFilter(
					columns,
					group.map((item) => item.values),
				);
				const select = [...new Set([RECORD_KEY_FIELD, ...columns])];
				return await queryRecords(
					this,
					{ object, select, filter, docparid },
					{ pageSize: MAX_PAGE_SIZE, itemIndex },
				);
			} catch (error) {
				throw buildError(this, error, itemIndex);
			}
		},
		plan: (item, matches) => {
			try {
				return plan(this, item, matches);
			} catch (error) {
				throw buildError(this, error, item.itemIndex);
			}
		},
		send: async (writes) => await sendFunctions(this, writes, batchSize),
	});
	return [...outcomes, ...written];
}
