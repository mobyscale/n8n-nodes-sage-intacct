import type {
	IDataObject,
	ILoadOptionsFunctions,
	INodeListSearchResult,
	INodeProperties,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import type { CatalogObject } from '../SageIntacct/catalog';
import { getModules, getObject, getObjects } from '../SageIntacct/catalog';
import { searchCatalogObjects } from '../SageIntacct/methods/restListSearch';
import { QUERY_PATH } from '../SageIntacct/shared/constants';
import type { RestFilterJson } from '../SageIntacct/shared/restQuery';
import { parseRestFilterJson } from '../SageIntacct/shared/restQuery';
import { normalizeObjectPath, restObjectLocator } from '../SageIntacct/shared/restObject';
import { locatorValue, toFieldList } from '../SageIntacct/shared/values';
import { restRequest } from '../SageIntacct/transport/rest';
import type { PageRequest, TriggerSource } from './poll';
import type { TriggerEvent } from './state';
import { compareRestTimestamps } from './state';

export const REST_KEY_FIELD = 'key';
export const REST_MAX_PAGE_SIZE = 4000;

export const REST_TIMESTAMP_FIELDS: Record<TriggerEvent, string> = {
	created: 'audit.createdDateTime',
	createdOrUpdated: 'audit.modifiedDateTime',
};

/** The query service has no not-null operator. A floor date removes records with an empty timestamp. */
const TIMESTAMP_FLOOR = '1970-01-01T00:00:00Z';

const REST_OBJECT_PARAMETER = 'restObject';

/** The catalog objects that have the timestamp field of the event. */
export function watchableObjects(event: TriggerEvent): CatalogObject[] {
	const field = REST_TIMESTAMP_FIELDS[event];
	return getObjects().filter((object) => object.timestampFields?.includes(field));
}

const moduleNames = new Map(getModules().map((module) => [module.key, module.name]));

/** The catalog objects with the timestamp field of the selected event. It does not call the API. */
export async function searchRestTriggerObjects(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const event = this.getNodeParameter('event', 'createdOrUpdated') as TriggerEvent;
	return searchCatalogObjects(
		watchableObjects(REST_TIMESTAMP_FIELDS[event] ? event : 'createdOrUpdated'),
		filter,
		paginationToken,
		(object) => `${object.name} (${moduleNames.get(object.module) ?? object.module})`,
	);
}

export const restProperties: INodeProperties[] = [
	{
		...restObjectLocator({
			name: REST_OBJECT_PARAMETER,
			description: 'The object to watch',
			searchListMethod: 'searchRestTriggerObjects',
			listHint:
				'The standard objects with the audit timestamp fields, from the catalog. The list does not call the API.',
		}),
		displayOptions: { show: { authentication: ['oAuth2'] } },
	},
];

/**
 * Puts the timestamp filter first and joins it with AND to the filters of the user. The numbers in
 * the filter expression of the user move up by one, because the timestamp filter is number 1.
 */
export function mergeRestFilters(
	timestampFilter: IDataObject | undefined,
	user: RestFilterJson | undefined,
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
	const value = ctx.getNodeParameter(REST_OBJECT_PARAMETER, '', { extractValue: true });
	const path = normalizeObjectPath(value);
	if (!path) {
		const text = locatorValue(value);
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
	const userFilter = parseRestFilterJson(ctx, options.restFilter);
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
			path: QUERY_PATH,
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
