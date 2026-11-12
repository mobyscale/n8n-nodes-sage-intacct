import type { IExecuteFunctions, INodeProperties } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { clearEntityCache } from '../../nodes/SageIntacct/discovery/entities';
import { clearRestDiscoveryCache } from '../../nodes/SageIntacct/discovery/rest';
import { clearDiscoveryCache } from '../../nodes/SageIntacct/discovery/xml';
import { searchEntities } from '../../nodes/SageIntacct/methods/entityListSearch';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import { ENTITY_HEADER } from '../../nodes/SageIntacct/shared/entity';
import { resetStaleSessions } from '../../nodes/SageIntacct/transport/xml';
import { entityLoginPlaceholder } from '../../nodes/SageIntacct/xml/envelope';
import type { SentRequest } from './rest-context';
import {
	apiError,
	createRestExecuteContext,
	createRestLoadOptionsContext,
	queryPage,
} from './rest-context';
import { createExecuteContext, customerLookup, locator, response, result } from './xml-context';

beforeEach(() => {
	clearEntityCache();
	clearRestDiscoveryCache();
	clearDiscoveryCache();
	resetStaleSessions();
});

const node = new SageIntacct();

const restEntities = queryPage([
	{ id: 'E100', name: 'Example Entity 100', status: 'active' },
	{ id: 'E200', name: 'Example Entity 200', status: 'active' },
	{ id: 'E300', name: 'Example Entity 300', status: 'inactive' },
]);

const customers = {
	authentication: 'oAuth2',
	resource: 'accounts-receivable',
	object: 'accounts-receivable/customer',
	operation: 'getMany',
	limit: 2,
};

const header = (request: SentRequest) => request.headers?.[ENTITY_HEADER];
const objectOf = (request: SentRequest) => (request.body as { object?: string }).object;

async function runRest(
	parameters: Array<Record<string, unknown>>,
	responses: Parameters<typeof createRestExecuteContext>[1],
	continueOnFail = false,
) {
	const { ctx, requests } = createRestExecuteContext(parameters, responses, { continueOnFail });
	const [output] = await node.execute.call(ctx);
	return { output, requests };
}

describe('Entities option', () => {
	it('is on Get Many of the REST modules, Document, XML Record and Query', () => {
		const modes = node.description.properties.filter(
			(property: INodeProperties) => property.name === 'entityMode',
		);
		const shown = modes.map((property) => ({
			resource: property.displayOptions?.show?.resource,
			operation: property.displayOptions?.show?.operation,
		}));
		expect(shown).toContainEqual(expect.objectContaining({ operation: ['getMany'] }));
		expect(shown).toContainEqual({ resource: ['document'], operation: ['getMany'] });
		expect(shown).toContainEqual({ resource: ['record'], operation: ['getAll'] });
		expect(shown).toContainEqual({ resource: ['query'], operation: ['run'] });
		expect(modes.every((property) => property.default === 'current')).toBe(true);
	});
});

describe('REST Get Many across entities', () => {
	it('sends no entity header with Current Entity', async () => {
		const { output, requests } = await runRest([customers], [queryPage([{ id: 'C-0001' }])]);
		expect(requests.map(header)).toEqual([undefined]);
		expect(output.map((item) => item.json)).toEqual([{ id: 'C-0001' }]);
	});

	it('lists the active entities once, then reads each entity with its limit', async () => {
		const parameters = { ...customers, entityMode: 'all' };
		const { output, requests } = await runRest(
			[parameters, parameters],
			[
				restEntities,
				queryPage([{ id: 'C-0001' }, { id: 'C-0002' }]),
				queryPage([{ id: 'C-0003' }]),
				queryPage([{ id: 'C-0004' }]),
				queryPage([{ id: 'C-0005' }]),
			],
		);
		expect(requests.map(objectOf)).toEqual([
			'company-config/entity',
			'accounts-receivable/customer',
			'accounts-receivable/customer',
			'accounts-receivable/customer',
			'accounts-receivable/customer',
		]);
		expect(requests.map(header)).toEqual([undefined, 'E100', 'E200', 'E100', 'E200']);
		expect(requests.slice(1).map((request) => (request.body as { size: number }).size)).toEqual([
			2, 2, 2, 2,
		]);
		expect(output.slice(0, 3).map((item) => item.json)).toEqual([
			{ id: 'C-0001', entityId: 'E100', entityName: 'Example Entity 100' },
			{ id: 'C-0002', entityId: 'E100', entityName: 'Example Entity 100' },
			{ id: 'C-0003', entityId: 'E200', entityName: 'Example Entity 200' },
		]);
		expect(output.map((item) => item.pairedItem)).toEqual([
			{ item: 0 },
			{ item: 0 },
			{ item: 0 },
			{ item: 1 },
			{ item: 1 },
		]);
	});

	it('reads the selected entities from the list and the text, without duplicates', async () => {
		const { output, requests } = await runRest(
			[
				{
					...customers,
					entityMode: 'selected',
					selectedEntities: {
						entities: [{ entity: { __rl: true, mode: 'list', value: 'E100' } }],
					},
					entityIdList: 'E200, e100, E100,',
				},
			],
			[queryPage([{ id: 'C-0001' }]), queryPage([{ id: 'C-0002' }])],
		);
		expect(requests.map(header)).toEqual(['E100', 'E200']);
		expect(output.map((item) => item.json)).toEqual([
			{ id: 'C-0001', entityId: 'E100' },
			{ id: 'C-0002', entityId: 'E200' },
		]);
	});

	it('needs at least one selected entity', async () => {
		await expect(
			runRest([{ ...customers, entityMode: 'selected', entityIdList: ' , ' }], []),
		).rejects.toThrow('Select at least one entity');
	});

	it('fails the item with the entity ID when one entity fails', async () => {
		const parameters = { ...customers, entityMode: 'selected', entityIdList: 'E100, E200' };
		const responses = [
			queryPage([{ id: 'C-0001' }]),
			apiError(400, 'invalidRequest', 'The entity is not valid'),
		];
		await expect(runRest([parameters], [...responses])).rejects.toThrow(
			'Entity "E200": invalidRequest',
		);

		const { output } = await runRest([parameters], [...responses], true);
		expect(output).toHaveLength(1);
		expect(output[0].json.error).toContain('Entity "E200"');
	});

	it('skips an entity with an error and adds a summary item', async () => {
		const { output } = await runRest(
			[
				{
					...customers,
					entityMode: 'selected',
					entityIdList: 'E100, E200',
					skipEntityErrors: true,
				},
			],
			[queryPage([{ id: 'C-0001' }]), apiError(400, 'invalidRequest', 'The entity is not valid')],
		);
		expect(output.map((item) => item.json)).toEqual([
			{ id: 'C-0001', entityId: 'E100' },
			{
				entities: 2,
				failed: 1,
				errors: [{ entityId: 'E200', error: 'invalidRequest: REST-1000: The entity is not valid' }],
			},
		]);
	});

	it('stops when the company has no active entities', async () => {
		await expect(runRest([{ ...customers, entityMode: 'all' }], [queryPage([])])).rejects.toThrow(
			'no active entities',
		);
	});
});

describe('Document Get Many across entities', () => {
	it('reads the headers and the lines in each entity', async () => {
		const { output, requests } = await runRest(
			[
				{
					authentication: 'oAuth2',
					resource: 'document',
					object: 'accounts-receivable/invoice',
					operation: 'getMany',
					limit: 1,
					entityMode: 'selected',
					entityIdList: 'E100, E200',
				},
			],
			[
				queryPage([{ key: '6', id: 'INV-0001' }]),
				queryPage([{ key: '61', 'invoice.key': '6' }]),
				queryPage([{ key: '7', id: 'INV-0002' }]),
				queryPage([]),
			],
		);
		expect(requests.map(header)).toEqual(['E100', 'E100', 'E200', 'E200']);
		expect(output.map((item) => [item.json.id, item.json.entityId])).toEqual([
			['INV-0001', 'E100'],
			['INV-0002', 'E200'],
		]);
	});
});

const xmlEntities = response(
	result(
		'query',
		'f1',
		'<data listtype="LOCATIONENTITY" count="2" totalcount="2" numremaining="0"><LOCATIONENTITY><LOCATIONID>E100</LOCATIONID><NAME>Example Entity 100</NAME><STATUS>active</STATUS></LOCATIONENTITY><LOCATIONENTITY><LOCATIONID>E200</LOCATIONID><NAME>Example Entity 200</NAME><STATUS>active</STATUS></LOCATIONENTITY></data>',
	),
);

const customerPage = (id: string) =>
	response(
		result(
			'query',
			'f1',
			`<data listtype="CUSTOMER" count="1" totalcount="1" numremaining="0"><CUSTOMER><CUSTOMERID>${id}</CUSTOMERID></CUSTOMER></data>`,
		),
	);

async function runXml(ctx: IExecuteFunctions) {
	const [output] = await node.execute.call(ctx);
	return output;
}

describe('XML Record Get Many and Query across entities', () => {
	const record = {
		authentication: 'webServices',
		resource: 'record',
		operation: 'getAll',
		xmlObject: locator('CUSTOMER'),
		limit: 5,
		recordOptions: { convertTypes: false, selectFields: ['CUSTOMERID'] },
	};

	it('lists LOCATIONENTITY at the top level, then signs in to each entity', async () => {
		const { ctx, bodies } = createExecuteContext(
			[{ ...record, entityMode: 'all' }],
			[xmlEntities, customerPage('C-0001'), customerPage('C-0002')],
		);
		const output = await runXml(ctx);
		expect(bodies[0]).toContain('<object>LOCATIONENTITY</object>');
		expect(bodies[0]).toContain('<!--n8n:auth-->');
		expect(bodies[1]).toContain(entityLoginPlaceholder('E100'));
		expect(bodies[2]).toContain(entityLoginPlaceholder('E200'));
		expect(output.map((item) => item.json)).toEqual([
			{ CUSTOMERID: 'C-0001', entityId: 'E100', entityName: 'Example Entity 100' },
			{ CUSTOMERID: 'C-0002', entityId: 'E200', entityName: 'Example Entity 200' },
		]);
	});

	it('reads the field list in each entity for the Query resource', async () => {
		const { ctx, bodies } = createExecuteContext(
			[
				{
					authentication: 'webServices',
					resource: 'query',
					operation: 'run',
					xmlObject: locator('CUSTOMER'),
					queryFunction: 'query',
					queryFields: '*',
					limit: 5,
					entityMode: 'selected',
					entityIdList: 'E100, E200',
				},
			],
			[customerLookup, customerPage('C-0001'), customerLookup, customerPage('C-0002')],
		);
		const output = await runXml(ctx);
		expect(bodies.map((body) => body.includes(entityLoginPlaceholder('E100')))).toEqual([
			true,
			true,
			false,
			false,
		]);
		expect(output.map((item) => item.json.entityId)).toEqual(['E100', 'E200']);
	});

	it('rejects Read By Query across entities before a request', async () => {
		const items = [
			{ ...record, entityMode: 'all', recordOptions: { apiFunction: 'readByQuery' } },
			{
				authentication: 'webServices',
				resource: 'query',
				operation: 'run',
				xmlObject: locator('CUSTOMER'),
				queryFunction: 'readByQuery',
				entityMode: 'selected',
				entityIdList: 'E100',
			},
		];
		for (const item of items) {
			const { ctx, bodies } = createExecuteContext([item], []);
			await expect(runXml(ctx)).rejects.toThrow(
				'Read By Query does not work with All Entities or Selected Entities',
			);
			expect(bodies).toHaveLength(0);
		}
	});

	it('runs Read By Query in the current entity', async () => {
		const { ctx, bodies } = createExecuteContext(
			[{ ...record, recordOptions: { ...record.recordOptions, apiFunction: 'readByQuery' } }],
			[
				response(
					result(
						'readByQuery',
						'f1',
						'<data listtype="CUSTOMER" count="1" totalcount="1" numremaining="0"><CUSTOMER><CUSTOMERID>C-0001</CUSTOMERID></CUSTOMER></data>',
					),
				),
			],
		);
		const output = await runXml(ctx);
		expect(bodies[0]).toContain('<readByQuery>');
		expect(output.map((item) => item.json)).toEqual([{ CUSTOMERID: 'C-0001' }]);
	});

	it('works only with a credential that signs in at the top level', async () => {
		const { ctx, bodies } = createExecuteContext([{ ...record, entityMode: 'all' }], []);
		(ctx as unknown as { getCredentials: unknown }).getCredentials = async () => ({
			companyId: 'My Company',
			entityType: 'location',
			locationId: 'E100',
		});
		await expect(runXml(ctx)).rejects.toThrow('top level');
		expect(bodies).toHaveLength(0);
	});
});

describe('Entity picker', () => {
	it('lists active and inactive entities and keeps the list for later calls', async () => {
		const { ctx, requests } = createRestLoadOptionsContext({ authentication: 'oAuth2' }, [
			restEntities,
		]);
		const first = await searchEntities.call(ctx);
		const filtered = await searchEntities.call(ctx, '300');
		expect(requests).toHaveLength(1);
		expect(first.results).toEqual([
			{ name: 'Example Entity 100 (E100)', value: 'E100' },
			{ name: 'Example Entity 200 (E200)', value: 'E200' },
			{ name: 'Example Entity 300 (E300)', value: 'E300', description: 'Inactive' },
		]);
		expect(filtered.results.map((entry) => entry.value)).toEqual(['E300']);
	});
});
