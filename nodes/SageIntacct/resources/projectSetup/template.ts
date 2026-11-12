import type { IDataObject } from 'n8n-workflow';

import type { RestObjectModel } from '../../discovery/rest';
import { expandDotted, flattenDotted } from '../../shared/restValues';
import type { Values } from '../../shared/values';

export const PROJECT_PATH = 'projects/project';
export const TASK_PATH = 'projects/task';
export const PROJECT_RESOURCE_PATH = 'projects/project-resource';

/**
 * The fields that the copies do not get. The node sets the new project reference, the parent task and
 * the predecessor task itself. A new project gets the default status, because a template project is
 * often inactive.
 */
export const DROPPED_FIELDS = {
	project: ['key', 'id', 'href', 'audit', 'attachment', 'status'],
	task: ['key', 'href', 'audit', 'attachment', 'project', 'parent', 'dependentOn', 'root'],
	resource: ['key', 'id', 'href', 'audit', 'project'],
};

const isUnder = (path: string, name: string) => path === name || path.startsWith(`${name}.`);

const isEmpty = (value: unknown) => value === null || value === undefined || value === '';

/**
 * The writable fields of a record from the model as dotted paths, without the dropped fields and
 * empty values. A record from the query service already has dotted paths.
 */
export function writableFields(
	record: IDataObject,
	model: RestObjectModel,
	dropped: string[],
): Values {
	const writable = new Set(
		model.fields.filter((field) => !field.readOnly).map((field) => field.path),
	);
	return Object.fromEntries(
		Object.entries(flattenDotted(record)).filter(
			([path, value]) =>
				writable.has(path) && !dropped.some((name) => isUnder(path, name)) && !isEmpty(value),
		),
	);
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function dayNumber(date: string): number | undefined {
	const match = DATE.exec(date);
	if (!match) return undefined;
	return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86_400_000;
}

/** The number of days from one YYYY-MM-DD date to another, or undefined for a date that is not valid. */
export function daysBetween(from: string, to: string): number | undefined {
	const start = dayNumber(from);
	const end = dayNumber(to);
	return start === undefined || end === undefined ? undefined : end - start;
}

export function shiftDate(date: string, days: number): string {
	const day = dayNumber(date);
	if (day === undefined) return date;
	return new Date((day + days) * 86_400_000).toISOString().slice(0, 10);
}

/** Moves each date field of the model by the number of days. Other values do not change. */
export function shiftDates(fields: Values, model: RestObjectModel, days: number): Values {
	if (days === 0) return fields;
	const dates = new Set(
		model.fields.filter((field) => field.format === 'date').map((field) => field.path),
	);
	return Object.fromEntries(
		Object.entries(fields).map(([path, value]) => [
			path,
			dates.has(path) && typeof value === 'string' ? shiftDate(value, days) : value,
		]),
	);
}

export function toBody(fields: Values): IDataObject {
	return expandDotted(fields) as IDataObject;
}

export interface TemplateTask {
	key: string;
	id?: string;
	name?: string;
	parentKey?: string;
	dependentOnKey?: string;
	fields: Values;
}

/** The keys of the template tasks that a task needs before the node can create it. */
export function taskReferences(task: TemplateTask, keys: Set<string>): string[] {
	return [task.parentKey, task.dependentOnKey].filter(
		(key): key is string => !!key && key !== task.key && keys.has(key),
	);
}

/**
 * Puts the tasks in levels. A task is in a later level than its parent task and its predecessor task,
 * so the node knows their new keys when it creates the task. Tasks in a reference loop stay out.
 */
export function orderTaskLevels(tasks: TemplateTask[]): {
	levels: TemplateTask[][];
	unordered: TemplateTask[];
} {
	const keys = new Set(tasks.map((task) => task.key));
	const placed = new Set<string>();
	const levels: TemplateTask[][] = [];
	let remaining = [...tasks];
	while (remaining.length > 0) {
		const level = remaining.filter((task) =>
			taskReferences(task, keys).every((key) => placed.has(key)),
		);
		if (level.length === 0) break;
		levels.push(level);
		for (const task of level) placed.add(task.key);
		remaining = remaining.filter((task) => !placed.has(task.key));
	}
	return { levels, unordered: remaining };
}

/**
 * For a task that `orderTaskLevels` left out: the template key of its reference that is in a loop or
 * below a loop. Undefined when the task itself is in a reference loop.
 */
export function loopReference(
	task: TemplateTask,
	unordered: TemplateTask[],
	keys: Set<string>,
): string | undefined {
	const byKey = new Map(unordered.map((entry) => [entry.key, entry]));
	const seen = new Set<string>();
	const stack = taskReferences(task, keys);
	while (stack.length > 0) {
		const key = stack.pop() ?? '';
		if (key === task.key) return undefined;
		const next = byKey.get(key);
		if (seen.has(key) || !next) continue;
		seen.add(key);
		stack.push(...taskReferences(next, keys));
	}
	return taskReferences(task, keys).find((key) => byKey.has(key));
}
