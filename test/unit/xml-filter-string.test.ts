import { describe, expect, it } from 'vitest';

import {
	normalizeFilterDates,
	quoteValue,
	toIntacctDateValue,
	toReadByQueryString,
} from '../../nodes/SageIntacct/xml/filterString';
import type { QueryFilter } from '../../nodes/SageIntacct/xml/functions';

describe('quoteValue', () => {
	it('escapes backslashes and single quotes', () => {
		expect(quoteValue("Example's \\ Customer")).toBe("'Example\\'s \\\\ Customer'");
		expect(quoteValue(10.5)).toBe('10.5');
		expect(quoteValue(true)).toBe("'true'");
	});
});

describe('toReadByQueryString', () => {
	it('returns an empty string without a filter', () => {
		expect(toReadByQueryString(undefined)).toBe('');
	});

	it('writes each operator', () => {
		const cases: Array<[QueryFilter, string]> = [
			[{ field: 'NAME', op: 'equalto', value: 'A' }, "NAME = 'A'"],
			[{ field: 'NAME', op: 'notequalto', value: 'A' }, "NOT (NAME = 'A')"],
			[{ field: 'RECORDNO', op: 'lessthan', value: 5 }, 'RECORDNO < 5'],
			[{ field: 'RECORDNO', op: 'lessthanorequalto', value: 5 }, 'RECORDNO <= 5'],
			[{ field: 'RECORDNO', op: 'greaterthan', value: 5 }, 'RECORDNO > 5'],
			[{ field: 'RECORDNO', op: 'greaterthanorequalto', value: 5 }, 'RECORDNO >= 5'],
			[{ field: 'NAME', op: 'like', value: 'Ex%' }, "NAME LIKE 'Ex%'"],
			[{ field: 'NAME', op: 'notlike', value: 'Ex%' }, "NAME NOT LIKE 'Ex%'"],
			[{ field: 'NAME', op: 'isnull' }, 'NAME IS NULL'],
			[{ field: 'NAME', op: 'isnotnull' }, 'NAME IS NOT NULL'],
			[
				{ field: 'CUSTOMERID', op: 'in', values: ['C-0001', "C-'2"] },
				"CUSTOMERID IN ('C-0001','C-\\'2')",
			],
			[{ field: 'CUSTOMERID', op: 'notin', values: ['C-0001'] }, "CUSTOMERID NOT IN ('C-0001')"],
			[
				{ field: 'WHENMODIFIED', op: 'between', values: ['01/01/2026', '01/31/2026'] },
				"(WHENMODIFIED >= '01/01/2026' AND WHENMODIFIED <= '01/31/2026')",
			],
		];
		for (const [filter, expected] of cases) expect(toReadByQueryString(filter)).toBe(expected);
	});

	it('writes nested and and or groups', () => {
		expect(
			toReadByQueryString({
				and: [
					{ field: 'STATUS', op: 'equalto', value: 'active' },
					{
						or: [
							{ field: 'NAME', op: 'like', value: 'A%' },
							{ field: 'NAME', op: 'like', value: 'B%' },
						],
					},
				],
			}),
		).toBe("(STATUS = 'active' AND (NAME LIKE 'A%' OR NAME LIKE 'B%'))");
	});

	it('rejects bad field names, operators and values', () => {
		expect(() =>
			toReadByQueryString({ field: "NAME' OR 1=1", op: 'equalto', value: 'x' } as QueryFilter),
		).toThrow(/Invalid field name/);
		expect(() =>
			toReadByQueryString({ field: 'NAME', op: 'drop', value: 'x' } as unknown as QueryFilter),
		).toThrow(/Unknown filter operator/);
		expect(() =>
			toReadByQueryString({ and: [{ field: 'NAME', op: 'isnull' }] } as QueryFilter),
		).toThrow(/at least two/);
		expect(() =>
			toReadByQueryString({ field: 'NAME', op: 'in', values: [] } as QueryFilter),
		).toThrow(/non-empty/);
	});
});

describe('date values', () => {
	it('converts ISO dates and date-times without a time zone shift', () => {
		expect(toIntacctDateValue('2026-04-30')).toBe('04/30/2026');
		expect(toIntacctDateValue('2026-04-30T23:15:00.000+02:00')).toBe('04/30/2026 23:15:00');
		expect(toIntacctDateValue('2026-04-30T23:15:00Z', 'date')).toBe('04/30/2026');
		expect(toIntacctDateValue('Example Customer')).toBe('Example Customer');
		expect(toIntacctDateValue(5)).toBe(5);
	});

	it('converts only date fields when the field types are known', () => {
		const filter: QueryFilter = {
			and: [
				{ field: 'WHENMODIFIED', op: 'greaterthan', value: '2026-01-02T03:04:05Z' },
				{ field: 'NAME', op: 'equalto', value: '2026-01-02' },
				{ field: 'BATCH_DATE', op: 'between', values: ['2026-01-01', '2026-01-31'] },
			],
		};
		expect(
			normalizeFilterDates(filter, {
				WHENMODIFIED: 'datetime',
				NAME: 'string',
				BATCH_DATE: 'date',
			}),
		).toEqual({
			and: [
				{ field: 'WHENMODIFIED', op: 'greaterthan', value: '01/02/2026 03:04:05' },
				{ field: 'NAME', op: 'equalto', value: '2026-01-02' },
				{ field: 'BATCH_DATE', op: 'between', values: ['01/01/2026', '01/31/2026'] },
			],
		});
	});

	it('converts every ISO date without field types', () => {
		expect(normalizeFilterDates({ field: 'NAME', op: 'in', values: ['2026-01-02', 'x'] })).toEqual({
			field: 'NAME',
			op: 'in',
			values: ['01/02/2026', 'x'],
		});
	});

	it('keeps invalid trees for the builders to reject', () => {
		const bad = { and: 'x' } as unknown as QueryFilter;
		expect(normalizeFilterDates(bad)).toBe(bad);
	});
});
