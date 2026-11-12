import type { IDataObject, IExecuteFunctions, INodePropertyOptions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { restRequest } from '../transport/rest';
import { QUERY_PATH } from './constants';
import type { NodeContext } from './values';
import { isPlainObject, locatorValue, parseJsonValue, unwrapLocator } from './values';

export const MAX_QUERY_SIZE = 4000;

/** The filter operators of the query service, from the public OpenAPI spec. */
export const FILTER_OPERATORS: INodePropertyOptions[] = [
	{ name: 'Between', value: '$between', description: 'The value is in the range, inclusive' },
	{ name: 'Contains', value: '$contains', description: 'Not for date fields' },
	{ name: 'Does Not Contain', value: '$notContains', description: 'Not for date fields' },
	{ name: 'Does Not End With', value: '$notEndsWith', description: 'Not for date fields' },
	{ name: 'Does Not Start With', value: '$notStartsWith', description: 'Not for date fields' },
	{ name: 'Ends With', value: '$endsWith', description: 'Not for date fields' },
	{ name: 'Equal', value: '$eq' },
	{ name: 'Greater Than', value: '$gt' },
	{ name: 'Greater Than or Equal', value: '$gte' },
	{ name: 'Has', value: '$has', description: 'An array field contains the value' },
	{ name: 'In', value: '$in', description: 'The value is one of the values in the list' },
	{ name: 'Less Than', value: '$lt' },
	{ name: 'Less Than or Equal', value: '$lte' },
	{ name: 'Not Between', value: '$notBetween', description: 'The value is not in the range' },
	{ name: 'Not Equal', value: '$ne' },
	{
		name: 'Not In',
		value: '$notIn',
		description: 'The value is not one of the values in the list',
	},
	{ name: 'Starts With', value: '$startsWith', description: 'Not for date fields' },
];

const OPERATORS = new Set(FILTER_OPERATORS.map((operator) => String(operator.value)));
const LIST_OPERATORS = new Set(['$in', '$notIn']);
const RANGE_OPERATORS = new Set(['$between', '$notBetween']);
const BOOLEAN_OPERATORS = new Set(['$eq', '$ne']);

/** A row of the Filters. The field and the value can be resource locator objects. */
export interface FilterCondition {
	field?: unknown;
	operator?: string;
	value?: unknown;
}

export interface QueryFilter {
	filters: IDataObject[];
	filterExpression?: string;
}

export interface RestFilterJson extends QueryFilter {
	filterParameters?: IDataObject;
}

export interface QueryBody extends IDataObject {
	object: string;
	fields: string[];
}

function toList(value: unknown): unknown[] {
	if (Array.isArray(value)) return value;
	const text = String(value ?? '').trim();
	if (text.startsWith('[')) {
		try {
			const parsed = JSON.parse(text) as unknown;
			if (Array.isArray(parsed)) return parsed;
		} catch {
			// Not JSON, so the text is a comma-separated list.
		}
	}
	return text
		.split(',')
		.map((entry) => entry.trim())
		.filter((entry) => entry !== '');
}

function toConditionValue(operator: string, value: unknown): unknown {
	if (LIST_OPERATORS.has(operator) || RANGE_OPERATORS.has(operator)) return toList(value);
	if (BOOLEAN_OPERATORS.has(operator) && (value === 'true' || value === 'false')) {
		return value === 'true';
	}
	return value ?? '';
}

/** Builds the `filters` array from the Filters conditions. Throws an Error for a wrong condition. */
export function buildConditionFilters(conditions: FilterCondition[]): IDataObject[] {
	return conditions.map((condition, index) => {
		const field = locatorValue(condition.field);
		const operator = String(condition.operator ?? '$eq');
		if (!field) throw new Error(`Set the field of filter condition ${index + 1}`);
		if (!OPERATORS.has(operator)) {
			throw new Error(`The operator "${operator}" of filter condition ${index + 1} is not valid`);
		}
		const value = toConditionValue(operator, unwrapLocator(condition.value));
		if (RANGE_OPERATORS.has(operator) && (value as unknown[]).length !== 2) {
			throw new Error(
				`Filter condition ${index + 1} needs two values separated by a comma, for example 1,100`,
			);
		}
		return { [operator]: { [field]: value } } as IDataObject;
	});
}

const FILTER_JSON_KEYS = new Set(['filters', 'filterExpression', 'filterParameters']);

/**
 * Reads a Filter (JSON) value of the query service: an array of filter conditions, or an object with
 * `filters`, `filterExpression` and `filterParameters`. Returns undefined when the value sets nothing.
 */
export function parseRestFilterJson(
	ctx: NodeContext,
	raw: unknown,
	itemIndex?: number,
): RestFilterJson | undefined {
	const parsed = parseJsonValue(ctx, raw, itemIndex, 'Filter (JSON)');
	if (parsed === undefined || parsed === null) return undefined;
	const invalid = () =>
		new NodeOperationError(ctx.getNode(), 'The "Filter (JSON)" value is not valid', {
			itemIndex,
			description:
				'Use an array such as [{"$eq": {"status": "active"}}] or an object such as {"filters": [...], "filterExpression": "1 or 2"}.',
		});
	const object = Array.isArray(parsed) ? { filters: parsed } : parsed;
	if (!isPlainObject(object)) throw invalid();
	if (Object.keys(object).some((key) => !FILTER_JSON_KEYS.has(key))) throw invalid();
	const { filters = [], filterExpression, filterParameters } = object;
	if (!Array.isArray(filters) || !filters.every(isPlainObject)) throw invalid();
	if (filterExpression !== undefined && typeof filterExpression !== 'string') throw invalid();
	if (filterParameters !== undefined && !isPlainObject(filterParameters)) throw invalid();
	if (filters.length === 0 && !filterParameters) return undefined;
	const result: RestFilterJson = { filters: filters as IDataObject[] };
	if (filterExpression !== undefined) result.filterExpression = filterExpression;
	if (filterParameters) result.filterParameters = filterParameters as IDataObject;
	return result;
}

/**
 * The filter of Get Many. Filter (JSON) replaces the conditions. A custom Filter Expression replaces
 * the Match setting.
 */
export function buildQueryFilter(
	conditions: FilterCondition[],
	match: string,
	customExpression?: string,
	json?: QueryFilter,
): QueryFilter | undefined {
	if (json && json.filters.length > 0) {
		return json.filterExpression
			? { filters: json.filters, filterExpression: json.filterExpression }
			: { filters: json.filters };
	}
	if (conditions.length === 0) return undefined;
	const filters = buildConditionFilters(conditions);
	const expression = customExpression?.trim();
	if (expression) return { filters, filterExpression: expression };
	return filters.length > 1
		? { filters, filterExpression: match === 'or' ? 'or' : 'and' }
		: { filters };
}

export function buildOrderBy(rules: Array<{ field?: unknown; direction?: string }>): IDataObject[] {
	return rules
		.filter((rule) => locatorValue(rule.field))
		.map((rule) => ({
			[locatorValue(rule.field)]: rule.direction === 'desc' ? 'desc' : 'asc',
		}));
}

/**
 * Runs a query and follows `ia::meta.next` until the limit or the end. Each page is one API
 * transaction. Without a limit, each page has the maximum size of 4000.
 */
export async function runQuery(
	ctx: IExecuteFunctions,
	body: QueryBody,
	options: { limit?: number; itemIndex: number },
): Promise<IDataObject[]> {
	const { limit, itemIndex } = options;
	if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
		throw new NodeOperationError(
			ctx.getNode(),
			`The Limit must be a whole number of 1 or more, not "${String(limit)}"`,
			{ itemIndex },
		);
	}
	const records: IDataObject[] = [];
	let start = 1;
	for (;;) {
		const remaining = options.limit === undefined ? MAX_QUERY_SIZE : options.limit - records.length;
		const size = Math.max(1, Math.min(MAX_QUERY_SIZE, remaining));
		const response = await restRequest.call(ctx, {
			method: 'POST',
			path: QUERY_PATH,
			body: { ...body, start, size },
			itemIndex: options.itemIndex,
			idempotent: true,
		});
		const page = Array.isArray(response['ia::result'])
			? (response['ia::result'] as IDataObject[])
			: [];
		records.push(...page);
		if (options.limit !== undefined && records.length >= options.limit) {
			return records.slice(0, options.limit);
		}
		const next = Number((response['ia::meta'] as IDataObject | undefined)?.next);
		if (page.length === 0 || !Number.isInteger(next) || next <= start) return records;
		start = next;
	}
}
