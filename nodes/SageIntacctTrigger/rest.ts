import type {
	IDataObject,
	INodeProperties,
	INodePropertyOptions,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { getModules, getObject, getObjects } from '../SageIntacct/catalog';
import { ANY_OBJECT_RESOURCE, normalizeObjectPath } from '../SageIntacct/shared/restObject';
import { restRequest } from '../SageIntacct/transport/rest';
import type { PageRequest, TriggerSource } from './poll';
import { toFieldList } from './poll';
import type { TriggerEvent } from './state';
import { compareRestTimestamps } from './state';

export const REST_KEY_FIELD = 'key';
export const REST_MAX_PAGE_SIZE = 4000;
export const ANY_OBJECT = 'anyObject';

export const REST_TIMESTAMP_FIELDS: Record<TriggerEvent, string> = {
	created: 'audit.createdDateTime',
	createdOrUpdated: 'audit.modifiedDateTime',
};

/** The query service has no not-null operator. A floor date removes records with an empty timestamp. */
const TIMESTAMP_FLOOR = '1970-01-01T00:00:00Z';

const showRest = { authentication: ['oAuth2'] };

const EVENTS = Object.keys(REST_TIMESTAMP_FIELDS) as TriggerEvent[];

/** The catalog objects of a module that have the timestamp field of the event. */
export function watchableObjects(moduleKey: string, event: TriggerEvent): INodePropertyOptions[] {
	const field = REST_TIMESTAMP_FIELDS[event];
	return getObjects(moduleKey)
		.filter((object) => object.timestampFields?.includes(field))
		.map((object) => ({ name: object.name, value: object.path }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

const watchableModules = getModules().filter((module) =>
	EVENTS.some((event) => watchableObjects(module.key, event).length > 0),
);

const moduleOptions: INodePropertyOptions[] = [
	...watchableModules.map((module) => ({ name: module.name, value: module.key })),
	{
		name: 'Any Object (Enter Path)',
		value: ANY_OBJECT,
		description: 'An object that is not in the list, for example a custom object',
	},
];

function objectProperty(
	moduleKey: string,
	options: INodePropertyOptions[],
	events?: TriggerEvent[],
): INodeProperties {
	return {
		displayName: 'Object',
		name: 'restObject',
		type: 'options',
		noDataExpression: true,
		displayOptions: {
			show: { ...showRest, module: [moduleKey], ...(events ? { event: events } : {}) },
		},
		options,
		default: String(options[0]?.value ?? ''),
		description:
			'The object to watch. The list shows only objects with the audit timestamp fields.',
	};
}

/** One object list for each module. A module gets one list for each event only when the lists differ. */
function objectProperties(moduleKey: string): INodeProperties[] {
	const lists = EVENTS.map((event) => watchableObjects(moduleKey, event));
	const same = lists.every((list) => JSON.stringify(list) === JSON.stringify(lists[0]));
	if (same) return [objectProperty(moduleKey, lists[0])];
	return EVENTS.map((event, index) => objectProperty(moduleKey, lists[index], [event])).filter(
		(property) => (property.options ?? []).length > 0,
	);
}

export const restProperties: INodeProperties[] = [
	{
		displayName: 'Module',
		name: 'module',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: showRest },
		options: moduleOptions,
		default: 'accounts-receivable',
		description: 'The Sage Intacct application of the object',
	},
	...watchableModules.flatMap((module) => objectProperties(module.key)),
	{
		displayName: 'Object Path',
		name: 'objectPath',
		type: 'string',
		required: true,
		displayOptions: { show: { ...showRest, module: [ANY_OBJECT] } },
		default: '',
		placeholder: 'e.g. accounts-receivable/customer',
		description:
			'The path of the object in the form application/object, as in the REST API. For a custom object, use the path from the object model.',
	},
];

export interface RestFilter {
	filters: IDataObject[];
	filterExpression?: string;
	filterParameters?: IDataObject;
}

/** Reads the Filter (JSON) option: an array of filters, or an object with `filters`. */
export function parseRestFilter(ctx: IPollFunctions, value: unknown): RestFilter | undefined {
	let parsed = value;
	if (typeof value === 'string') {
		if (!value.trim()) return undefined;
		try {
			parsed = JSON.parse(value);
		} catch {
			throw new NodeOperationError(ctx.getNode(), 'The "Filter (JSON)" value is not valid JSON');
		}
	}
	if (parsed === undefined || parsed === null) return undefined;
	const invalid = () =>
		new NodeOperationError(
			ctx.getNode(),
			'The "Filter (JSON)" value must be an array of filters or an object with "filters"',
		);
	if (Array.isArray(parsed)) parsed = { filters: parsed };
	if (typeof parsed !== 'object') throw invalid();
	const object = parsed as IDataObject;
	if (Object.keys(object).length === 0) return undefined;
	const filters = object.filters ?? [];
	if (
		!Array.isArray(filters) ||
		!filters.every(
			(filter) => typeof filter === 'object' && filter !== null && !Array.isArray(filter),
		)
	) {
		throw invalid();
	}
	if (object.filterExpression !== undefined && typeof object.filterExpression !== 'string') {
		throw invalid();
	}
	const filterParameters = object.filterParameters;
	if (
		filterParameters !== undefined &&
		(typeof filterParameters !== 'object' ||
			filterParameters === null ||
			Array.isArray(filterParameters))
	) {
		throw invalid();
	}
	return {
		filters: filters as IDataObject[],
		filterExpression: object.filterExpression as string | undefined,
		filterParameters: filterParameters as IDataObject | undefined,
	};
}

/**
 * Puts the timestamp filter first and joins it with AND to the filters of the user. The numbers in
 * the filter expression of the user move up by one, because the timestamp filter is number 1.
 */
export function mergeRestFilters(
	timestampFilter: IDataObject | undefined,
	user: RestFilter | undefined,
): IDataObject {
	const body: IDataObject = {};
	if (user?.filterParameters) body.filterParameters = user.filterParameters;
	const userFilters = user?.filters ?? [];
	const expression = user?.filterExpression?.trim() ?? '';

	if (!timestampFilter) {
		if (userFilters.length > 0) body.filters = userFilters;
		if (userFilters.length > 0 && expression) body.filterExpression = expression;
		return body;
	}

	body.filters = [timestampFilter, ...userFilters];
	if (userFilters.length === 0 || !expression || expression.toLowerCase() === 'and') return body;
	const inner =
		expression.toLowerCase() === 'or'
			? userFilters.map((_, index) => String(index + 2)).join(' or ')
			: expression.replace(/\d+/g, (number) => String(Number(number) + 1));
	body.filterExpression = `1 and (${inner})`;
	return body;
}

function getObjectPath(ctx: IPollFunctions): string {
	const module = ctx.getNodeParameter('module') as string;
	const value = ctx.getNodeParameter(module === ANY_OBJECT ? 'objectPath' : 'restObject', '');
	const path = normalizeObjectPath(ANY_OBJECT_RESOURCE, value);
	if (!path) {
		const text = String(value ?? '').trim();
		throw new NodeOperationError(
			ctx.getNode(),
			text ? `Not a valid object path: "${text.slice(0, 80)}"` : 'Select an object',
		);
	}
	return path;
}

export function createRestSource(
	ctx: IPollFunctions,
	event: TriggerEvent,
	options: IDataObject,
): TriggerSource {
	const object = getObjectPath(ctx);
	const timestampField = REST_TIMESTAMP_FIELDS[event];
	const userFilter = parseRestFilter(ctx, options.restFilter);
	const catalogFields = getObject(object)?.defaultFields ?? [];
	const fields = [
		...new Set([
			REST_KEY_FIELD,
			...catalogFields,
			timestampField,
			...toFieldList(options.additionalFields),
		]),
	];

	const readPage = async (request: PageRequest) => {
		const direction = request.descending ? 'desc' : 'asc';
		const timestampFilter = request.since
			? { [request.since.after ? '$gt' : '$gte']: { [timestampField]: request.since.mark } }
			: { $gte: { [timestampField]: TIMESTAMP_FLOOR } };
		const body: IDataObject = {
			object,
			fields: request.keysOnly ? [REST_KEY_FIELD, timestampField] : fields,
			...mergeRestFilters(timestampFilter, userFilter),
			orderBy: [{ [timestampField]: direction }, { [REST_KEY_FIELD]: direction }],
			start: request.offset + 1,
			size: request.size,
		};
		const response = await restRequest.call(ctx, {
			method: 'POST',
			path: '/services/core/query',
			body,
			idempotent: true,
		});
		const result = response['ia::result'];
		const records = Array.isArray(result)
			? (result.filter((entry) => typeof entry === 'object' && entry !== null) as IDataObject[])
			: [];
		const next = (response['ia::meta'] as IDataObject | undefined)?.next;
		const nextStart = Number(next);
		const nextOffset =
			next !== null &&
			next !== undefined &&
			Number.isInteger(nextStart) &&
			nextStart > request.offset + 1
				? nextStart - 1
				: undefined;
		return { records, nextOffset: records.length > 0 ? nextOffset : undefined };
	};

	return {
		config: { api: 'rest', object, event },
		compare: compareRestTimestamps,
		keyField: REST_KEY_FIELD,
		timestampField,
		maxPageSize: REST_MAX_PAGE_SIZE,
		readPage,
		toOutput: async (records) => records,
	};
}
