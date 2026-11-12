import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import type { RestObjectModel } from '../../discovery/rest';
import { getObjectModel } from '../../discovery/rest';
import { errorDetails, isPossiblyWritten, markPossiblyWritten } from '../../shared/errors';
import { runQuery } from '../../shared/restQuery';
import type { Values } from '../../shared/values';
import {
	deepMerge,
	locatorMode,
	locatorValue,
	parseJsonObject,
	toFieldList,
	toIsoDate,
} from '../../shared/values';
import { restRequest } from '../../transport/rest';
import type { PreparedWrite } from '../rest/bulk';
import { prepareWrite, readRestBatchSize, sendWrites } from '../rest/bulk';
import { getByKey, objectPath, resultOf } from '../rest/operations';
import type { OperationContext, OperationResult } from '../types';
import type { TemplateTask } from './template';
import {
	daysBetween,
	DROPPED_FIELDS,
	loopReference,
	orderTaskLevels,
	PROJECT_PATH,
	PROJECT_RESOURCE_PATH,
	shiftDates,
	TASK_PATH,
	taskReferences,
	toBody,
	writableFields,
} from './template';

interface TemplateOptions {
	additionalFieldsJson?: unknown;
	batchSize?: number;
	copyResources?: boolean;
	customerId?: string;
	startDate?: unknown;
	taskOverridesJson?: unknown;
}

interface Failure extends IDataObject {
	templateKey: string;
	error: string;
}

const text = (value: unknown) =>
	value === undefined || value === null ? '' : String(value as string).trim();

const messageOf = (error: unknown) => (error as Error | undefined)?.message ?? 'unknown error';

async function readTemplateKey(ctx: IExecuteFunctions, itemIndex: number): Promise<string> {
	const raw = ctx.getNodeParameter('templateProject', itemIndex, '');
	const value = locatorValue(raw);
	if (!value) {
		throw new NodeOperationError(ctx.getNode(), 'Select a template project', { itemIndex });
	}
	if (locatorMode(raw) !== 'id') return value;
	const found = await runQuery(
		ctx,
		{ object: PROJECT_PATH, fields: ['key'], filters: [{ $eq: { id: value } }] },
		{ limit: 1, itemIndex },
	);
	if (found.length === 0) {
		throw new NodeOperationError(ctx.getNode(), `No project was found with ID "${value}"`, {
			itemIndex,
		});
	}
	return String(found[0].key);
}

/** The records of an object that reference the template project, with their writable fields. */
async function queryByProject(
	ctx: IExecuteFunctions,
	path: string,
	model: RestObjectModel,
	projectKey: string,
	extraFields: string[],
	itemIndex: number,
): Promise<IDataObject[]> {
	const fields = toFieldList([
		'key',
		...extraFields,
		...model.fields.filter((field) => !field.readOnly).map((field) => field.path),
	]);
	return await runQuery(
		ctx,
		{ object: path, fields, filters: [{ $eq: { 'project.key': projectKey } }] },
		{ itemIndex },
	);
}

function toTemplateTask(record: IDataObject, model: RestObjectModel, days: number): TemplateTask {
	const optional = (value: unknown) => text(value) || undefined;
	return {
		key: text(record.key),
		id: optional(record.id),
		name: optional(record.name),
		parentKey: optional(record['parent.key'] ?? (record.parent as IDataObject | undefined)?.key),
		dependentOnKey: optional(
			record['dependentOn.key'] ?? (record.dependentOn as IDataObject | undefined)?.key,
		),
		fields: shiftDates(writableFields(record, model, DROPPED_FIELDS.task), model, days),
	};
}

function taskFailure(task: TemplateTask, error: string): Failure {
	const failure: Failure = { templateKey: task.key, error };
	if (task.id) failure.id = task.id;
	if (task.name) failure.name = task.name;
	return failure;
}

interface TaskOutcomes {
	failures: Failure[];
	/** Tasks whose create request failed in a way that Sage Intacct possibly created them. */
	uncertain: Failure[];
}

/**
 * Creates the tasks level by level in composite requests and puts the new key of each task in
 * `created`. A task whose parent or predecessor failed is not sent.
 */
async function createTasks(
	ctx: IExecuteFunctions,
	tasks: TemplateTask[],
	projectKey: string,
	overrides: Values,
	batchSize: number,
	itemIndex: number,
	created: Map<string, string>,
): Promise<TaskOutcomes> {
	const keys = new Set(tasks.map((task) => task.key));
	const failed = new Set<string>();
	const uncertainKeys = new Set<string>();
	const failures: Failure[] = [];
	const uncertain: Failure[] = [];
	const { levels, unordered } = orderTaskLevels(tasks);

	for (const level of levels) {
		const writes: Array<{ task: TemplateTask; write: PreparedWrite }> = [];
		for (const task of level) {
			const blocked = taskReferences(task, keys).find((key) => failed.has(key));
			if (blocked) {
				failed.add(task.key);
				failures.push(
					taskFailure(
						task,
						uncertainKeys.has(blocked)
							? `The node did not create this task, because it does not know the new key of its parent or predecessor task (template key ${blocked})`
							: `The node did not create this task, because its parent or predecessor task (template key ${blocked}) failed`,
					),
				);
				continue;
			}
			const body = deepMerge(toBody(task.fields), overrides) as IDataObject;
			body.project = { key: projectKey };
			const references = taskReferences(task, keys);
			if (task.parentKey && references.includes(task.parentKey)) {
				body.parent = { key: created.get(task.parentKey) };
			}
			if (task.dependentOnKey && references.includes(task.dependentOnKey)) {
				body.dependentOn = { key: created.get(task.dependentOnKey) };
			}
			writes.push({
				task,
				write: prepareWrite(
					itemIndex,
					{ method: 'POST', path: objectPath(TASK_PATH), body },
					{ path: TASK_PATH, fullRecord: false, output: (result) => result },
				),
			});
		}
		if (writes.length === 0) continue;
		const outcomes = await sendWrites(
			ctx,
			writes.map((entry) => entry.write),
			batchSize,
		);
		for (const { task, write } of writes) {
			const outcome = outcomes.get(write);
			const key = outcome && 'result' in outcome ? text((outcome.result as IDataObject).key) : '';
			if (key) {
				created.set(task.key, key);
				continue;
			}
			failed.add(task.key);
			const error = outcome && 'error' in outcome ? outcome.error : undefined;
			if (!outcome || error === undefined || isPossiblyWritten(error)) {
				uncertainKeys.add(task.key);
				const reason = error
					? messageOf(error)
					: 'Sage Intacct created this task, but returned no key';
				uncertain.push(taskFailure(task, reason));
				continue;
			}
			failures.push(taskFailure(task, messageOf(error)));
		}
	}
	for (const task of unordered) {
		const reference = loopReference(task, unordered, keys);
		failures.push(
			taskFailure(
				task,
				reference
					? `The node did not create this task, because its parent or predecessor task (template key ${reference}) is in a reference loop or below one`
					: 'The node did not create this task, because its references form a loop',
			),
		);
	}
	return { failures, uncertain };
}

async function createResources(
	ctx: IExecuteFunctions,
	resources: Array<{ key: string; body: IDataObject }>,
	projectKey: string,
	batchSize: number,
	itemIndex: number,
): Promise<{ count: number; failures: Failure[]; uncertain: Failure[] }> {
	if (resources.length === 0) return { count: 0, failures: [], uncertain: [] };
	const writes = resources.map((resource) => ({
		resource,
		write: prepareWrite(
			itemIndex,
			{
				method: 'POST',
				path: objectPath(PROJECT_RESOURCE_PATH),
				body: { ...resource.body, project: { key: projectKey } },
			},
			{ path: PROJECT_RESOURCE_PATH, fullRecord: false, output: (result) => result },
		),
	}));
	const outcomes = await sendWrites(
		ctx,
		writes.map((entry) => entry.write),
		batchSize,
	);
	const failures: Failure[] = [];
	const uncertain: Failure[] = [];
	for (const { resource, write } of writes) {
		const outcome = outcomes.get(write);
		if (outcome && 'error' in outcome) {
			const failure = { templateKey: resource.key, error: messageOf(outcome.error) };
			if (isPossiblyWritten(outcome.error)) uncertain.push(failure);
			else failures.push(failure);
		}
	}
	return { count: resources.length - failures.length - uncertain.length, failures, uncertain };
}

function readOptions(ctx: IExecuteFunctions, itemIndex: number) {
	const options = ctx.getNodeParameter('restOptions', itemIndex, {}) as TemplateOptions;
	const projectId = text(ctx.getNodeParameter('newProjectId', itemIndex, ''));
	const projectName = text(ctx.getNodeParameter('newProjectName', itemIndex, ''));
	if (!projectId || !projectName) {
		throw new NodeOperationError(ctx.getNode(), 'Set the New Project ID and the New Project Name', {
			itemIndex,
		});
	}
	const startDate = options.startDate ? toIsoDate(options.startDate) : undefined;
	if (options.startDate && !startDate) {
		throw new NodeOperationError(ctx.getNode(), 'The Start Date is not a valid date', {
			itemIndex,
		});
	}
	return {
		projectId,
		projectName,
		startDate,
		customerId: text(options.customerId),
		copyResources: options.copyResources !== false,
		projectFields: parseJsonObject(
			ctx,
			options.additionalFieldsJson ?? '{}',
			itemIndex,
			'Additional Project Fields (JSON)',
		),
		taskOverrides: parseJsonObject(
			ctx,
			options.taskOverridesJson ?? '{}',
			itemIndex,
			'Task Field Overrides (JSON)',
		),
		batchSize: readRestBatchSize(ctx, itemIndex),
	};
}

/**
 * Copies a template project with its tasks and project resources. The node reads all template data
 * and builds all copies before the first write, so a read error creates nothing.
 */
export async function createFromTemplate(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const options = readOptions(this, itemIndex);
	const templateKey = await readTemplateKey(this, itemIndex);
	const template = await getByKey(this, PROJECT_PATH, templateKey, itemIndex);
	const projectModel = await getObjectModel(this, PROJECT_PATH, itemIndex);

	let days = 0;
	if (options.startDate) {
		const templateStart = text(template.startDate);
		const difference = templateStart ? daysBetween(templateStart, options.startDate) : undefined;
		if (difference === undefined) {
			throw new NodeOperationError(
				this.getNode(),
				'The template project has no valid start date, so the node cannot move the dates',
				{
					itemIndex,
					description: 'Set the start date of the template, or remove the Start Date option.',
				},
			);
		}
		days = difference;
	}

	const taskModel = await getObjectModel(this, TASK_PATH, itemIndex);
	const taskRecords = await queryByProject(
		this,
		TASK_PATH,
		taskModel,
		templateKey,
		['id', 'name', 'parent.key', 'dependentOn.key'],
		itemIndex,
	);
	const tasks = taskRecords.map((record) => toTemplateTask(record, taskModel, days));

	const resources: Array<{ key: string; body: IDataObject }> = [];
	if (options.copyResources) {
		const resourceModel = await getObjectModel(this, PROJECT_RESOURCE_PATH, itemIndex);
		const records = await queryByProject(
			this,
			PROJECT_RESOURCE_PATH,
			resourceModel,
			templateKey,
			[],
			itemIndex,
		);
		for (const record of records) {
			const fields = writableFields(record, resourceModel, DROPPED_FIELDS.resource);
			resources.push({
				key: text(record.key),
				body: toBody(shiftDates(fields, resourceModel, days)),
			});
		}
	}

	const projectFields = shiftDates(
		writableFields(template, projectModel, DROPPED_FIELDS.project),
		projectModel,
		days,
	);
	const projectBody = deepMerge(toBody(projectFields), options.projectFields) as IDataObject;
	projectBody.id = options.projectId;
	projectBody.name = options.projectName;
	if (options.customerId) projectBody.customer = { id: options.customerId };

	let project: IDataObject;
	try {
		project = resultOf(
			await restRequest.call(this, {
				method: 'POST',
				path: objectPath(PROJECT_PATH),
				body: projectBody,
				itemIndex,
			}),
		);
	} catch (error) {
		const details = errorDetails(error);
		const detailText = details ? ` Error details: ${details}` : '';
		if (isPossiblyWritten(error)) {
			throw markPossiblyWritten(
				new NodeOperationError(
					this.getNode(),
					`Sage Intacct possibly created the project: ${messageOf(error)}`,
					{
						itemIndex,
						description: `Look for the project with ID "${options.projectId}" in Sage Intacct. The node created no task or resource. If the project exists, delete it before you run the item again, or add the tasks and resources yourself.${detailText}`,
					},
				),
			);
		}
		throw new NodeOperationError(
			this.getNode(),
			`The node could not create the project: ${messageOf(error)}`,
			{
				itemIndex,
				description: `The node created no project, task or resource.${detailText}`,
			},
		);
	}

	const projectKey = text(project.key);
	const projectId = text(project.id) || options.projectId;
	if (!projectKey) {
		throw new NodeOperationError(this.getNode(), 'The project create returned no key', {
			itemIndex,
			description: `Look for the project with ID "${projectId}" before you run the item again. The node created no task or resource.`,
		});
	}

	const createdTasks = new Map<string, string>();
	try {
		const taskResult = await createTasks(
			this,
			tasks,
			projectKey,
			options.taskOverrides,
			options.batchSize,
			itemIndex,
			createdTasks,
		);
		const resourceResult = await createResources(
			this,
			resources,
			projectKey,
			options.batchSize,
			itemIndex,
		);
		const output: IDataObject = {
			projectKey,
			projectId,
			templateKey,
			taskCount: createdTasks.size,
			templateTaskCount: tasks.length,
			failedTasks: taskResult.failures,
			uncertainTasks: taskResult.uncertain,
			complete: [
				taskResult.failures,
				taskResult.uncertain,
				resourceResult.failures,
				resourceResult.uncertain,
			].every((list) => list.length === 0),
		};
		if (project.href !== undefined) output.projectHref = project.href;
		if (options.copyResources) {
			output.resourceCount = resourceResult.count;
			output.templateResourceCount = resources.length;
			output.failedResources = resourceResult.failures;
			output.uncertainResources = resourceResult.uncertain;
		}
		return output;
	} catch (error) {
		throw new NodeOperationError(
			this.getNode(),
			`The project (key ${projectKey}, ID ${projectId}) exists, but the node stopped: ${messageOf(error)}`,
			{
				itemIndex,
				description: `Do not run this item again, because the project already exists. The node created ${createdTasks.size} of ${tasks.length} tasks. Add the missing tasks and resources to the project, or delete the project.`,
			},
		);
	}
}
