import type { IDataObject, IExecuteFunctions, ResourceMapperField } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { RECORD_KEY_FIELD } from '../../methods/xmlResourceMapping';
import { chunk } from '../../shared/bulk';
import { getXmlObject } from '../../shared/xmlObject';
import { getResult, xmlRequest } from '../../transport/xml';
import { toIntacctDate } from '../../xml/convert';
import type { IntacctResult } from '../../xml/response';
import { create, deleteRecords, MAX_KEYS, update } from '../../xml/functions';
import { XmlBuildError } from '../../xml/writer';
import type { BulkItemOutcome, BulkOperationContext, OperationResult } from '../types';

export const MAX_BATCH_SIZE = 100;
export const DEFAULT_BATCH_SIZE = 50;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

type Values = Record<string, unknown>;

function isPlainObject(value: unknown): value is Values {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/** Sets a dotted field ID, for example `DISPLAYCONTACT.EMAIL1`, as a nested value. */
export function setPath(target: Values, path: string, value: unknown): void {
	const parts = path.split('.');
	if (parts.some((part) => part === '' || UNSAFE_KEYS.has(part))) {
		throw new XmlBuildError(`Invalid field ID: "${path.slice(0, 60)}"`);
	}
	let node = target;
	for (const part of parts.slice(0, -1)) {
		if (!isPlainObject(node[part])) node[part] = {};
		node = node[part] as Values;
	}
	node[parts[parts.length - 1]] = value;
}

/** Merges `over` into `base`. Nested objects merge. Arrays and other values replace. */
export function deepMerge(base: Values, over: Values): Values {
	const out: Values = { ...base };
	for (const [key, value] of Object.entries(over)) {
		if (UNSAFE_KEYS.has(key)) continue;
		out[key] =
			isPlainObject(value) && isPlainObject(out[key])
				? deepMerge(out[key] as Values, value)
				: value;
	}
	return out;
}

function toIsoText(value: unknown): string {
	if (typeof value === 'string') return value;
	if (value instanceof Date) return value.toISOString();
	const candidate = value as { toISO?: () => string } | null;
	if (candidate && typeof candidate.toISO === 'function') return candidate.toISO();
	return String(value);
}

function parseJsonObject(
	ctx: IExecuteFunctions,
	raw: unknown,
	itemIndex: number,
	parameter: string,
): Values {
	let parsed = raw;
	if (typeof raw === 'string') {
		if (!raw.trim()) return {};
		try {
			parsed = JSON.parse(raw);
		} catch {
			throw new NodeOperationError(ctx.getNode(), `The "${parameter}" value is not valid JSON`, {
				itemIndex,
			});
		}
	}
	if (parsed === undefined || parsed === null) return {};
	if (!isPlainObject(parsed)) {
		throw new NodeOperationError(ctx.getNode(), `The "${parameter}" value must be an object`, {
			itemIndex,
		});
	}
	return parsed;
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
			setPath(values, id, dateFields.has(id) ? toIntacctDate(toIsoText(raw)) : raw);
		} catch (error) {
			throw new NodeOperationError(ctx.getNode(), (error as Error).message, { itemIndex });
		}
	}
	const additional = parseJsonObject(
		ctx,
		ctx.getNodeParameter('additionalFieldsJson', itemIndex, '{}'),
		itemIndex,
		'Additional Fields (JSON)',
	);
	return deepMerge(values, additional);
}

export function readBatchSize(ctx: IExecuteFunctions, itemIndex: number): number {
	const options = ctx.getNodeParameter('recordOptions', itemIndex, {}) as IDataObject;
	const size = Number(options.batchSize ?? DEFAULT_BATCH_SIZE);
	if (!Number.isInteger(size) || size < 1) return DEFAULT_BATCH_SIZE;
	return Math.min(size, MAX_BATCH_SIZE);
}

export function parseRecordNumbers(value: unknown): string[] {
	const entries = Array.isArray(value) ? value : String(value ?? '').split(',');
	return entries.map((entry) => String(entry).trim()).filter(Boolean);
}

interface Prepared {
	itemIndex: number;
	controlId: string;
	fn: string;
	output: (result: IntacctResult) => OperationResult;
}

type Prepare = (
	this: IExecuteFunctions,
	itemIndex: number,
	controlId: string,
) => Omit<Prepared, 'itemIndex' | 'controlId'>;

function writeOutput(result: IntacctResult): OperationResult {
	const record = result.data?.records[0];
	if (record) return record;
	if (result.key !== undefined) return { key: result.key };
	return { success: true };
}

/**
 * Sends the functions of many items in one XML request for each batch. The operation has no
 * transaction, so each function has its own result. Results map back to items by control ID.
 */
async function runBatches(
	this: IExecuteFunctions,
	{ itemIndexes }: BulkOperationContext,
	prepare: Prepare,
): Promise<BulkItemOutcome[]> {
	const outcomes: BulkItemOutcome[] = [];
	const prepared: Prepared[] = [];
	for (const itemIndex of itemIndexes) {
		const controlId = `item-${itemIndex}`;
		try {
			prepared.push({ itemIndex, controlId, ...prepare.call(this, itemIndex, controlId) });
		} catch (error) {
			outcomes.push({ itemIndex, error });
		}
	}
	if (prepared.length === 0) return outcomes;

	const batchSize = readBatchSize(this, prepared[0].itemIndex);
	for (const batch of chunk(prepared, batchSize)) {
		let response;
		try {
			response = await xmlRequest.call(this, {
				functions: batch.map((entry) => entry.fn),
				write: true,
				transaction: false,
				itemIndex: batch[0].itemIndex,
			});
		} catch (error) {
			for (const entry of batch) outcomes.push({ itemIndex: entry.itemIndex, error });
			continue;
		}
		const byControlId = new Map(response.results.map((result, index) => [result.controlId, index]));
		batch.forEach((entry, position) => {
			try {
				const index =
					byControlId.get(entry.controlId) ??
					(response.results.length === batch.length ? position : response.results.length);
				const result = getResult(this, response, index, entry.itemIndex);
				outcomes.push({ itemIndex: entry.itemIndex, result: entry.output(result) });
			} catch (error) {
				outcomes.push({ itemIndex: entry.itemIndex, error });
			}
		});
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
		const keys = parseRecordNumbers(this.getNodeParameter('recordNumbers', itemIndex, ''));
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
