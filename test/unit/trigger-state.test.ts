import type { IDataObject } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import type { TriggerConfig, TriggerRow } from '../../nodes/SageIntacctTrigger/state';
import {
	baselineFromNewest,
	capSeenKeys,
	compareRestTimestamps,
	compareXmlTimestamps,
	MAX_SEEN_KEYS,
	readPath,
	readState,
	restTimestampValue,
	selectNewRows,
	toRow,
	toSortableXmlTimestamp,
	writeState,
} from '../../nodes/SageIntacctTrigger/state';

const config: TriggerConfig = { api: 'xml', object: 'CUSTOMER', event: 'createdOrUpdated' };

const xmlRow = (key: string, timestamp?: string): TriggerRow => ({ key, timestamp });

describe('readState and writeState', () => {
	it('returns undefined when there is no state', () => {
		expect(readState({}, config)).toBeUndefined();
	});

	it('returns the saved state for the same configuration', () => {
		const staticData: IDataObject = {};
		writeState(staticData, {
			...config,
			mark: '04/30/2026 10:00:00',
			seenKeys: ['10', '11'],
		});
		expect(readState(staticData, config)).toEqual({
			...config,
			mark: '04/30/2026 10:00:00',
			seenKeys: ['10', '11'],
			afterMark: undefined,
		});
	});

	it.each([
		['api', { ...config, api: 'rest' as const }],
		['object', { ...config, object: 'VENDOR' }],
		['event', { ...config, event: 'created' as const }],
	])('resets the state when the %s changes', (_name, changed) => {
		const staticData: IDataObject = {};
		writeState(staticData, { ...config, mark: '04/30/2026 10:00:00', seenKeys: ['10'] });
		expect(readState(staticData, changed)).toBeUndefined();
	});

	it('ignores state from another shape', () => {
		expect(readState({ ...config, mark: 5, seenKeys: [] }, config)).toBeUndefined();
		expect(readState({ ...config, mark: '', seenKeys: 'x' }, config)).toBeUndefined();
	});

	it('replaces old keys and keeps the empty mark', () => {
		const staticData: IDataObject = { changeToken: 'old', afterMark: true };
		writeState(staticData, { ...config, mark: '', seenKeys: [] });
		expect(staticData).toEqual({ ...config, mark: '', seenKeys: [] });
		expect(readState(staticData, config)).toMatchObject({ mark: '', seenKeys: [] });
	});

	it('keeps the after-mark flag', () => {
		const staticData: IDataObject = {};
		writeState(staticData, {
			...config,
			mark: '04/30/2026 10:00:00',
			seenKeys: [],
			afterMark: true,
		});
		expect(readState(staticData, config)?.afterMark).toBe(true);
	});

	it('stores keys as text', () => {
		const staticData: IDataObject = { ...config, mark: 'm', seenKeys: [10, 11] };
		expect(readState(staticData, config)?.seenKeys).toEqual(['10', '11']);
	});
});

describe('XML timestamps', () => {
	it('converts MM/DD/YYYY HH:MM:SS to a sortable text', () => {
		expect(toSortableXmlTimestamp('04/30/2026 13:05:09')).toBe('20260430130509');
		expect(toSortableXmlTimestamp('4/3/2026 1:05:09')).toBe('20260403010509');
		expect(toSortableXmlTimestamp('04/30/2026')).toBe('20260430000000');
		expect(toSortableXmlTimestamp('04/30/2026 13:05')).toBe('20260430130500');
		expect(toSortableXmlTimestamp(' 04/30/2026 13:05:09 ')).toBe('20260430130509');
	});

	it('returns undefined for other formats', () => {
		expect(toSortableXmlTimestamp('2026-04-30T13:05:09')).toBeUndefined();
		expect(toSortableXmlTimestamp('')).toBeUndefined();
		expect(toSortableXmlTimestamp('not a date')).toBeUndefined();
	});

	it('compares across years, months and days, not as text', () => {
		expect(compareXmlTimestamps('12/31/2025 23:59:59', '01/01/2026 00:00:00')).toBeLessThan(0);
		expect(compareXmlTimestamps('02/01/2026 00:00:00', '01/31/2026 23:59:59')).toBeGreaterThan(0);
		expect(compareXmlTimestamps('04/30/2026 09:00:00', '04/30/2026 10:00:00')).toBeLessThan(0);
		expect(compareXmlTimestamps('04/30/2026 10:00:00', '04/30/2026 10:00:00')).toBe(0);
		expect(compareXmlTimestamps('4/30/2026 10:00:00', '04/30/2026 10:00:00')).toBe(0);
	});

	it('falls back to a text comparison for unknown formats', () => {
		expect(compareXmlTimestamps('a', 'b')).toBeLessThan(0);
		expect(compareXmlTimestamps('b', 'b')).toBe(0);
	});
});

describe('REST timestamps', () => {
	it('compares ISO timestamps with offsets as instants', () => {
		expect(compareRestTimestamps('2026-04-30T10:00:00Z', '2026-04-30T12:00:00+02:00')).toBe(0);
		expect(
			compareRestTimestamps('2026-04-30T10:00:01Z', '2026-04-30T12:00:00+02:00'),
		).toBeGreaterThan(0);
		expect(compareRestTimestamps('2026-04-30T09:59:59Z', '2026-04-30T10:00:00Z')).toBeLessThan(0);
		expect(compareRestTimestamps('2026-04-30T10:00:00.250Z', '2026-04-30T10:00:00Z')).toBe(250);
	});

	it('reads a value without an offset as UTC', () => {
		expect(restTimestampValue('2026-04-30T10:00:00')).toBe(Date.UTC(2026, 3, 30, 10, 0, 0));
		expect(restTimestampValue('2026-04-30')).toBe(Date.UTC(2026, 3, 30));
		expect(compareRestTimestamps('2026-04-30T10:00:00', '2026-04-30T10:00:00Z')).toBe(0);
	});

	it('falls back to a text comparison for values that are not dates', () => {
		expect(compareRestTimestamps('x', 'y')).toBeLessThan(0);
		expect(compareRestTimestamps('2026-04-30T10:00:00Z', 'y')).toBeLessThan(0);
	});
});

describe('selectNewRows', () => {
	const T1 = '04/30/2026 10:00:00';
	const T2 = '04/30/2026 10:00:05';
	const T3 = '04/30/2026 10:01:00';

	it('takes all rows when there is no mark', () => {
		const rows = [xmlRow('1', T1), xmlRow('2', T2)];
		const result = selectNewRows({ mark: '', seenKeys: [] }, rows, compareXmlTimestamps, 10);
		expect(result.emit).toEqual(rows);
		expect(result.mark).toBe(T2);
		expect(result.seenKeys).toEqual(['2']);
		expect(result.full).toBe(false);
	});

	it('skips seen rows at the mark and advances the mark', () => {
		const rows = [xmlRow('1', T1), xmlRow('2', T1), xmlRow('3', T2), xmlRow('4', T3)];
		const result = selectNewRows({ mark: T1, seenKeys: ['1'] }, rows, compareXmlTimestamps, 10);
		expect(result.emit.map((row) => row.key)).toEqual(['2', '3', '4']);
		expect(result.mark).toBe(T3);
		expect(result.seenKeys).toEqual(['4']);
	});

	it('keeps all keys of ties at the new mark', () => {
		const rows = [xmlRow('5', T2), xmlRow('6', T2), xmlRow('7', T2)];
		const result = selectNewRows({ mark: T1, seenKeys: ['1'] }, rows, compareXmlTimestamps, 10);
		expect(result.mark).toBe(T2);
		expect(result.seenKeys).toEqual(['5', '6', '7']);
	});

	it('adds new keys to the previous list when the mark does not change', () => {
		const rows = [xmlRow('1', T1), xmlRow('2', T1), xmlRow('3', T1)];
		const result = selectNewRows(
			{ mark: T1, seenKeys: ['1', '2'] },
			rows,
			compareXmlTimestamps,
			10,
		);
		expect(result.emit.map((row) => row.key)).toEqual(['3']);
		expect(result.mark).toBe(T1);
		expect(result.seenKeys).toEqual(['1', '2', '3']);
	});

	it('handles the same timestamp across polls', () => {
		let state = { mark: T1, seenKeys: ['1'] };
		const first = selectNewRows(
			state,
			[xmlRow('1', T1), xmlRow('2', T1)],
			compareXmlTimestamps,
			10,
		);
		expect(first.emit.map((row) => row.key)).toEqual(['2']);
		state = { mark: first.mark, seenKeys: first.seenKeys };

		const second = selectNewRows(
			state,
			[xmlRow('1', T1), xmlRow('2', T1), xmlRow('3', T1)],
			compareXmlTimestamps,
			10,
		);
		expect(second.emit.map((row) => row.key)).toEqual(['3']);
		state = { mark: second.mark, seenKeys: second.seenKeys };

		const third = selectNewRows(
			state,
			[xmlRow('1', T1), xmlRow('2', T1), xmlRow('3', T1)],
			compareXmlTimestamps,
			10,
		);
		expect(third.emit).toEqual([]);
		expect(third.mark).toBe(T1);
		expect(third.seenKeys).toEqual(['1', '2', '3']);
	});

	it('emits an updated record again when its timestamp moves past the mark', () => {
		const result = selectNewRows(
			{ mark: T1, seenKeys: ['1'] },
			[xmlRow('1', T1), xmlRow('1', T2)],
			compareXmlTimestamps,
			10,
		);
		expect(result.emit).toEqual([xmlRow('1', T2)]);
		expect(result.mark).toBe(T2);
	});

	it('stops at Max Records per Poll and sets the mark to the last emitted row', () => {
		const rows = [xmlRow('1', T1), xmlRow('2', T2), xmlRow('3', T2), xmlRow('4', T3)];
		const result = selectNewRows({ mark: '', seenKeys: [] }, rows, compareXmlTimestamps, 2);
		expect(result.emit.map((row) => row.key)).toEqual(['1', '2']);
		expect(result.mark).toBe(T2);
		expect(result.seenKeys).toEqual(['2']);
		expect(result.full).toBe(true);

		const next = selectNewRows(
			{ mark: result.mark, seenKeys: result.seenKeys },
			rows.slice(1),
			compareXmlTimestamps,
			2,
		);
		expect(next.emit.map((row) => row.key)).toEqual(['3', '4']);
	});

	it('ignores rows before the mark', () => {
		const result = selectNewRows(
			{ mark: T2, seenKeys: [] },
			[xmlRow('1', T1), xmlRow('2', T3)],
			compareXmlTimestamps,
			10,
		);
		expect(result.emit.map((row) => row.key)).toEqual(['2']);
	});

	it('keeps the state when nothing is new', () => {
		const result = selectNewRows({ mark: T1, seenKeys: ['1'] }, [], compareXmlTimestamps, 10);
		expect(result).toEqual({ emit: [], mark: T1, seenKeys: ['1'], full: false });
	});

	it('keeps the original text of the mark when an equal value has another format', () => {
		const result = selectNewRows(
			{ mark: '04/30/2026 10:00:00', seenKeys: ['1'] },
			[xmlRow('2', '4/30/2026 10:00:00')],
			compareXmlTimestamps,
			10,
		);
		expect(result.mark).toBe('04/30/2026 10:00:00');
		expect(result.seenKeys).toEqual(['1', '2']);
	});

	it('emits rows without a timestamp but does not use them for the mark', () => {
		const result = selectNewRows(
			{ mark: '', seenKeys: [] },
			[xmlRow('1'), xmlRow('2', T1)],
			compareXmlTimestamps,
			10,
		);
		expect(result.emit.map((row) => row.key)).toEqual(['1', '2']);
		expect(result.mark).toBe(T1);
		expect(result.seenKeys).toEqual(['2']);
	});

	it('uses instants for REST timestamps', () => {
		const result = selectNewRows(
			{ mark: '2026-04-30T10:00:00Z', seenKeys: ['1'] },
			[
				{ key: '1', timestamp: '2026-04-30T12:00:00+02:00' },
				{ key: '2', timestamp: '2026-04-30T10:00:00Z' },
				{ key: '3', timestamp: '2026-04-30T10:00:01Z' },
			],
			compareRestTimestamps,
			10,
		);
		expect(result.emit.map((row) => row.key)).toEqual(['2', '3']);
		expect(result.mark).toBe('2026-04-30T10:00:01Z');
	});

	it('reads after the mark when the ties are more than the cap', () => {
		const seenKeys = Array.from({ length: MAX_SEEN_KEYS }, (_, index) => String(index));
		const result = selectNewRows(
			{ mark: T1, seenKeys },
			[xmlRow('new', T1)],
			compareXmlTimestamps,
			10,
		);
		expect(result.emit.map((row) => row.key)).toEqual(['new']);
		expect(result.seenKeys).toEqual([]);
		expect(result.afterMark).toBe(true);
		expect(result.mark).toBe(T1);
	});
});

describe('capSeenKeys', () => {
	it('keeps the keys up to the cap', () => {
		const keys = Array.from({ length: MAX_SEEN_KEYS }, (_, index) => String(index));
		expect(capSeenKeys(keys)).toEqual({ seenKeys: keys });
	});

	it('drops the keys and sets the after-mark flag above the cap', () => {
		const keys = Array.from({ length: MAX_SEEN_KEYS + 1 }, (_, index) => String(index));
		expect(capSeenKeys(keys)).toEqual({ seenKeys: [], afterMark: true });
	});
});

describe('baselineFromNewest', () => {
	it('uses the newest timestamp and all keys with it', () => {
		const rows = [
			xmlRow('9', '04/30/2026 10:00:05'),
			xmlRow('8', '04/30/2026 10:00:05'),
			xmlRow('7', '04/30/2026 10:00:00'),
		];
		expect(baselineFromNewest(rows, compareXmlTimestamps)).toEqual({
			mark: '04/30/2026 10:00:05',
			seenKeys: ['9', '8'],
		});
	});

	it('returns an empty mark when there are no records', () => {
		expect(baselineFromNewest([], compareXmlTimestamps)).toEqual({ mark: '', seenKeys: [] });
	});

	it('skips rows without a timestamp', () => {
		expect(baselineFromNewest([xmlRow('1'), xmlRow('2', 'T')], compareXmlTimestamps)).toEqual({
			mark: 'T',
			seenKeys: ['2'],
		});
	});
});

describe('readPath and toRow', () => {
	it('reads flat and nested paths', () => {
		expect(readPath({ 'audit.modifiedDateTime': 'a' }, 'audit.modifiedDateTime')).toBe('a');
		expect(readPath({ audit: { modifiedDateTime: 'b' } }, 'audit.modifiedDateTime')).toBe('b');
		expect(readPath({ audit: null }, 'audit.modifiedDateTime')).toBeUndefined();
		expect(readPath({}, 'key')).toBeUndefined();
	});

	it('builds a row with a text key', () => {
		expect(
			toRow({ RECORDNO: 12, WHENMODIFIED: '04/30/2026 10:00:00' }, 'RECORDNO', 'WHENMODIFIED'),
		).toEqual({ key: '12', timestamp: '04/30/2026 10:00:00' });
		expect(toRow({ RECORDNO: null, WHENMODIFIED: '' }, 'RECORDNO', 'WHENMODIFIED')).toEqual({
			key: '',
			timestamp: undefined,
		});
	});
});
