import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import type { IDataObject } from 'n8n-workflow';

import { getObject, getObjectsWithLines } from '../../nodes/SageIntacct/catalog';
import { clearRestDiscoveryCache } from '../../nodes/SageIntacct/discovery/rest';
import { searchRestDocumentObjects } from '../../nodes/SageIntacct/methods/restDocumentMethods';
import { queryLines } from '../../nodes/SageIntacct/resources/document/lines';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import type { SentRequest } from './rest-context';
import {
	createRestExecuteContext,
	createRestLoadOptionsContext,
	ok,
	queryPage,
} from './rest-context';

beforeEach(() => clearRestDiscoveryCache());

const node = new SageIntacct();
const INVOICE = 'accounts-receivable/invoice';
const invoice = { authentication: 'oAuth2', resource: 'document', object: INVOICE };
const invoiceLines = getObject(INVOICE)?.lines;
const lineDefaults = getObject('accounts-receivable/invoice-line')?.defaultFields ?? [];

/** A synthetic model of the invoice line object with the shape of `/services/core/model`. */
const invoiceLineModel = {
	'ia::result': {
		fields: {
			key: { type: 'string', readOnly: true },
			txnAmount: { type: 'string', readOnly: false },
			memo: { type: 'string', readOnly: false },
		},
		refs: {
			invoice: {
				apiObject: INVOICE,
				fields: { key: { type: 'string' }, id: { type: 'string', readOnly: true } },
			},
		},
	},
};

async function run(
	parameters: Array<Record<string, unknown>>,
	responses: Parameters<typeof createRestExecuteContext>[1],
	options: Parameters<typeof createRestExecuteContext>[2] = {},
) {
	const { ctx, requests } = createRestExecuteContext(parameters, responses, options);
	const [output] = await node.execute.call(ctx);
	return { output, requests };
}

const queryBody = (request: SentRequest) => request.body as IDataObject;

describe('Document description', () => {
	it('lists only catalog objects with lines in the object picker', async () => {
		const { ctx, requests } = createRestLoadOptionsContext({ resource: 'document' }, []);
		const all = await searchRestDocumentObjects.call(ctx);
		expect(all.results).toHaveLength(Math.min(getObjectsWithLines().length, 50));
		const found = await searchRestDocumentObjects.call(ctx, 'receivable/invoice');
		expect(found.results).toContainEqual({ name: 'Accounts Receivable: Invoice', value: INVOICE });
		expect(found.results.map((entry) => entry.value)).not.toContain(
			'accounts-receivable/invoice-line',
		);
		expect(requests).toHaveLength(0);
	});

	it('uses the same parameter types as the module resources', () => {
		const types = new Map<string, string>();
		for (const property of node.description.properties) {
			const known = types.get(property.name);
			if (known) expect(`${property.name}:${property.type}`).toBe(`${property.name}:${known}`);
			else types.set(property.name, property.type);
		}
	});
});

describe('Document Get', () => {
	it('returns the full record with its lines from GET by key', async () => {
		const record = { key: '6', id: 'INV-0001', lines: [{ key: '61', txnAmount: '10.00' }] };
		const { output, requests } = await run(
			[{ ...invoice, operation: 'get', key: { mode: 'key', value: '6' } }],
			[ok({ 'ia::result': record })],
		);
		expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
			`GET /objects/${INVOICE}/6`,
		]);
		expect(output).toEqual([{ json: record, pairedItem: { item: 0 } }]);
	});

	it('queries the lines when the record has no line list', async () => {
		const { output, requests } = await run(
			[{ ...invoice, operation: 'get', key: { mode: 'key', value: '6' } }],
			[
				ok({ 'ia::result': { key: '6', id: 'INV-0001' } }),
				ok(invoiceLineModel),
				queryPage([{ key: '61', txnAmount: '10.00', 'invoice.key': '6' }]),
			],
		);
		expect(requests[1]).toMatchObject({ method: 'GET', qs: { name: invoiceLines?.object } });
		expect(queryBody(requests[2])).toMatchObject({
			object: 'accounts-receivable/invoice-line',
			fields: ['key', 'txnAmount', 'memo', 'invoice.key', 'invoice.id'],
			filters: [{ $eq: { 'invoice.key': '6' } }],
		});
		expect(output[0].json).toEqual({
			key: '6',
			id: 'INV-0001',
			lines: [{ key: '61', txnAmount: '10.00', 'invoice.key': '6' }],
		});
	});

	it('finds the key by ID first', async () => {
		const { output, requests } = await run(
			[{ ...invoice, operation: 'get', key: { mode: 'id', value: 'INV-0001' } }],
			[queryPage([{ key: '6' }]), ok({ 'ia::result': { key: '6', lines: [] } })],
		);
		expect(queryBody(requests[0])).toMatchObject({
			object: INVOICE,
			fields: ['key'],
			filters: [{ $eq: { id: 'INV-0001' } }],
			size: 1,
		});
		expect(requests[1].path).toBe(`/objects/${INVOICE}/6`);
		expect(output[0].json).toEqual({ key: '6', lines: [] });
	});

	it('fails for an object without lines', async () => {
		const { output, requests } = await run(
			[
				{
					...invoice,
					object: 'accounts-receivable/customer',
					operation: 'get',
					key: { mode: 'key', value: '1' },
				},
			],
			[],
			{ continueOnFail: true },
		);
		expect(requests).toHaveLength(0);
		expect(output[0].json.error).toContain('has no lines in the catalog');
	});
});

describe('Document Get Many', () => {
	it('reads the headers, then the lines of the page with one query', async () => {
		const { output, requests } = await run(
			[
				{
					...invoice,
					operation: 'getMany',
					limit: 2,
					restFilters: {
						conditions: [{ field: 'state', operator: '$eq', value: 'posted' }],
					},
					restOptions: { lineFieldNames: 'memo' },
				},
			],
			[
				queryPage([
					{ key: '6', id: 'INV-0001' },
					{ key: '7', id: 'INV-0002' },
				]),
				queryPage([
					{ key: '61', 'invoice.key': '6' },
					{ key: '62', 'invoice.key': '6' },
				]),
			],
		);
		expect(queryBody(requests[0])).toMatchObject({
			object: INVOICE,
			filters: [{ $eq: { state: 'posted' } }],
			size: 2,
		});
		expect(queryBody(requests[1])).toMatchObject({
			object: 'accounts-receivable/invoice-line',
			fields: [...new Set([...lineDefaults, 'memo', 'invoice.key'])],
			filters: [{ $in: { 'invoice.key': ['6', '7'] } }],
			size: 4000,
		});
		expect(output.map((item) => item.json)).toEqual([
			{
				key: '6',
				id: 'INV-0001',
				lines: [
					{ key: '61', 'invoice.key': '6' },
					{ key: '62', 'invoice.key': '6' },
				],
			},
			{ key: '7', id: 'INV-0002', lines: [] },
		]);
		expect(output.every((item) => (item.pairedItem as IDataObject).item === 0)).toBe(true);
	});

	it('does not query lines when no header matches', async () => {
		const { output, requests } = await run(
			[{ ...invoice, operation: 'getMany', returnAll: true }],
			[queryPage([])],
		);
		expect(requests).toHaveLength(1);
		expect(output).toEqual([]);
	});

	it('sends one line query for each 4000 header keys', async () => {
		const keys = Array.from({ length: 4001 }, (_, index) => String(index + 1));
		const { ctx, requests } = createRestExecuteContext(
			[{}],
			[
				queryPage([{ key: '1', 'invoice.key': '1' }]),
				queryPage([{ key: '2', 'invoice.key': '4001' }]),
			],
		);
		const lines = await queryLines(ctx, invoiceLines!, keys, ['key', 'invoice.key'], 0);
		expect(requests).toHaveLength(2);
		const first = queryBody(requests[0]).filters as Array<{ $in: IDataObject }>;
		expect((first[0].$in['invoice.key'] as string[]).length).toBe(4000);
		expect(queryBody(requests[1]).filters).toEqual([{ $eq: { 'invoice.key': '4001' } }]);
		expect(lines.get('4001')).toEqual([{ key: '2', 'invoice.key': '4001' }]);
	});
});
