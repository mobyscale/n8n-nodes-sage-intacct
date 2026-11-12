import type { IDataObject, IPollFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { getObject } from '../../nodes/SageIntacct/catalog';
import { parseRestFilterJson } from '../../nodes/SageIntacct/shared/restQuery';
import { mergeRestFilters, watchableObjects } from '../../nodes/SageIntacctTrigger/rest';
import { SageIntacctTrigger } from '../../nodes/SageIntacctTrigger/SageIntacctTrigger.node';
import { createPollContext, outputJson, poll } from './trigger-context';

const CUSTOMER = 'accounts-receivable/customer';
const MODIFIED = 'audit.modifiedDateTime';
const CREATED = 'audit.createdDateTime';
const FLOOR_FILTER = { $gte: { [MODIFIED]: '1970-01-01T00:00:00Z' } };

const params = (extra: IDataObject = {}): IDataObject => ({
	authentication: 'oAuth2',
	event: 'createdOrUpdated',
	module: 'accounts-receivable',
	restObject: CUSTOMER,
	options: {},
	...extra,
});

const customer = (key: string, modified: string, extra: IDataObject = {}): IDataObject => ({
	key,
	id: `C-000${key}`,
	name: 'Example Customer',
	[MODIFIED]: modified,
	[CREATED]: modified,
	...extra,
});

const page = (records: IDataObject[], next: number | null = null) => ({
	'ia::result': records,
	'ia::meta': { totalCount: records.length, start: 1, pageSize: 100, next, previous: null },
});

const state = (mark: string, seenKeys: string[], extra: IDataObject = {}): IDataObject => ({
	api: 'rest',
	object: CUSTOMER,
	event: 'createdOrUpdated',
	mark,
	seenKeys,
	...extra,
});

const bodyOf = (request: { body?: unknown }) => request.body as IDataObject;

describe('Sage Intacct Trigger description', () => {
	const { description } = new SageIntacctTrigger();

	it('is a polling trigger with one output', () => {
		expect(description.polling).toBe(true);
		expect(description.group).toEqual(['trigger']);
		expect(description.inputs).toEqual([]);
		expect(description.outputs).toHaveLength(1);
	});

	it('has one object property for each module with the same name', () => {
		const objects = description.properties.filter((property) => property.name === 'restObject');
		expect(objects.length).toBeGreaterThan(5);
		for (const property of objects) {
			expect(property.type).toBe('options');
			const values = (property.options ?? []).map((option) => (option as IDataObject).value);
			expect(values).toContain(property.default);
		}
		const ar = objects.find((property) =>
			property.displayOptions?.show?.module?.includes('accounts-receivable'),
		);
		expect((ar?.options ?? []).map((option) => (option as IDataObject).value)).toContain(CUSTOMER);
	});
});

describe('REST trigger object list', () => {
	const { description } = new SageIntacctTrigger();
	const objects = description.properties.filter((property) => property.name === 'restObject');
	const listed = objects.flatMap((property) =>
		(property.options ?? []).map((option) => String((option as IDataObject).value)),
	);

	it('lists only objects with the audit timestamp fields', () => {
		expect(listed).toContain(CUSTOMER);
		for (const path of listed) {
			expect(getObject(path)?.timestampFields).toEqual(expect.arrayContaining([CREATED, MODIFIED]));
		}
		expect(getObject('accounts-receivable/shipping-method')?.timestampFields).toBeUndefined();
		expect(listed).not.toContain('accounts-receivable/shipping-method');
	});

	it('keeps Any Object in the module list', () => {
		const module = description.properties.find((property) => property.name === 'module');
		const values = (module?.options ?? []).map((option) => (option as IDataObject).value);
		expect(values[values.length - 1]).toBe('anyObject');
		expect(values).toContain(module?.default);
	});

	it('lists the watchable objects of a module for each event', () => {
		const created = watchableObjects('accounts-receivable', 'created');
		const updated = watchableObjects('accounts-receivable', 'createdOrUpdated');
		expect(created.map((option) => option.value)).toContain(CUSTOMER);
		expect(updated.map((option) => option.value)).toContain(CUSTOMER);
	});
});

describe('REST trigger: first poll', () => {
	it('stores the newest timestamp and all keys at it, and emits nothing', async () => {
		const { ctx, staticData, requests } = createPollContext(params(), [
			page([
				{ key: '12', [MODIFIED]: '2026-04-30T10:00:05Z' },
				{ key: '11', [MODIFIED]: '2026-04-30T10:00:05Z' },
				{ key: '10', [MODIFIED]: '2026-04-30T10:00:00Z' },
			]),
		]);

		expect(await poll(ctx)).toBeNull();
		expect(staticData).toEqual(state('2026-04-30T10:00:05Z', ['12', '11']));
		expect(requests).toHaveLength(1);
		expect(requests[0].method).toBe('POST');
		expect(requests[0].url).toBe('https://api.intacct.com/ia/api/v1/services/core/query');
		expect(bodyOf(requests[0])).toEqual({
			object: CUSTOMER,
			fields: ['key', MODIFIED],
			filters: [FLOOR_FILTER],
			orderBy: [{ [MODIFIED]: 'desc' }, { key: 'desc' }],
			start: 1,
			size: 1000,
		});
	});

	it('stores an empty mark when the object has no records', async () => {
		const { ctx, staticData } = createPollContext(params(), [page([])]);
		expect(await poll(ctx)).toBeNull();
		expect(staticData).toEqual(state('', []));
	});

	it('reads the next page of keys when all keys of a page have the newest timestamp', async () => {
		const { ctx, staticData, requests } = createPollContext(params(), [
			page(
				[
					{ key: '3', [MODIFIED]: '2026-04-30T10:00:05Z' },
					{ key: '2', [MODIFIED]: '2026-04-30T10:00:05Z' },
				],
				3,
			),
			page([
				{ key: '1', [MODIFIED]: '2026-04-30T10:00:05Z' },
				{ key: '0', [MODIFIED]: '2026-04-30T09:00:00Z' },
			]),
		]);
		expect(await poll(ctx)).toBeNull();
		expect(staticData.seenKeys).toEqual(['3', '2', '1']);
		expect(bodyOf(requests[1]).start).toBe(3);
	});

	it('takes all records on the next poll after an empty mark', async () => {
		const { ctx, staticData, requests } = createPollContext(
			params(),
			[page([customer('1', '2026-04-30T10:00:00Z'), customer('2', '2026-04-30T10:00:01Z')])],
			{ staticData: state('', []) },
		);
		const output = outputJson(await poll(ctx));
		expect(output?.map((record) => record.key)).toEqual(['1', '2']);
		expect(bodyOf(requests[0]).filters).toEqual([FLOOR_FILTER]);
		expect(staticData).toEqual(state('2026-04-30T10:00:01Z', ['2']));
	});

	it('starts again when the event changes', async () => {
		const { ctx, staticData, requests } = createPollContext(
			params({ event: 'created' }),
			[page([{ key: '5', audit: { createdDateTime: '2026-04-30T11:00:00Z' } }])],
			{ staticData: state('2026-04-30T10:00:00Z', ['1']) },
		);
		expect(await poll(ctx)).toBeNull();
		expect(staticData).toEqual({
			...state('2026-04-30T11:00:00Z', ['5']),
			event: 'created',
		});
		expect(bodyOf(requests[0]).fields).toEqual(['key', CREATED]);
	});
});

describe('REST trigger: later polls', () => {
	it('queries records at or after the mark and skips the seen keys', async () => {
		const { ctx, staticData, requests } = createPollContext(
			params(),
			[
				page([
					customer('11', '2026-04-30T10:00:05Z'),
					customer('12', '2026-04-30T10:00:05Z'),
					customer('13', '2026-04-30T10:00:05Z'),
					customer('7', '2026-04-30T10:02:00Z'),
				]),
			],
			{ staticData: state('2026-04-30T10:00:05Z', ['11', '12']) },
		);
		const output = outputJson(await poll(ctx));

		expect(output?.map((record) => record.key)).toEqual(['13', '7']);
		expect(staticData).toEqual(state('2026-04-30T10:02:00Z', ['7']));
		const body = bodyOf(requests[0]);
		expect(body.filters).toEqual([{ $gte: { [MODIFIED]: '2026-04-30T10:00:05Z' } }]);
		expect(body.orderBy).toEqual([{ [MODIFIED]: 'asc' }, { key: 'asc' }]);
		expect(body.fields).toEqual([...new Set(['key', ...getObject(CUSTOMER)!.defaultFields])]);
		expect(body.start).toBe(1);
		expect(body.size).toBe(1002);
	});

	it('returns null and keeps the state when nothing is new', async () => {
		const before = state('2026-04-30T10:00:05Z', ['11']);
		const { ctx, staticData } = createPollContext(
			params(),
			[page([customer('11', '2026-04-30T10:00:05Z')])],
			{ staticData: { ...before } },
		);
		expect(await poll(ctx)).toBeNull();
		expect(staticData).toEqual(before);
	});

	it('pages with ia::meta.next until Max Records per Poll', async () => {
		const { ctx, staticData, requests } = createPollContext(
			params({ options: { maxRecords: 3 } }),
			[
				page([customer('1', '2026-04-30T10:00:05Z'), customer('2', '2026-04-30T10:01:00Z')], 3),
				page([customer('3', '2026-04-30T10:02:00Z'), customer('4', '2026-04-30T10:03:00Z')], 5),
			],
			{ staticData: state('2026-04-30T10:00:05Z', ['1']) },
		);
		const output = outputJson(await poll(ctx));

		expect(output?.map((record) => record.key)).toEqual(['2', '3', '4']);
		expect(requests).toHaveLength(2);
		expect(bodyOf(requests[0]).size).toBe(4);
		expect(bodyOf(requests[1]).start).toBe(3);
		expect(staticData).toEqual(state('2026-04-30T10:03:00Z', ['4']));
	});

	it('leaves the rest for the next poll', async () => {
		const { ctx, staticData } = createPollContext(
			params({ options: { maxRecords: 2 } }),
			[
				page([
					customer('2', '2026-04-30T10:01:00Z'),
					customer('3', '2026-04-30T10:01:00Z'),
					customer('4', '2026-04-30T10:01:00Z'),
				]),
			],
			{ staticData: state('2026-04-30T10:00:00Z', ['1']) },
		);
		const output = outputJson(await poll(ctx));
		expect(output?.map((record) => record.key)).toEqual(['2', '3']);
		expect(staticData).toEqual(state('2026-04-30T10:01:00Z', ['2', '3']));
	});

	it('reads the timestamp from a flat dotted field', async () => {
		const { ctx, staticData } = createPollContext(
			params(),
			[page([{ key: '2', [MODIFIED]: '2026-04-30T10:01:00Z' }])],
			{ staticData: state('2026-04-30T10:00:00Z', ['1']) },
		);
		expect(outputJson(await poll(ctx))).toEqual([{ key: '2', [MODIFIED]: '2026-04-30T10:01:00Z' }]);
		expect(staticData.mark).toBe('2026-04-30T10:01:00Z');
	});

	it('uses $gt after the mark when the ties were more than the cap', async () => {
		const { ctx, requests } = createPollContext(params(), [page([])], {
			staticData: state('2026-04-30T10:00:00Z', [], { afterMark: true }),
		});
		expect(await poll(ctx)).toBeNull();
		expect(bodyOf(requests[0]).filters).toEqual([{ $gt: { [MODIFIED]: '2026-04-30T10:00:00Z' } }]);
	});

	it('adds the Additional Fields and keeps the key and timestamp fields', async () => {
		const { ctx, requests } = createPollContext(
			params({
				module: 'anyObject',
				objectPath: '/accounts-receivable/customer/',
				options: { additionalFields: 'name, totalDue,,key' },
			}),
			[page([])],
			{ staticData: state('2026-04-30T10:00:00Z', []) },
		);
		await poll(ctx);
		expect(bodyOf(requests[0]).object).toBe(CUSTOMER);
		const fields = bodyOf(requests[0]).fields as string[];
		expect(fields).toEqual([
			...new Set(['key', ...getObject(CUSTOMER)!.defaultFields, MODIFIED, 'name', 'totalDue']),
		]);
		expect(fields).toContain('totalDue');
		expect(fields.filter((field) => field === 'key')).toHaveLength(1);
	});

	it('uses only the key, the timestamp and Additional Fields for an object path outside the catalog', async () => {
		const { ctx, requests } = createPollContext(
			params({
				module: 'anyObject',
				objectPath: 'example-app/example-object',
				options: { additionalFields: 'id' },
			}),
			[page([])],
			{ staticData: { ...state('m', []), object: 'example-app/example-object' } },
		);
		await poll(ctx);
		expect(bodyOf(requests[0]).fields).toEqual(['key', MODIFIED, 'id']);
	});

	it('normalizes the object path and accepts nested audit values', async () => {
		const { ctx, staticData, requests } = createPollContext(
			params({ module: 'anyObject', objectPath: '/objects/accounts-receivable/customer/' }),
			[page([{ key: '1', audit: { modifiedDateTime: '2026-04-30T10:00:00Z' } }])],
		);
		expect(await poll(ctx)).toBeNull();
		expect(bodyOf(requests[0]).object).toBe(CUSTOMER);
		expect(staticData).toEqual(state('2026-04-30T10:00:00Z', ['1']));
	});

	it('rejects an object path that is not valid', async () => {
		for (const objectPath of ['', 'customer', 'a/../b', 'a/b c']) {
			const { ctx } = createPollContext(params({ module: 'anyObject', objectPath }), []);
			await expect(poll(ctx)).rejects.toThrow(NodeOperationError);
		}
	});
});

describe('REST trigger: Filter (JSON)', () => {
	it('joins an array of filters with AND', async () => {
		const { ctx, requests } = createPollContext(
			params({ options: { restFilter: '[{ "$eq": { "status": "active" } }]' } }),
			[page([])],
			{ staticData: state('2026-04-30T10:00:00Z', []) },
		);
		await poll(ctx);
		expect(bodyOf(requests[0]).filters).toEqual([
			{ $gte: { [MODIFIED]: '2026-04-30T10:00:00Z' } },
			{ $eq: { status: 'active' } },
		]);
		expect(bodyOf(requests[0]).filterExpression).toBeUndefined();
	});

	it('applies the filter to the first poll too', async () => {
		const { ctx, requests } = createPollContext(
			params({
				options: {
					restFilter: {
						filters: [{ $eq: { status: 'active' } }, { $eq: { status: 'inactive' } }],
						filterExpression: '1 or 2',
						filterParameters: { includePrivate: true },
					},
				},
			}),
			[page([])],
		);
		await poll(ctx);
		expect(bodyOf(requests[0])).toMatchObject({
			filters: [FLOOR_FILTER, { $eq: { status: 'active' } }, { $eq: { status: 'inactive' } }],
			filterExpression: '1 and (2 or 3)',
			filterParameters: { includePrivate: true },
		});
	});

	it('moves the numbers of the user expression up by one', () => {
		const mark = { $gte: { [MODIFIED]: 'm' } };
		const user = {
			filters: [{ $eq: { a: 1 } }, { $eq: { b: 2 } }, { $eq: { c: 3 } }],
			filterExpression: '(1 and 2) or 3',
		};
		expect(mergeRestFilters(mark, user)).toEqual({
			filters: [mark, ...user.filters],
			filterExpression: '1 and ((2 and 3) or 4)',
		});
		expect(mergeRestFilters(mark, { ...user, filterExpression: 'or' })).toEqual({
			filters: [mark, ...user.filters],
			filterExpression: '1 and (2 or 3 or 4)',
		});
		expect(mergeRestFilters(mark, { ...user, filterExpression: 'AND' })).toEqual({
			filters: [mark, ...user.filters],
		});
		expect(mergeRestFilters(mark, undefined)).toEqual({ filters: [mark] });
		expect(mergeRestFilters(undefined, undefined)).toEqual({});
	});

	it('rejects a filter that is not valid', () => {
		const ctx = { getNode: () => ({ name: 'Sage Intacct Trigger' }) } as unknown as IPollFunctions;
		expect(parseRestFilterJson(ctx, '')).toBeUndefined();
		expect(parseRestFilterJson(ctx, '{}')).toBeUndefined();
		expect(() => parseRestFilterJson(ctx, '{')).toThrow(NodeOperationError);
		expect(() => parseRestFilterJson(ctx, '"text"')).toThrow(NodeOperationError);
		expect(() => parseRestFilterJson(ctx, '[1]')).toThrow(NodeOperationError);
		expect(() => parseRestFilterJson(ctx, '{ "filters": {} }')).toThrow(NodeOperationError);
		expect(() => parseRestFilterJson(ctx, '{ "filters": [], "filterExpression": 1 }')).toThrow(
			NodeOperationError,
		);
		expect(() => parseRestFilterJson(ctx, '{ "filters": [], "filterParameters": [] }')).toThrow(
			NodeOperationError,
		);
		expect(() => parseRestFilterJson(ctx, '{ "filter": [] }')).toThrow(NodeOperationError);
	});

	it('keeps filterParameters without filters', () => {
		const ctx = { getNode: () => ({ name: 'Sage Intacct Trigger' }) } as unknown as IPollFunctions;
		expect(parseRestFilterJson(ctx, '{ "filterParameters": { "includePrivate": true } }')).toEqual({
			filters: [],
			filterParameters: { includePrivate: true },
		});
		expect(parseRestFilterJson(ctx, '[]')).toBeUndefined();
	});
});

describe('REST trigger: manual mode', () => {
	it('returns the newest record and does not change the state', async () => {
		const before = state('2026-04-30T10:00:00Z', ['1']);
		const { ctx, staticData, requests } = createPollContext(
			params(),
			[page([customer('9', '2026-04-30T12:00:00Z')])],
			{ staticData: { ...before }, mode: 'manual' },
		);
		const output = outputJson(await poll(ctx));
		expect(output?.map((record) => record.key)).toEqual(['9']);
		expect(staticData).toEqual(before);
		expect(bodyOf(requests[0])).toMatchObject({
			filters: [FLOOR_FILTER],
			orderBy: [{ [MODIFIED]: 'desc' }, { key: 'desc' }],
			start: 1,
			size: 1,
		});
	});

	it('returns null when the object has no records', async () => {
		const { ctx, staticData } = createPollContext(params(), [page([])], { mode: 'manual' });
		expect(await poll(ctx)).toBeNull();
		expect(staticData).toEqual({});
	});
});

describe('REST trigger: errors', () => {
	it('returns a NodeApiError for an Intacct error and keeps the state', async () => {
		const before = state('2026-04-30T10:00:00Z', ['1']);
		const { ctx, staticData, httpRequestWithAuthentication } = createPollContext(params(), [], {
			staticData: { ...before },
		});
		httpRequestWithAuthentication.mockResolvedValueOnce({
			statusCode: 400,
			headers: {},
			body: { 'ia::result': { 'ia::error': { code: 'invalidRequest', message: 'Bad field' } } },
		} as never);
		await expect(poll(ctx)).rejects.toThrow('invalidRequest: Bad field');
		expect(staticData).toEqual(before);
	});
});
