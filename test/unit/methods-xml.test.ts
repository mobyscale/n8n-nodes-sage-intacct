import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { clearDiscoveryCache } from '../../nodes/SageIntacct/discovery/xml';
import {
	searchXmlFields,
	searchXmlFilterValues,
	searchXmlObjects,
} from '../../nodes/SageIntacct/methods/xmlListSearch';
import { getXmlFieldOptions } from '../../nodes/SageIntacct/methods/xmlLoadOptions';
import {
	getXmlRecordFields,
	toMapperType,
} from '../../nodes/SageIntacct/methods/xmlResourceMapping';
import { resetStaleSessions } from '../../nodes/SageIntacct/transport/xml';
import {
	createLoadOptionsContext,
	customerLookup,
	field,
	inspectAll,
	locator,
	lookupData,
	response,
	result,
} from './xml-context';

beforeEach(() => {
	clearDiscoveryCache();
	resetStaleSessions();
});

const manyObjects = Array.from({ length: 120 }, (_, index): [string, string] => {
	const number = String(index).padStart(3, '0');
	return [`OBJECT${number}`, `Object ${number}`];
});

describe('searchXmlObjects', () => {
	it('pages 50 objects at a time with an offset token', async () => {
		const { ctx, bodies } = createLoadOptionsContext({}, [inspectAll(manyObjects)]);

		const first = await searchXmlObjects.call(ctx);
		expect(first.results).toHaveLength(50);
		expect(first.results[0]).toEqual({ name: 'Object 000 (OBJECT000)', value: 'OBJECT000' });
		expect(first.paginationToken).toBe('50');

		const last = await searchXmlObjects.call(ctx, undefined, '100');
		expect(last.results).toHaveLength(20);
		expect(last.paginationToken).toBeUndefined();
		expect(bodies).toHaveLength(1);
	});

	it('filters by name or label without regard to case', async () => {
		const { ctx } = createLoadOptionsContext({}, [
			inspectAll([
				['CUSTOMER', 'Customer'],
				['VENDOR', 'Vendor'],
				['GLBATCH', 'Journal Entry'],
			]),
		]);
		expect((await searchXmlObjects.call(ctx, 'cust')).results).toEqual([
			{ name: 'Customer (CUSTOMER)', value: 'CUSTOMER' },
		]);
		expect((await searchXmlObjects.call(ctx, 'JOURNAL')).results).toEqual([
			{ name: 'Journal Entry (GLBATCH)', value: 'GLBATCH' },
		]);
	});
});

describe('getXmlFieldOptions', () => {
	it('returns the fields of the selected object sorted by label', async () => {
		const { ctx } = createLoadOptionsContext({ xmlObject: locator('CUSTOMER') }, [customerLookup]);
		const options = await getXmlFieldOptions.call(ctx);
		expect(options[0]).toEqual({
			name: 'Credit limit (CREDITLIMIT)',
			value: 'CREDITLIMIT',
			description: 'Credit limit',
		});
		expect(options.map((option) => option.value)).toContain('DISPLAYCONTACT.EMAIL1');
	});

	it('sends the document type of the options', async () => {
		const { ctx, bodies } = createLoadOptionsContext(
			{ xmlObject: locator('SODOCUMENT'), recordOptions: { docparid: 'Sales Order' } },
			[response(result('lookup', 'l1', lookupData('SODOCUMENT', field('DOCNO', 'TEXT'))))],
		);
		await getXmlFieldOptions.call(ctx);
		expect(bodies[0]).toContain('<docparid>Sales Order</docparid>');
	});

	it('returns nothing without an object', async () => {
		const { ctx, bodies } = createLoadOptionsContext({ xmlObject: locator('') }, []);
		expect(await getXmlFieldOptions.call(ctx)).toEqual([]);
		expect(bodies).toHaveLength(0);
	});
});

describe('XML field and value lists', () => {
	function rowContext(field: unknown) {
		const created = createLoadOptionsContext({ xmlObject: locator('CUSTOMER') }, [customerLookup]);
		Object.assign(created.ctx, { getCurrentNodeParameter: () => field });
		return created;
	}

	it('searches the fields by ID and label', async () => {
		const { ctx } = createLoadOptionsContext({ xmlObject: locator('CUSTOMER') }, [customerLookup]);
		const page = await searchXmlFields.call(ctx, 'email');
		expect(page.results).toEqual([
			{
				name: 'Primary email address (DISPLAYCONTACT.EMAIL1)',
				value: 'DISPLAYCONTACT.EMAIL1',
				description: 'Primary email address',
			},
		]);
	});

	it('lists the valid values of the field in the same row', async () => {
		const { ctx } = rowContext({ __rl: true, mode: 'name', value: 'status' });
		expect((await searchXmlFilterValues.call(ctx)).results).toEqual([
			{ name: 'active', value: 'active' },
			{ name: 'inactive', value: 'inactive' },
		]);
	});

	it('lists true and false for a boolean field and nothing for a text field', async () => {
		expect(
			(await searchXmlFilterValues.call(rowContext('ONHOLD').ctx)).results.map(
				(entry) => entry.value,
			),
		).toEqual(['true', 'false']);
		expect((await searchXmlFilterValues.call(rowContext('NAME').ctx)).results).toEqual([]);
	});

	it('returns no values without a row field', async () => {
		const { ctx, bodies } = rowContext('');
		expect((await searchXmlFilterValues.call(ctx)).results).toEqual([]);
		expect(bodies).toHaveLength(0);
	});
});

describe('getXmlRecordFields', () => {
	it('leaves out read-only fields and marks required fields for Create', async () => {
		const { ctx } = createLoadOptionsContext(
			{ xmlObject: locator('CUSTOMER'), operation: 'create' },
			[customerLookup],
		);
		const { fields } = await getXmlRecordFields.call(ctx);
		const ids = fields.map((entry) => entry.id);
		expect(ids).not.toContain('RECORDNO');
		expect(ids).not.toContain('WHENMODIFIED');
		expect(fields.find((entry) => entry.id === 'CUSTOMERID')).toMatchObject({
			displayName: 'Customer ID (CUSTOMERID)',
			required: true,
			removed: false,
			type: 'string',
		});
		expect(fields.find((entry) => entry.id === 'STATUS')).toMatchObject({
			type: 'options',
			required: false,
			removed: true,
			options: [
				{ name: 'active', value: 'active' },
				{ name: 'inactive', value: 'inactive' },
			],
		});
		expect(fields.find((entry) => entry.id === 'CREDITLIMIT')?.type).toBe('number');
		expect(fields.find((entry) => entry.id === 'ONHOLD')?.type).toBe('boolean');
		expect(fields.find((entry) => entry.id === 'DISPLAYCONTACT.EMAIL1')?.type).toBe('string');
	});

	it('adds RECORDNO as the only required field for Update', async () => {
		const { ctx } = createLoadOptionsContext(
			{ xmlObject: locator('CUSTOMER'), operation: 'update' },
			[customerLookup],
		);
		const { fields } = await getXmlRecordFields.call(ctx);
		expect(fields[0]).toMatchObject({ id: 'RECORDNO', required: true, removed: false });
		expect(fields.slice(1).every((entry) => !entry.required)).toBe(true);
	});

	it('matches on the ID field of the object by default for Create or Update', async () => {
		const { ctx } = createLoadOptionsContext(
			{ xmlObject: locator('CUSTOMER'), operation: 'upsert' },
			[customerLookup],
		);
		const { fields } = await getXmlRecordFields.call(ctx);
		const byId = new Map(fields.map((entry) => [entry.id, entry]));
		expect(byId.has('RECORDNO')).toBe(false);
		expect(byId.get('CUSTOMERID')).toMatchObject({
			required: true,
			canBeUsedToMatch: true,
			defaultMatch: true,
		});
		expect(byId.get('NAME')).toMatchObject({ canBeUsedToMatch: true, defaultMatch: false });
	});

	it('maps DATE to dateTime and TIMESTAMP to string', () => {
		const base = { id: 'X', label: 'X', required: false, readOnly: false };
		expect(toMapperType({ ...base, dataType: 'DATE' })).toBe('dateTime');
		expect(toMapperType({ ...base, dataType: 'TIMESTAMP' })).toBe('string');
		expect(toMapperType({ ...base, dataType: 'PERCENT' })).toBe('number');
	});

	it('shows a notice without an object', async () => {
		const { ctx } = createLoadOptionsContext({ xmlObject: locator('') }, []);
		expect(await getXmlRecordFields.call(ctx)).toEqual({
			fields: [],
			emptyFieldsNotice: 'Select an object first',
		});
	});
});
