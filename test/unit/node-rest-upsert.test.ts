import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import type { IDataObject } from 'n8n-workflow';

import { clearRestDiscoveryCache } from '../../nodes/SageIntacct/discovery/rest';
import { buildMatchFilter } from '../../nodes/SageIntacct/resources/rest/upsert';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import { MATCH_QUERY_SIZE } from '../../nodes/SageIntacct/shared/upsert';
import type { SentRequest } from './rest-context';
import { apiError, createRestExecuteContext, ok, queryPage } from './rest-context';

beforeEach(() => clearRestDiscoveryCache());

const node = new SageIntacct();
const PATH = '/objects/accounts-receivable/customer';
const QUERY = '/services/core/query';
const COMPOSITE = '/services/core/composite';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const upsertItem = (
	value: IDataObject,
	options: IDataObject = {},
	matchingColumns: string[] = ['id'],
) => ({
	authentication: 'oAuth2',
	resource: 'accounts-receivable',
	object: 'accounts-receivable/customer',
	operation: 'upsert',
	restFields: { mappingMode: 'defineBelow', value, matchingColumns, schema: [] },
	restOptions: options,
});

const reference = (key: string, id: string) => ({ key, id, href: `${PATH}/${key}` });
const subResult = (key: string, id: string, status = 200) => ({
	'ia::result': reference(key, id),
	'ia::status': status,
});

type SubRequest = { method: string; path: string; headers?: IDataObject; body?: IDataObject };
const subRequests = (request: SentRequest) => request.body as SubRequest[];

describe('REST Create or Update', () => {
	it('creates a record when no record matches', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[upsertItem({ id: 'C-0001', name: 'Example Customer' })],
			[queryPage([]), ok({ 'ia::result': reference('1', 'C-0001') }, 201)],
		);
		const [output] = await node.execute.call(ctx);

		expect(requests).toHaveLength(2);
		expect(requests[0]).toMatchObject({
			method: 'POST',
			path: QUERY,
			body: {
				object: 'accounts-receivable/customer',
				fields: ['key', 'id'],
				filters: [{ $in: { id: ['C-0001'] } }],
				filterParameters: { caseSensitiveComparison: true },
				start: 1,
				size: 4000,
			},
		});
		expect(requests[1]).toMatchObject({
			method: 'POST',
			path: PATH,
			body: { id: 'C-0001', name: 'Example Customer' },
		});
		expect(requests[1].headers?.['Idempotency-Key']).toMatch(UUID);
		expect(output).toEqual([
			{ json: { ...reference('1', 'C-0001'), operation: 'created' }, pairedItem: { item: 0 } },
		]);
	});

	it('updates the record that matches without the match field', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[upsertItem({ id: 'C-0001', name: 'Example Customer' })],
			[queryPage([{ key: '10', id: 'C-0001' }]), ok({ 'ia::result': reference('10', 'C-0001') })],
		);
		const [output] = await node.execute.call(ctx);

		expect(requests).toHaveLength(2);
		expect(requests[1]).toMatchObject({
			method: 'PATCH',
			path: `${PATH}/10`,
			body: { name: 'Example Customer' },
		});
		expect(requests[1].headers?.['Idempotency-Key']).toMatch(UUID);
		expect(output[0].json).toEqual({ ...reference('10', 'C-0001'), operation: 'updated' });
	});

	it('does not write when only the match fields are set', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[upsertItem({ id: 'C-0001' })],
			[queryPage([{ key: '10', id: 'C-0001' }])],
		);
		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(1);
		expect(output[0].json).toEqual({ key: '10', id: 'C-0001', operation: 'unchanged' });
	});

	it('fails the item when several records match', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[upsertItem({ id: 'C-0001', name: 'Example Customer' })],
			[
				queryPage([
					{ key: '10', id: 'C-0001' },
					{ key: '11', id: 'C-0001' },
				]),
			],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(1);
		expect(output[0].pairedItem).toEqual({ item: 0 });
		expect(output[0].json.error).toBe('2 records match id "C-0001"');
	});

	it('updates all records that match with Update All', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[upsertItem({ id: 'C-0001', name: 'Example Customer' }, { severalMatches: 'updateAll' })],
			[
				queryPage([
					{ key: '10', id: 'C-0001' },
					{ key: '11', id: 'C-0001' },
				]),
				ok({ 'ia::result': [subResult('10', 'C-0001'), subResult('11', 'C-0001')] }),
			],
		);
		const [output] = await node.execute.call(ctx);

		expect(requests.map((request) => request.path)).toEqual([QUERY, COMPOSITE]);
		expect(subRequests(requests[1]).map(({ method, path, body }) => [method, path, body])).toEqual([
			['PATCH', `${PATH}/10`, { name: 'Example Customer' }],
			['PATCH', `${PATH}/11`, { name: 'Example Customer' }],
		]);
		expect(output).toEqual([
			{ json: { ...reference('10', 'C-0001'), operation: 'updated' }, pairedItem: { item: 0 } },
			{ json: { ...reference('11', 'C-0001'), operation: 'updated' }, pairedItem: { item: 0 } },
		]);
	});

	it('sends one query and one composite request for a mixed batch', async () => {
		const items = ['C-0001', 'C-0002', 'C-0003'].map((id) =>
			upsertItem({ id, name: `Example Customer ${id}` }),
		);
		const { ctx, requests } = createRestExecuteContext(items, [
			queryPage([
				{ key: '30', id: 'C-0003' },
				{ key: '10', id: 'C-0001' },
			]),
			ok({
				'ia::result': [
					subResult('10', 'C-0001'),
					subResult('20', 'C-0002', 201),
					subResult('30', 'C-0003'),
				],
			}),
		]);
		const [output] = await node.execute.call(ctx);

		expect(requests).toHaveLength(2);
		expect(requests[0].body).toMatchObject({
			filters: [{ $in: { id: ['C-0001', 'C-0002', 'C-0003'] } }],
		});
		const sent = subRequests(requests[1]);
		expect(sent.map(({ method, path }) => [method, path])).toEqual([
			['PATCH', `${PATH}/10`],
			['POST', PATH],
			['PATCH', `${PATH}/30`],
		]);
		const keys = sent.map((request) => request.headers?.['Idempotency-Key']);
		for (const key of keys) expect(key).toMatch(UUID);
		expect(new Set(keys).size).toBe(3);
		expect(output.map((item) => [item.json.key, item.json.operation, item.pairedItem])).toEqual([
			['10', 'updated', { item: 0 }],
			['20', 'created', { item: 1 }],
			['30', 'updated', { item: 2 }],
		]);
	});

	it('matches on several fields with one and group for each item', async () => {
		const items = [
			upsertItem({ name: 'Example Customer', status: 'active', creditLimit: 100 }, {}, [
				'name',
				'status',
			]),
			upsertItem({ name: 'Example Customer', status: 'inactive', creditLimit: 200 }, {}, [
				'name',
				'status',
			]),
		];
		const { ctx, requests } = createRestExecuteContext(items, [
			queryPage([{ key: '10', name: 'Example Customer', status: 'active' }]),
			ok({ 'ia::result': [subResult('10', 'C-0001'), subResult('20', 'C-0002', 201)] }),
		]);
		const [output] = await node.execute.call(ctx);

		expect(requests[0].body).toMatchObject({
			fields: ['key', 'name', 'status'],
			filters: [
				{ $eq: { name: 'Example Customer' } },
				{ $eq: { status: 'active' } },
				{ $eq: { name: 'Example Customer' } },
				{ $eq: { status: 'inactive' } },
			],
			filterExpression: '(1 and 2) or (3 and 4)',
		});
		expect(subRequests(requests[1]).map(({ method, body }) => [method, body])).toEqual([
			['PATCH', { creditLimit: 100 }],
			['POST', { name: 'Example Customer', status: 'inactive', creditLimit: 200 }],
		]);
		expect(output.map((item) => item.json.operation)).toEqual(['updated', 'created']);
	});

	it('sends an item with the same match value in the next batch', async () => {
		const items = [
			upsertItem({ id: 'C-0001', name: 'Example Customer A' }),
			upsertItem({ id: 'C-0001', name: 'Example Customer B' }),
		];
		const { ctx, requests } = createRestExecuteContext(items, [
			queryPage([]),
			ok({ 'ia::result': reference('1', 'C-0001') }, 201),
			queryPage([{ key: '1', id: 'C-0001' }]),
			ok({ 'ia::result': reference('1', 'C-0001') }),
		]);
		const [output] = await node.execute.call(ctx);

		expect(requests.map((request) => [request.method, request.path])).toEqual([
			['POST', QUERY],
			['POST', PATH],
			['POST', QUERY],
			['PATCH', `${PATH}/1`],
		]);
		expect(output.map((item) => [item.json.operation, item.pairedItem])).toEqual([
			['created', { item: 0 }],
			['updated', { item: 1 }],
		]);
	});

	it('sends one query for the window and one composite request for each batch', async () => {
		const ids = Array.from({ length: 12 }, (_, index) => `C-${String(index + 1).padStart(4, '0')}`);
		const items = ids.map((id) => upsertItem({ id, name: 'Example Customer' }, { batchSize: 5 }));
		const existing = new Set(ids.filter((_, index) => index % 2 === 0));
		const responder = (request: SentRequest) => {
			if (request.path === QUERY) {
				const body = request.body as { filters: Array<{ $in: { id: string[] } }> };
				const found = body.filters[0].$in.id.filter((id) => existing.has(id));
				return queryPage(found.map((id) => ({ key: id.slice(2), id })));
			}
			const sent = subRequests(request);
			return ok({
				'ia::result': sent.map((sub, index) => subResult(String(index), `X-${index}`)),
			});
		};
		const { ctx, requests } = createRestExecuteContext(
			items,
			Array.from({ length: 4 }, () => responder),
		);
		const [output] = await node.execute.call(ctx);

		expect(requests.map((request) => request.path)).toEqual([QUERY, COMPOSITE, COMPOSITE, COMPOSITE]);
		expect((requests[0].body as { filters: Array<{ $in: { id: string[] } }> }).filters[0].$in.id).toEqual(
			ids,
		);
		expect(subRequests(requests[3])).toHaveLength(2);
		expect(output).toHaveLength(12);
		expect(output.map((item) => item.pairedItem)).toEqual(ids.map((_, item) => ({ item })));
		expect(output.map((item) => item.json.operation)).toEqual(
			ids.map((_, index) => (index % 2 === 0 ? 'updated' : 'created')),
		);
	});

	it('starts a new query window after the maximum number of match values', async () => {
		const ids = Array.from(
			{ length: MATCH_QUERY_SIZE + 1 },
			(_, index) => `C-${String(index + 1).padStart(4, '0')}`,
		);
		const values = (request: SentRequest) =>
			(request.body as { filters: Array<{ $in: { id: string[] } }> }).filters[0].$in.id;
		const responder = (request: SentRequest) =>
			queryPage(values(request).map((id) => ({ key: id.slice(2), id })));
		const { ctx, requests } = createRestExecuteContext(
			ids.map((id) => upsertItem({ id })),
			[responder, responder],
		);
		const [output] = await node.execute.call(ctx);

		expect(requests.map((request) => request.path)).toEqual([QUERY, QUERY]);
		expect(values(requests[0])).toEqual(ids.slice(0, MATCH_QUERY_SIZE));
		expect(values(requests[1])).toEqual([ids[MATCH_QUERY_SIZE]]);
		expect(output).toHaveLength(ids.length);
	});

	it('continues with the other items when one item fails', async () => {
		const items = [
			upsertItem({ name: 'Example Customer' }),
			upsertItem({ id: 'C-0002', name: 'Example Customer' }),
		];
		const { ctx, requests } = createRestExecuteContext(
			items,
			[queryPage([]), ok({ 'ia::result': reference('2', 'C-0002') }, 201)],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);

		expect(requests).toHaveLength(2);
		expect(output[0]).toMatchObject({ pairedItem: { item: 0 } });
		expect(output[0].json.error).toBe('Set a value for the match field "id"');
		expect(output[1].json).toEqual({ ...reference('2', 'C-0002'), operation: 'created' });
	});

	it('fails all items of a batch when the query fails', async () => {
		const items = [
			upsertItem({ id: 'C-0001', name: 'Example Customer' }),
			upsertItem({ id: 'C-0002', name: 'Example Customer' }),
		];
		const { ctx, requests } = createRestExecuteContext(
			items,
			[
				{
					statusCode: 400,
					body: { 'ia::result': { 'ia::error': { code: 'invalidRequest', message: 'Bad' } } },
				},
			],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(1);
		expect(output.map((item) => item.pairedItem)).toEqual([{ item: 0 }, { item: 1 }]);
		for (const item of output) expect(item.json.error).toEqual(expect.any(String));
	});

	it('requires a match field', async () => {
		const item = upsertItem({ id: 'C-0001' }, {}, []);
		const { ctx, requests } = createRestExecuteContext([item], []);
		await expect(node.execute.call(ctx)).rejects.toThrow('Select at least one field to match on');
		expect(requests).toHaveLength(0);
	});

	it('counts an update as done when only its full record read fails', async () => {
		const { ctx } = createRestExecuteContext(
			[
				upsertItem(
					{ id: 'C-0001', name: 'Example Customer' },
					{ severalMatches: 'updateAll', returnFullRecord: true },
				),
			],
			[
				queryPage([
					{ key: '10', id: 'C-0001' },
					{ key: '11', id: 'C-0001' },
				]),
				ok({ 'ia::result': [subResult('10', 'C-0001'), subResult('11', 'C-0001')] }),
				ok({
					'ia::result': [
						{ 'ia::result': { key: '10', id: 'C-0001' }, 'ia::status': 200 },
						{
							'ia::result': { 'ia::error': { code: 'notFound', message: 'Not found' } },
							'ia::status': 404,
						},
					],
				}),
			],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(output).toHaveLength(1);
		expect(output[0].json.error).toBe(
			'The node updated 2 of 2 matching records. The node could not read 1 of the updated records: The record was written with key 11, but the node could not read it: notFound: Not found',
		);
	});

	it('counts a failed update and an unread update apart', async () => {
		const { ctx } = createRestExecuteContext(
			[
				upsertItem(
					{ id: 'C-0001', name: 'Example Customer' },
					{ severalMatches: 'updateAll', returnFullRecord: true },
				),
			],
			[
				queryPage([
					{ key: '10', id: 'C-0001' },
					{ key: '11', id: 'C-0001' },
				]),
				ok({
					'ia::result': [
						{
							'ia::result': { 'ia::error': { code: 'invalidRequest', message: 'Bad value' } },
							'ia::status': 400,
						},
						subResult('11', 'C-0001'),
					],
				}),
				apiError(404, 'notFound', 'Not found'),
			],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(output[0].json.error).toMatch(
			/^The node updated 1 of 2 matching records\. .*Bad value.* The node could not read 1 of the updated records: The record was written with key 11/,
		);
	});

	it('keeps the possibly written marker when only some updates fail', async () => {
		const { ctx } = createRestExecuteContext(
			[upsertItem({ id: 'C-0001', name: 'Example Customer' }, { severalMatches: 'updateAll' })],
			[
				queryPage([
					{ key: '10', id: 'C-0001' },
					{ key: '11', id: 'C-0001' },
				]),
				ok({
					'ia::result': [
						subResult('10', 'C-0001'),
						{
							'ia::result': { 'ia::error': { code: 'serviceUnavailable', message: 'Try later' } },
							'ia::status': 503,
						},
					],
				}),
			],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(output[0].json.error).toMatch(/^The node updated 1 of 2 matching records\./);
		expect(output[0].json.description).toMatch(/^Sage Intacct may have done this write\./);
		expect(output[0].json.possiblyWritten).toBe(true);
	});

	it('reads the full record with the operation', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[upsertItem({ id: 'C-0001', name: 'Example Customer' }, { returnFullRecord: true })],
			[
				queryPage([{ key: '10', id: 'C-0001' }]),
				ok({ 'ia::result': reference('10', 'C-0001') }),
				ok({ 'ia::result': { key: '10', id: 'C-0001', name: 'Example Customer' } }),
			],
		);
		const [output] = await node.execute.call(ctx);
		expect(requests[2]).toMatchObject({ method: 'GET', path: `${PATH}/10` });
		expect(output[0].json).toEqual({
			key: '10',
			id: 'C-0001',
			name: 'Example Customer',
			operation: 'updated',
		});
	});
});

describe('buildMatchFilter', () => {
	it('uses one $in condition with distinct values for one field', () => {
		expect(buildMatchFilter(['id'], [['C-0001'], ['C-0002'], ['C-0001']])).toEqual({
			filters: [{ $in: { id: ['C-0001', 'C-0002'] } }],
		});
	});

	it('uses one and group for one item with several fields', () => {
		expect(buildMatchFilter(['name', 'status'], [['Example Customer', 'active']])).toEqual({
			filters: [{ $eq: { name: 'Example Customer' } }, { $eq: { status: 'active' } }],
			filterExpression: '(1 and 2)',
		});
	});
});
