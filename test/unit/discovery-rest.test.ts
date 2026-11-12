import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import {
	clearRestDiscoveryCache,
	flattenModel,
	getObjectModel,
} from '../../nodes/SageIntacct/discovery/rest';
import { getRestFieldOptions } from '../../nodes/SageIntacct/methods/restLoadOptions';
import {
	getRestRecordFields,
	requiredFieldPaths,
	toRestMapperType,
} from '../../nodes/SageIntacct/methods/restResourceMapping';
import { normalizeObjectPath, OBJECT_PATH_REGEX } from '../../nodes/SageIntacct/shared/restObject';
import { apiError, createRestLoadOptionsContext, customerModel, ok } from './rest-context';

beforeEach(() => clearRestDiscoveryCache());

const customer = { resource: 'accounts-receivable', object: 'accounts-receivable/customer' };

describe('flattenModel', () => {
	it('flattens fields, groups and references into dotted paths', () => {
		const model = flattenModel('accounts-receivable/customer', customerModel['ia::result']);
		expect(model.fields.map((field) => field.path)).toEqual([
			'key',
			'id',
			'name',
			'status',
			'creditLimit',
			'onHold',
			'activationDate',
			'audit.createdDateTime',
			'audit.modifiedDateTime',
			'contacts.primary.key',
			'contacts.primary.id',
			'term.key',
			'term.id',
			'term.name',
		]);
		expect(model.fields.find((field) => field.path === 'status')).toMatchObject({
			type: 'string',
			enum: ['active', 'inactive'],
			readOnly: false,
		});
		expect(model.fields.find((field) => field.path === 'term.id')).toMatchObject({
			reference: 'accounts-receivable/term',
		});
		expect(model.fields.find((field) => field.path === 'id')?.mutable).toBe(false);
		expect(model.lists).toEqual([
			{ name: 'contactList', object: 'accounts-receivable/customer-contact' },
		]);
		expect(model.httpMethods).toBe('OPTIONS,GET,POST,DELETE,PATCH');
	});

	it('accepts an empty list array and a missing result', () => {
		expect(flattenModel('x/y', { fields: {}, lists: [] })).toEqual({
			path: 'x/y',
			fields: [],
			lists: [],
		});
		expect(flattenModel('x/y', undefined).fields).toEqual([]);
	});
});

describe('getObjectModel', () => {
	it('reads the model once and keeps it for the credential and object', async () => {
		const { ctx, requests } = createRestLoadOptionsContext({}, [ok(customerModel)]);
		const first = await getObjectModel(ctx, 'accounts-receivable/customer');
		const second = await getObjectModel(ctx, 'accounts-receivable/customer');
		expect(second).toBe(first);
		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({
			method: 'GET',
			path: '/services/core/model',
			qs: { name: 'accounts-receivable/customer' },
			body: undefined,
		});
	});

	it('reads the model again after the cache is cleared', async () => {
		const { ctx, requests } = createRestLoadOptionsContext({}, [
			ok(customerModel),
			ok(customerModel),
		]);
		await getObjectModel(ctx, 'accounts-receivable/customer');
		clearRestDiscoveryCache();
		await getObjectModel(ctx, 'accounts-receivable/customer');
		expect(requests).toHaveLength(2);
	});

	it('does not keep a failed request', async () => {
		const { ctx, requests } = createRestLoadOptionsContext({}, [
			apiError(400, 'invalidRequest', 'Unknown object'),
			ok(customerModel),
		]);
		await expect(getObjectModel(ctx, 'accounts-receivable/customer')).rejects.toThrow(
			'invalidRequest',
		);
		await expect(getObjectModel(ctx, 'accounts-receivable/customer')).resolves.toBeDefined();
		expect(requests).toHaveLength(2);
	});

	it('expires the cache after 10 minutes', async () => {
		vi.useFakeTimers();
		try {
			const { ctx, requests } = createRestLoadOptionsContext({}, [
				ok(customerModel),
				ok(customerModel),
			]);
			await getObjectModel(ctx, 'accounts-receivable/customer');
			vi.advanceTimersByTime(10 * 60 * 1000 + 1);
			await getObjectModel(ctx, 'accounts-receivable/customer');
			expect(requests).toHaveLength(2);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('REST pickers and field mappers', () => {
	it('lists the model fields for the field pickers', async () => {
		const { ctx } = createRestLoadOptionsContext(customer, [ok(customerModel)]);
		const options = await getRestFieldOptions.call(ctx);
		expect(options[0]).toEqual({
			name: 'activationDate',
			value: 'activationDate',
			description: 'string, date',
		});
		expect(options.find((option) => option.value === 'key')?.description).toBe('string, read-only');
	});

	it('returns no options without an object', async () => {
		const { ctx, requests } = createRestLoadOptionsContext({ resource: 'accounts-receivable' }, []);
		expect(await getRestFieldOptions.call(ctx)).toEqual([]);
		expect(requests).toHaveLength(0);
	});

	it('builds the create fields with the required catalog fields first', async () => {
		const { ctx } = createRestLoadOptionsContext({ ...customer, operation: 'create' }, [
			ok(customerModel),
		]);
		const { fields } = await getRestRecordFields.call(ctx);
		const ids = fields.map((field) => field.id);
		expect(ids[0]).toBe('name');
		expect(fields[0]).toMatchObject({ required: true, removed: false });
		expect(ids).not.toContain('key');
		expect(ids).not.toContain('audit.createdDateTime');
		expect(ids).not.toContain('term.name');
		expect(ids).toContain('id');
		expect(ids).toContain('term.id');
		expect(fields.find((field) => field.id === 'status')).toMatchObject({
			type: 'options',
			options: [
				{ name: 'active', value: 'active' },
				{ name: 'inactive', value: 'inactive' },
			],
		});
		expect(fields.find((field) => field.id === 'activationDate')?.type).toBe('dateTime');
	});

	it('leaves out fields that cannot change for update', async () => {
		const { ctx } = createRestLoadOptionsContext({ ...customer, operation: 'update' }, [
			ok(customerModel),
		]);
		const { fields } = await getRestRecordFields.call(ctx);
		expect(fields.map((field) => field.id)).not.toContain('id');
		expect(fields.every((field) => !field.required)).toBe(true);
	});

	it('builds the create or update fields with id as the default match field', async () => {
		const { ctx } = createRestLoadOptionsContext({ ...customer, operation: 'upsert' }, [
			ok(customerModel),
		]);
		const { fields } = await getRestRecordFields.call(ctx);
		const byId = new Map(fields.map((field) => [field.id, field]));
		expect(byId.get('id')).toMatchObject({ canBeUsedToMatch: true, defaultMatch: true });
		expect(byId.get('name')).toMatchObject({
			required: true,
			canBeUsedToMatch: true,
			defaultMatch: false,
		});
		expect(byId.get('term.id')?.canBeUsedToMatch).toBe(true);
		expect(byId.has('key')).toBe(false);
	});

	it('reads the model of a custom object path that the user types', async () => {
		const { ctx, requests } = createRestLoadOptionsContext(
			{
				resource: 'accounts-payable',
				object: { __rl: true, mode: 'path', value: 'accounts-receivable/customer' },
				operation: 'create',
			},
			[ok(customerModel)],
		);
		await getRestRecordFields.call(ctx);
		expect(requests[0].qs).toEqual({ name: 'accounts-receivable/customer' });
	});

	it('maps model types to mapper types', () => {
		expect(toRestMapperType({ type: 'string', enum: ['a'] })).toBe('options');
		expect(toRestMapperType({ type: 'integer' })).toBe('number');
		expect(toRestMapperType({ type: 'boolean' })).toBe('boolean');
		expect(toRestMapperType({ type: 'string', format: 'date' })).toBe('dateTime');
		expect(toRestMapperType({ type: 'string', format: 'date-time' })).toBe('string');
		expect(toRestMapperType({ type: 'array' })).toBe('array');
	});

	it('marks the id of a required reference', () => {
		const fields = flattenModel('x/y', customerModel['ia::result']).fields;
		expect([...requiredFieldPaths(['name', 'term', 'missing'], fields)]).toEqual([
			'name',
			'term.id',
		]);
	});
});

describe('normalizeObjectPath', () => {
	it('accepts module/object paths and adds the custom object module', () => {
		expect(normalizeObjectPath(' accounts-receivable/customer ')).toBe(
			'accounts-receivable/customer',
		);
		expect(normalizeObjectPath('/objects/accounts-receivable/customer/')).toBe(
			'accounts-receivable/customer',
		);
		expect(normalizeObjectPath('my_object', true)).toBe('platform-apps/my_object');
	});

	it('rejects paths that are not valid', () => {
		expect(normalizeObjectPath('customer')).toBeUndefined();
		expect(normalizeObjectPath('a/b/c')).toBeUndefined();
		expect(normalizeObjectPath('a/../b')).toBeUndefined();
		expect(normalizeObjectPath('a/b?x=1')).toBeUndefined();
		expect(normalizeObjectPath('')).toBeUndefined();
		expect(normalizeObjectPath('my_object')).toBeUndefined();
	});

	it('reads the value of a locator object', () => {
		expect(normalizeObjectPath({ __rl: true, mode: 'path', value: 'company-config/class' })).toBe(
			'company-config/class',
		);
	});

	it('checks typed paths in the UI with the same rules', () => {
		const regex = new RegExp(OBJECT_PATH_REGEX);
		expect(regex.test('accounts-receivable/customer')).toBe(true);
		expect(regex.test('/objects/accounts-receivable/customer/')).toBe(true);
		expect(regex.test('customer')).toBe(false);
		expect(regex.test('a/b/c')).toBe(false);
	});
});
