import type { IDataObject, INodeExecutionData, IPollFunctions } from 'n8n-workflow';

import type { CompareTimestamps, TriggerConfig, TriggerRow, TriggerState } from './state';
import { baselineFromNewest, readState, selectNewRows, toRow, writeState } from './state';

export const DEFAULT_MAX_RECORDS = 1000;
/** The number of keys that the first poll reads for each page to find the records at the mark. */
export const BASELINE_PAGE_SIZE = 1000;
const MAX_BASELINE_PAGES = 10;
/** A guard against a loop when Intacct keeps sending pages. */
const MAX_PAGES = 1000;

export interface PageRequest {
	/** Records at or after the mark. With `after`, only records after the mark. */
	since?: { mark: string; after: boolean };
	descending: boolean;
	/** Only the key and the timestamp field. */
	keysOnly: boolean;
	/** Zero-based position of the first record. */
	offset: number;
	size: number;
}

export interface Page {
	records: IDataObject[];
	/** The offset of the next page, or undefined when there are no more records. */
	nextOffset?: number;
}

export interface TriggerSource {
	config: TriggerConfig;
	compare: CompareTimestamps;
	keyField: string;
	timestampField: string;
	maxPageSize: number;
	readPage(request: PageRequest): Promise<Page>;
	/** The output records, for example with converted types. */
	toOutput(records: IDataObject[]): Promise<IDataObject[]>;
}

interface RecordRow extends TriggerRow {
	record: IDataObject;
}

/** A field list from a text with fields separated by commas. */
export function toFieldList(value: unknown): string[] {
	return [
		...new Set(
			String(value ?? '')
				.split(',')
				.map((field) => field.trim())
				.filter(Boolean),
		),
	];
}

export function readMaxRecords(value: unknown): number {
	const max = Number(value ?? DEFAULT_MAX_RECORDS);
	return Number.isInteger(max) && max >= 1 ? max : DEFAULT_MAX_RECORDS;
}

function toRows(source: TriggerSource, records: IDataObject[]): RecordRow[] {
	return records.map((record) => ({
		...toRow(record, source.keyField, source.timestampField),
		record,
	}));
}

async function readBaseline(source: TriggerSource) {
	const rows: TriggerRow[] = [];
	let offset = 0;
	for (let page = 0; page < MAX_BASELINE_PAGES; page++) {
		const result = await source.readPage({
			descending: true,
			keysOnly: true,
			offset,
			size: Math.min(BASELINE_PAGE_SIZE, source.maxPageSize),
		});
		const pageRows = toRows(source, result.records);
		rows.push(...pageRows);
		const newest = rows.find((row) => row.timestamp !== undefined)?.timestamp;
		// Continue only while all records of the page have the newest timestamp.
		const allAtNewest =
			newest !== undefined &&
			pageRows.length > 0 &&
			pageRows.every(
				(row) => row.timestamp !== undefined && source.compare(row.timestamp, newest) === 0,
			);
		if (!allAtNewest || result.nextOffset === undefined) break;
		offset = result.nextOffset;
	}
	return baselineFromNewest(rows, source.compare);
}

async function readSince(source: TriggerSource, state: TriggerState, maxRecords: number) {
	const seen = new Set(state.seenKeys);
	const rows: RecordRow[] = [];
	let candidates = 0;
	let offset = 0;
	const size = Math.max(1, Math.min(maxRecords + state.seenKeys.length, source.maxPageSize));
	for (let page = 0; page < MAX_PAGES; page++) {
		const result = await source.readPage({
			since: state.mark ? { mark: state.mark, after: state.afterMark === true } : undefined,
			descending: false,
			keysOnly: false,
			offset,
			size,
		});
		for (const row of toRows(source, result.records)) {
			rows.push(row);
			const atMark =
				state.mark !== '' &&
				row.timestamp !== undefined &&
				source.compare(row.timestamp, state.mark) === 0;
			if (!atMark || !seen.has(row.key)) candidates++;
		}
		if (candidates >= maxRecords || result.nextOffset === undefined) break;
		offset = result.nextOffset;
	}
	return selectNewRows(state, rows, source.compare, maxRecords);
}

/** One poll: manual mode, the first poll after activation, or the next poll after a mark. */
export async function pollSource(
	ctx: IPollFunctions,
	source: TriggerSource,
	maxRecords: number,
): Promise<INodeExecutionData[][] | null> {
	if (ctx.getMode() === 'manual') {
		const { records } = await source.readPage({
			descending: true,
			keysOnly: false,
			offset: 0,
			size: 1,
		});
		const output = await source.toOutput(records.slice(0, 1));
		return output.length ? [ctx.helpers.returnJsonArray(output)] : null;
	}

	const staticData = ctx.getWorkflowStaticData('node');
	const state = readState(staticData, source.config);
	if (!state) {
		const baseline = await readBaseline(source);
		writeState(staticData, { ...source.config, ...baseline });
		return null;
	}

	const result = await readSince(source, state, maxRecords);
	if (result.emit.length === 0) return null;

	const output = await source.toOutput(result.emit.map((row) => row.record));
	writeState(staticData, {
		...source.config,
		mark: result.mark,
		seenKeys: result.seenKeys,
		afterMark: result.afterMark,
	});
	return [ctx.helpers.returnJsonArray(output)];
}
