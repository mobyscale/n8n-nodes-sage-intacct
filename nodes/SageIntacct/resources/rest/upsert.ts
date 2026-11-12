import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { assertOperationSupported, getRestTarget } from '../../shared/restObject';
import type { QueryFilter } from '../../shared/restQuery';
import { runQuery } from '../../shared/restQuery';
import type { MatchValue, UpsertItem, UpsertPlan, UpsertResult } from '../../shared/upsert';
import {
	distinctValueSets,
	readMatchColumns,
	readMatchValues,
	readSeveralMatches,
	runUpsert,
	withoutPaths,
} from '../../shared/upsert';
import type { BulkItemOutcome, BulkOperationContext, OperationResult } from '../types';
import type { PreparedWrite } from './bulk';
import { prepareWrite, readRestBatchSize, sendWrites } from './bulk';
import { objectPath, readRestOptions, readWriteBody } from './operations';

const MAPPER = 'restFields';

interface RestUpsertItem extends UpsertItem {
	path: string;
	body: IDataObject;
	fullRecord: boolean;
}

function readItem(ctx: IExecuteFunctions, itemIndex: number): RestUpsertItem {
	const target = getRestTarget(ctx, itemIndex);
	assertOperationSupported(ctx, target, 'upsert', itemIndex);
	const columns = readMatchColumns(ctx, itemIndex, MAPPER);
	const body = readWriteBody(ctx, itemIndex, MAPPER);
	const options = readRestOptions(ctx, itemIndex);
	return {
		itemIndex,
		path: target.path,
		columns,
		values: readMatchValues(ctx, itemIndex, body, columns),
		body,
		fullRecord: options.returnFullRecord === true,
		severalMatches: readSeveralMatches(options.severalMatches),
	};
}

/**
 * The query filter that finds the records of all value sets. One match field gives one `$in`
 * condition. More match fields give one `and` group of `$eq` conditions for each value set.
 */
export function buildMatchFilter(columns: string[], sets: MatchValue[][]): QueryFilter {
	const distinct = distinctValueSets(sets);
	if (columns.length === 1) {
		return { filters: [{ $in: { [columns[0]]: distinct.map((set) => set[0]) } }] };
	}
	const filters: IDataObject[] = [];
	const groups = distinct.map((set) => {
		const positions = columns.map((column, index) => {
			filters.push({ $eq: { [column]: set[index] } });
			return filters.length;
		});
		return `(${positions.join(' and ')})`;
	});
	return { filters, filterExpression: groups.join(' or ') };
}

const withOperation =
	(operation: UpsertResult) =>
	(result: IDataObject): OperationResult => ({ ...result, operation });

function plan(
	ctx: IExecuteFunctions,
	item: RestUpsertItem,
	matches: IDataObject[],
): UpsertPlan<PreparedWrite> {
	const { itemIndex, path, fullRecord } = item;
	if (matches.length === 0) {
		const request = { method: 'POST' as const, path: objectPath(path), body: item.body };
		return {
			writes: [
				prepareWrite(itemIndex, request, { path, fullRecord, output: withOperation('created') }),
			],
		};
	}
	const keys = matches.map((match) => {
		const key = match.key;
		if (key === undefined || key === null || key === '') {
			throw new NodeOperationError(ctx.getNode(), 'The query returned a record without a key', {
				itemIndex,
			});
		}
		return String(key);
	});
	// The match fields already have these values, and some of them, for example id, cannot change.
	const body = withoutPaths(item.body, item.columns) as IDataObject;
	if (Object.keys(body).length === 0) {
		if (!fullRecord) return { result: matches.map(withOperation('unchanged')) as IDataObject[] };
		return {
			writes: keys.map((key) =>
				prepareWrite(
					itemIndex,
					{ method: 'GET', path: objectPath(path, key) },
					{ path, fullRecord: false, output: withOperation('unchanged') },
				),
			),
		};
	}
	return {
		writes: keys.map((key) =>
			prepareWrite(
				itemIndex,
				{ method: 'PATCH', path: objectPath(path, key), body },
				{ path, fullRecord, output: withOperation('updated') },
			),
		),
	};
}

/**
 * Create or Update. For each batch of input items, one query finds the records that match. Then the
 * node sends the creates and updates in composite requests.
 */
export async function upsertMany(
	this: IExecuteFunctions,
	{ itemIndexes }: BulkOperationContext,
): Promise<BulkItemOutcome[]> {
	const outcomes: BulkItemOutcome[] = [];
	const items: RestUpsertItem[] = [];
	for (const itemIndex of itemIndexes) {
		try {
			items.push(readItem(this, itemIndex));
		} catch (error) {
			outcomes.push({ itemIndex, error });
		}
	}
	if (items.length === 0) return outcomes;

	const batchSize = readRestBatchSize(this, items[0].itemIndex);
	const written = await runUpsert(this, items, batchSize, {
		groupKey: (item) => `${item.path}\n${item.columns.join('\n')}`,
		find: async (group) => {
			const [{ path, columns, itemIndex }] = group;
			const filter = buildMatchFilter(
				columns,
				group.map((item) => item.values),
			);
			return await runQuery(
				this,
				{
					object: path,
					fields: [...new Set(['key', ...columns])],
					...filter,
					// The node compares text with case. The query must use the same rule.
					filterParameters: { caseSensitiveComparison: true },
				},
				{ itemIndex },
			);
		},
		plan: (item, matches) => plan(this, item, matches),
		send: async (writes) => await sendWrites(this, writes, batchSize),
	});
	return [...outcomes, ...written];
}
