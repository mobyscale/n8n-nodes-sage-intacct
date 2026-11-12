import { describe, expect, it } from 'vitest';

import { cell, moduleAnchor, renderObjectsPage } from '../../scripts/generate-docs.mjs';

const catalog = {
	source: { specVersion: '1' },
	modules: [
		{ key: 'accounts-receivable', name: 'Accounts Receivable' },
		{ key: 'accounts-payable', name: 'Accounts Payable' },
	],
	objects: [
		{
			path: 'accounts-receivable/invoice',
			module: 'accounts-receivable',
			name: 'Invoice',
			xmlObject: 'ARINVOICE',
			operations: ['get', 'getMany', 'create'],
			defaultFields: ['key', 'id'],
			requiredFields: ['invoiceDate'],
			lines: {
				field: 'lines',
				object: 'accounts-receivable/invoice-line',
				headerField: 'invoice.key',
			},
			actions: [{ name: 'reverse' }, { name: 'submit' }],
		},
		{
			path: 'accounts-receivable/customer',
			module: 'accounts-receivable',
			name: 'Customer',
			operations: ['get', 'getMany'],
			defaultFields: ['key', 'name'],
			actions: [],
		},
		{
			path: 'accounts-payable/vendor',
			module: 'accounts-payable',
			name: 'Vendor | A',
			operations: ['delete'],
			defaultFields: [],
			actions: [],
		},
	],
	services: [
		{
			path: 'services/reports/status',
			method: 'GET',
			summary: 'Report status',
			queryParameters: [
				{ name: 'reportId', type: 'string', required: true },
				{ name: 'outputType', type: 'string', required: false },
			],
			fields: [],
		},
	],
};

describe('generate-docs', () => {
	it('renders one table for each module, sorted by name', () => {
		const page = renderObjectsPage(catalog);
		expect(page.indexOf('## Accounts Payable')).toBeLessThan(
			page.indexOf('## Accounts Receivable'),
		);
		expect(page.indexOf('| Customer |')).toBeLessThan(page.indexOf('| Invoice |'));
		expect(page).toContain('| Customer | `accounts-receivable/customer` |  | Get, Get Many |  | `key`, `name` |  |  |');
		expect(page).toContain(
			'| Invoice | `accounts-receivable/invoice` | `ARINVOICE` | Get, Get Many, Create | `reverse`, `submit` | `key`, `id` | `invoiceDate` | `lines` (`accounts-receivable/invoice-line`) |',
		);
		expect(page).toContain('- [Accounts Receivable](#accounts-receivable) (`accounts-receivable`)');
		expect(page).toContain('It has 3 objects in 2 modules.');
		expect(page.endsWith('\n')).toBe(true);
	});

	it('renders a table of the services', () => {
		const page = renderObjectsPage(catalog);
		expect(page).toContain('- [Services](#services)');
		expect(page).toContain('## Services');
		expect(page).toContain(
			'| `services/reports/status` | GET | Report status | `reportId` (required), `outputType` |  |',
		);
		expect(page.indexOf('## Services')).toBeGreaterThan(page.indexOf('## Accounts Receivable'));
	});

	it('escapes table cells and builds anchors', () => {
		expect(cell('Vendor | A')).toBe('Vendor \\| A');
		expect(cell(' a\n b ')).toBe('a b');
		expect(moduleAnchor('Contracts and Revenue Management')).toBe(
			'contracts-and-revenue-management',
		);
		expect(renderObjectsPage(catalog)).toContain('| Vendor \\| A |');
	});

	it('gives the same output for the same catalog', () => {
		expect(renderObjectsPage(catalog)).toBe(renderObjectsPage(JSON.parse(JSON.stringify(catalog))));
	});
});
