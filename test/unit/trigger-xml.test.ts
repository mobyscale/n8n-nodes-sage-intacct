import type { IDataObject, IPollFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { clearDiscoveryCache } from '../../nodes/SageIntacct/discovery/xml';
import { resetStaleSessions } from '../../nodes/SageIntacct/transport/xml';
import { parseXmlFilterJson } from '../../nodes/SageIntacct/shared/xmlRead';
import { mergeXmlFilters } from '../../nodes/SageIntacctTrigger/xml';
import { createPollContext, outputJson, poll } from './trigger-context';
import { customerLookup, failure, locator, response, result } from './xml-context';

beforeEach(() => {
	clearDiscoveryCache();
	resetStaleSessions();
});

const params = (extra: IDataObject = {}): IDataObject => ({
	authentication: 'webServices',
	event: 'createdOrUpdated',
	xmlObject: locator('CUSTOMER'),
	options: {},
	...extra,
});

const state = (mark: string, seenKeys: string[], extra: IDataObject = {}): IDataObject => ({
	api: 'xml',
	object: 'CUSTOMER',
	event: 'createdOrUpdated',
	mark,
	seenKeys,
	...extra,
});

const customer = (recordNo: string, modified: string, extra = '') =>
	`<CUSTOMER><RECORDNO>${recordNo}</RECORDNO><CUSTOMERID>C-000${recordNo}</CUSTOMERID><WHENMODIFIED>${modified}</WHENMODIFIED>${extra}</CUSTOMER>`;

const page = (records: string[], numremaining = 0) =>
	response(
		result(
			'query',
			'q1',
			`<data listtype="CUSTOMER" count="${records.length}" numremaining="${numremaining}">${records.join('')}</data>`,
		),
	);

const bodyOf = (request: { body?: unknown }) => String(request.body);
const NOT_NULL_FILTER = '<filter><isnotnull><field>WHENMODIFIED</field></isnotnull></filter>';

describe('XML trigger: first poll', () => {
	it('stores the newest timestamp and all keys at it, and emits nothing', async () => {
		const { ctx, staticData, requests } = createPollContext(params(), [
			page([
				customer('12', '04/30/2026 10:00:05'),
				customer('11', '04/30/2026 10:00:05'),
				customer('10', '04/30/2026 09:00:00'),
			]),
		]);

		expect(await poll(ctx)).toBeNull();
		expect(staticData).toEqual(state('04/30/2026 10:00:05', ['12', '11']));
		expect(requests).toHaveLength(1);
		const body = bodyOf(requests[0]);
		expect(body).toContain('<select><field>RECORDNO</field><field>WHENMODIFIED</field></select>');
		expect(body).toContain(NOT_NULL_FILTER);
		expect(body).toContain(
			'<orderby><order><field>WHENMODIFIED</field><descending/></order><order><field>RECORDNO</field><descending/></order></orderby>',
		);
		expect(body).toContain('<pagesize>1000</pagesize><offset>0</offset>');
	});

	it('stores an empty mark when the object has no records', async () => {
		const { ctx, staticData } = createPollContext(params(), [page([])]);
		expect(await poll(ctx)).toBeNull();
		expect(staticData).toEqual(state('', []));
	});

	it('uses WHENCREATED for the Record Created event', async () => {
		const { ctx, staticData, requests } = createPollContext(params({ event: 'created' }), [
			page([
				'<CUSTOMER><RECORDNO>3</RECORDNO><WHENCREATED>01/02/2026 08:00:00</WHENCREATED></CUSTOMER>',
			]),
		]);
		await poll(ctx);
		expect(bodyOf(requests[0])).toContain('<field>WHENCREATED</field>');
		expect(staticData).toEqual({ ...state('01/02/2026 08:00:00', ['3']), event: 'created' });
	});

	it('keeps the document type in the object of the state and in the query', async () => {
		const { ctx, staticData, requests } = createPollContext(
			params({ xmlObject: locator('SODOCUMENT'), options: { docparid: 'Sales Invoice' } }),
			[page([])],
		);
		await poll(ctx);
		expect(staticData.object).toBe('SODOCUMENT|Sales Invoice');
		expect(bodyOf(requests[0])).toContain('<docparid>Sales Invoice</docparid>');
	});

	it('takes all records on the next poll after an empty mark', async () => {
		const { ctx, staticData, requests } = createPollContext(
			params({ options: { fields: 'CUSTOMERID', convertTypes: false } }),
			[page([customer('1', '04/30/2026 10:00:00'), customer('2', '04/30/2026 10:00:01')])],
			{ staticData: state('', []) },
		);
		const output = outputJson(await poll(ctx));
		expect(output?.map((record) => record.RECORDNO)).toEqual(['1', '2']);
		expect(bodyOf(requests[0])).toContain(NOT_NULL_FILTER);
		expect(staticData).toEqual(state('04/30/2026 10:00:01', ['2']));
	});
});

describe('XML trigger: later polls', () => {
	it('filters at or after the original mark text, skips seen keys and converts types', async () => {
		const { ctx, staticData, requests } = createPollContext(
			params(),
			[
				customerLookup,
				page([
					customer('11', '04/30/2026 10:00:05'),
					customer('13', '04/30/2026 10:00:05'),
					customer('7', '04/30/2026 10:02:00'),
				]),
			],
			{ staticData: state('04/30/2026 10:00:05', ['11']) },
		);
		const output = outputJson(await poll(ctx));

		expect(output).toEqual([
			{ RECORDNO: 13, CUSTOMERID: 'C-00013', WHENMODIFIED: '2026-04-30T10:00:05' },
			{ RECORDNO: 7, CUSTOMERID: 'C-0007', WHENMODIFIED: '2026-04-30T10:02:00' },
		]);
		expect(staticData).toEqual(state('04/30/2026 10:02:00', ['7']));
		expect(requests).toHaveLength(2);
		const body = bodyOf(requests[1]);
		expect(body).toContain(
			'<filter><greaterthanorequalto><field>WHENMODIFIED</field><value>04/30/2026 10:00:05</value></greaterthanorequalto></filter>',
		);
		expect(body).toContain(
			'<orderby><order><field>WHENMODIFIED</field><ascending/></order><order><field>RECORDNO</field><ascending/></order></orderby>',
		);
		expect(body).toContain('<select><field>RECORDNO</field><field>CUSTOMERID</field>');
		expect(body).toContain('<pagesize>1001</pagesize><offset>0</offset>');
	});

	it('uses the Fields option without lookup and adds the key and timestamp fields', async () => {
		const { ctx, requests } = createPollContext(
			params({ options: { fields: 'CUSTOMERID, NAME', convertTypes: false } }),
			[page([customer('2', '04/30/2026 10:01:00')])],
			{ staticData: state('04/30/2026 10:00:00', ['1']) },
		);
		const output = outputJson(await poll(ctx));
		expect(output).toEqual([
			{ RECORDNO: '2', CUSTOMERID: 'C-0002', WHENMODIFIED: '04/30/2026 10:01:00' },
		]);
		expect(requests).toHaveLength(1);
		expect(bodyOf(requests[0])).toContain(
			'<select><field>CUSTOMERID</field><field>NAME</field><field>RECORDNO</field><field>WHENMODIFIED</field></select>',
		);
	});

	it('compares timestamps across a year boundary', async () => {
		const { ctx, staticData } = createPollContext(
			params({ options: { fields: 'CUSTOMERID', convertTypes: false } }),
			[page([customer('5', '12/31/2025 23:59:59'), customer('6', '01/01/2026 00:00:00')])],
			{ staticData: state('12/31/2025 23:59:59', ['5']) },
		);
		const output = outputJson(await poll(ctx));
		expect(output?.map((record) => record.RECORDNO)).toEqual(['6']);
		expect(staticData).toEqual(state('01/01/2026 00:00:00', ['6']));
	});

	it('returns null and keeps the state when nothing is new', async () => {
		const before = state('04/30/2026 10:00:00', ['1']);
		const { ctx, staticData } = createPollContext(
			params({ options: { fields: 'CUSTOMERID' } }),
			[page([customer('1', '04/30/2026 10:00:00')])],
			{ staticData: { ...before } },
		);
		expect(await poll(ctx)).toBeNull();
		expect(staticData).toEqual(before);
	});

	it('pages with an offset until Max Records per Poll', async () => {
		const { ctx, staticData, requests } = createPollContext(
			params({ options: { fields: 'CUSTOMERID', convertTypes: false, maxRecords: 3 } }),
			[
				page([customer('1', '04/30/2026 10:00:00'), customer('2', '04/30/2026 10:01:00')], 5),
				page([customer('3', '04/30/2026 10:02:00'), customer('4', '04/30/2026 10:03:00')], 3),
			],
			{ staticData: state('04/30/2026 10:00:00', ['1']) },
		);
		const output = outputJson(await poll(ctx));
		expect(output?.map((record) => record.RECORDNO)).toEqual(['2', '3', '4']);
		expect(requests).toHaveLength(2);
		expect(bodyOf(requests[0])).toContain('<pagesize>4</pagesize><offset>0</offset>');
		expect(bodyOf(requests[1])).toContain('<pagesize>4</pagesize><offset>2</offset>');
		expect(staticData).toEqual(state('04/30/2026 10:03:00', ['4']));
	});

	it('uses greaterthan after the mark when the ties were more than the cap', async () => {
		const { ctx, requests } = createPollContext(
			params({ options: { fields: 'CUSTOMERID' } }),
			[page([])],
			{ staticData: state('04/30/2026 10:00:00', [], { afterMark: true }) },
		);
		await poll(ctx);
		expect(bodyOf(requests[0])).toContain(
			'<greaterthan><field>WHENMODIFIED</field><value>04/30/2026 10:00:00</value></greaterthan>',
		);
	});

	it('joins the Filter (JSON) tree with AND', async () => {
		const { ctx, requests } = createPollContext(
			params({
				options: {
					fields: 'CUSTOMERID',
					xmlFilter: '{ "field": "STATUS", "op": "equalto", "value": "active" }',
				},
			}),
			[page([])],
			{ staticData: state('04/30/2026 10:00:00', []) },
		);
		await poll(ctx);
		expect(bodyOf(requests[0])).toContain(
			'<filter><and><greaterthanorequalto><field>WHENMODIFIED</field><value>04/30/2026 10:00:00</value></greaterthanorequalto><equalto><field>STATUS</field><value>active</value></equalto></and></filter>',
		);
	});

	it('applies the Filter (JSON) tree to the first poll too', async () => {
		const { ctx, requests } = createPollContext(
			params({ options: { xmlFilter: { field: 'STATUS', op: 'equalto', value: 'active' } } }),
			[page([])],
		);
		await poll(ctx);
		expect(bodyOf(requests[0])).toContain(
			'<filter><and><isnotnull><field>WHENMODIFIED</field></isnotnull><equalto><field>STATUS</field><value>active</value></equalto></and></filter>',
		);
	});

	it('returns a NodeApiError when the query fails and keeps the state', async () => {
		const before = state('04/30/2026 10:00:00', ['1']);
		const { ctx, staticData } = createPollContext(
			params({ options: { fields: 'CUSTOMERID' } }),
			[response(failure('query', 'q1', 'BL01001973', 'Invalid field'))],
			{ staticData: { ...before } },
		);
		await expect(poll(ctx)).rejects.toThrow('The Sage Intacct function "query" failed');
		expect(staticData).toEqual(before);
	});

	it('rejects an object name that is not valid', async () => {
		const { ctx } = createPollContext(params({ xmlObject: locator('CUSTOMER LIST') }), []);
		await expect(poll(ctx)).rejects.toThrow(NodeOperationError);
	});

	it('rejects a filter tree that is not valid before it sends a request', async () => {
		const { ctx, requests } = createPollContext(
			params({ options: { fields: 'CUSTOMERID', xmlFilter: { and: [] } } }),
			[],
			{ staticData: state('04/30/2026 10:00:00', []) },
		);
		await expect(poll(ctx)).rejects.toThrow(NodeOperationError);
		expect(requests).toHaveLength(0);
	});
});

describe('XML trigger: manual mode', () => {
	it('returns the newest record and does not change the state', async () => {
		const before = state('04/30/2026 10:00:00', ['1']);
		const { ctx, staticData, requests } = createPollContext(
			params({ options: { convertTypes: false, fields: 'CUSTOMERID' } }),
			[page([customer('9', '04/30/2026 12:00:00')])],
			{ staticData: { ...before }, mode: 'manual' },
		);
		const output = outputJson(await poll(ctx));
		expect(output?.map((record) => record.RECORDNO)).toEqual(['9']);
		expect(staticData).toEqual(before);
		expect(bodyOf(requests[0])).toContain('<pagesize>1</pagesize><offset>0</offset>');
		expect(bodyOf(requests[0])).toContain('<descending/>');
	});

	it('returns null when the object has no records', async () => {
		const { ctx, staticData } = createPollContext(
			params({ options: { fields: 'CUSTOMERID' } }),
			[page([])],
			{ mode: 'manual' },
		);
		expect(await poll(ctx)).toBeNull();
		expect(staticData).toEqual({});
	});
});

describe('XML filter helpers', () => {
	const ctx = { getNode: () => ({ name: 'Sage Intacct Trigger' }) } as unknown as IPollFunctions;

	it('parses a filter tree', () => {
		expect(parseXmlFilterJson(ctx, '')).toBeUndefined();
		expect(parseXmlFilterJson(ctx, '{}')).toBeUndefined();
		expect(parseXmlFilterJson(ctx, '{ "field": "STATUS", "op": "isnull" }')).toEqual({
			field: 'STATUS',
			op: 'isnull',
		});
		expect(() => parseXmlFilterJson(ctx, '{')).toThrow(NodeOperationError);
		expect(() => parseXmlFilterJson(ctx, '[]')).toThrow(NodeOperationError);
	});

	it('joins the timestamp filter and the user filter', () => {
		const mark = { field: 'WHENMODIFIED', op: 'greaterthanorequalto' as const, value: 'm' };
		const user = { field: 'STATUS', op: 'equalto' as const, value: 'active' };
		expect(mergeXmlFilters(mark, user)).toEqual({ and: [mark, user] });
		expect(mergeXmlFilters(mark, undefined)).toEqual(mark);
		expect(mergeXmlFilters(undefined, user)).toEqual(user);
		expect(mergeXmlFilters(undefined, undefined)).toBeUndefined();
	});
});
