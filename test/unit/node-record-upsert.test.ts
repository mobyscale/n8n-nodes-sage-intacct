import type { IExecuteFunctions } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { clearDiscoveryCache } from '../../nodes/SageIntacct/discovery/xml';
import { buildXmlMatchFilter } from '../../nodes/SageIntacct/resources/record/upsert';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import { resetStaleSessions } from '../../nodes/SageIntacct/transport/xml';
import { createExecuteContext, failure, locator, response, result } from './xml-context';

beforeEach(() => {
	clearDiscoveryCache();
	resetStaleSessions();
});

const upsertItem = (
	value: Record<string, unknown>,
	options: Record<string, unknown> = {},
	matchingColumns: string[] = ['CUSTOMERID'],
) => ({
	authentication: 'webServices',
	resource: 'record',
	operation: 'upsert',
	xmlObject: locator('CUSTOMER'),
	recordFields: { mappingMode: 'defineBelow', value, matchingColumns, schema: [] },
	recordOptions: options,
});

const customer = (recordNo: number, id: string, extra = '') =>
	`<CUSTOMER><RECORDNO>${recordNo}</RECORDNO><CUSTOMERID>${id}</CUSTOMERID>${extra}</CUSTOMER>`;

const found = (...records: string[]) =>
	response(
		result(
			'query',
			'q1',
			`<data listtype="CUSTOMER" count="${records.length}" totalcount="${records.length}" numremaining="0">${records.join('')}</data>`,
		),
	);

const written = (fn: string, controlId: string, recordNo: number) =>
	result(
		fn,
		controlId,
		`<data listtype="objects" count="1"><customer><RECORDNO>${recordNo}</RECORDNO></customer></data>`,
	);

async function run(ctx: IExecuteFunctions) {
	const [output] = await new SageIntacct().execute.call(ctx);
	return output;
}

describe('Record: Create or Update', () => {
	it('creates a record when no record matches', async () => {
		const { ctx, bodies } = createExecuteContext(
			[upsertItem({ CUSTOMERID: 'C-0001', NAME: 'Example Customer' })],
			[found(), response(written('create', 'item-0', 10))],
		);
		const output = await run(ctx);

		expect(bodies).toHaveLength(2);
		expect(bodies[0]).toContain('<uniqueid>false</uniqueid>');
		expect(bodies[0]).toContain(
			'<query><object>CUSTOMER</object><select><field>RECORDNO</field><field>CUSTOMERID</field></select><filter><in><field>CUSTOMERID</field><value>C-0001</value></in></filter><pagesize>2000</pagesize><offset>0</offset></query>',
		);
		expect(bodies[1]).toContain('<uniqueid>true</uniqueid>');
		expect(bodies[1]).toContain('<operation transaction="false">');
		expect(bodies[1]).toContain(
			'<function controlid="item-0"><create><CUSTOMER><CUSTOMERID>C-0001</CUSTOMERID><NAME>Example Customer</NAME></CUSTOMER></create></function>',
		);
		expect(output).toEqual([
			{ json: { RECORDNO: '10', operation: 'created' }, pairedItem: { item: 0 } },
		]);
	});

	it('updates the record that matches by RECORDNO without the match field', async () => {
		const { ctx, bodies } = createExecuteContext(
			[upsertItem({ CUSTOMERID: 'C-0001', NAME: 'Example Customer' })],
			[found(customer(10, 'C-0001')), response(written('update', 'item-0', 10))],
		);
		const output = await run(ctx);

		expect(bodies[1]).toContain(
			'<function controlid="item-0"><update><CUSTOMER><RECORDNO>10</RECORDNO><NAME>Example Customer</NAME></CUSTOMER></update></function>',
		);
		expect(output[0].json).toEqual({ RECORDNO: '10', operation: 'updated' });
	});

	it('does not write when only the match fields are set', async () => {
		const { ctx, bodies } = createExecuteContext(
			[upsertItem({ CUSTOMERID: 'C-0001' })],
			[found(customer(10, 'C-0001'))],
		);
		const output = await run(ctx);
		expect(bodies).toHaveLength(1);
		expect(output[0].json).toEqual({
			RECORDNO: '10',
			CUSTOMERID: 'C-0001',
			operation: 'unchanged',
		});
	});

	it('fails the item when several records match', async () => {
		const { ctx, bodies } = createExecuteContext(
			[upsertItem({ CUSTOMERID: 'C-0001', NAME: 'Example Customer' })],
			[found(customer(10, 'C-0001'), customer(11, 'C-0001'))],
			true,
		);
		const output = await run(ctx);
		expect(bodies).toHaveLength(1);
		expect(output).toEqual([
			{
				json: expect.objectContaining({ error: '2 records match CUSTOMERID "C-0001"' }),
				pairedItem: { item: 0 },
			},
		]);
	});

	it('updates all records that match with Update All', async () => {
		const { ctx, bodies } = createExecuteContext(
			[
				upsertItem(
					{ CUSTOMERID: 'C-0001', NAME: 'Example Customer' },
					{ severalMatches: 'updateAll' },
				),
			],
			[
				found(customer(10, 'C-0001'), customer(11, 'C-0001')),
				response(written('update', 'item-0-2', 11) + written('update', 'item-0-1', 10)),
			],
		);
		const output = await run(ctx);

		expect(bodies[1]).toContain(
			'<function controlid="item-0-1"><update><CUSTOMER><RECORDNO>10</RECORDNO>',
		);
		expect(bodies[1]).toContain(
			'<function controlid="item-0-2"><update><CUSTOMER><RECORDNO>11</RECORDNO>',
		);
		expect(output).toEqual([
			{ json: { RECORDNO: '10', operation: 'updated' }, pairedItem: { item: 0 } },
			{ json: { RECORDNO: '11', operation: 'updated' }, pairedItem: { item: 0 } },
		]);
	});

	it('sends one query and one write request for a mixed batch and continues on fail', async () => {
		const items = ['C-0001', 'C-0002', 'C-0003'].map((id) =>
			upsertItem({ CUSTOMERID: id, NAME: 'Example Customer' }),
		);
		const { ctx, bodies } = createExecuteContext(
			items,
			[
				found(customer(30, 'C-0003'), customer(10, 'C-0001')),
				response(
					written('update', 'item-2', 30) +
						failure('create', 'item-1', 'BL34000061', 'Another record already exists') +
						written('update', 'item-0', 10),
				),
			],
			true,
		);
		const output = await run(ctx);

		expect(bodies).toHaveLength(2);
		expect(bodies[0]).toContain(
			'<in><field>CUSTOMERID</field><value>C-0001</value><value>C-0002</value><value>C-0003</value></in>',
		);
		expect(bodies[1]).toContain('<function controlid="item-0"><update>');
		expect(bodies[1]).toContain('<function controlid="item-1"><create>');
		expect(bodies[1]).toContain('<function controlid="item-2"><update>');
		expect(output).toEqual([
			{ json: { RECORDNO: '10', operation: 'updated' }, pairedItem: { item: 0 } },
			{
				json: {
					error: 'The Sage Intacct function "create" failed',
					description: '[BL34000061] Another record already exists',
				},
				pairedItem: { item: 1 },
			},
			{ json: { RECORDNO: '30', operation: 'updated' }, pairedItem: { item: 2 } },
		]);
	});

	it('matches on several fields with one and group for each item', async () => {
		const columns = ['NAME', 'STATUS'];
		const items = [
			upsertItem({ NAME: 'Example Customer', STATUS: 'active', CREDITLIMIT: 100 }, {}, columns),
			upsertItem({ NAME: 'Example Customer', STATUS: 'inactive', CREDITLIMIT: 200 }, {}, columns),
		];
		const { ctx, bodies } = createExecuteContext(items, [
			found(
				'<CUSTOMER><RECORDNO>10</RECORDNO><NAME>Example Customer</NAME><STATUS>active</STATUS></CUSTOMER>',
			),
			response(written('update', 'item-0', 10) + written('create', 'item-1', 20)),
		]);
		const output = await run(ctx);

		expect(bodies[0]).toContain(
			'<select><field>RECORDNO</field><field>NAME</field><field>STATUS</field></select><filter><or><and><equalto><field>NAME</field><value>Example Customer</value></equalto><equalto><field>STATUS</field><value>active</value></equalto></and><and><equalto><field>NAME</field><value>Example Customer</value></equalto><equalto><field>STATUS</field><value>inactive</value></equalto></and></or></filter>',
		);
		expect(bodies[1]).toContain(
			'<update><CUSTOMER><RECORDNO>10</RECORDNO><CREDITLIMIT>100</CREDITLIMIT></CUSTOMER></update>',
		);
		expect(bodies[1]).toContain(
			'<create><CUSTOMER><NAME>Example Customer</NAME><STATUS>inactive</STATUS><CREDITLIMIT>200</CREDITLIMIT></CUSTOMER></create>',
		);
		expect(output.map((item) => item.json.operation)).toEqual(['updated', 'created']);
	});

	it('sends one query for the window and one write request for each batch', async () => {
		const ids = ['C-0001', 'C-0002', 'C-0003', 'C-0004', 'C-0005'];
		const items = ids.map((id) =>
			upsertItem({ CUSTOMERID: id, NAME: 'Example Customer' }, { batchSize: 2 }),
		);
		const query = () => found();
		const write = (body: string) => {
			const controlIds = [...body.matchAll(/controlid="(item-\d+)"/g)].map((match) => match[1]);
			return response(controlIds.map((id, index) => written('create', id, index + 1)).join(''));
		};
		const { ctx, bodies } = createExecuteContext(items, [query, write, write, write]);
		const output = await run(ctx);

		expect(bodies.map((body) => (body.includes('<query>') ? 'query' : 'write'))).toEqual([
			'query',
			'write',
			'write',
			'write',
		]);
		expect(bodies[0]).toContain('C-0005');
		expect(output.map((item) => [item.json.operation, item.pairedItem])).toEqual(
			ids.map((_, item) => ['created', { item }]),
		);
	});

	it('sends an item with the same match value in the next batch', async () => {
		const items = [
			upsertItem({ CUSTOMERID: 'C-0001', NAME: 'Example Customer A' }),
			upsertItem({ CUSTOMERID: 'C-0001', NAME: 'Example Customer B' }),
		];
		const { ctx, bodies } = createExecuteContext(items, [
			found(),
			response(written('create', 'item-0', 10)),
			found(customer(10, 'C-0001')),
			response(written('update', 'item-1', 10)),
		]);
		const output = await run(ctx);
		expect(bodies).toHaveLength(4);
		expect(bodies[3]).toContain('<RECORDNO>10</RECORDNO><NAME>Example Customer B</NAME>');
		expect(output.map((item) => item.json.operation)).toEqual(['created', 'updated']);
	});

	it('fails an item without a match value before any request', async () => {
		const { ctx, bodies } = createExecuteContext(
			[upsertItem({ NAME: 'Example Customer' })],
			[],
			true,
		);
		const output = await run(ctx);
		expect(bodies).toHaveLength(0);
		expect(output[0].json.error).toBe('Set a value for the match field "CUSTOMERID"');
	});
});

describe('buildXmlMatchFilter', () => {
	it('uses one in condition for one field and text for booleans', () => {
		expect(buildXmlMatchFilter(['ONHOLD'], [[true], [false], [true]])).toEqual({
			field: 'ONHOLD',
			op: 'in',
			values: ['true', 'false'],
		});
	});

	it('uses one and group for one item with several fields', () => {
		expect(buildXmlMatchFilter(['NAME', 'STATUS'], [['Example Customer', 'active']])).toEqual({
			and: [
				{ field: 'NAME', op: 'equalto', value: 'Example Customer' },
				{ field: 'STATUS', op: 'equalto', value: 'active' },
			],
		});
	});
});
