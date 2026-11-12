import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import {
	clearDiscoveryCache,
	getObjectFields,
	listObjects,
	parseInspectRecords,
	parseLookupRecords,
	sortObjects,
	toFieldType,
	toFieldTypes,
} from '../../nodes/SageIntacct/discovery/xml';
import { resetStaleSessions } from '../../nodes/SageIntacct/transport/xml';
import {
	createLoadOptionsContext,
	customerLookup,
	failure,
	inspectAll,
	lookupData,
	response,
	result,
} from './xml-context';

beforeEach(() => {
	clearDiscoveryCache();
	resetStaleSessions();
});

describe('parseLookupRecords', () => {
	it('reads fields and relationships of the documented shape', async () => {
		const { ctx } = createLoadOptionsContext({}, [customerLookup]);
		const definition = await getObjectFields(ctx, 'CUSTOMER');

		expect(definition.object).toBe('CUSTOMER');
		expect(definition.fields).toHaveLength(8);
		expect(definition.fields[0]).toEqual({
			id: 'RECORDNO',
			label: 'Record number',
			description: 'Record number',
			required: false,
			readOnly: true,
			dataType: 'INTEGER',
			isCustom: false,
		});
		expect(definition.fields.find((entry) => entry.id === 'STATUS')?.validValues).toEqual([
			'active',
			'inactive',
		]);
		expect(definition.relationships).toEqual([
			{
				objectPath: 'DISPLAYCONTACT',
				objectName: 'CONTACT',
				label: 'Contact',
				relationshipType: 'MANY2ONE',
				relatedBy: 'DISPLAYCONTACTKEY',
			},
		]);
	});

	it('reads one field, one valid value and missing optional elements', async () => {
		const body = response(
			result(
				'lookup',
				'l1',
				lookupData(
					'VENDOR',
					'<Field><ID>VENDORID</ID><DATATYPE>text</DATATYPE><VALIDVALUES><VALIDVALUE>one</VALIDVALUE></VALIDVALUES></Field>',
				),
			),
		);
		const { ctx } = createLoadOptionsContext({}, [body]);
		const definition = await getObjectFields(ctx, 'VENDOR');

		expect(definition.fields).toEqual([
			{
				id: 'VENDORID',
				label: 'VENDORID',
				required: false,
				readOnly: false,
				dataType: 'TEXT',
				validValues: ['one'],
			},
		]);
		expect(definition.relationships).toEqual([]);
	});

	it('reads parsed records without the Type wrapper and skips fields without an ID', () => {
		const definition = parseLookupRecords(
			[
				{
					Type: {
						'@Name': 'GLBATCH',
						Fields: [{ Field: { ID: 'BATCH_DATE', DATATYPE: 'DATE', REQUIRED: 'true' } }, {}],
					},
				},
			],
			'GLBATCH',
		);
		expect(definition.object).toBe('GLBATCH');
		expect(definition.fields).toEqual([
			{ id: 'BATCH_DATE', label: 'BATCH_DATE', required: true, readOnly: false, dataType: 'DATE' },
		]);
	});

	it('returns no fields for an empty result', () => {
		expect(parseLookupRecords([], 'CUSTOMER')).toEqual({
			object: 'CUSTOMER',
			fields: [],
			relationships: [],
		});
	});
});

describe('parseInspectRecords', () => {
	it('reads the attribute form and the child element form', () => {
		expect(
			parseInspectRecords([
				{ '@typename': 'CUSTOMER', '#text': 'Customer' },
				{ Name: 'VENDOR', Label: 'Vendor' },
				{ '@typename': 'GLBATCH' },
				{ type: 'no name' },
				{ '@typename': 'CUSTOMER', '#text': 'Duplicate' },
			]),
		).toEqual([
			{ name: 'CUSTOMER', label: 'Customer' },
			{ name: 'VENDOR', label: 'Vendor' },
			{ name: 'GLBATCH', label: 'GLBATCH' },
		]);
	});

	it('reads nested type elements', () => {
		expect(
			parseInspectRecords([
				{
					type: [
						{ '@typename': 'CUSTOMER', '#text': 'Customer' },
						{ '@typename': 'VENDOR', '#text': 'Vendor' },
					],
				},
			]),
		).toEqual([
			{ name: 'CUSTOMER', label: 'Customer' },
			{ name: 'VENDOR', label: 'Vendor' },
		]);
	});
});

describe('sortObjects', () => {
	it('puts standard objects first, then sorts by label and name', () => {
		expect(
			sortObjects([
				{ name: 'VENDOR', label: 'Vendor' },
				{ name: 'B', label: 'Account' },
				{ name: 'A', label: 'Account' },
			]).map((object) => object.name),
		).toEqual(['VENDOR', 'A', 'B']);
	});
});

describe('toFieldTypes', () => {
	it('maps Intacct data types to field types', () => {
		expect(
			[
				'INTEGER',
				'DECIMAL',
				'CURRENCY',
				'PERCENT',
				'NUMBER',
				'BOOLEAN',
				'DATE',
				'TIMESTAMP',
				'TEXT',
				'ENUM',
				'unknown',
			].map(toFieldType),
		).toEqual([
			'number',
			'number',
			'number',
			'number',
			'number',
			'boolean',
			'date',
			'datetime',
			'string',
			'string',
			'string',
		]);
		expect(
			toFieldTypes([
				{ id: 'RECORDNO', label: '', required: false, readOnly: true, dataType: 'INTEGER' },
				{ id: 'WHENMODIFIED', label: '', required: false, readOnly: true, dataType: 'TIMESTAMP' },
			]),
		).toEqual({ RECORDNO: 'number', WHENMODIFIED: 'datetime' });
	});
});

describe('discovery cache', () => {
	it('sends one lookup for each object and document type', async () => {
		const { ctx, bodies } = createLoadOptionsContext({}, [
			customerLookup,
			customerLookup,
			customerLookup,
		]);
		await getObjectFields(ctx, 'CUSTOMER');
		await getObjectFields(ctx, 'CUSTOMER');
		await getObjectFields(ctx, 'SODOCUMENT', 'Sales Order');
		await getObjectFields(ctx, 'SODOCUMENT', 'Sales Order');

		expect(bodies).toHaveLength(2);
		expect(bodies[0]).toContain('<lookup><object>CUSTOMER</object></lookup>');
		expect(bodies[1]).toContain('<docparid>Sales Order</docparid>');

		clearDiscoveryCache();
		await getObjectFields(ctx, 'CUSTOMER');
		expect(bodies).toHaveLength(3);
	});

	it('keeps a separate entry for each company and entity of the credential', async () => {
		const { ctx, bodies } = createLoadOptionsContext({}, [
			customerLookup,
			customerLookup,
			customerLookup,
		]);
		const credentials = {
			companyId: 'My Company',
			entityType: 'topLevel',
			locationId: '',
			maxConcurrentRequests: 2,
		};
		ctx.getCredentials = vi.fn(async () => ({ ...credentials }));

		await getObjectFields(ctx, 'CUSTOMER');
		credentials.entityType = 'location';
		credentials.locationId = '10.100';
		await getObjectFields(ctx, 'CUSTOMER');
		credentials.companyId = 'My Other Company';
		await getObjectFields(ctx, 'CUSTOMER');
		await getObjectFields(ctx, 'CUSTOMER');

		expect(bodies).toHaveLength(3);
	});

	it('does not keep a failed lookup', async () => {
		const { ctx, bodies } = createLoadOptionsContext({}, [
			response(failure('lookup', 'l1', 'BL01001973', 'Object definition not found')),
			customerLookup,
		]);
		await expect(getObjectFields(ctx, 'CUSTOMER')).rejects.toThrow(/lookup/);
		await expect(getObjectFields(ctx, 'CUSTOMER')).resolves.toMatchObject({ object: 'CUSTOMER' });
		expect(bodies).toHaveLength(2);
	});

	it('expires entries after 10 minutes', async () => {
		vi.useFakeTimers();
		try {
			const { ctx, bodies } = createLoadOptionsContext({}, [customerLookup, customerLookup]);
			await getObjectFields(ctx, 'CUSTOMER');
			vi.advanceTimersByTime(9 * 60 * 1000);
			await getObjectFields(ctx, 'CUSTOMER');
			expect(bodies).toHaveLength(1);
			vi.advanceTimersByTime(2 * 60 * 1000);
			await getObjectFields(ctx, 'CUSTOMER');
			expect(bodies).toHaveLength(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('lists objects with inspect and caches them', async () => {
		const { ctx, bodies } = createLoadOptionsContext({}, [
			inspectAll([
				['VENDOR', 'Vendor'],
				['CUSTOMER', 'Customer'],
			]),
		]);
		expect(await listObjects(ctx)).toEqual([
			{ name: 'CUSTOMER', label: 'Customer' },
			{ name: 'VENDOR', label: 'Vendor' },
		]);
		await listObjects(ctx);
		expect(bodies).toHaveLength(1);
		expect(bodies[0]).toContain('<inspect><object>*</object></inspect>');
	});
});
