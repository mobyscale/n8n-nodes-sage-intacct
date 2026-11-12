import type { IExecuteFunctions, ResourceMapperField } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { RECORD_KEY_FIELD } from '../../methods/xmlResourceMapping';
import { chunk, readBatchSize } from '../../shared/bulk';
import type { Values } from '../../shared/values';
import { deepMerge, locatorValue, parseJsonObject, setPath, toIsoDate } from '../../shared/values';
import { getXmlObject } from '../../shared/xmlObject';
import { getResult, xmlRequest } from '../../transport/xml';
import { toIntacctDate } from '../../xml/convert';
import type { IntacctResult } from '../../xml/response';
import { create, deleteRecords, MAX_KEYS, update } from '../../xml/functions';
import type { BulkItemOutcome, BulkOperationContext, OperationResult } from '../types';

export const MAX_BATCH_SIZE = 100;
export const DEFAULT_BATCH_SIZE = 50;

function toDateText(value: unknown): string {
	if (typeof value === 'string') return value;
	return toIsoDate(value) ?? String(value);
}

/**
 * The field values of Create and Update: the mapper values, with Additional Fields (JSON) merged over
 * them. Empty mapper values are skipped. Mapper dates are written as MM/DD/YYYY.
 */
export function readRecordValues(ctx: IExecuteFunctions, itemIndex: number): Values {
	const mapper = ctx.getNodeParameter('recordFields', itemIndex, {}) as {
		value?: Values | null;
		schema?: ResourceMapperField[];
	};
	const dateFields = new Set(
		(mapper.schema ?? []).filter((field) => field.type === 'dateTime').map((field) => field.id),
	);
	const values: Values = {};
	for (const [id, raw] of Object.entries(mapper.value ?? {})) {
		if (raw === null || raw === undefined || raw === '') continue;
		try {
			setPath(values, id, dateFields.has(id) ? toIntacctDate(toDateText(raw)) : raw);
		} catch (error) {
			throw new NodeOperationError(ctx.getNode(), (error as Error).message, { itemIndex });
		}
	}
	const additional = parseJsonObject(
		ctx,
		(ctx.getNodeParameter('recordOptions', itemIndex, {}) as Values).additionalFieldsJson ?? '{}',
		itemIndex,
		'Additional Fields (JSON)',
	);
	return deepMerge(values, additional);
}

export function parseRecordNumbers(value: unknown): string[] {
	const entries = Array.isArray(value) ? value : String(value ?? '').split(',');
	return entries.map((entry) => String(entry).trim()).filter(Boolean);
}

export interface PreparedFunction {
	itemIndex: number;
	controlId: string;
	fn: string;
	output: (result: IntacctResult) => OperationResult;
}

export type FunctionOutcome = { result: OperationResult } | { error: unknown };

type Prepare = (
	this: IExecuteFunctions,
	itemIndex: number,
	controlId: string,
) => Omit<PreparedFunction, 'itemIndex' | 'controlId'>;

export function writeOutput(result: IntacctResult): OperationResult {
	const record = result.data?.records[0];
	if (record) return record;
	if (result.key !== undefined) return { key: result.key };
	return { success: true };
}

export function readRecordBatchSize(ctx: IExecuteFunctions, itemIndex: number): number {
	return readBatchSize(ctx, itemIndex, 'recordOptions', {
		defaultSize: DEFAULT_BATCH_SIZE,
		maxSize: MAX_BATCH_SIZE,
	});
}

/**
 * Sends the functions in one XML request for each batch. The operation has no transaction, so each
 * function has its own result. Results map back to the functions by control ID.
 */
export async function sendFunctions(
	ctx: IExecuteFunctions,
	prepared: PreparedFunction[],
	batchSize: number,
): Promise<Map<PreparedFunction, FunctionOutcome>> {
	const outcomes = new Map<PreparedFunction, FunctionOutcome>();
	for (const batch of chunk(prepared, batchSize)) {
		let response;
		try {
			response = await xmlRequest.call(ctx, {
				functions: batch.map((entry) => entry.fn),
				write: true,
				transaction: false,
				itemIndex: batch[0].itemIndex,
			});
		} catch (error) {
			for (const entry of batch) outcomes.set(entry, { error });
			continue;
		}
		const byControlId = new Map(response.results.map((result, index) => [result.controlId, index]));
		batch.forEach((entry, position) => {
			try {
				const index =
					byControlId.get(entry.controlId) ??
					(response.results.length === batch.length ? position : response.results.length);
				const result = getResult(ctx, response, index, entry.itemIndex);
				outcomes.set(entry, { result: entry.output(result) });
			} catch (error) {
				outcomes.set(entry, { error });
			}
		});
	}
	return outcomes;
}

async function runBatches(
	this: IExecuteFunctions,
	{ itemIndexes }: BulkOperationContext,
	prepare: Prepare,
): Promise<BulkItemOutcome[]> {
	const outcomes: BulkItemOutcome[] = [];
	const prepared: PreparedFunction[] = [];
	for (const itemIndex of itemIndexes) {
		const controlId = `item-${itemIndex}`;
		try {
			prepared.push({ itemIndex, controlId, ...prepare.call(this, itemIndex, controlId) });
		} catch (error) {
			outcomes.push({ itemIndex, error });
		}
	}
	if (prepared.length === 0) return outcomes;

	const batchSize = readRecordBatchSize(this, prepared[0].itemIndex);
	const sent = await sendFunctions(this, prepared, batchSize);
	for (const entry of prepared) {
		const outcome = sent.get(entry) ?? { error: new Error('Sage Intacct returned no result') };
		outcomes.push({ itemIndex: entry.itemIndex, ...outcome });
	}
	return outcomes;
}

function assertValues(ctx: IExecuteFunctions, values: Values, itemIndex: number): void {
	if (Object.keys(values).length === 0) {
		throw new NodeOperationError(ctx.getNode(), 'Set at least one field', { itemIndex });
	}
}

export async function createMany(
	this: IExecuteFunctions,
	context: BulkOperationContext,
): Promise<BulkItemOutcome[]> {
	return await runBatches.call(this, context, function (itemIndex, controlId) {
		const object = getXmlObject(this, itemIndex);
		const values = readRecordValues(this, itemIndex);
		assertValues(this, values, itemIndex);
		return { fn: create(object, values, controlId), output: writeOutput };
	});
}

export async function updateMany(
	this: IExecuteFunctions,
	context: BulkOperationContext,
): Promise<BulkItemOutcome[]> {
	return await runBatches.call(this, context, function (itemIndex, controlId) {
		const object = getXmlObject(this, itemIndex);
		const values = readRecordValues(this, itemIndex);
		const key = values[RECORD_KEY_FIELD];
		if (key === undefined || key === null || String(key).trim() === '') {
			throw new NodeOperationError(
				this.getNode(),
				`Set the record number (${RECORD_KEY_FIELD}) of the record to update`,
				{ itemIndex },
			);
		}
		return { fn: update(object, values, controlId), output: writeOutput };
	});
}

export async function deleteMany(
	this: IExecuteFunctions,
	context: BulkOperationContext,
): Promise<BulkItemOutcome[]> {
	return await runBatches.call(this, context, function (itemIndex, controlId) {
		const object = getXmlObject(this, itemIndex);
		const keys = parseRecordNumbers(
			locatorValue(this.getNodeParameter('recordNumbers', itemIndex, '')),
		);
		if (keys.length === 0 || keys.length > MAX_KEYS) {
			throw new NodeOperationError(
				this.getNode(),
				`Set from 1 to ${MAX_KEYS} record numbers to delete`,
				{ itemIndex },
			);
		}
		return {
			fn: deleteRecords(object, keys, controlId),
			output: () => ({ success: true, object, recordNumbers: keys }),
		};
	});
}
