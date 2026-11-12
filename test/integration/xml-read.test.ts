import { describe, expect, it } from 'vitest';

import { hasXml, locator, runNode, runTrigger } from './harness';

describe.runIf(hasXml)('XML read operations', () => {
	const xmlObject = locator('CUSTOMER');

	it('Record List Objects returns items with name and label', async () => {
		const items = await runNode({ resource: 'record', operation: 'listObjects' });
		expect(items.length).toBeGreaterThan(0);
		expect(typeof items[0].json.name).toBe('string');
		expect(typeof items[0].json.label).toBe('string');
	});

	it('Record Get Fields returns fields with id and dataType', async () => {
		const items = await runNode({ resource: 'record', operation: 'getFields', xmlObject });
		expect(items.length).toBeGreaterThan(0);
		expect(typeof items[0].json.id).toBe('string');
		expect(typeof items[0].json.dataType).toBe('string');
		expect(items.some((item) => item.json.id === 'RECORDNO')).toBe(true);
	});

	it('Record Get Many returns at most the limit with the selected fields', async () => {
		const items = await runNode({
			resource: 'record',
			operation: 'getAll',
			xmlObject,
			returnAll: false,
			limit: 1,
			recordOptions: { selectFields: ['RECORDNO', 'CUSTOMERID'], convertTypes: false },
		});
		expect(items.length).toBeLessThanOrEqual(1);
		if (items.length > 0) {
			expect(items[0].json).toHaveProperty('RECORDNO');
			expect(items[0].json).toHaveProperty('CUSTOMERID');
		}
	});

	it('Custom XML Function runs a readByQuery', async () => {
		const items = await runNode({
			resource: 'customXml',
			operation: 'execute',
			functionXml:
				'<readByQuery><object>CUSTOMER</object><fields>RECORDNO</fields><query></query><pagesize>1</pagesize></readByQuery>',
			customXmlOptions: {},
		});
		expect(Array.isArray(items)).toBe(true);
		expect(items.length).toBeLessThanOrEqual(1);
		if (items.length > 0) expect(items[0].json).toHaveProperty('RECORDNO');
	});

	it('Trigger in manual mode returns at most one item with WHENMODIFIED', async () => {
		const items = await runTrigger({
			authentication: 'webServices',
			event: 'createdOrUpdated',
			xmlObject,
			options: {},
		});
		if (items === null) return;
		expect(items.length).toBeLessThanOrEqual(1);
		expect(items[0].json).toHaveProperty('WHENMODIFIED');
	});
});
