import type { IExecuteFunctions } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { clearDiscoveryCache } from '../../nodes/SageIntacct/discovery/xml';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import { resetStaleSessions } from '../../nodes/SageIntacct/transport/xml';
import {
	createExecuteContext,
	customerLookup,
	failure,
	inspectAll,
	locator,
	response,
	result,
} from './xml-context';

beforeEach(() => {
	clearDiscoveryCache();
	resetStaleSessions();
});

const params = (operation: string, extra: Record<string, unknown> = {}) => ({
	authentication: 'webServices',
	resource: 'record',
	operation,
	xmlObject: locator('CUSTOMER'),
	...extra,
});

const customer = (recordNo: number, extra = '') =>
	`<CUSTOMER><RECORDNO>${recordNo}</RECORDNO><CUSTOMERID>C-000${recordNo}</CUSTOMERID>${extra}</CUSTOMER>`;

const page = (fn: string, records: string, attributes: string) =>
	response(result(fn, 'f1', `<data listtype="CUSTOMER" ${attributes}>${records}</data>`));

async function run(ctx: IExecuteFunctions) {
	const [output] = await new SageIntacct().execute.call(ctx);
	return output;
}

describe('Record: Get', () => {
	it('reads by record number and converts types', async () => {
		const { ctx, bodies } = createExecuteContext(
			[params('get', { record: { __rl: true, mode: 'list', value: '1' } })],
			[
				page(
					'read',
					customer(1, '<ONHOLD>false</ONHOLD><WHENMODIFIED>04/30/2026 10:00:00</WHENMODIFIED>'),
					'count="1"',
				),
				customerLookup,
			],
		);
		const output = await run(ctx);

		expect(bodies[0]).toContain(
			'<read><object>CUSTOMER</object><keys>1</keys><fields>*</fields><returnFormat>xml</returnFormat></read>',
		);
		expect(output).toEqual([
			{
				json: {
					RECORDNO: 1,
					CUSTOMERID: 'C-0001',
					ONHOLD: false,
					WHENMODIFIED: '2026-04-30T10:00:00',
				},
				pairedItem: { item: 0 },
			},
		]);
	});

	it('reads by name with chosen fields and without type conversion', async () => {
		const { ctx, bodies } = createExecuteContext(
			[
				params('get', {
					record: { __rl: true, mode: 'name', value: 'C-0001' },
					recordOptions: { convertTypes: false, selectFields: ['CUSTOMERID', 'NAME'] },
				}),
			],
			[page('readByName', customer(1), 'count="1"')],
		);
		const output = await run(ctx);

		expect(bodies).toHaveLength(1);
		expect(bodies[0]).toContain(
			'<readByName><object>CUSTOMER</object><keys>C-0001</keys><fields>CUSTOMERID,NAME</fields>',
		);
		expect(output[0].json).toEqual({ RECORDNO: '1', CUSTOMERID: 'C-0001' });
	});

	it('fails when no record is found', async () => {
		const { ctx } = createExecuteContext(
			[params('get', { record: '99', recordOptions: { convertTypes: false } })],
			[page('read', '', 'count="0"')],
			true,
		);
		const output = await run(ctx);
		expect(output[0].json.error).toMatch(/No CUSTOMER record was found for "99"/);
	});

	it('rejects an object name that is not valid', async () => {
		const { ctx } = createExecuteContext(
			[params('get', { record: '1', xmlObject: { mode: 'name', value: 'CUSTOMER<' } })],
			[],
			true,
		);
		expect((await run(ctx))[0].json.error).toMatch(/Not a valid object name/);
	});
});

describe('Record: Get Many with query', () => {
	it.each([0, 1.5])('rejects the Limit %j without a request', async (limit) => {
		const { ctx, bodies } = createExecuteContext([params('getAll', { limit })], []);
		await expect(run(ctx)).rejects.toThrow('The Limit must be a whole number of 1 or more');
		expect(bodies).toHaveLength(0);
	});

	it('reads pages with an offset up to the limit', async () => {
		const { ctx, bodies } = createExecuteContext(
			[
				params('getAll', {
					limit: 3,
					recordOptions: { convertTypes: false, selectFields: ['CUSTOMERID'], pageSize: 2 },
				}),
			],
			[
				page('query', customer(1) + customer(2), 'count="2" totalcount="5" numremaining="3"'),
				page('query', customer(3), 'count="1" totalcount="5" numremaining="2"'),
			],
		);
		const output = await run(ctx);

		expect(output.map((item) => item.json.CUSTOMERID)).toEqual(['C-0001', 'C-0002', 'C-0003']);
		expect(bodies[0]).toContain('<pagesize>2</pagesize><offset>0</offset>');
		expect(bodies[1]).toContain('<pagesize>1</pagesize><offset>2</offset>');
		expect(
			output.every((item) => item.pairedItem && (item.pairedItem as { item: number }).item === 0),
		).toBe(true);
	});

	it('selects all fields from lookup, sends filters and sort, and reads all pages', async () => {
		const { ctx, bodies } = createExecuteContext(
			[
				params('getAll', {
					returnAll: true,
					filters: {
						conditions: [
							{ field: 'STATUS', operator: 'equalto', value: 'active' },
							{ field: 'WHENMODIFIED', operator: 'greaterthan', value: '2026-01-02' },
							{ field: 'CUSTOMERID', operator: 'in', value: 'C-0001, C-0002' },
							{ field: 'NAME', operator: 'isnotnull' },
						],
					},
					recordOptions: {
						caseInsensitive: true,
						filterMatch: 'and',
						sort: {
							rules: [
								{ field: { __rl: true, mode: 'list', value: 'NAME' }, direction: 'descending' },
							],
						},
					},
				}),
			],
			[
				customerLookup,
				page('query', customer(1), 'count="1" totalcount="2" numremaining="1"'),
				page('query', customer(2), 'count="1" totalcount="2" numremaining="0"'),
			],
		);
		const output = await run(ctx);

		expect(output.map((item) => item.json.RECORDNO)).toEqual([1, 2]);
		expect(bodies).toHaveLength(3);
		const query = bodies[1];
		expect(query).toContain(
			'<select><field>RECORDNO</field><field>CUSTOMERID</field><field>NAME</field><field>STATUS</field><field>CREDITLIMIT</field><field>ONHOLD</field><field>DISPLAYCONTACT.EMAIL1</field><field>WHENMODIFIED</field></select>',
		);
		expect(query).toContain(
			'<filter><and><equalto><field>STATUS</field><value>active</value></equalto><greaterthan><field>WHENMODIFIED</field><value>01/02/2026</value></greaterthan><in><field>CUSTOMERID</field><value>C-0001</value><value>C-0002</value></in><isnotnull><field>NAME</field></isnotnull></and></filter>',
		);
		expect(query).toContain('<orderby><order><field>NAME</field><descending/></order></orderby>');
		expect(query).toContain('<options><caseinsensitive>true</caseinsensitive></options>');
		expect(query).toContain('<pagesize>1000</pagesize><offset>0</offset>');
		expect(bodies[2]).toContain('<offset>1</offset>');
	});

	it('combines Any conditions with the Filter (JSON) option', async () => {
		const { ctx, bodies } = createExecuteContext(
			[
				params('getAll', {
					limit: 5,
					filters: {
						conditions: [
							{
								field: { __rl: true, mode: 'list', value: 'NAME' },
								operator: 'like',
								value: { __rl: true, mode: 'value', value: 'A%' },
							},
							{
								field: { __rl: true, mode: 'name', value: 'NAME' },
								operator: 'between',
								value: 'B',
								valueTo: 'C',
							},
						],
					},
					recordOptions: {
						filterMatch: 'or',
						convertTypes: false,
						selectFields: 'CUSTOMERID',
						selectFieldNames: 'NAME, CUSTOMERID',
						filterJson: '{"field": "STATUS", "op": "notequalto", "value": "inactive"}',
					},
				}),
			],
			[page('query', '', 'count="0" numremaining="0"')],
		);
		expect(await run(ctx)).toEqual([]);
		expect(bodies[0]).toContain(
			'<filter><and><or><like><field>NAME</field><value>A%</value></like><between><field>NAME</field><value>B</value><value>C</value></between></or><notequalto><field>STATUS</field><value>inactive</value></notequalto></and></filter>',
		);
		expect(bodies[0]).toContain('<select><field>CUSTOMERID</field><field>NAME</field></select>');
	});

	it('rejects Filter (JSON) that is not valid', async () => {
		const { ctx } = createExecuteContext(
			[
				params('getAll', {
					recordOptions: {
						convertTypes: false,
						selectFields: ['NAME'],
						filterJson: '{"field": "NAME"',
					},
				}),
			],
			[],
			true,
		);
		expect((await run(ctx))[0].json.error).toMatch(/not valid JSON/);
	});
});

describe('Record: Get Many with readByQuery', () => {
	it('converts the filter to a query string and reads more pages', async () => {
		const { ctx, bodies } = createExecuteContext(
			[
				params('getAll', {
					returnAll: true,
					filters: {
						conditions: [
							{ field: 'NAME', operator: 'equalto', value: "Example's \\ Customer" },
							{ field: 'CUSTOMERID', operator: 'notin', value: 'C-0001,C-0002' },
						],
					},
					recordOptions: { apiFunction: 'readByQuery', convertTypes: false, pageSize: 1 },
				}),
			],
			[
				page(
					'readByQuery',
					customer(1),
					'count="1" totalcount="2" numremaining="1" resultId="R-1"',
				),
				page('readMore', customer(2), 'count="1" totalcount="2" numremaining="0" resultId="R-1"'),
			],
		);
		const output = await run(ctx);

		expect(output.map((item) => item.json.RECORDNO)).toEqual(['1', '2']);
		expect(bodies[0]).toContain(
			'<readByQuery><object>CUSTOMER</object><fields>*</fields><query>(NAME = &apos;Example\\&apos;s \\\\ Customer&apos; AND CUSTOMERID NOT IN (&apos;C-0001&apos;,&apos;C-0002&apos;))</query><pagesize>1</pagesize>',
		);
		expect(bodies[1]).toContain('<readMore><resultId>R-1</resultId></readMore>');
	});

	it('stops at the limit without readMore', async () => {
		const { ctx, bodies } = createExecuteContext(
			[params('getAll', { limit: 1, recordOptions: { apiFunction: 'readByQuery' } })],
			[
				customerLookup,
				page(
					'readByQuery',
					customer(1),
					'count="1" totalcount="9" numremaining="8" resultId="R-1"',
				),
			],
		);
		const output = await run(ctx);
		expect(output).toHaveLength(1);
		expect(output[0].json.RECORDNO).toBe(1);
		expect(bodies).toHaveLength(2);
		expect(bodies[1]).toContain('<query></query><pagesize>1</pagesize>');
	});

	it('rejects a sort', async () => {
		const { ctx } = createExecuteContext(
			[
				params('getAll', {
					recordOptions: {
						apiFunction: 'readByQuery',
						convertTypes: false,
						sort: { rules: [{ field: 'NAME', direction: 'ascending' }] },
					},
				}),
			],
			[],
			true,
		);
		expect((await run(ctx))[0].json.error).toMatch(/Only the Query function supports a sort/);
	});
});

const mapper = (value: Record<string, unknown>, dateFields: string[] = []) => ({
	mappingMode: 'defineBelow',
	value,
	schema: Object.keys(value).map((id) => ({
		id,
		displayName: id,
		required: false,
		defaultMatch: false,
		display: true,
		type: dateFields.includes(id) ? 'dateTime' : 'string',
	})),
});

describe('Record: Create and Update in batches', () => {
	it('sends batches, maps results by control ID and continues on fail', async () => {
		const items = [
			params('create', {
				recordFields: mapper({
					CUSTOMERID: 'C-0001',
					NAME: 'Example Customer',
					'DISPLAYCONTACT.EMAIL1': 'user@example.com',
					STATUS: '',
				}),
				recordOptions: {
					additionalFieldsJson: '{"DISPLAYCONTACT": {"PRINTAS": "Example Customer"}}',
					batchSize: 2,
				},
			}),
			params('create', {
				recordFields: mapper({ CUSTOMERID: 'C-0002', NAME: 'Example Customer' }),
			}),
			params('create', {
				xmlObject: locator('GLBATCH'),
				recordFields: mapper({ JOURNAL: 'GJ', BATCH_DATE: '2026-04-30T00:00:00.000+02:00' }, [
					'BATCH_DATE',
				]),
			}),
		];
		const { ctx, bodies } = createExecuteContext(
			items,
			[
				response(
					failure(
						'create',
						'item-1',
						'BL34000061',
						'Another record with the value C-0002 already exists',
					) +
						result(
							'create',
							'item-0',
							'<data listtype="objects" count="1"><customer><RECORDNO>10</RECORDNO></customer></data>',
						),
				),
				response(
					result(
						'create',
						'item-2',
						'<data listtype="objects" count="1"><glbatch><RECORDNO>20</RECORDNO></glbatch></data>',
					),
				),
			],
			true,
		);
		const output = await run(ctx);

		expect(bodies).toHaveLength(2);
		expect(bodies[0]).toContain('<uniqueid>true</uniqueid>');
		expect(bodies[0]).toContain('<operation transaction="false">');
		expect(bodies[0]).toContain(
			'<function controlid="item-0"><create><CUSTOMER><CUSTOMERID>C-0001</CUSTOMERID><NAME>Example Customer</NAME><DISPLAYCONTACT><EMAIL1>user@example.com</EMAIL1><PRINTAS>Example Customer</PRINTAS></DISPLAYCONTACT></CUSTOMER></create></function>',
		);
		expect(bodies[0]).toContain('<function controlid="item-1">');
		expect(bodies[0]).not.toContain('<STATUS>');
		expect(bodies[1]).toContain(
			'<function controlid="item-2"><create><GLBATCH><JOURNAL>GJ</JOURNAL><BATCH_DATE>04/30/2026</BATCH_DATE></GLBATCH></create></function>',
		);
		expect(output).toEqual([
			{ json: { RECORDNO: '10' }, pairedItem: { item: 0 } },
			{
				json: {
					error: 'The Sage Intacct function "create" failed',
					description: '[BL34000061] Another record with the value C-0002 already exists',
				},
				pairedItem: { item: 1 },
			},
			{ json: { RECORDNO: '20' }, pairedItem: { item: 2 } },
		]);
	});

	it('writes the local date of a JS Date value', async () => {
		const items = [
			params('create', {
				xmlObject: locator('GLBATCH'),
				recordFields: mapper({ JOURNAL: 'GJ', BATCH_DATE: new Date(2026, 3, 30, 23, 30) }, [
					'BATCH_DATE',
				]),
			}),
		];
		const { ctx, bodies } = createExecuteContext(items, [
			response(result('create', 'item-0', '<data listtype="objects" count="0"></data>')),
		]);
		await run(ctx);
		expect(bodies[0]).toContain('<BATCH_DATE>04/30/2026</BATCH_DATE>');
	});

	it('throws the item error without Continue On Fail', async () => {
		const { ctx } = createExecuteContext(
			[params('create', { recordFields: mapper({ CUSTOMERID: 'C-0001' }) })],
			[response(failure('create', 'item-0', 'BL01001973', 'Example failure'))],
		);
		await expect(new SageIntacct().execute.call(ctx)).rejects.toThrow(/"create" failed/);
	});

	it('fails all items of a batch when the request fails', async () => {
		const rejected =
			'<response><control><status>failure</status></control><errormessage><error><errorno>XL03000006</errorno><description>Sender rejected</description></error></errormessage></response>';
		const { ctx } = createExecuteContext(
			[
				params('create', { recordFields: mapper({ CUSTOMERID: 'C-0001' }) }),
				params('create', { recordFields: mapper({ CUSTOMERID: 'C-0002' }) }),
			],
			[rejected],
			true,
		);
		const output = await run(ctx);
		expect(output).toHaveLength(2);
		expect(output.map((item) => item.json.description)).toEqual([
			'[XL03000006] Sender rejected',
			'[XL03000006] Sender rejected',
		]);
	});

	it('requires RECORDNO for Update and sends the other items', async () => {
		const { ctx, bodies } = createExecuteContext(
			[
				params('update', { recordFields: mapper({ NAME: 'Example Customer' }) }),
				params('update', {
					recordFields: mapper({ RECORDNO: '10', NAME: 'Example Customer' }),
					recordOptions: { additionalFieldsJson: { CREDITLIMIT: 100 } },
				}),
			],
			[
				response(
					result(
						'update',
						'item-1',
						'<data listtype="objects" count="1"><customer><RECORDNO>10</RECORDNO></customer></data>',
					),
				),
			],
			true,
		);
		const output = await run(ctx);

		expect(output[0].json.error).toMatch(/RECORDNO/);
		expect(output[1].json).toEqual({ RECORDNO: '10' });
		expect(bodies).toHaveLength(1);
		expect(bodies[0]).toContain(
			'<function controlid="item-1"><update><CUSTOMER><RECORDNO>10</RECORDNO><NAME>Example Customer</NAME><CREDITLIMIT>100</CREDITLIMIT></CUSTOMER></update></function>',
		);
		expect(bodies[0]).not.toContain('item-0');
	});

	it('rejects a create without fields', async () => {
		const { ctx, bodies } = createExecuteContext(
			[params('create', { recordFields: mapper({}) })],
			[],
			true,
		);
		expect((await run(ctx))[0].json.error).toMatch(/at least one field/);
		expect(bodies).toHaveLength(0);
	});
});

describe('Record: Delete', () => {
	it('deletes the record numbers of each item', async () => {
		const { ctx, bodies } = createExecuteContext(
			[
				params('delete', { recordNumbers: { __rl: true, mode: 'recordNo', value: '10, 11' } }),
				params('delete', { recordNumbers: '' }),
			],
			[response(result('delete', 'item-0'))],
			true,
		);
		const output = await run(ctx);

		expect(bodies[0]).toContain(
			'<function controlid="item-0"><delete><object>CUSTOMER</object><keys>10,11</keys></delete></function>',
		);
		expect(output[0].json).toEqual({
			success: true,
			object: 'CUSTOMER',
			recordNumbers: ['10', '11'],
		});
		expect(output[1].json.error).toMatch(/record numbers/);
	});
});

describe('Record: Get Fields and List Objects', () => {
	it('returns one item for each field and the relationships', async () => {
		const { ctx } = createExecuteContext(
			[params('getFields', { recordOptions: { includeRelationships: true } })],
			[customerLookup],
		);
		const output = await run(ctx);
		expect(output).toHaveLength(9);
		expect(output[1].json).toMatchObject({ id: 'CUSTOMERID', required: true });
		expect(output[8].json).toMatchObject({ kind: 'relationship', objectName: 'CONTACT' });
	});

	it('returns one item for each object', async () => {
		const { ctx } = createExecuteContext(
			[params('listObjects')],
			[
				inspectAll([
					['VENDOR', 'Vendor'],
					['CUSTOMER', 'Customer'],
				]),
			],
		);
		expect((await run(ctx)).map((item) => item.json)).toEqual([
			{ name: 'CUSTOMER', label: 'Customer' },
			{ name: 'VENDOR', label: 'Vendor' },
		]);
	});
});
