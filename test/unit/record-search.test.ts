import type { IDataObject } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { clearRestDiscoveryCache } from '../../nodes/SageIntacct/discovery/rest';
import { clearDiscoveryCache } from '../../nodes/SageIntacct/discovery/xml';
import {
	buildRecordSearchBody,
	clearRestRecordSearchCache,
	searchRestRecords,
} from '../../nodes/SageIntacct/methods/restRecordSearch';
import {
	buildSearchFilter,
	clearXmlRecordSearchCache,
	findSearchFields,
	searchXmlRecords,
} from '../../nodes/SageIntacct/methods/xmlRecordSearch';
import { resetStaleSessions } from '../../nodes/SageIntacct/transport/xml';
import { createRestLoadOptionsContext, customerModel, ok, queryPage } from './rest-context';
import { createLoadOptionsContext, customerLookup, locator, response, result } from './xml-context';

beforeEach(() => {
	clearRestDiscoveryCache();
	clearRestRecordSearchCache();
	clearDiscoveryCache();
	clearXmlRecordSearchCache();
	resetStaleSessions();
});

const restCustomer = {
	resource: 'accounts-receivable',
	object: { __rl: true, mode: 'list', value: 'accounts-receivable/customer' },
};

describe('REST record picker', () => {
	it('queries one page with the key, ID and name of a catalog object without the model', async () => {
		const { ctx, requests } = createRestLoadOptionsContext(restCustomer, [
			queryPage([{ key: '10', id: 'C-0001', name: 'Example Customer' }], 51),
		]);
		const page = await searchRestRecords.call(ctx, 'example');
		expect(page).toEqual({
			results: [{ name: 'Example Customer (C-0001)', value: '10' }],
			paginationToken: '51',
		});
		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({ method: 'POST', path: '/services/core/query' });
		expect(requests[0].body).toEqual({
			object: 'accounts-receivable/customer',
			fields: ['key', 'id', 'name'],
			filters: [{ $contains: { name: 'example' } }, { $contains: { id: 'example' } }],
			filterExpression: '1 or 2',
			filterParameters: { caseSensitiveComparison: false },
			orderBy: [{ name: 'asc' }],
			start: 1,
			size: 50,
		});
		expect(requests[0].headers?.['Idempotency-Key']).toBeUndefined();
	});

	it('keeps a page for 2 minutes and reads the next page with the token', async () => {
		const { ctx, requests } = createRestLoadOptionsContext(restCustomer, [
			queryPage([{ key: '10', id: 'C-0001', name: 'Example Customer' }]),
			queryPage([{ key: '60', id: 'C-0060', name: 'Example Customer' }], null, 51),
		]);
		await searchRestRecords.call(ctx);
		await searchRestRecords.call(ctx);
		const next = await searchRestRecords.call(ctx, undefined, '51');
		expect(requests).toHaveLength(2);
		expect((requests[1].body as IDataObject).start).toBe(51);
		expect(next.paginationToken).toBeUndefined();
	});

	it('uses the model for an object that is not in the catalog', async () => {
		const { ctx, requests } = createRestLoadOptionsContext(
			{ resource: 'customObject', object: 'example_object' },
			[ok(customerModel), queryPage([{ key: '7', id: 'X-7' }])],
		);
		const page = await searchRestRecords.call(ctx, '7');
		expect(requests[0].qs).toEqual({ name: 'platform-apps/example_object' });
		expect((requests[1].body as IDataObject).filters).toEqual([
			{ $contains: { name: '7' } },
			{ $contains: { id: '7' } },
			{ $eq: { key: '7' } },
		]);
		expect(page.results).toEqual([{ name: 'X-7', value: '7' }]);
	});

	it('returns nothing without an object, and no match without a search field', async () => {
		const { ctx, requests } = createRestLoadOptionsContext({ resource: 'accounts-receivable' }, []);
		expect(await searchRestRecords.call(ctx)).toEqual({ results: [] });
		expect(requests).toHaveLength(0);
		expect(buildRecordSearchBody('a/b', {}, 'text', 1)).toBeUndefined();
		expect(buildRecordSearchBody('a/b', {}, '', 1)).toMatchObject({
			fields: ['key'],
			orderBy: [{ key: 'asc' }],
		});
	});
});

describe('XML record picker', () => {
	const xmlCustomer = { xmlObject: locator('CUSTOMER') };
	const page = (records: string, remaining: number) =>
		response(
			result(
				'query',
				'q1',
				`<data listtype="CUSTOMER" count="1" totalcount="${51 + remaining}" numremaining="${remaining}" offset="0">${records}</data>`,
			),
		);

	it('finds the ID and label fields from lookup', () => {
		const fields = ['RECORDNO', 'CUSTOMERID', 'DESCRIPTION', 'NAME'].map((id) => ({
			id,
			label: id,
			required: false,
			readOnly: false,
			dataType: 'TEXT',
		}));
		expect(findSearchFields('customer', fields)).toEqual({
			idField: 'CUSTOMERID',
			labelField: 'NAME',
		});
		expect(findSearchFields('GLBATCH', [])).toEqual({});
		expect(buildSearchFilter({}, 'text')).toBeNull();
		expect(buildSearchFilter({}, '')).toBeUndefined();
		expect(buildSearchFilter({}, '12')).toEqual({ field: 'RECORDNO', op: 'equalto', value: '12' });
	});

	it('runs one query with like filters and pages with the offset', async () => {
		const { ctx, bodies } = createLoadOptionsContext(xmlCustomer, [
			customerLookup,
			page(
				'<CUSTOMER><RECORDNO>10</RECORDNO><CUSTOMERID>C-0001</CUSTOMERID><NAME>Example Customer</NAME></CUSTOMER>',
				5,
			),
		]);
		const first = await searchXmlRecords.call(ctx, 'exa');
		expect(first).toEqual({
			results: [{ name: 'Example Customer (C-0001)', value: '10' }],
			paginationToken: '1',
		});
		expect(bodies).toHaveLength(2);
		expect(bodies[1]).toContain(
			'<select><field>RECORDNO</field><field>CUSTOMERID</field><field>NAME</field></select>',
		);
		expect(bodies[1]).toContain('<like><field>NAME</field><value>%exa%</value></like>');
		expect(bodies[1]).toContain('<like><field>CUSTOMERID</field><value>%exa%</value></like>');
		expect(bodies[1]).toContain('<caseinsensitive>true</caseinsensitive>');
		expect(bodies[1]).toContain('<pagesize>50</pagesize>');

		await searchXmlRecords.call(ctx, 'exa');
		expect(bodies).toHaveLength(2);
	});

	it('returns nothing without an object', async () => {
		const { ctx, bodies } = createLoadOptionsContext({}, []);
		expect(await searchXmlRecords.call(ctx)).toEqual({ results: [] });
		expect(bodies).toHaveLength(0);
	});
});
