import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import type { INodeProperties } from 'n8n-workflow';

import { getModules, getObject } from '../../nodes/SageIntacct/catalog';
import { clearRestDiscoveryCache } from '../../nodes/SageIntacct/discovery/rest';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import {
	buildConditionFilters,
	buildQueryFilter,
	FILTER_OPERATORS,
} from '../../nodes/SageIntacct/shared/restQuery';
import { expandDotted } from '../../nodes/SageIntacct/shared/restValues';
import { toIsoDate } from '../../nodes/SageIntacct/shared/values';
import { apiError, createRestExecuteContext, customerModel, ok, queryPage } from './rest-context';

beforeEach(() => clearRestDiscoveryCache());

const node = new SageIntacct();
const customer = {
	authentication: 'oAuth2',
	resource: 'accounts-receivable',
	object: 'accounts-receivable/customer',
};
const customerDefaults = getObject('accounts-receivable/customer')?.defaultFields ?? [];

async function run(
	parameters: Array<Record<string, unknown>>,
	responses: Parameters<typeof createRestExecuteContext>[1],
	options: Parameters<typeof createRestExecuteContext>[2] = {},
) {
	const { ctx, requests } = createRestExecuteContext(parameters, responses, options);
	const [output] = await node.execute.call(ctx);
	return { output, requests };
}

describe('REST description', () => {
	const properties = node.description.properties;

	it('uses OAuth2 as the first and default authentication', () => {
		const authentication = properties.find((property) => property.name === 'authentication');
		expect(authentication?.default).toBe('oAuth2');
		expect(authentication?.options?.[0]).toEqual({ name: 'OAuth2', value: 'oAuth2' });
		expect(node.description.credentials?.[0]).toMatchObject({ name: 'sageIntacctOAuth2Api' });
	});

	it('lists one resource for each module plus Attachment, Custom Object, Document, Payment, Project Setup and Service', () => {
		const resource = properties.find(
			(property) =>
				property.name === 'resource' &&
				property.displayOptions?.show?.authentication?.includes('oAuth2'),
		);
		const values = (resource?.options ?? []).map((option) => (option as { value: string }).value);
		expect(values).toHaveLength(getModules().length + 6);
		expect(values).toContain('attachment');
		expect(values).toContain('customObject');
		expect(values).toContain('document');
		expect(values).toContain('projectSetup');
		expect(values).toContain('service');
		expect(values).toContain('payment');
		const names = (resource?.options ?? []).map((option) => option.name);
		expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
		expect(values).toContain(resource?.default);
	});

	it('has one object locator for the modules and one for Custom Object', () => {
		const objectProperties = properties.filter(
			(property) =>
				property.name === 'object' &&
				!property.displayOptions?.show?.resource?.includes('document') &&
				!property.displayOptions?.show?.resource?.includes('attachment'),
		);
		expect(objectProperties).toHaveLength(2);
		const [modules, custom] = objectProperties as INodeProperties[];
		expect(modules.displayOptions?.show?.resource).toEqual(
			getModules().map((module) => module.key),
		);
		expect(custom.displayOptions?.show?.resource).toEqual(['customObject']);
		for (const property of objectProperties) {
			expect(property.type).toBe('resourceLocator');
			expect(property.modes?.map((mode) => mode.name)).toEqual(['list', 'path']);
		}
		expect(modules.modes?.[0].typeOptions?.searchListMethod).toBe('searchRestObjects');
		expect(custom.modes?.[0].typeOptions?.searchListMethod).toBe('searchRestCustomObjects');
	});

	it('has the operations in alphabetical order', () => {
		const operation = properties.find(
			(property) =>
				property.name === 'operation' &&
				property.displayOptions?.show?.resource?.includes('accounts-receivable'),
		);
		expect(operation?.options?.map((option) => option.name)).toEqual([
			'Create',
			'Create or Update',
			'Delete',
			'Get',
			'Get Many',
			'Run Action',
			'Update',
		]);
	});

	it('uses the same type for properties with the same name', () => {
		const types = new Map<string, string>();
		for (const property of properties) {
			const known = types.get(property.name);
			if (known) expect(`${property.name}:${property.type}`).toBe(`${property.name}:${known}`);
			types.set(property.name, property.type);
		}
	});

	it('keeps the description size reasonable', () => {
		expect(JSON.stringify(node.description).length).toBeLessThan(400_000);
	});
});

describe('Get', () => {
	it('queries the default fields by key', async () => {
		const record = { key: '10', id: 'C-0001', name: 'Example Customer' };
		const { output, requests } = await run(
			[{ ...customer, operation: 'get', key: { __rl: true, mode: 'list', value: '10' } }],
			[queryPage([record])],
		);
		expect(output).toEqual([{ json: record, pairedItem: { item: 0 } }]);
		expect(requests[0]).toMatchObject({ method: 'POST', path: '/services/core/query' });
		expect(requests[0].body).toEqual({
			object: 'accounts-receivable/customer',
			fields: customerDefaults,
			filters: [{ $eq: { key: '10' } }],
			start: 1,
			size: 1,
		});
	});

	it('adds the additional fields without duplicates', async () => {
		const { requests } = await run(
			[
				{
					...customer,
					operation: 'get',
					key: { __rl: true, mode: 'id', value: 'C-0001' },
					restOptions: { additionalFields: 'creditLimit, key, term.id' },
				},
			],
			[queryPage([{ key: '10' }])],
		);
		const body = requests[0].body as { fields: string[]; filters: unknown[] };
		expect(body.fields).toEqual([...customerDefaults, 'creditLimit', 'term.id']);
		expect(body.filters).toEqual([{ $eq: { id: 'C-0001' } }]);
	});

	it('reads the full record by key with Return All Fields', async () => {
		const record = { key: '10', id: 'C-0001', audit: { createdBy: '1' } };
		const { output, requests } = await run(
			[{ ...customer, operation: 'get', key: '10', restOptions: { returnAllFields: true } }],
			[ok({ 'ia::result': record })],
		);
		expect(output[0].json).toEqual(record);
		expect(requests).toEqual([
			expect.objectContaining({ method: 'GET', path: '/objects/accounts-receivable/customer/10' }),
		]);
	});

	it('finds the key by ID and then reads the full record', async () => {
		const { requests } = await run(
			[
				{
					...customer,
					operation: 'get',
					key: { __rl: true, mode: 'id', value: 'C-0001' },
					restOptions: { returnAllFields: true },
				},
			],
			[queryPage([{ key: '10' }]), ok({ 'ia::result': { key: '10' } })],
		);
		expect((requests[0].body as { fields: string[] }).fields).toEqual(['key']);
		expect(requests[1].path).toBe('/objects/accounts-receivable/customer/10');
	});

	it('fails when no record matches', async () => {
		await expect(
			run([{ ...customer, operation: 'get', key: '99' }], [queryPage([])]),
		).rejects.toThrow('No accounts-receivable/customer record was found with key "99"');
	});

	it('uses the model fields as defaults for an object that the catalog does not list', async () => {
		const { requests } = await run(
			[
				{
					authentication: 'oAuth2',
					resource: 'customObject',
					object: { __rl: true, mode: 'path', value: 'example_object' },
					operation: 'get',
					key: '1',
				},
			],
			[ok(customerModel), queryPage([{ key: '1' }])],
		);
		expect(requests[0].qs).toEqual({ name: 'platform-apps/example_object' });
		expect(requests[1].body).toMatchObject({
			object: 'platform-apps/example_object',
			fields: ['key', 'id', 'name', 'status'],
		});
	});
});

describe('Get Many', () => {
	const records = (from: number, count: number) =>
		Array.from({ length: count }, (_, index) => ({ key: String(from + index) }));

	it('pages with start and size until the limit', async () => {
		const { output, requests } = await run(
			[{ ...customer, operation: 'getMany', returnAll: false, limit: 3 }],
			[queryPage(records(1, 3), 4)],
		);
		expect(output).toHaveLength(3);
		expect(requests[0].body).toMatchObject({ start: 1, size: 3 });
	});

	it.each([0, -1, 2.5, 'abc', ''])('rejects the Limit %j without a request', async (limit) => {
		const { ctx, requests } = createRestExecuteContext(
			[{ ...customer, operation: 'getMany', returnAll: false, limit }],
			[queryPage(records(1, 1))],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'The Limit must be a whole number of 1 or more',
		);
		expect(requests).toHaveLength(0);
	});

	it('follows ia::meta.next with Return All', async () => {
		const { output, requests } = await run(
			[{ ...customer, operation: 'getMany', returnAll: true }],
			[
				queryPage(records(1, 2), 3),
				queryPage(records(3, 2), 5, 3),
				queryPage(records(5, 1), null, 5),
			],
		);
		expect(output.map((item) => item.json.key)).toEqual(['1', '2', '3', '4', '5']);
		expect(requests.map((request) => (request.body as { start: number }).start)).toEqual([1, 3, 5]);
		expect((requests[0].body as { size: number }).size).toBe(4000);
		expect(
			output.every((item) => item.pairedItem && (item.pairedItem as { item: number }).item === 0),
		).toBe(true);
	});

	it('builds conditions, match any, sort and filter parameters', async () => {
		const { requests } = await run(
			[
				{
					...customer,
					operation: 'getMany',
					returnAll: false,
					limit: 50,
					restFilters: {
						conditions: [
							{
								field: { __rl: true, mode: 'list', value: 'status' },
								operator: '$eq',
								value: { __rl: true, mode: 'list', value: 'active' },
							},
							{
								field: { __rl: true, mode: 'name', value: 'totalDue' },
								operator: '$between',
								value: { __rl: true, mode: 'value', value: '1, 1000' },
							},
							{ field: 'onHold', operator: '$eq', value: 'false' },
						],
					},
					restOptions: {
						filterMatch: 'or',
						sort: {
							rules: [
								{ field: { __rl: true, mode: 'list', value: 'name' }, direction: 'desc' },
								{ field: { __rl: true, mode: 'list', value: '' }, direction: 'asc' },
							],
						},
						additionalFieldNames: 'creditLimit, name',
						caseSensitive: false,
						includePrivate: true,
						asOfDate: '2026-03-31T00:00:00',
					},
				},
			],
			[queryPage([])],
		);
		expect(requests[0].body).toEqual({
			object: 'accounts-receivable/customer',
			fields: [...new Set([...customerDefaults, 'creditLimit', 'name'])],
			filters: [
				{ $eq: { status: 'active' } },
				{ $between: { totalDue: ['1', '1000'] } },
				{ $eq: { onHold: false } },
			],
			filterExpression: 'or',
			filterParameters: {
				caseSensitiveComparison: false,
				includePrivate: true,
				asOfDate: '2026-03-31',
			},
			orderBy: [{ name: 'desc' }],
			start: 1,
			size: 50,
		});
	});

	it('uses Filter (JSON) instead of the conditions', async () => {
		const { requests } = await run(
			[
				{
					...customer,
					operation: 'getMany',
					limit: 10,
					restFilters: { conditions: [{ field: 'status', operator: '$eq', value: 'active' }] },
					restOptions: {
						filterJson:
							'{"filters": [{"$in": {"id": ["C-0001", "C-0002"]}}, {"$eq": {"status": "active"}}], "filterExpression": "1 and 2"}',
					},
				},
			],
			[queryPage([])],
		);
		expect(requests[0].body).toMatchObject({
			filters: [{ $in: { id: ['C-0001', 'C-0002'] } }, { $eq: { status: 'active' } }],
			filterExpression: '1 and 2',
		});
	});

	it('merges the filterParameters of Filter (JSON) under the options', async () => {
		const { requests } = await run(
			[
				{
					...customer,
					operation: 'getMany',
					limit: 10,
					restOptions: {
						includePrivate: true,
						filterJson:
							'{"filters": [{"$eq": {"status": "active"}}], "filterParameters": {"includePrivate": false, "asOfDate": "2026-01-31"}}',
					},
				},
			],
			[queryPage([])],
		);
		expect(requests[0].body).toMatchObject({
			filters: [{ $eq: { status: 'active' } }],
			filterParameters: { includePrivate: true, asOfDate: '2026-01-31' },
		});
	});

	it('returns all model fields with Return All Fields', async () => {
		const { requests } = await run(
			[{ ...customer, operation: 'getMany', limit: 5, restOptions: { returnAllFields: true } }],
			[ok(customerModel), queryPage([])],
		);
		expect((requests[1].body as { fields: string[] }).fields).toContain('audit.modifiedDateTime');
		expect((requests[1].body as { fields: string[] }).fields).toContain('term.id');
	});

	it('rejects Filter (JSON) that is not valid', async () => {
		await expect(
			run(
				[{ ...customer, operation: 'getMany', limit: 5, restOptions: { filterJson: '{"a": 1}' } }],
				[],
			),
		).rejects.toThrow('The "Filter (JSON)" value is not valid');
	});
});

describe('filter building', () => {
	it('lists the documented operators', () => {
		expect(FILTER_OPERATORS.map((operator) => operator.value).sort()).toEqual(
			[
				'$between',
				'$contains',
				'$endsWith',
				'$eq',
				'$gt',
				'$gte',
				'$has',
				'$in',
				'$lt',
				'$lte',
				'$ne',
				'$notBetween',
				'$notContains',
				'$notEndsWith',
				'$notIn',
				'$notStartsWith',
				'$startsWith',
			].sort(),
		);
	});

	it('splits lists and keeps JSON arrays', () => {
		expect(
			buildConditionFilters([
				{ field: 'id', operator: '$in', value: 'C-0001, C-0002' },
				{ field: 'id', operator: '$notIn', value: '["C-0003"]' },
			]),
		).toEqual([{ $in: { id: ['C-0001', 'C-0002'] } }, { $notIn: { id: ['C-0003'] } }]);
	});

	it('uses a custom filter expression and rejects a wrong range', () => {
		expect(
			buildQueryFilter(
				[
					{ field: 'a', operator: '$eq', value: '1' },
					{ field: 'b', operator: '$eq', value: '2' },
				],
				'and',
				'1 or 2',
			)?.filterExpression,
		).toBe('1 or 2');
		expect(buildQueryFilter([{ field: 'a', operator: '$eq', value: '1' }], 'or')).toEqual({
			filters: [{ $eq: { a: '1' } }],
		});
		expect(() => buildConditionFilters([{ field: 'a', operator: '$between', value: '1' }])).toThrow(
			'two values',
		);
		expect(() => buildConditionFilters([{ field: '', operator: '$eq', value: '1' }])).toThrow(
			'Set the field',
		);
	});
});

describe('Create and Update', () => {
	const mapper = (
		value: Record<string, unknown>,
		schema: Array<{ id: string; type: string }> = [],
	) => ({
		mappingMode: 'defineBelow',
		value,
		schema,
	});

	it('expands dotted fields, converts dates and merges the additional JSON', async () => {
		const { output, requests } = await run(
			[
				{
					...customer,
					operation: 'create',
					restFields: mapper(
						{
							id: 'C-0001',
							name: 'Example Customer',
							'term.id': 'N30',
							activationDate: '2026-01-31T00:00:00',
							status: '',
						},
						[{ id: 'activationDate', type: 'dateTime' }],
					),
					restOptions: {
						additionalFieldsJson:
							'{"term": {"key": "3"}, "contacts": {"primary": {"id": "Example Customer"}}}',
					},
				},
			],
			[
				ok(
					{
						'ia::result': {
							key: '10',
							id: 'C-0001',
							href: '/objects/accounts-receivable/customer/10',
						},
					},
					201,
				),
			],
		);
		expect(requests[0]).toMatchObject({
			method: 'POST',
			path: '/objects/accounts-receivable/customer',
		});
		expect(requests[0].body).toEqual({
			id: 'C-0001',
			name: 'Example Customer',
			term: { id: 'N30', key: '3' },
			activationDate: '2026-01-31',
			contacts: { primary: { id: 'Example Customer' } },
		});
		expect(output[0].json).toEqual({
			key: '10',
			id: 'C-0001',
			href: '/objects/accounts-receivable/customer/10',
		});
	});

	it('maps input data automatically with the mapper schema', async () => {
		const { requests } = await run(
			[
				{
					...customer,
					operation: 'create',
					restFields: {
						mappingMode: 'autoMapInputData',
						value: null,
						schema: [
							{ id: 'name', type: 'string' },
							{ id: 'term.id', type: 'string' },
						],
					},
				},
			],
			[ok({ 'ia::result': { key: '10' } }, 201)],
			{ inputs: [{ name: 'Example Customer', term: { id: 'N30' }, other: 'x' }] },
		);
		expect(requests[0].body).toEqual({ name: 'Example Customer', term: { id: 'N30' } });
	});

	it('updates by key and reads the full record when asked', async () => {
		const { output, requests } = await run(
			[
				{
					...customer,
					operation: 'update',
					key: '10',
					restFields: mapper({ name: 'Example Customer' }),
					restOptions: { returnFullRecord: true },
				},
			],
			[
				ok({ 'ia::result': { key: '10' } }),
				ok({ 'ia::result': { key: '10', name: 'Example Customer' } }),
			],
		);
		expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
			'PATCH /objects/accounts-receivable/customer/10',
			'GET /objects/accounts-receivable/customer/10',
		]);
		expect(output[0].json).toEqual({ key: '10', name: 'Example Customer' });
	});

	it('fails without fields', async () => {
		await expect(
			run([{ ...customer, operation: 'create', restFields: mapper({}) }], []),
		).rejects.toThrow('Set at least one field');
	});

	it('converts date values', () => {
		expect(toIsoDate('2026-02-28T13:00:00.000+01:00')).toBe('2026-02-28');
		expect(toIsoDate(new Date(2026, 1, 28))).toBe('2026-02-28');
		expect(toIsoDate(new Date(2026, 1, 28, 23, 30))).toBe('2026-02-28');
		expect(toIsoDate(new Date(2026, 1, 28, 0, 30))).toBe('2026-02-28');
		expect(toIsoDate({ toISODate: () => '2026-02-28' })).toBe('2026-02-28');
		expect(toIsoDate('28/02/2026')).toBeUndefined();
		expect(() => expandDotted({ '__proto__.x': 1 })).toThrow();
	});
});

describe('Delete', () => {
	it('deletes by key and returns the key', async () => {
		const { output, requests } = await run(
			[{ ...customer, operation: 'delete', key: '10' }],
			[{ statusCode: 204, body: '' }],
		);
		expect(requests[0]).toMatchObject({
			method: 'DELETE',
			path: '/objects/accounts-receivable/customer/10',
		});
		expect(output[0].json).toEqual({ deleted: true, key: '10' });
	});
});

describe('operation checks and errors', () => {
	it('rejects an operation that the catalog object does not support', async () => {
		expect(getObject('accounts-payable/payment-detail')?.operations).toEqual(['get', 'getMany']);
		await expect(
			run(
				[
					{
						authentication: 'oAuth2',
						resource: 'accounts-payable',
						object: 'accounts-payable/payment-detail',
						operation: 'delete',
						key: '1',
					},
				],
				[],
			),
		).rejects.toThrow(/does not support the operation "Delete"/);
	});

	it('accepts a typed path of any module and checks it against the catalog', async () => {
		const { requests } = await run(
			[
				{
					...customer,
					resource: 'accounts-payable',
					object: { __rl: true, mode: 'path', value: '/objects/accounts-receivable/customer/' },
					operation: 'delete',
					key: '1',
				},
			],
			[{ statusCode: 204, body: '' }],
		);
		expect(requests[0]).toMatchObject({
			method: 'DELETE',
			path: '/objects/accounts-receivable/customer/1',
		});
		await expect(
			run(
				[
					{
						...customer,
						object: { __rl: true, mode: 'path', value: 'accounts-payable/payment-detail' },
						operation: 'delete',
						key: '1',
					},
				],
				[],
			),
		).rejects.toThrow(/does not support the operation "Delete"/);
	});

	it('rejects an empty or invalid object path', async () => {
		await expect(
			run([{ ...customer, object: '', operation: 'get', key: '1' }], []),
		).rejects.toThrow('Select an object');
		await expect(
			run([{ ...customer, object: 'customer', operation: 'get', key: '1' }], []),
		).rejects.toThrow('The object path "customer" is not valid');
	});

	it('returns the error with pairedItem and goes on with Continue On Fail', async () => {
		const { output } = await run(
			[
				{ ...customer, operation: 'get', key: '10', restOptions: { returnAllFields: true } },
				{ ...customer, operation: 'get', key: '11', restOptions: { returnAllFields: true } },
			],
			[apiError(404, 'notFound', 'Record not found'), ok({ 'ia::result': { key: '11' } })],
			{ continueOnFail: true },
		);
		expect(output).toEqual([
			{
				json: expect.objectContaining({ error: expect.stringContaining('notFound') }),
				pairedItem: { item: 0 },
			},
			{ json: { key: '11' }, pairedItem: { item: 1 } },
		]);
	});
});
