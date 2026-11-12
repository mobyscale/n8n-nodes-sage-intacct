import type { IDataObject } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { clearRestDiscoveryCache, flattenModel } from '../../nodes/SageIntacct/discovery/rest';
import type { TemplateTask } from '../../nodes/SageIntacct/resources/projectSetup/template';
import {
	daysBetween,
	loopReference,
	orderTaskLevels,
	shiftDate,
	shiftDates,
	writableFields,
} from '../../nodes/SageIntacct/resources/projectSetup/template';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import { apiError, createRestExecuteContext, ok, queryPage } from './rest-context';

beforeEach(() => clearRestDiscoveryCache());

const node = new SageIntacct();
const readOnly = { type: 'string', readOnly: true };
const writable = { type: 'string', readOnly: false };
const date = { type: 'string', format: 'date', readOnly: false };

const projectModel = {
	fields: {
		key: readOnly,
		id: writable,
		name: writable,
		category: { ...writable, enum: ['contract', 'internalBillable'] },
		startDate: date,
		endDate: date,
		status: { ...writable, enum: ['active', 'inactive'] },
		description: writable,
	},
	groups: { audit: { fields: { createdDateTime: readOnly } } },
	refs: {
		customer: {
			apiObject: 'accounts-receivable/customer',
			fields: { key: writable, id: writable, name: readOnly },
		},
		attachment: { apiObject: 'company-config/attachment', fields: { key: writable, id: writable } },
	},
};

const taskModel = {
	fields: {
		key: readOnly,
		id: writable,
		name: writable,
		taskStatus: { ...writable, enum: ['notStarted', 'planned', 'inProgress'] },
	},
	groups: { planned: { fields: { startDate: date, endDate: date } } },
	refs: {
		project: { apiObject: 'projects/project', fields: { key: writable, id: writable } },
		parent: { apiObject: 'projects/task', fields: { key: writable, id: readOnly } },
		dependentOn: { apiObject: 'projects/task', fields: { key: writable, id: readOnly } },
		root: { apiObject: 'projects/task', fields: { key: readOnly } },
	},
};

const resourceModel = {
	fields: { key: readOnly, id: readOnly, description: writable, startDate: date },
	refs: {
		employee: { apiObject: 'company-config/employee', fields: { key: writable, id: writable } },
		project: { apiObject: 'projects/project', fields: { key: writable, id: writable } },
	},
};

const template = {
	key: '10',
	id: 'TEMPLATE-01',
	name: 'Template',
	category: 'contract',
	startDate: '2026-01-05',
	endDate: '2026-03-31',
	status: 'inactive',
	description: null,
	customer: { key: '1', id: 'C-0001', name: 'Example Customer' },
	attachment: { key: '5', id: 'ATT-0001' },
	audit: { createdDateTime: '2026-01-01T10:00:00Z' },
	href: '/objects/projects/project/10',
};

const task = (key: string, id: string, extra: IDataObject = {}) => ({
	key,
	id,
	name: `Task ${id}`,
	taskStatus: 'planned',
	'planned.startDate': '2026-01-05',
	'planned.endDate': '2026-01-30',
	'project.key': '10',
	'project.id': 'TEMPLATE-01',
	'parent.key': null,
	'dependentOn.key': null,
	...extra,
});

// The child task comes first, so the test shows that the node creates the parent first.
const templateTasks = [
	task('102', 'T1.1', { 'parent.key': '101' }),
	task('101', 'T1'),
	task('103', 'T2', { 'dependentOn.key': '101' }),
];

const templateResources = [
	{
		key: '201',
		id: '201',
		description: 'Lead',
		startDate: '2026-01-05',
		'employee.id': 'E-0001',
		'project.key': '10',
	},
];

const created = (key: string) => ({ 'ia::result': { key }, 'ia::status': 201 });
const composite = (results: IDataObject[]) => ok({ 'ia::result': results }, 207);

const createItem = (parameters: Record<string, unknown> = {}) => ({
	authentication: 'oAuth2',
	resource: 'projectSetup',
	operation: 'createFromTemplate',
	templateProject: { mode: 'key', value: '10' },
	newProjectId: 'P-0001',
	newProjectName: 'Example Project',
	restOptions: {},
	...parameters,
});

const readResponses = (tasks: IDataObject[] = templateTasks, resources = templateResources) => [
	ok({ 'ia::result': template }),
	ok({ 'ia::result': projectModel }),
	ok({ 'ia::result': taskModel }),
	queryPage(tasks),
	ok({ 'ia::result': resourceModel }),
	queryPage(resources),
];

async function run(
	parameters: Array<Record<string, unknown>>,
	responses: Parameters<typeof createRestExecuteContext>[1],
	options: { continueOnFail?: boolean } = {},
) {
	const { ctx, requests } = createRestExecuteContext(parameters, responses, options);
	const [output] = await node.execute.call(ctx);
	return { output, requests };
}

const calls = (requests: Array<{ method: string; path: string }>) =>
	requests.map((request) => `${request.method} ${request.path}`);

describe('Project Setup: Create From Template', () => {
	it('copies the project, the tasks in levels and the resources', async () => {
		const { output, requests } = await run(
			[createItem({ restOptions: { startDate: '2026-02-02', customerId: 'C-0002' } })],
			[
				...readResponses(),
				ok(
					{ 'ia::result': { key: '20', id: 'P-0001', href: '/objects/projects/project/20' } },
					201,
				),
				ok({ 'ia::result': { key: '301' } }, 201),
				composite([created('302'), created('303')]),
				ok({ 'ia::result': { key: '401' } }, 201),
			],
		);
		expect(calls(requests)).toEqual([
			'GET /objects/projects/project/10',
			'GET /services/core/model',
			'GET /services/core/model',
			'POST /services/core/query',
			'GET /services/core/model',
			'POST /services/core/query',
			'POST /objects/projects/project',
			'POST /objects/projects/task',
			'POST /services/core/composite',
			'POST /objects/projects/project-resource',
		]);
		expect(requests[3].body).toMatchObject({
			object: 'projects/task',
			filters: [{ $eq: { 'project.key': '10' } }],
		});
		expect((requests[3].body as IDataObject).fields).toEqual(
			expect.arrayContaining(['key', 'id', 'name', 'parent.key', 'dependentOn.key']),
		);
		expect(requests[6].body).toEqual({
			id: 'P-0001',
			name: 'Example Project',
			category: 'contract',
			startDate: '2026-02-02',
			endDate: '2026-04-28',
			customer: { id: 'C-0002' },
		});
		expect(requests[7].body).toEqual({
			id: 'T1',
			name: 'Task T1',
			taskStatus: 'planned',
			planned: { startDate: '2026-02-02', endDate: '2026-02-27' },
			project: { key: '20' },
		});
		const subRequests = requests[8].body as IDataObject[];
		expect(subRequests.map((entry) => entry.body)).toEqual([
			{
				id: 'T1.1',
				name: 'Task T1.1',
				taskStatus: 'planned',
				planned: { startDate: '2026-02-02', endDate: '2026-02-27' },
				project: { key: '20' },
				parent: { key: '301' },
			},
			{
				id: 'T2',
				name: 'Task T2',
				taskStatus: 'planned',
				planned: { startDate: '2026-02-02', endDate: '2026-02-27' },
				project: { key: '20' },
				dependentOn: { key: '301' },
			},
		]);
		expect(subRequests.every((entry) => !!(entry.headers as IDataObject)['Idempotency-Key'])).toBe(
			true,
		);
		expect(requests[9].body).toEqual({
			description: 'Lead',
			startDate: '2026-02-02',
			employee: { id: 'E-0001' },
			project: { key: '20' },
		});
		expect(output).toEqual([
			{
				json: {
					projectKey: '20',
					projectId: 'P-0001',
					projectHref: '/objects/projects/project/20',
					templateKey: '10',
					taskCount: 3,
					templateTaskCount: 3,
					failedTasks: [],
					uncertainTasks: [],
					resourceCount: 1,
					templateResourceCount: 1,
					failedResources: [],
					uncertainResources: [],
					complete: true,
				},
				pairedItem: { item: 0 },
			},
		]);
	});

	it('keeps the dates and the customer without the options and merges the JSON options', async () => {
		const { requests } = await run(
			[
				createItem({
					restOptions: {
						copyResources: false,
						additionalFieldsJson: '{"description": "From template", "id": "IGNORED"}',
						taskOverridesJson: '{"taskStatus": "notStarted"}',
					},
				}),
			],
			[
				ok({ 'ia::result': template }),
				ok({ 'ia::result': projectModel }),
				ok({ 'ia::result': taskModel }),
				queryPage([task('101', 'T1')]),
				ok({ 'ia::result': { key: '20', id: 'P-0001' } }, 201),
				ok({ 'ia::result': { key: '301' } }, 201),
			],
		);
		expect(calls(requests)).not.toContain('POST /objects/projects/project-resource');
		expect(requests[4].body).toEqual({
			id: 'P-0001',
			name: 'Example Project',
			category: 'contract',
			startDate: '2026-01-05',
			endDate: '2026-03-31',
			description: 'From template',
			customer: { key: '1', id: 'C-0001' },
		});
		expect(requests[5].body).toMatchObject({
			taskStatus: 'notStarted',
			planned: { startDate: '2026-01-05' },
		});
	});

	it('finds the template by ID', async () => {
		const { requests } = await run(
			[
				createItem({
					templateProject: { mode: 'id', value: 'TEMPLATE-01' },
					restOptions: { copyResources: false },
				}),
			],
			[
				queryPage([{ key: '10' }]),
				ok({ 'ia::result': template }),
				ok({ 'ia::result': projectModel }),
				ok({ 'ia::result': taskModel }),
				queryPage([]),
				ok({ 'ia::result': { key: '20', id: 'P-0001' } }, 201),
			],
		);
		expect(requests[0].body).toMatchObject({
			object: 'projects/project',
			filters: [{ $eq: { id: 'TEMPLATE-01' } }],
		});
		expect(requests[1].path).toBe('/objects/projects/project/10');
	});

	it('lists failed tasks and skips the tasks below them', async () => {
		const { output } = await run(
			[createItem({ restOptions: { copyResources: false } })],
			[
				...readResponses().slice(0, 4),
				ok({ 'ia::result': { key: '20', id: 'P-0001' } }, 201),
				apiError(400, 'invalidRequest', 'The task ID is not valid'),
			],
		);
		const json = output[0].json;
		expect(json.complete).toBe(false);
		expect(json.taskCount).toBe(0);
		expect(json.failedTasks).toEqual([
			{
				templateKey: '101',
				id: 'T1',
				name: 'Task T1',
				error: 'invalidRequest: REST-1000: The task ID is not valid',
			},
			{
				templateKey: '102',
				id: 'T1.1',
				name: 'Task T1.1',
				error:
					'The node did not create this task, because its parent or predecessor task (template key 101) failed',
			},
			{
				templateKey: '103',
				id: 'T2',
				name: 'Task T2',
				error:
					'The node did not create this task, because its parent or predecessor task (template key 101) failed',
			},
		]);
	});

	it('lists failed resources', async () => {
		const { output } = await run(
			[createItem()],
			[
				...readResponses([]),
				ok({ 'ia::result': { key: '20', id: 'P-0001' } }, 201),
				apiError(400, 'invalidRequest', 'The employee is not valid'),
			],
		);
		expect(output[0].json).toMatchObject({
			complete: false,
			resourceCount: 0,
			failedResources: [
				{ templateKey: '201', error: 'invalidRequest: REST-1000: The employee is not valid' },
			],
		});
	});

	it('says that nothing exists when the project create fails', async () => {
		const { output, requests } = await run(
			[createItem()],
			[...readResponses(), apiError(400, 'invalidRequest', 'The ID is not unique')],
			{ continueOnFail: true },
		);
		expect(requests).toHaveLength(7);
		expect(output[0].json.error).toBe(
			'The node could not create the project: invalidRequest: REST-1000: The ID is not unique',
		);
		expect(output[0].json.description).toContain('created no project, task or resource');
	});

	it('lists a task that Sage Intacct possibly created as uncertain', async () => {
		const reset = () => {
			throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
		};
		const { output } = await run(
			[createItem({ restOptions: { copyResources: false } })],
			[
				...readResponses().slice(0, 4),
				ok({ 'ia::result': { key: '20', id: 'P-0001' } }, 201),
				reset,
			],
		);
		const json = output[0].json;
		expect(json.complete).toBe(false);
		expect(json.taskCount).toBe(0);
		expect(json.uncertainTasks).toEqual([
			expect.objectContaining({ templateKey: '101', id: 'T1', name: 'Task T1' }),
		]);
		expect(json.failedTasks).toEqual([
			expect.objectContaining({
				templateKey: '102',
				error:
					'The node did not create this task, because it does not know the new key of its parent or predecessor task (template key 101)',
			}),
			expect.objectContaining({ templateKey: '103' }),
		]);
	});

	it('lists a resource that Sage Intacct possibly created as uncertain', async () => {
		const { output } = await run(
			[createItem()],
			[...readResponses([]), ok({ 'ia::result': { key: '20', id: 'P-0001' } }, 201), ok('', 504)],
		);
		expect(output[0].json).toMatchObject({
			complete: false,
			resourceCount: 0,
			failedResources: [],
			uncertainResources: [{ templateKey: '201' }],
		});
	});

	it('says that the project possibly exists after a gateway error', async () => {
		const { output, requests } = await run([createItem()], [...readResponses(), ok('', 502)], {
			continueOnFail: true,
		});
		expect(requests).toHaveLength(7);
		expect(output[0].json.error).toMatch(/^Sage Intacct possibly created the project: /);
		expect(output[0].json.description).toMatch(
			/^Sage Intacct may have done this write\. Check before you run the item again\. Look for the project with ID "P-0001"/,
		);
		expect(output[0].json.possiblyWritten).toBe(true);
	});

	it('drops a parent or predecessor reference to the task itself', async () => {
		const { requests } = await run(
			[createItem({ restOptions: { copyResources: false } })],
			[
				...readResponses([
					task('101', 'T1', { 'parent.key': '101', 'dependentOn.key': '101' }),
				]).slice(0, 4),
				ok({ 'ia::result': { key: '20', id: 'P-0001' } }, 201),
				ok(created('301'), 201),
			],
		);
		const body = requests[5].body as IDataObject;
		expect(body.parent).toBeUndefined();
		expect(body.dependentOn).toBeUndefined();
		expect(body.project).toEqual({ key: '20' });
	});

	it('lists a task that Sage Intacct created without a key as uncertain', async () => {
		const { output } = await run(
			[createItem({ restOptions: { copyResources: false } })],
			[
				...readResponses().slice(0, 4),
				ok({ 'ia::result': { key: '20', id: 'P-0001' } }, 201),
				ok({ 'ia::result': { id: 'T1' } }, 201),
			],
		);
		const json = output[0].json;
		expect(json.complete).toBe(false);
		expect(json.uncertainTasks).toEqual([
			{
				templateKey: '101',
				id: 'T1',
				name: 'Task T1',
				error: 'Sage Intacct created this task, but returned no key',
			},
		]);
		expect((json.failedTasks as IDataObject[]).map((failure) => failure.error)).toEqual([
			'The node did not create this task, because it does not know the new key of its parent or predecessor task (template key 101)',
			'The node did not create this task, because it does not know the new key of its parent or predecessor task (template key 101)',
		]);
	});

	it('says which tasks are in a loop and which are below a loop', async () => {
		const { output, requests } = await run(
			[createItem({ restOptions: { copyResources: false } })],
			[
				...readResponses([
					task('101', 'T1', { 'parent.key': '102' }),
					task('102', 'T2', { 'dependentOn.key': '101' }),
					task('103', 'T3', { 'parent.key': '101' }),
				]).slice(0, 4),
				ok({ 'ia::result': { key: '20', id: 'P-0001' } }, 201),
			],
		);
		expect(requests).toHaveLength(5);
		expect((output[0].json.failedTasks as IDataObject[]).map((failure) => failure.error)).toEqual([
			'The node did not create this task, because its references form a loop',
			'The node did not create this task, because its references form a loop',
			'The node did not create this task, because its parent or predecessor task (template key 101) is in a reference loop or below one',
		]);
	});

	it('checks the options before it sends a request', async () => {
		const missingName = await run([createItem({ newProjectName: '' })], [], {
			continueOnFail: true,
		});
		expect(missingName.requests).toHaveLength(0);
		expect(missingName.output[0].json.error).toBe(
			'Set the New Project ID and the New Project Name',
		);

		const badJson = await run([createItem({ restOptions: { taskOverridesJson: '[1]' } })], [], {
			continueOnFail: true,
		});
		expect(badJson.requests).toHaveLength(0);
		expect(badJson.output[0].json.error).toContain('Task Field Overrides (JSON)');
	});

	it('fails before any write when the template has no start date', async () => {
		const { output, requests } = await run(
			[createItem({ restOptions: { startDate: '2026-02-02' } })],
			[ok({ 'ia::result': { ...template, startDate: null } }), ok({ 'ia::result': projectModel })],
			{ continueOnFail: true },
		);
		expect(calls(requests)).toEqual([
			'GET /objects/projects/project/10',
			'GET /services/core/model',
		]);
		expect(output[0].json.error).toContain('has no valid start date');
	});
});

describe('Project template helpers', () => {
	it('moves dates by days across months and years', () => {
		expect(daysBetween('2026-01-05', '2026-02-02')).toBe(28);
		expect(daysBetween('2026-01-05', 'not a date')).toBeUndefined();
		expect(shiftDate('2026-12-30', 3)).toBe('2027-01-02');
		expect(shiftDate('2028-03-01', -1)).toBe('2028-02-29');
		expect(shiftDate('2026-01-05T10:00:00Z', 3)).toBe('2026-01-05T10:00:00Z');
		const model = flattenModel('projects/task', taskModel);
		expect(shiftDates({ 'planned.startDate': '2026-01-05', name: 'A' }, model, 1)).toEqual({
			'planned.startDate': '2026-01-06',
			name: 'A',
		});
	});

	it('keeps only the writable fields that are not dropped', () => {
		const model = flattenModel('projects/project', projectModel);
		expect(writableFields(template, model, ['key', 'id', 'audit', 'attachment', 'status'])).toEqual(
			{
				name: 'Template',
				category: 'contract',
				startDate: '2026-01-05',
				endDate: '2026-03-31',
				'customer.key': '1',
				'customer.id': 'C-0001',
			},
		);
	});

	it('orders tasks after their parent and predecessor and keeps loops out', () => {
		const make = (key: string, parentKey?: string, dependentOnKey?: string): TemplateTask => ({
			key,
			parentKey,
			dependentOnKey,
			fields: {},
		});
		const { levels, unordered } = orderTaskLevels([
			make('3', '2'),
			make('2', '1'),
			make('1'),
			make('4', undefined, '3'),
			make('5', '9'),
			make('6', '7'),
			make('7', '6'),
		]);
		expect(levels.map((level) => level.map((entry) => entry.key))).toEqual([
			['1', '5'],
			['2'],
			['3'],
			['4'],
		]);
		expect(unordered.map((entry) => entry.key)).toEqual(['6', '7']);
	});

	it('finds the reference that puts a task below a loop', () => {
		const make = (key: string, parentKey?: string, dependentOnKey?: string): TemplateTask => ({
			key,
			parentKey,
			dependentOnKey,
			fields: {},
		});
		const tasks = [make('1', '2'), make('2', '1'), make('3', '1'), make('4', '0', '3'), make('0')];
		const keys = new Set(tasks.map((entry) => entry.key));
		const { unordered } = orderTaskLevels(tasks);
		expect(unordered.map((entry) => entry.key)).toEqual(['1', '2', '3', '4']);
		expect(unordered.map((entry) => loopReference(entry, unordered, keys))).toEqual([
			undefined,
			undefined,
			'1',
			'3',
		]);
	});
});
