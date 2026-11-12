import { describe, expect, it } from 'vitest';

import {
	findObjectByXmlName,
	getModules,
	getObject,
	getObjects,
	getService,
	getServices,
	isStandardXmlObject,
	serviceId,
} from '../../nodes/SageIntacct/catalog';
import {
	buildCatalog,
	buildService,
	containsForbidden,
	createRequiredFields,
	firstSentence,
	flattenBodySchema,
	parseObjectMap,
	pickDefaultFields,
	pickTimestampFields,
	serializeCatalog,
	singularize,
	stripMarkdown,
} from '../../scripts/catalog-lib.mjs';

const OPERATIONS = ['get', 'getMany', 'create', 'update', 'delete'];

describe('generated catalog', () => {
	it('has many modules and objects', () => {
		expect(getModules().length).toBeGreaterThan(10);
		expect(getObjects().length).toBeGreaterThan(400);
		expect(getServices().length).toBeGreaterThan(5);
	});

	it('contains no custom object marker', () => {
		expect(JSON.stringify(getModules())).not.toMatch(/nsp::|platform-apps/);
		expect(JSON.stringify(getObjects())).not.toMatch(/nsp::|platform-apps/);
		expect(JSON.stringify(getServices())).not.toMatch(/nsp::|platform-apps/);
	});

	it('uses the module/object form for each path', () => {
		const moduleKeys = new Set(getModules().map((module) => module.key));
		for (const object of getObjects()) {
			expect(object.path).toMatch(/^[a-z0-9-]+\/[a-z0-9-]+$/);
			expect(object.path.startsWith(`${object.module}/`)).toBe(true);
			expect(moduleKeys.has(object.module)).toBe(true);
		}
	});

	it('uses only the five operations', () => {
		for (const object of getObjects()) {
			expect(object.operations.every((operation) => OPERATIONS.includes(operation))).toBe(true);
		}
	});

	it('starts the default fields with key when the object has a Get operation', () => {
		for (const object of getObjects().filter((entry) => entry.operations.includes('get'))) {
			expect(object.defaultFields).toContain('key');
		}
	});

	it('contains known standard objects', () => {
		expect(getObject('accounts-receivable/customer')?.operations).toContain('create');
		expect(getObject('accounts-payable/vendor')?.name).toBe('Vendor');
		expect(getObject('general-ledger/journal-entry')).toBeDefined();
		const invoice = getObject('accounts-receivable/invoice');
		const reverse = invoice?.actions.find((action) => action.name === 'reverse');
		expect(reverse?.path).toBe('accounts-receivable/invoice/reverse');
		expect(reverse?.fields.some((field) => field.name === 'key' && field.required)).toBe(true);
	});

	it('filters objects by module', () => {
		const objects = getObjects('accounts-payable');
		expect(objects.length).toBeGreaterThan(5);
		expect(objects.every((object) => object.module === 'accounts-payable')).toBe(true);
	});

	it('maps XML object names', () => {
		expect(findObjectByXmlName('CUSTOMER')?.path).toBe('accounts-receivable/customer');
		expect(findObjectByXmlName('customer')?.path).toBe('accounts-receivable/customer');
		expect(isStandardXmlObject('Vendor')).toBe(true);
		expect(isStandardXmlObject('NOT_AN_OBJECT')).toBe(false);
	});

	it('lists the audit timestamp fields of an object', () => {
		expect(getObject('accounts-receivable/customer')?.timestampFields).toEqual([
			'audit.createdDateTime',
			'audit.modifiedDateTime',
		]);
		expect(getObject('accounts-receivable/shipping-method')?.timestampFields).toBeUndefined();
	});

	it('lists the required create fields', () => {
		expect(getObject('accounts-receivable/customer')?.requiredFields).toEqual(['name']);
		expect(getObject('accounts-receivable/invoice')?.requiredFields).toContain('invoiceDate');
	});

	it('lists the query service', () => {
		expect(getServices()).toContainEqual(
			expect.objectContaining({ path: 'services/core/query', method: 'POST' }),
		);
	});

	it('lists the query parameters and body fields of each service', () => {
		const status = getService('GET services/reports/status');
		expect(status?.description).toBe('Retrieve status for a specified report job.');
		expect(
			status?.queryParameters.map((parameter) => [parameter.name, parameter.required]),
		).toEqual([
			['reportId', true],
			['outputType', true],
			['outputLocation', true],
		]);
		expect(status?.queryParameters[2].enum).toEqual(['intacct', 'cloud']);
		expect(status?.fields).toEqual([]);

		const trialBalance = getService('POST services/reports/general-ledger/trial-balance');
		expect(trialBalance?.queryParameters).toEqual([]);
		expect(trialBalance?.fields.find((field) => field.name === 'reportName')?.required).toBe(true);
		expect(trialBalance?.fields.find((field) => field.name === 'parameters')?.type).toBe('object');
		expect(trialBalance?.fields.find((field) => field.name === 'outputType')?.enum).toContain(
			'pdf',
		);
		expect(getService('POST services/core/composite')?.fields).toEqual([]);
		expect(serviceId({ method: 'GET', path: 'services/core/model' })).toBe(
			'GET services/core/model',
		);
		expect(getService('GET services/not-a-service')).toBeUndefined();
	});

	it('sorts the services by path and method', () => {
		const keys = getServices().map((service) => `${service.path} ${service.method}`);
		expect(keys).toEqual([...keys].sort((a, b) => a.localeCompare(b)));
	});
});

describe('catalog helpers', () => {
	it('strips markdown and takes the first sentence', () => {
		expect(stripMarkdown('A [link](https://example.com) with `code` and **bold**')).toBe(
			'A link with code and bold',
		);
		expect(firstSentence('First one. Second one.\n\n**When to use:** later')).toBe('First one.');
		expect(firstSentence(`${'word '.repeat(80)}end`, 50).length).toBeLessThanOrEqual(50);
	});

	it('singularizes display names', () => {
		expect(singularize('Invoices')).toBe('Invoice');
		expect(singularize('Employee types')).toBe('Employee type');
		expect(singularize('Categories')).toBe('Category');
		expect(singularize('Classes')).toBe('Class');
		expect(singularize('Taxes')).toBe('Tax');
		expect(singularize('Status')).toBe('Status');
	});

	it('detects custom object markers', () => {
		expect(containsForbidden('platform-apps/x')).toBe(true);
		expect(containsForbidden({ a: ['nsp::x'] })).toBe(true);
		expect(containsForbidden('accounts-payable/bill')).toBe(false);
	});

	it('parses object map rows', () => {
		const map = parseObjectMap(
			[
				'| Object name | XML object | REST object |',
				'| --- | --- | --- |',
				'| Bills | APBILL | [accounts-payable/bill](/x) |',
				'| Adjustments | No equivalent | [accounts-payable/adjustment-tax-entry](/y) |',
				'| Report | REPORT | [services/reports/status](/z) |',
			].join('\n'),
		);
		expect([...map.entries()]).toEqual([['accounts-payable/bill', 'APBILL']]);
	});

	it('picks default fields in a fixed order', () => {
		const spec = {
			components: {
				schemas: {
					audit: { type: 'object', properties: { modifiedDateTime: { type: 'string' } } },
				},
			},
		};
		const schema = {
			properties: {
				key: { type: 'string' },
				id: { type: 'string' },
				lines: { type: 'array' },
				description: { type: 'string' },
				name: { type: 'string' },
				status: { type: 'string' },
				dueDate: { type: 'string' },
				totalAmount: { type: 'string' },
				customer: { type: 'object', properties: {} },
				audit: { $ref: '#/components/schemas/audit' },
				href: { type: 'string' },
			},
		};
		expect(pickDefaultFields(spec, schema)).toEqual([
			'key',
			'id',
			'name',
			'status',
			'dueDate',
			'totalAmount',
			'audit.modifiedDateTime',
			'href',
		]);
	});

	it('picks the audit timestamp fields that the schema has', () => {
		const spec = {
			components: {
				schemas: {
					audit: { properties: { modifiedDateTime: { type: 'string' }, createdBy: {} } },
				},
			},
		};
		expect(
			pickTimestampFields(spec, { properties: { audit: { $ref: '#/components/schemas/audit' } } }),
		).toEqual(['audit.modifiedDateTime']);
		expect(pickTimestampFields(spec, { properties: { key: { type: 'string' } } })).toEqual([]);
	});

	it('reads the required create fields across allOf parts', () => {
		const spec = {
			components: {
				schemas: {
					base: { properties: { id: { type: 'string' }, name: { type: 'string' } } },
					required: { required: ['name', 'customer'] },
				},
			},
		};
		const operation = {
			requestBody: {
				content: {
					'application/json': {
						schema: {
							allOf: [
								{ $ref: '#/components/schemas/base' },
								{ $ref: '#/components/schemas/required' },
							],
						},
					},
				},
			},
		};
		expect(createRequiredFields(spec, operation)).toEqual(['customer', 'name']);
		expect(createRequiredFields(spec, undefined)).toEqual([]);
	});

	it('builds a service with query parameters and resolved body fields', () => {
		const spec = {
			components: {
				schemas: {
					outputType: { type: 'string', enum: ['pdf', 'csv'], description: 'Output format. More.' },
					body: {
						required: ['reportName'],
						properties: {
							reportName: { type: 'string', description: 'Name of the report.' },
							outputType: { $ref: '#/components/schemas/outputType' },
							parameters: { properties: { asOfDate: { type: 'string' } } },
						},
					},
				},
				parameters: {
					reportId: { name: 'reportId', in: 'query', required: true, schema: { type: 'string' } },
				},
			},
		};
		const item = {
			post: {
				summary: 'Run a report',
				description: 'Run the report. It runs later.',
				parameters: [
					{ $ref: '#/components/parameters/reportId' },
					{ name: 'x-header', in: 'header', schema: { type: 'string' } },
				],
				requestBody: {
					content: { 'application/json': { schema: { $ref: '#/components/schemas/body' } } },
				},
			},
		};
		expect(buildService(spec, '/services/reports/example', 'post', item)).toEqual({
			path: 'services/reports/example',
			method: 'POST',
			summary: 'Run a report',
			description: 'Run the report.',
			queryParameters: [{ name: 'reportId', type: 'string', required: true }],
			fields: [
				{ name: 'reportName', type: 'string', required: true, description: 'Name of the report.' },
				{
					name: 'outputType',
					type: 'string',
					required: false,
					description: 'Output format.',
					enum: ['pdf', 'csv'],
				},
				{ name: 'parameters', type: 'object', required: false },
			],
		});
	});

	it('merges the properties of oneOf variants into the body fields', () => {
		const schema = {
			oneOf: [
				{ required: ['key'], properties: { key: { type: 'string' } } },
				{ required: ['id'], properties: { id: { type: 'string' } } },
			],
			properties: { fiscalYear: { type: 'integer' } },
		};
		const flat = flattenBodySchema({}, schema);
		expect(Object.keys(flat.properties)).toEqual(['fiscalYear', 'key', 'id']);
		expect(flat.required).toEqual([]);
	});

	it('builds a catalog from a small spec and skips custom objects and the session service', () => {
		const item = (method: string, summary: string, tag: string) => ({
			[method]: { summary, tags: [tag] },
		});
		const spec = {
			info: { version: '1' },
			'x-tagGroups': [{ name: 'Accounts Payable', tags: ['AP_Bills'] }],
			tags: [{ name: 'AP_Bills', 'x-displayName': 'Bills', description: 'A bill. More text.' }],
			paths: {
				'/objects/accounts-payable/bill': {
					...item('get', 'List', 'AP_Bills'),
					...item('post', 'Create', 'AP_Bills'),
				},
				'/objects/accounts-payable/bill/{key}': {
					get: {
						tags: ['AP_Bills'],
						responses: {
							'200': {
								content: {
									'application/json': {
										schema: {
											properties: {
												'ia::result': {
													properties: { key: { type: 'string' }, id: { type: 'string' } },
												},
											},
										},
									},
								},
							},
						},
					},
				},
				'/objects/platform-apps/nsp::thing': item('get', 'List', 'AP_Bills'),
				'/workflows/accounts-payable/bill/approve': {
					post: {
						summary: 'Approve a bill',
						requestBody: {
							content: {
								'application/json': {
									schema: { required: ['key'], properties: { key: { type: 'string' } } },
								},
							},
						},
					},
				},
				'/services/core/query': item('post', 'Query an object', 'AP_Bills'),
				'/services/core/session/id': item('get', 'Get an XML API session ID', 'AP_Bills'),
			},
		};
		const catalog = buildCatalog(spec, '| Bills | APBILL | [accounts-payable/bill](/x) |');
		expect(catalog.modules).toEqual([{ key: 'accounts-payable', name: 'Accounts Payable' }]);
		expect(catalog.objects).toHaveLength(1);
		expect(catalog.objects[0]).toMatchObject({
			path: 'accounts-payable/bill',
			name: 'Bill',
			description: 'A bill.',
			xmlObject: 'APBILL',
			operations: ['get', 'getMany', 'create'],
			idField: 'id',
			defaultFields: ['key', 'id'],
		});
		expect(catalog.objects[0].actions[0]).toMatchObject({
			name: 'approve',
			fields: [{ name: 'key', required: true }],
		});
		expect(catalog.services).toEqual([
			{
				path: 'services/core/query',
				method: 'POST',
				summary: 'Query an object',
				description: 'Query an object',
				queryParameters: [],
				fields: [],
			},
		]);
		expect(serializeCatalog(catalog)).toBe(serializeCatalog(JSON.parse(JSON.stringify(catalog))));
		expect(() => JSON.parse(serializeCatalog(catalog))).not.toThrow();
	});
});
