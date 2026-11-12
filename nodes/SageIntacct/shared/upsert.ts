import type { IDataObject, IExecuteFunctions, INodeProperties } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import type { BulkItemOutcome, OperationResult } from '../resources/types';
import { isWritten } from './bulk';
import { isPossiblyWritten, markPossiblyWritten } from './errors';
import type { Values } from './values';
import { isPlainObject } from './values';

export type SeveralMatches = 'fail' | 'updateAll';

export type UpsertResult = 'created' | 'updated' | 'unchanged';

export type MatchValue = string | number | boolean;

export const severalMatchesOption: INodeProperties = {
	displayName: 'If Several Records Match',
	name: 'severalMatches',
	type: 'options',
	options: [
		{
			name: 'Fail the Item',
			value: 'fail',
			description: 'The item fails. The node does not write a record for it.',
		},
		{
			name: 'Update All',
			value: 'updateAll',
			description: 'The node updates each record that matches',
		},
	],
	default: 'fail',
	description: 'What to do when more than one record has the values of the match fields',
};

export const MATCHING_FIELDS_LABELS = {
	title: 'Fields to Match On',
	description:
		'The fields that identify the record. When no record has these values, the node creates a record.',
	hint: 'Use a field with unique values in Sage Intacct',
};

export function readSeveralMatches(value: unknown): SeveralMatches {
	return value === 'updateAll' ? 'updateAll' : 'fail';
}

/** The value of a field path. A flat dotted key, as the REST query service returns it, comes first. */
export function readField(record: Values, path: string): unknown {
	if (Object.prototype.hasOwnProperty.call(record, path)) return record[path];
	let node: unknown = record;
	for (const part of path.split('.')) {
		if (!isPlainObject(node)) return undefined;
		node = node[part];
	}
	return node;
}

/** A copy of the values without the field paths. Groups that become empty are removed. */
export function withoutPaths(values: Values, paths: string[]): Values {
	const nested = new Map<string, string[]>();
	const removed = new Set<string>();
	for (const path of paths) {
		const [head, ...rest] = path.split('.');
		if (rest.length === 0) removed.add(head);
		else nested.set(head, [...(nested.get(head) ?? []), rest.join('.')]);
	}
	const out: Values = {};
	for (const [key, value] of Object.entries(values)) {
		if (removed.has(key)) continue;
		const inner = nested.get(key);
		if (inner && isPlainObject(value)) {
			const rest = withoutPaths(value, inner);
			if (Object.keys(rest).length > 0) out[key] = rest;
			continue;
		}
		out[key] = value;
	}
	return out;
}

/** Reads the matching columns of a field mapper. Throws when there are none. */
export function readMatchColumns(
	ctx: IExecuteFunctions,
	itemIndex: number,
	mapperParameter: string,
): string[] {
	const mapper = ctx.getNodeParameter(mapperParameter, itemIndex, {}) as {
		matchingColumns?: unknown;
	};
	const columns = Array.isArray(mapper.matchingColumns)
		? [...new Set(mapper.matchingColumns.map((column) => String(column).trim()).filter(Boolean))]
		: [];
	if (columns.length === 0) {
		throw new NodeOperationError(ctx.getNode(), 'Select at least one field to match on', {
			itemIndex,
			description: 'Set "Fields to Match On" in the field mapper.',
		});
	}
	return columns;
}

/** The match values of an item. Each match field must have one text, number or boolean value. */
export function readMatchValues(
	ctx: IExecuteFunctions,
	itemIndex: number,
	values: Values,
	columns: string[],
): MatchValue[] {
	return columns.map((column) => {
		const value = readField(values, column);
		if (value === undefined || value === null || value === '') {
			throw new NodeOperationError(ctx.getNode(), `Set a value for the match field "${column}"`, {
				itemIndex,
			});
		}
		if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
			throw new NodeOperationError(
				ctx.getNode(),
				`The match field "${column}" must have one text, number or boolean value`,
				{ itemIndex },
			);
		}
		return value;
	});
}

/**
 * Compares a value from the API with a match value. A number compares as a number, because the XML
 * API returns `100.00` for a currency value of 100. Text compares exactly, so `0042` is not `42`.
 */
export function sameValue(found: unknown, wanted: MatchValue): boolean {
	if (found === undefined || found === null) return false;
	if (typeof wanted === 'number' || typeof found === 'number') {
		const text = String(found).trim();
		return text !== '' && Number(text) === Number(wanted);
	}
	return String(found) === String(wanted);
}

export function findMatches<T extends Values>(
	records: T[],
	columns: string[],
	values: MatchValue[],
): T[] {
	return records.filter((record) =>
		columns.every((column, index) => sameValue(readField(record, column), values[index])),
	);
}

export function matchKey(values: MatchValue[]): string {
	return JSON.stringify(values.map((value) => String(value)));
}

/** The distinct value sets, in input order. */
export function distinctValueSets(sets: MatchValue[][]): MatchValue[][] {
	const seen = new Map<string, MatchValue[]>();
	for (const set of sets) if (!seen.has(matchKey(set))) seen.set(matchKey(set), set);
	return [...seen.values()];
}

export function describeMatch(columns: string[], values: MatchValue[]): string {
	return columns.map((column, index) => `${column} "${String(values[index])}"`).join(' and ');
}

/**
 * The maximum number of match values in one match query. The writes of these items still go in
 * batches of the Batch Size.
 */
export const MATCH_QUERY_SIZE = 500;

/**
 * Takes entries in input order until their weights reach `size`. The first entry always goes in. An
 * entry with the same key as an entry in the batch waits for a later batch, so that its query finds
 * the record that the first entry creates.
 */
export function takeBatch<T>(
	queue: T[],
	size: number,
	keyOf: (entry: T) => string,
	weightOf: (entry: T) => number = () => 1,
): { batch: T[]; rest: T[] } {
	const batch: T[] = [];
	const rest: T[] = [];
	const keys = new Set<string>();
	let used = 0;
	let full = false;
	for (const entry of queue) {
		const key = keyOf(entry);
		const weight = weightOf(entry);
		if (!full && batch.length > 0 && used + weight > size) full = true;
		if (!full && !keys.has(key)) {
			keys.add(key);
			batch.push(entry);
			used += weight;
		} else {
			rest.push(entry);
		}
	}
	return { batch, rest };
}

function severalMatchesError(
	ctx: IExecuteFunctions,
	columns: string[],
	values: MatchValue[],
	count: number,
	itemIndex: number,
): NodeOperationError {
	return new NodeOperationError(
		ctx.getNode(),
		`${count} records match ${describeMatch(columns, values)}`,
		{
			itemIndex,
			description:
				'Use match fields with unique values, or set "If Several Records Match" to "Update All".',
		},
	);
}

const messageOf = (error: unknown) => (error as Error | undefined)?.message ?? 'Unknown error';

/**
 * The error of an item with more than one write, when some writes failed. A write that succeeded
 * before its full record read failed counts as updated.
 */
function partialUpdateError(
	ctx: IExecuteFunctions,
	errors: unknown[],
	total: number,
	itemIndex: number,
): unknown {
	if (total === 1) return errors[0];
	const failed = errors.filter((error) => !isWritten(error));
	const unread = errors.filter(isWritten);
	if (failed.length === total) return errors[0];
	const parts = [`The node updated ${total - failed.length} of ${total} matching records.`];
	if (failed.length > 0) parts.push(messageOf(failed[0]));
	if (unread.length > 0) {
		parts.push(
			`The node could not read ${unread.length} of the updated records: ${messageOf(unread[0])}`,
		);
	}
	const error = new NodeOperationError(ctx.getNode(), parts.join(' '), { itemIndex });
	return failed.some(isPossiblyWritten) ? markPossiblyWritten(error) : error;
}

export interface UpsertItem {
	itemIndex: number;
	columns: string[];
	values: MatchValue[];
	severalMatches: SeveralMatches;
}

export type UpsertPlan<W> = { result: OperationResult } | { writes: W[] };

export type WriteOutcome = { result: OperationResult } | { error: unknown };

/** The API calls of Create or Update. `W` is one prepared write, for example one sub-request. */
export interface UpsertSteps<I extends UpsertItem, W> {
	/** Items with the same group key share one query. */
	groupKey: (item: I) => string;
	find: (items: I[]) => Promise<IDataObject[]>;
	plan: (item: I, matches: IDataObject[]) => UpsertPlan<W>;
	send: (writes: W[]) => Promise<Map<W, WriteOutcome>>;
}

async function runUpsertBatch<I extends UpsertItem, W>(
	ctx: IExecuteFunctions,
	batch: I[],
	steps: UpsertSteps<I, W>,
): Promise<BulkItemOutcome[]> {
	const outcomes: BulkItemOutcome[] = [];
	const planned: Array<{ item: I; writes: W[] }> = [];
	const groups = new Map<string, I[]>();
	for (const item of batch) {
		const key = steps.groupKey(item);
		groups.set(key, [...(groups.get(key) ?? []), item]);
	}

	for (const group of groups.values()) {
		let records: IDataObject[];
		try {
			records = await steps.find(group);
		} catch (error) {
			for (const item of group) outcomes.push({ itemIndex: item.itemIndex, error });
			continue;
		}
		for (const item of group) {
			try {
				const matches = findMatches(records, item.columns, item.values);
				if (matches.length > 1 && item.severalMatches === 'fail') {
					throw severalMatchesError(ctx, item.columns, item.values, matches.length, item.itemIndex);
				}
				const plan = steps.plan(item, matches);
				if ('result' in plan) outcomes.push({ itemIndex: item.itemIndex, result: plan.result });
				else planned.push({ item, writes: plan.writes });
			} catch (error) {
				outcomes.push({ itemIndex: item.itemIndex, error });
			}
		}
	}
	if (planned.length === 0) return outcomes;

	const sent = await steps.send(planned.flatMap((entry) => entry.writes));
	for (const { item, writes } of planned) {
		const results: IDataObject[] = [];
		const errors: unknown[] = [];
		for (const write of writes) {
			const outcome = sent.get(write);
			if (outcome && 'result' in outcome) results.push(outcome.result as IDataObject);
			else errors.push(outcome?.error ?? new Error('The operation returned no result'));
		}
		outcomes.push(
			errors.length > 0
				? {
						itemIndex: item.itemIndex,
						error: partialUpdateError(ctx, errors, writes.length, item.itemIndex),
					}
				: { itemIndex: item.itemIndex, result: results.length === 1 ? results[0] : results },
		);
	}
	return outcomes;
}

/**
 * Runs Create or Update in windows of up to MATCH_QUERY_SIZE match values. For each window, one
 * query for each group finds the records that match. Then the node sends the creates and updates of
 * the window, and `send` splits them into batches of the Batch Size.
 */
export async function runUpsert<I extends UpsertItem, W>(
	ctx: IExecuteFunctions,
	items: I[],
	steps: UpsertSteps<I, W>,
): Promise<BulkItemOutcome[]> {
	const outcomes: BulkItemOutcome[] = [];
	let queue = items;
	while (queue.length > 0) {
		const { batch, rest } = takeBatch(
			queue,
			MATCH_QUERY_SIZE,
			(item) => `${steps.groupKey(item)}\n${matchKey(item.values)}`,
			(item) => item.columns.length,
		);
		queue = rest;
		outcomes.push(...(await runUpsertBatch(ctx, batch, steps)));
	}
	return outcomes;
}
