import type { IDataObject } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import {
	clearReferenceCache,
	toDimensionPaths,
	toReferenceOptions,
} from '../../nodes/SageIntacct/discovery/references';
import { clearRestDiscoveryCache } from '../../nodes/SageIntacct/discovery/rest';
import { getRestRecordFields } from '../../nodes/SageIntacct/methods/restResourceMapping';
import { apiError, createRestLoadOptionsContext, ok, queryPage } from './rest-context';

beforeEach(() => {
	clearRestDiscoveryCache();
	clearReferenceCache();
});

const reference = (apiObject: string) => ({
	apiObject,
	fields: {
		key: { type: 'string', readOnly: false, mutable: true },
		id: { type: 'string', readOnly: false, mutable: true },
	},
});

/** A synthetic invoice model with two standard dimensions. */
const invoiceModel = (refs: IDataObject) =>
	ok({
		'ia::result': {
			fields: { memo: { type: 'string', readOnly: false, mutable: true } },
			groups: {
				dimensions: {
					refs: {
						department: reference('company-config/department'),
						location: reference('company-config/location'),
						...refs,
					},
				},
			},
		},
	});

const invoice = {
	resource: 'accounts-receivable',
	object: 'accounts-receivable/invoice',
	operation: 'create',
};

describe('Reference values in the field mapper', () => {
	it('lists the values of a small dimension and leaves a large one as text', async () => {
		const { ctx, requests } = createRestLoadOptionsContext(invoice, [
			invoiceModel({}),
			queryPage([
				{ id: '100', name: 'Sales' },
				{ id: '200', name: 'Support' },
			]),
			queryPage([{ id: 'L1', name: 'Main' }], 201),
		]);
		const { fields } = await getRestRecordFields.call(ctx);
		expect(fields.find((field) => field.id === 'dimensions.department.id')).toMatchObject({
			type: 'options',
			options: [
				{ name: 'Sales (100)', value: '100' },
				{ name: 'Support (200)', value: '200' },
			],
		});
		expect(fields.find((field) => field.id === 'dimensions.location.id')?.type).toBe('string');
		expect(fields.find((field) => field.id === 'dimensions.department.key')?.type).toBe('string');
		expect(requests.map((request) => request.path)).toEqual([
			'/services/core/model',
			'/services/core/query',
			'/services/core/query',
		]);
		expect(requests[1].body).toEqual({
			object: 'company-config/department',
			fields: ['id', 'name'],
			orderBy: [{ id: 'asc' }],
			start: 1,
			size: 200,
		});
	});

	it('keeps the values for 10 minutes', async () => {
		const { ctx, requests } = createRestLoadOptionsContext(invoice, [
			invoiceModel({}),
			queryPage([{ id: '100', name: 'Sales' }]),
			queryPage([{ id: 'L1', name: 'Main' }]),
		]);
		await getRestRecordFields.call(ctx);
		await getRestRecordFields.call(ctx);
		expect(requests).toHaveLength(3);
	});

	it('reads the dimension list once for other dimensions, also when it fails', async () => {
		const { ctx, requests } = createRestLoadOptionsContext(invoice, [
			invoiceModel({ customer: reference('accounts-receivable/customer') }),
			ok({
				'ia::result': [
					{ dimensionName: 'DEPARTMENT', dimensionEndpoint: '/objects/company-config/department' },
					{ dimensionName: 'CUSTOMER', dimensionEndpoint: '/objects/accounts-receivable/customer' },
				],
			}),
			queryPage([{ id: '100', name: 'Sales' }]),
			apiError(403, 'forbidden', 'No permission'),
			queryPage([{ id: 'C-0001', name: 'Example Customer' }]),
		]);
		const { fields } = await getRestRecordFields.call(ctx);
		expect(requests[1]).toMatchObject({
			method: 'GET',
			path: '/services/company-config/dimensions/list',
		});
		expect(fields.find((field) => field.id === 'dimensions.location.id')?.type).toBe('string');
		expect(fields.find((field) => field.id === 'dimensions.customer.id')).toMatchObject({
			type: 'options',
			options: [{ name: 'Example Customer (C-0001)', value: 'C-0001' }],
		});
	});

	it('loads nothing with Load Reference Values off', async () => {
		const { ctx, requests } = createRestLoadOptionsContext(
			{ ...invoice, restOptions: { loadReferenceValues: false } },
			[invoiceModel({})],
		);
		const { fields } = await getRestRecordFields.call(ctx);
		expect(fields.find((field) => field.id === 'dimensions.department.id')?.type).toBe('string');
		expect(requests).toHaveLength(1);
	});

	it('reads dimension paths and options', () => {
		expect(
			toDimensionPaths([
				{ dimensionEndpoint: '/objects/company-config/class' },
				{ dimensionEndpoint: 'bad' },
				'text',
			]),
		).toEqual(['company-config/class']);
		expect(toDimensionPaths({})).toEqual([]);
		expect(toReferenceOptions([{ id: 'A' }, { id: '' }, { id: 'B', name: 'B' }], 'name')).toEqual([
			{ name: 'A', value: 'A' },
			{ name: 'B', value: 'B' },
		]);
	});
});
