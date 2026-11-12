import { describe, expect, it } from 'vitest';

import {
	applyFieldTypes,
	normalizeRecord,
	toIntacctDate,
} from '../../nodes/SageIntacct/xml/convert';
import { parseXml } from '../../nodes/SageIntacct/xml/parser';
import { XmlBuildError } from '../../nodes/SageIntacct/xml/writer';

function record(xml: string, name: string): unknown {
	return normalizeRecord(parseXml(xml)[name], name);
}

describe('normalizeRecord', () => {
	it('turns empty elements into null', () => {
		expect(
			record(
				'<CUSTOMER><NAME>Example Customer</NAME><EMAIL1/><PHONE></PHONE></CUSTOMER>',
				'CUSTOMER',
			),
		).toEqual({
			NAME: 'Example Customer',
			EMAIL1: null,
			PHONE: null,
		});
	});

	it('keeps repeated elements as arrays', () => {
		expect(record('<CUSTOMER><TAG>a</TAG><TAG>b</TAG></CUSTOMER>', 'CUSTOMER')).toEqual({
			TAG: ['a', 'b'],
		});
	});

	it('leaves a single plain element as a value', () => {
		expect(record('<CUSTOMER><TAG>a</TAG></CUSTOMER>', 'CUSTOMER')).toEqual({ TAG: 'a' });
	});

	it('makes an owned collection with one child an array', () => {
		expect(
			record(
				'<GLBATCH><ENTRIES><glentry><AMOUNT>5</AMOUNT></glentry></ENTRIES></GLBATCH>',
				'GLBATCH',
			),
		).toEqual({ ENTRIES: [{ AMOUNT: '5' }] });
		expect(
			record(
				'<SODOCUMENT><SODOCUMENTENTRIES><sodocumententry><ITEMID>I-1</ITEMID></sodocumententry></SODOCUMENTENTRIES></SODOCUMENT>',
				'SODOCUMENT',
			),
		).toEqual({ SODOCUMENTENTRIES: [{ ITEMID: 'I-1' }] });
	});

	it('makes an owned collection with many children an array', () => {
		expect(
			record(
				'<GLBATCH><ENTRIES><glentry><AMOUNT>5</AMOUNT></glentry><glentry><AMOUNT>6</AMOUNT></glentry></ENTRIES></GLBATCH>',
				'GLBATCH',
			),
		).toEqual({ ENTRIES: [{ AMOUNT: '5' }, { AMOUNT: '6' }] });
	});

	it('does not collapse nested objects with uppercase children', () => {
		expect(
			record(
				'<CUSTOMER><DISPLAYCONTACT><CONTACTNAME>X</CONTACTNAME></DISPLAYCONTACT></CUSTOMER>',
				'CUSTOMER',
			),
		).toEqual({ DISPLAYCONTACT: { CONTACTNAME: 'X' } });
	});

	it('does not collapse a wrapper that has a leaf child', () => {
		expect(record('<CUSTOMER><CONTACT><name>X</name></CONTACT></CUSTOMER>', 'CUSTOMER')).toEqual({
			CONTACT: { name: 'X' },
		});
	});

	it('does not collapse lowercase records', () => {
		expect(
			record('<customer><billto><address><city>X</city></address></billto></customer>', 'customer'),
		).toEqual({
			billto: { address: { city: 'X' } },
		});
	});

	it('keeps attributes with an at prefix and text', () => {
		expect(record('<CUSTOMER><AMOUNT currency="USD">5</AMOUNT></CUSTOMER>', 'CUSTOMER')).toEqual({
			AMOUNT: { '@currency': 'USD', '#text': '5' },
		});
	});

	it('returns an empty object for an empty record', () => {
		expect(normalizeRecord('', 'CUSTOMER')).toEqual({});
	});
});

describe('applyFieldTypes', () => {
	const types = {
		AMOUNT: 'number',
		ACTIVE: 'boolean',
		WHENCREATED: 'date',
		WHENMODIFIED: 'datetime',
		NAME: 'string',
	} as const;

	it('converts listed fields', () => {
		expect(
			applyFieldTypes(
				{
					AMOUNT: '-12.50',
					ACTIVE: 'true',
					WHENCREATED: '01/31/2025',
					WHENMODIFIED: '01/31/2025 13:05:09',
					NAME: 'Example Customer',
				},
				types,
			),
		).toEqual({
			AMOUNT: -12.5,
			ACTIVE: true,
			WHENCREATED: '2025-01-31',
			WHENMODIFIED: '2025-01-31T13:05:09',
			NAME: 'Example Customer',
		});
	});

	it('converts false and keeps null', () => {
		expect(applyFieldTypes({ ACTIVE: 'false', AMOUNT: null }, types)).toEqual({
			ACTIVE: false,
			AMOUNT: null,
		});
	});

	it('never converts fields that are not listed', () => {
		const input = { ACCOUNTNO: '10.100', ZIP: '00123', AMOUNT: '5' };
		expect(applyFieldTypes(input, types)).toEqual({ ACCOUNTNO: '10.100', ZIP: '00123', AMOUNT: 5 });
	});

	it('keeps invalid values as strings', () => {
		expect(
			applyFieldTypes(
				{
					AMOUNT: '1,000.00',
					ACTIVE: 'T',
					WHENCREATED: '02/30/2025',
					WHENMODIFIED: '01/31/2025 25:00:00',
				},
				types,
			),
		).toEqual({
			AMOUNT: '1,000.00',
			ACTIVE: 'T',
			WHENCREATED: '02/30/2025',
			WHENMODIFIED: '01/31/2025 25:00:00',
		});
		expect(applyFieldTypes({ AMOUNT: '1e5', WHENCREATED: '2025-01-31' }, types)).toEqual({
			AMOUNT: '1e5',
			WHENCREATED: '2025-01-31',
		});
	});

	it('keeps numbers with more than 15 digits as strings', () => {
		expect(applyFieldTypes({ AMOUNT: '12345678901234567890' }, types)).toEqual({
			AMOUNT: '12345678901234567890',
		});
	});

	it('keeps numbers with a leading zero as strings', () => {
		for (const value of ['0042', '00', '-01', '007.5']) {
			expect(applyFieldTypes({ AMOUNT: value }, types)).toEqual({ AMOUNT: value });
		}
		expect(applyFieldTypes({ AMOUNT: '0' }, types)).toEqual({ AMOUNT: 0 });
		expect(applyFieldTypes({ AMOUNT: '0.25' }, types)).toEqual({ AMOUNT: 0.25 });
		expect(applyFieldTypes({ AMOUNT: '-0.5' }, types)).toEqual({ AMOUNT: -0.5 });
	});

	it('accepts a leap day', () => {
		expect(applyFieldTypes({ WHENCREATED: '02/29/2024' }, types)).toEqual({
			WHENCREATED: '2024-02-29',
		});
		expect(applyFieldTypes({ WHENCREATED: '02/29/2025' }, types)).toEqual({
			WHENCREATED: '02/29/2025',
		});
	});

	it('converts nested fields by dotted path and does not touch same names at the top level', () => {
		expect(
			applyFieldTypes(
				{ AMOUNT: '9', ENTRIES: [{ AMOUNT: '1.5' }, { AMOUNT: '2' }], BILLTO: { AMOUNT: '3' } },
				{ 'ENTRIES.AMOUNT': 'number' },
			),
		).toEqual({ AMOUNT: '9', ENTRIES: [{ AMOUNT: 1.5 }, { AMOUNT: 2 }], BILLTO: { AMOUNT: '3' } });
	});

	it('does not change the input', () => {
		const input = { AMOUNT: '5' };
		applyFieldTypes(input, types);
		expect(input).toEqual({ AMOUNT: '5' });
	});
});

describe('toIntacctDate', () => {
	it('converts a plain date', () => {
		expect(toIntacctDate('2025-01-31')).toBe('01/31/2025');
	});

	it('does not shift the day for ISO strings with a time zone', () => {
		expect(toIntacctDate('2025-01-31T23:30:00-08:00')).toBe('01/31/2025');
		expect(toIntacctDate('2025-02-01T00:30:00+10:00')).toBe('02/01/2025');
		expect(toIntacctDate('2025-01-31T23:59:59.999Z')).toBe('01/31/2025');
	});

	it('keeps a date that is already in Intacct format', () => {
		expect(toIntacctDate('01/31/2025')).toBe('01/31/2025');
	});

	it('throws on invalid dates', () => {
		expect(() => toIntacctDate('2025-13-01')).toThrow(XmlBuildError);
		expect(() => toIntacctDate('2025-02-30')).toThrow(XmlBuildError);
		expect(() => toIntacctDate('yesterday')).toThrow(XmlBuildError);
		expect(() => toIntacctDate('')).toThrow(XmlBuildError);
	});
});
