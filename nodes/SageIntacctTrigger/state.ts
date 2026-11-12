import type { IDataObject } from 'n8n-workflow';

export type TriggerApi = 'rest' | 'xml';
export type TriggerEvent = 'created' | 'createdOrUpdated';

/** The trigger keeps this in the static data of the node. */
export interface TriggerState {
	api: TriggerApi;
	object: string;
	event: TriggerEvent;
	/** The timestamp exactly as Intacct returned it. Empty when the object had no records. */
	mark: string;
	/** The keys of the records with the timestamp `mark` that the trigger already handled. */
	seenKeys: string[];
	/**
	 * True when more records had the timestamp `mark` than `MAX_SEEN_KEYS`. The next poll then asks
	 * for records after the mark, not at or after it.
	 */
	afterMark?: boolean;
}

export interface TriggerConfig {
	api: TriggerApi;
	object: string;
	event: TriggerEvent;
}

export interface TriggerRow {
	key: string;
	/** Undefined when the record has no timestamp. */
	timestamp?: string;
}

export type CompareTimestamps = (a: string, b: string) => number;

export const MAX_SEEN_KEYS = 10000;

export function isSameConfig(state: Partial<TriggerState> | undefined, config: TriggerConfig) {
	return (
		state !== undefined &&
		state.api === config.api &&
		state.object === config.object &&
		state.event === config.event &&
		typeof state.mark === 'string' &&
		Array.isArray(state.seenKeys)
	);
}

/** The saved state, or undefined when there is none or when the API, object or event changed. */
export function readState(
	staticData: IDataObject,
	config: TriggerConfig,
): TriggerState | undefined {
	const state = staticData as Partial<TriggerState>;
	if (!isSameConfig(state, config)) return undefined;
	return {
		api: config.api,
		object: config.object,
		event: config.event,
		mark: state.mark as string,
		seenKeys: (state.seenKeys as unknown[]).map(String),
		afterMark: state.afterMark === true ? true : undefined,
	};
}

export function writeState(staticData: IDataObject, state: TriggerState): void {
	for (const key of Object.keys(staticData)) delete staticData[key];
	staticData.api = state.api;
	staticData.object = state.object;
	staticData.event = state.event;
	staticData.mark = state.mark;
	staticData.seenKeys = [...state.seenKeys];
	if (state.afterMark) staticData.afterMark = true;
}

const ISO_WITHOUT_ZONE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/;

/**
 * Milliseconds since the epoch for a REST timestamp. A value without an offset is read as UTC, so
 * the result never depends on the time zone of the n8n server.
 */
export function restTimestampValue(value: string): number {
	const text = value.trim();
	if (ISO_WITHOUT_ZONE.test(text)) {
		return Date.parse(text.includes('T') ? `${text}Z` : `${text}T00:00:00Z`);
	}
	return Date.parse(text);
}

function compareStrings(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

export function compareRestTimestamps(a: string, b: string): number {
	const left = restTimestampValue(a);
	const right = restTimestampValue(b);
	if (Number.isNaN(left) || Number.isNaN(right)) return compareStrings(a, b);
	return left - right;
}

const XML_TIMESTAMP = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

/**
 * Converts an XML timestamp `MM/DD/YYYY HH:MM:SS` to `YYYYMMDDHHMMSS`, which sorts as text. The XML
 * API sends no time zone, so the value is never read as a date. Returns undefined for other formats.
 */
export function toSortableXmlTimestamp(value: string): string | undefined {
	const match = XML_TIMESTAMP.exec(value.trim());
	if (!match) return undefined;
	const [, month, day, year, hour = '0', minute = '0', second = '0'] = match;
	const pad = (part: string) => part.padStart(2, '0');
	return `${year}${pad(month)}${pad(day)}${pad(hour)}${pad(minute)}${pad(second)}`;
}

export function compareXmlTimestamps(a: string, b: string): number {
	const left = toSortableXmlTimestamp(a);
	const right = toSortableXmlTimestamp(b);
	if (left === undefined || right === undefined) return compareStrings(a, b);
	return compareStrings(left, right);
}

export interface SelectResult<T extends TriggerRow> {
	emit: T[];
	mark: string;
	seenKeys: string[];
	afterMark?: boolean;
	/** True when the poll emitted `maxRecords` records, so more can wait for the next poll. */
	full: boolean;
}

/**
 * Picks the new records of a poll. The rows must be in the order that Intacct returned them: by
 * timestamp, then by key, ascending. The new mark is the timestamp of the last emitted record.
 */
export function selectNewRows<T extends TriggerRow>(
	state: Pick<TriggerState, 'mark' | 'seenKeys'>,
	rows: T[],
	compare: CompareTimestamps,
	maxRecords: number,
): SelectResult<T> {
	const { mark } = state;
	const seen = new Set(state.seenKeys);
	const emit: T[] = [];
	for (const row of rows) {
		if (emit.length >= maxRecords) break;
		if (mark && row.timestamp !== undefined) {
			const order = compare(row.timestamp, mark);
			if (order < 0) continue;
			if (order === 0 && seen.has(row.key)) continue;
		}
		emit.push(row);
	}

	let newMark = mark;
	for (const row of emit) {
		if (row.timestamp === undefined) continue;
		if (!newMark || compare(row.timestamp, newMark) > 0) newMark = row.timestamp;
	}

	const markChanged = newMark !== mark && (!mark || compare(newMark, mark) !== 0);
	const atMark = emit
		.filter(
			(row) => row.timestamp !== undefined && newMark && compare(row.timestamp, newMark) === 0,
		)
		.map((row) => row.key);
	const keys = markChanged ? atMark : [...new Set([...state.seenKeys, ...atMark])];
	return {
		emit,
		mark: markChanged ? newMark : mark,
		...capSeenKeys(keys),
		full: emit.length >= maxRecords,
	};
}

/**
 * Keeps at most `MAX_SEEN_KEYS` keys. When there are more, the trigger cannot tell old and new
 * records with the mark timestamp apart. It then reads only records after the mark, so it cannot
 * send the same record again and again.
 */
export function capSeenKeys(keys: string[]): { seenKeys: string[]; afterMark?: boolean } {
	if (keys.length <= MAX_SEEN_KEYS) return { seenKeys: keys };
	return { seenKeys: [], afterMark: true };
}

/** The mark and seen keys after the first poll, from the newest records in descending order. */
export function baselineFromNewest(
	rows: TriggerRow[],
	compare: CompareTimestamps,
): Pick<TriggerState, 'mark' | 'seenKeys' | 'afterMark'> {
	const newest = rows.find((row) => row.timestamp !== undefined);
	if (!newest?.timestamp) return { mark: '', seenKeys: [] };
	const mark = newest.timestamp;
	const keys = rows
		.filter((row) => row.timestamp !== undefined && compare(row.timestamp, mark) === 0)
		.map((row) => row.key);
	return { mark, ...capSeenKeys([...new Set(keys)]) };
}

/** Reads a field by a dotted path. A flat key with the full path wins over nested objects. */
export function readPath(record: IDataObject, path: string): unknown {
	if (Object.prototype.hasOwnProperty.call(record, path)) return record[path];
	let current: unknown = record;
	for (const part of path.split('.')) {
		if (current === null || typeof current !== 'object' || Array.isArray(current)) return undefined;
		current = (current as IDataObject)[part];
	}
	return current;
}

export function toRow(record: IDataObject, keyField: string, timestampField: string): TriggerRow {
	const key = readPath(record, keyField);
	const timestamp = readPath(record, timestampField);
	return {
		key: key === undefined || key === null ? '' : String(key),
		timestamp: typeof timestamp === 'string' && timestamp.trim() ? timestamp : undefined,
	};
}
