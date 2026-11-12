import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import type { IDataObject } from 'n8n-workflow';

import { clearRestDiscoveryCache } from '../../nodes/SageIntacct/discovery/rest';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import type { SentRequest } from './rest-context';
import { createRestExecuteContext, ok } from './rest-context';

beforeEach(() => clearRestDiscoveryCache());

const node = new SageIntacct();
const customer = {
	authentication: 'oAuth2',
	resource: 'accounts-receivable',
	object: 'accounts-receivable/customer',
};
const PATH = '/objects/accounts-receivable/customer';

const created = (key: string) => ({
	'ia::result': { key, id: `C-${key}`, href: `${PATH}/${key}` },
	'ia::meta': { totalCount: 1 },
	'ia::status': 201,
});
const failed = (status: number, code: string, message: string) => ({
	'ia::error': { code, message, errorId: 'REST-1000' },
	'ia::status': status,
});
const skipped = () => ({
	'ia::error': [
		{ code: 'unprocessed', message: 'Operation skipped due to atomic transaction failure' },
	],
	'ia::status': 422,
});
const composite = (results: IDataObject[], statusCode = 207) =>
	ok({ 'ia::result': results }, statusCode);

const createItem = (name: string, options: IDataObject = {}) => ({
	...customer,
	operation: 'create',
	restFields: { mappingMode: 'defineBelow', value: { name }, schema: [] },
	restOptions: options,
});

function subRequests(request: SentRequest) {
	return request.body as Array<{ method: string; path: string; body?: IDataObject }>;
}

describe('REST bulk operations', () => {
	it('sends up to Batch Size items in one composite request', async () => {
		const items = ['A', 'B', 'C'].map((name) =>
			createItem(`Example Customer ${name}`, { batchSize: 2 }),
		);
		const { ctx, requests } = createRestExecuteContext(items, [
			composite([created('1'), created('2')], 200),
			ok({ 'ia::result': { key: '3', id: 'C-3', href: `${PATH}/3` } }, 201),
		]);
		const [output] = await node.execute.call(ctx);

		expect(requests[0]).toMatchObject({ method: 'POST', path: '/services/core/composite' });
		expect(subRequests(requests[0])).toEqual([
			{ method: 'POST', path: PATH, body: { name: 'Example Customer A' } },
			{ method: 'POST', path: PATH, body: { name: 'Example Customer B' } },
		]);
		expect(requests[1]).toMatchObject({
			method: 'POST',
			path: PATH,
			body: { name: 'Example Customer C' },
		});
		expect(output.map((item) => [item.json.key, item.pairedItem])).toEqual([
			['1', { item: 0 }],
			['2', { item: 1 }],
			['3', { item: 2 }],
		]);
	});

	it('maps mixed results and sends skipped items again', async () => {
		const items = ['A', 'B', 'C'].map((name) => createItem(`Example Customer ${name}`));
		const { ctx, requests } = createRestExecuteContext(
			items,
			[
				composite([created('1'), failed(400, 'invalidRequest', 'Name is not valid'), skipped()]),
				ok({ 'ia::result': { key: '3' } }, 201),
			],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);

		expect(subRequests(requests[0])).toHaveLength(3);
		expect(requests[1]).toMatchObject({
			method: 'POST',
			path: PATH,
			body: { name: 'Example Customer C' },
		});
		expect(output[0]).toEqual({
			json: { key: '1', id: 'C-1', href: `${PATH}/1` },
			pairedItem: { item: 0 },
		});
		expect(output[1].pairedItem).toEqual({ item: 1 });
		expect(output[1].json.error).toContain('invalidRequest');
		expect(output[2]).toEqual({ json: { key: '3' }, pairedItem: { item: 2 } });
		const keys = requests.map((request) => request.headers?.['Idempotency-Key']);
		expect(keys[0]).toBeDefined();
		expect(keys[1]).toBeDefined();
		expect(keys[1]).not.toBe(keys[0]);
	});

	it('throws the first item error without Continue On Fail', async () => {
		const items = ['A', 'B'].map((name) => createItem(`Example Customer ${name}`));
		const { ctx } = createRestExecuteContext(items, [
			composite([failed(400, 'invalidRequest', 'Name is not valid'), skipped()]),
			ok({ 'ia::result': { key: '2' } }, 201),
		]);
		await expect(node.execute.call(ctx)).rejects.toThrow('invalidRequest');
	});

	it('fails all items of a composite request that the service rejects', async () => {
		const items = ['A', 'B'].map((name) => createItem(`Example Customer ${name}`));
		const { ctx } = createRestExecuteContext(
			items,
			[
				{
					statusCode: 400,
					body: { 'ia::result': { 'ia::error': { code: 'invalidRequest', message: 'Bad body' } } },
				},
			],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(output.map((item) => item.pairedItem)).toEqual([{ item: 0 }, { item: 1 }]);
		expect(output.every((item) => String(item.json.error).includes('invalidRequest'))).toBe(true);
	});

	it('keeps an item that fails before the request as an error in its place', async () => {
		const items = [
			createItem('Example Customer A'),
			{ ...customer, operation: 'create', restFields: { mappingMode: 'defineBelow', value: {} } },
			createItem('Example Customer C'),
		];
		const { ctx, requests } = createRestExecuteContext(
			items,
			[composite([created('1'), created('3')], 200)],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(subRequests(requests[0])).toHaveLength(2);
		expect(output[1]).toEqual({
			json: expect.objectContaining({ error: 'Set at least one field' }),
			pairedItem: { item: 1 },
		});
		expect(output[2].json.key).toBe('3');
	});

	it('updates and deletes by key in composite requests', async () => {
		const updates = createRestExecuteContext(
			['10', '11'].map((key) => ({
				...customer,
				operation: 'update',
				key,
				restFields: { mappingMode: 'defineBelow', value: { status: 'inactive' } },
			})),
			[composite([created('10'), created('11')], 200)],
		);
		await node.execute.call(updates.ctx);
		expect(subRequests(updates.requests[0])).toEqual([
			{ method: 'PATCH', path: `${PATH}/10`, body: { status: 'inactive' } },
			{ method: 'PATCH', path: `${PATH}/11`, body: { status: 'inactive' } },
		]);

		const deletes = createRestExecuteContext(
			['10', '11'].map((key) => ({ ...customer, operation: 'delete', key })),
			[composite([{ 'ia::status': 204 }, { 'ia::status': 204 }], 200)],
		);
		const [output] = await node.execute.call(deletes.ctx);
		expect(subRequests(deletes.requests[0])).toEqual([
			{ method: 'DELETE', path: `${PATH}/10` },
			{ method: 'DELETE', path: `${PATH}/11` },
		]);
		expect(output.map((item) => item.json)).toEqual([
			{ deleted: true, key: '10' },
			{ deleted: true, key: '11' },
		]);
	});

	it('reads the full records in a second composite request', async () => {
		const items = ['A', 'B'].map((name) =>
			createItem(`Example Customer ${name}`, { returnFullRecord: true }),
		);
		const { ctx, requests } = createRestExecuteContext(
			items,
			[
				composite([created('1'), created('2')], 200),
				composite(
					[
						{ 'ia::result': { key: '1', name: 'Example Customer A' }, 'ia::status': 200 },
						failed(404, 'notFound', 'Record not found'),
					],
					207,
				),
			],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(subRequests(requests[1])).toEqual([
			{ method: 'GET', path: `${PATH}/1` },
			{ method: 'GET', path: `${PATH}/2` },
		]);
		expect(output[0].json).toEqual({ key: '1', name: 'Example Customer A' });
		expect(output[1].json.error).toContain('The record was written with key 2');
	});
});
