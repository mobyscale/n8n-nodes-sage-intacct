import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

import { markWritten, readBatchSize } from '../../shared/bulk';
import type { RestOperation } from '../../shared/restObject';
import { assertOperationSupported, getRestTarget } from '../../shared/restObject';
import { markFailedWrite } from '../../transport/possiblyWritten';
import { IDEMPOTENCY_KEY_HEADER, restRequest, toRestApiError } from '../../transport/rest';
import type { BulkItemOutcome, BulkOperationContext, OperationResult } from '../types';
import { objectPath, readKey, readRestOptions, readWriteBody, resultOf } from './operations';

export const COMPOSITE_PATH = '/services/core/composite';
/** The composite service takes from 2 to 10 sub-requests. */
export const MAX_BATCH_SIZE = 10;
export const DEFAULT_BATCH_SIZE = 10;

export interface SubRequest {
	method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
	path: string;
	headers?: { [IDEMPOTENCY_KEY_HEADER]?: string };
	body?: IDataObject;
}

export interface BulkEntry {
	itemIndex: number;
	request: SubRequest;
}

export type EntryOutcome = { result: IDataObject } | { error: unknown };

function isWrite(request: SubRequest): boolean {
	return request.method === 'POST' || request.method === 'PATCH';
}

/**
 * Gives a POST or PATCH sub-request its own Idempotency-Key. The entry keeps the key when the node
 * sends it again in a later composite request, because the body does not change.
 */
export function withIdempotencyKey(request: SubRequest): SubRequest {
	if (!isWrite(request) || request.headers?.[IDEMPOTENCY_KEY_HEADER]) return request;
	return { ...request, headers: { ...request.headers, [IDEMPOTENCY_KEY_HEADER]: randomUUID() } };
}

function firstError(result: IDataObject): IDataObject | undefined {
	const raw =
		result['ia::error'] ?? (result['ia::result'] as IDataObject | undefined)?.['ia::error'];
	const error = Array.isArray(raw) ? raw[0] : raw;
	return error && typeof error === 'object' ? (error as IDataObject) : undefined;
}

/** A sub-request that the service skipped, because an earlier sub-request failed. */
function isUnprocessed(result: IDataObject): boolean {
	return Number(result['ia::status']) === 422 && firstError(result)?.code === 'unprocessed';
}

function subRequestError(ctx: IExecuteFunctions, result: IDataObject, itemIndex: number) {
	const error = firstError(result) ?? { message: 'The sub-request failed' };
	return toRestApiError(
		ctx,
		{
			statusCode: Number(result['ia::status']) || 400,
			headers: {},
			body: { 'ia::result': { 'ia::error': error } },
		},
		itemIndex,
	);
}

/**
 * Sends the requests in composite requests of up to `batchSize` sub-requests. The service stops at
 * the first failed sub-request and skips the rest without a rollback. The node sends the skipped
 * sub-requests again in the next composite request. A batch with one request goes as a normal request.
 */
export async function runComposite(
	ctx: IExecuteFunctions,
	entries: BulkEntry[],
	batchSize: number,
): Promise<Map<BulkEntry, EntryOutcome>> {
	const outcomes = new Map<BulkEntry, EntryOutcome>();
	let queue = [...entries];
	while (queue.length > 0) {
		const batch = queue.slice(0, Math.max(1, Math.min(batchSize, MAX_BATCH_SIZE)));
		queue = queue.slice(batch.length);

		if (batch.length === 1) {
			const [entry] = batch;
			const { method, path, body, headers } = entry.request;
			try {
				const response = await restRequest.call(ctx, {
					method,
					path,
					body,
					idempotencyKey: headers?.[IDEMPOTENCY_KEY_HEADER],
					itemIndex: entry.itemIndex,
				});
				outcomes.set(entry, { result: resultOf(response) });
			} catch (error) {
				outcomes.set(entry, { error });
			}
			continue;
		}

		let results: IDataObject[];
		try {
			const response = await restRequest.call(ctx, {
				method: 'POST',
				path: COMPOSITE_PATH,
				body: batch.map((entry) => entry.request as unknown as IDataObject),
				itemIndex: batch[0].itemIndex,
				idempotent: batch.some((entry) => isWrite(entry.request)) ? undefined : true,
			});
			results = Array.isArray(response['ia::result'])
				? (response['ia::result'] as IDataObject[])
				: [];
		} catch (error) {
			for (const entry of batch) outcomes.set(entry, { error });
			continue;
		}

		const skipped: BulkEntry[] = [];
		batch.forEach((entry, index) => {
			const result = results[index];
			if (!result || isUnprocessed(result)) {
				skipped.push(entry);
				return;
			}
			const status = Number(result['ia::status']);
			if (status >= 400 || firstError(result)) {
				const error = subRequestError(ctx, result, entry.itemIndex);
				outcomes.set(entry, { error: markFailedWrite(error, { write: isWrite(entry.request) }) });
				return;
			}
			const value = result['ia::result'];
			outcomes.set(entry, {
				result:
					value && typeof value === 'object' && !Array.isArray(value) ? (value as IDataObject) : {},
			});
		});

		if (skipped.length === batch.length) {
			for (const entry of skipped) {
				outcomes.set(entry, {
					error: new NodeOperationError(
						ctx.getNode(),
						'Sage Intacct did not process this item in the composite request',
						{ itemIndex: entry.itemIndex },
					),
				});
			}
			continue;
		}
		queue = [...skipped, ...queue];
	}
	return outcomes;
}

export interface PreparedWrite {
	entry: BulkEntry;
	path: string;
	fullRecord: boolean;
	output: (result: IDataObject) => OperationResult;
}

export type WriteOutcome = { result: OperationResult } | { error: unknown };

type Prepare = (
	ctx: IExecuteFunctions,
	itemIndex: number,
	path: string,
) => Omit<PreparedWrite, 'entry' | 'path'> & { request: SubRequest };

export function prepareWrite(
	itemIndex: number,
	request: SubRequest,
	options: Omit<PreparedWrite, 'entry'>,
): PreparedWrite {
	return { entry: { itemIndex, request: withIdempotencyKey(request) }, ...options };
}

export function readRestBatchSize(ctx: IExecuteFunctions, itemIndex: number): number {
	return readBatchSize(ctx, itemIndex, 'restOptions', {
		defaultSize: DEFAULT_BATCH_SIZE,
		maxSize: MAX_BATCH_SIZE,
	});
}

/**
 * Sends the requests in composite requests. With `fullRecord`, the node reads each written record in
 * more composite requests. The output function applies to the write result or to the full record.
 */
export async function sendWrites(
	ctx: IExecuteFunctions,
	prepared: PreparedWrite[],
	batchSize: number,
): Promise<Map<PreparedWrite, WriteOutcome>> {
	const outcomes = new Map<PreparedWrite, WriteOutcome>();
	const written = await runComposite(
		ctx,
		prepared.map((entry) => entry.entry),
		batchSize,
	);

	const reads: Array<{ prepared: PreparedWrite; entry: BulkEntry; key: string }> = [];
	for (const entry of prepared) {
		const outcome = written.get(entry.entry);
		if (!outcome || 'error' in outcome) {
			outcomes.set(entry, {
				error: outcome?.error ?? new Error('The operation returned no result for this item'),
			});
			continue;
		}
		const key = outcome.result.key;
		if (entry.fullRecord && key !== undefined && key !== null && key !== '') {
			reads.push({
				prepared: entry,
				key: String(key),
				entry: {
					itemIndex: entry.entry.itemIndex,
					request: { method: 'GET', path: objectPath(entry.path, String(key)) },
				},
			});
			continue;
		}
		outcomes.set(entry, { result: entry.output(outcome.result) });
	}
	if (reads.length === 0) return outcomes;

	const full = await runComposite(
		ctx,
		reads.map((read) => read.entry),
		batchSize,
	);
	for (const read of reads) {
		const outcome = full.get(read.entry);
		if (outcome && 'result' in outcome) {
			outcomes.set(read.prepared, { result: read.prepared.output(outcome.result) });
			continue;
		}
		outcomes.set(read.prepared, {
			error: markWritten(
				new NodeOperationError(
					ctx.getNode(),
					`The record was written with key ${read.key}, but the node could not read it: ${
						(outcome?.error as Error | undefined)?.message ?? 'no result'
					}`,
					{ itemIndex: read.entry.itemIndex },
				),
			),
		});
	}
	return outcomes;
}

async function runBulk(
	ctx: IExecuteFunctions,
	{ itemIndexes }: BulkOperationContext,
	operation: RestOperation,
	prepare: Prepare,
): Promise<BulkItemOutcome[]> {
	const outcomes: BulkItemOutcome[] = [];
	const prepared: PreparedWrite[] = [];
	for (const itemIndex of itemIndexes) {
		try {
			const target = getRestTarget(ctx, itemIndex);
			assertOperationSupported(ctx, target, operation, itemIndex);
			const { request, ...rest } = prepare(ctx, itemIndex, target.path);
			prepared.push(prepareWrite(itemIndex, request, { path: target.path, ...rest }));
		} catch (error) {
			outcomes.push({ itemIndex, error });
		}
	}
	if (prepared.length === 0) return outcomes;

	const batchSize = readRestBatchSize(ctx, prepared[0].entry.itemIndex);
	const written = await sendWrites(ctx, prepared, batchSize);
	for (const entry of prepared) {
		const outcome = written.get(entry) ?? {
			error: new Error('The operation returned no result for this item'),
		};
		outcomes.push({ itemIndex: entry.entry.itemIndex, ...outcome });
	}
	return outcomes;
}

export async function createMany(
	this: IExecuteFunctions,
	context: BulkOperationContext,
): Promise<BulkItemOutcome[]> {
	return await runBulk(this, context, 'create', (ctx, itemIndex, path) => ({
		fullRecord: readRestOptions(ctx, itemIndex).returnFullRecord === true,
		request: {
			method: 'POST',
			path: objectPath(path),
			body: readWriteBody(ctx, itemIndex, 'restFields'),
		},
		output: (result) => result,
	}));
}

export async function updateMany(
	this: IExecuteFunctions,
	context: BulkOperationContext,
): Promise<BulkItemOutcome[]> {
	return await runBulk(this, context, 'update', (ctx, itemIndex, path) => ({
		fullRecord: readRestOptions(ctx, itemIndex).returnFullRecord === true,
		request: {
			method: 'PATCH',
			path: objectPath(path, readKey(ctx, itemIndex)),
			body: readWriteBody(ctx, itemIndex, 'restFields'),
		},
		output: (result) => result,
	}));
}

export async function deleteMany(
	this: IExecuteFunctions,
	context: BulkOperationContext,
): Promise<BulkItemOutcome[]> {
	return await runBulk(this, context, 'delete', (ctx, itemIndex, path) => {
		const key = readKey(ctx, itemIndex);
		return {
			fullRecord: false,
			request: { method: 'DELETE', path: objectPath(path, key) },
			output: () => ({ deleted: true, key }),
		};
	});
}
