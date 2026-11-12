import type { IExecuteFunctions } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { clearDiscoveryCache } from '../../nodes/SageIntacct/discovery/xml';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import { resetStaleSessions } from '../../nodes/SageIntacct/transport/xml';
import { createExecuteContext, customerLookup, locator, response, result } from './xml-context';

beforeEach(() => {
	clearDiscoveryCache();
	resetStaleSessions();
});

const params = (extra: Record<string, unknown> = {}) => ({
	authentication: 'webServices',
	resource: 'query',
	operation: 'run',
	xmlObject: locator('CUSTOMER'),
	...extra,
});

const page = (fn: string, records: string, attributes: string) =>
	response(result(fn, 'f1', `<data listtype="CUSTOMER" ${attributes}>${records}</data>`));

const customer = (id: string) => `<CUSTOMER><CUSTOMERID>${id}</CUSTOMERID></CUSTOMER>`;

async function run(ctx: IExecuteFunctions) {
	const [output] = await new SageIntacct().execute.call(ctx);
	return output;
}

describe('Query: Run with the query function', () => {
	it('sends the filter tree as given with all fields from lookup', async () => {
		const filter = {
			and: [
				{ field: 'STATUS', op: 'equalto', value: 'active' },
				{ field: 'WHENMODIFIED', op: 'greaterthan', value: '01/01/2026' },
			],
		};
		const { ctx, bodies } = createExecuteContext(
			[
				params({
					queryFunction: 'query',
					queryFilter: JSON.stringify(filter),
					queryFields: '*',
					limit: 2,
					queryOptions: {
						docparid: '',
						showPrivate: true,
						sort: { rules: [{ field: 'CUSTOMERID', direction: 'ascending' }] },
					},
				}),
			],
			[
				customerLookup,
				page('query', customer('C-0001') + customer('C-0002'), 'count="2" numremaining="5"'),
			],
		);
		const output = await run(ctx);

		expect(output.map((item) => item.json)).toEqual([
			{ CUSTOMERID: 'C-0001' },
			{ CUSTOMERID: 'C-0002' },
		]);
		expect(bodies).toHaveLength(2);
		expect(bodies[1]).toContain('<select><field>RECORDNO</field><field>CUSTOMERID</field>');
		expect(bodies[1]).toContain(
			'<filter><and><equalto><field>STATUS</field><value>active</value></equalto><greaterthan><field>WHENMODIFIED</field><value>01/01/2026</value></greaterthan></and></filter>',
		);
		expect(bodies[1]).toContain(
			'<orderby><order><field>CUSTOMERID</field><ascending/></order></orderby>',
		);
		expect(bodies[1]).toContain('<options><showprivate>true</showprivate></options>');
		expect(bodies[1]).toContain('<pagesize>2</pagesize><offset>0</offset>');
	});

	it('uses the given fields without lookup and reads all pages', async () => {
		const { ctx, bodies } = createExecuteContext(
			[params({ queryFields: 'CUSTOMERID, NAME', returnAll: true, queryOptions: { pageSize: 1 } })],
			[
				page('query', customer('C-0001'), 'count="1" numremaining="1"'),
				page('query', customer('C-0002'), 'count="1" numremaining="0"'),
			],
		);
		expect(await run(ctx)).toHaveLength(2);
		expect(bodies[0]).toContain('<select><field>CUSTOMERID</field><field>NAME</field></select>');
		expect(bodies[0]).not.toContain('<filter>');
		expect(bodies[1]).toContain('<offset>1</offset>');
	});

	it('rejects a filter tree that is not valid', async () => {
		const { ctx, bodies } = createExecuteContext(
			[
				params({
					queryFields: 'CUSTOMERID',
					queryFilter: '{"field": "NAME", "op": "contains", "value": "x"}',
				}),
			],
			[],
			true,
		);
		expect((await run(ctx))[0].json.error).toMatch(/Unknown filter operator/);
		expect(bodies).toHaveLength(0);
	});
});

describe('Query: Run with readByQuery', () => {
	it('sends the query string and reads more pages', async () => {
		const { ctx, bodies } = createExecuteContext(
			[
				params({
					queryFunction: 'readByQuery',
					queryString: "NAME = 'Example\\'s Customer'",
					queryFields: 'CUSTOMERID',
					returnAll: true,
					queryOptions: { docparid: 'Sales Order', pageSize: 1 },
				}),
			],
			[
				page('readByQuery', customer('C-0001'), 'count="1" numremaining="1" resultId="R-1"'),
				page('readMore', customer('C-0002'), 'count="1" numremaining="0" resultId="R-1"'),
			],
		);
		const output = await run(ctx);

		expect(output.map((item) => item.json.CUSTOMERID)).toEqual(['C-0001', 'C-0002']);
		expect(bodies[0]).toContain(
			'<readByQuery><object>CUSTOMER</object><fields>CUSTOMERID</fields><query>NAME = &apos;Example\\&apos;s Customer&apos;</query><pagesize>1</pagesize><returnFormat>xml</returnFormat><docparid>Sales Order</docparid></readByQuery>',
		);
		expect(bodies[1]).toContain('<readMore><resultId>R-1</resultId></readMore>');
	});

	it('returns all fields with "*" and stops at the limit', async () => {
		const { ctx, bodies } = createExecuteContext(
			[params({ queryFunction: 'readByQuery', queryFields: '*', limit: 1 })],
			[page('readByQuery', customer('C-0001'), 'count="1" numremaining="3" resultId="R-1"')],
		);
		expect(await run(ctx)).toHaveLength(1);
		expect(bodies).toHaveLength(1);
		expect(bodies[0]).toContain('<fields>*</fields><query></query><pagesize>1</pagesize>');
	});
});
