import type { FieldType } from './convert';
import { toIntacctDate } from './convert';
import type { ComparisonOp, QueryFilter } from './functions';
import { XmlBuildError } from './writer';

const FIELD_PATH = /^[A-Za-z0-9_.]+$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_TIME =
	/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/;

type Scalar = string | number | boolean;

const OPERATORS: Record<ComparisonOp, string> = {
	equalto: '=',
	notequalto: '=',
	lessthan: '<',
	lessthanorequalto: '<=',
	greaterthan: '>',
	greaterthanorequalto: '>=',
	like: 'LIKE',
	notlike: 'NOT LIKE',
};

function isScalar(value: unknown): value is Scalar {
	return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function assertField(field: unknown): string {
	if (typeof field !== 'string' || !FIELD_PATH.test(field)) {
		throw new XmlBuildError(`Invalid field name: ${JSON.stringify(String(field).slice(0, 60))}`);
	}
	return field;
}

/** Quotes a value for a readByQuery condition. Backslashes and single quotes are escaped. */
export function quoteValue(value: Scalar): string {
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) throw new XmlBuildError('Numbers must be finite');
		return String(value);
	}
	const text = typeof value === 'boolean' ? String(value) : value;
	return `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/**
 * Converts an ISO date or date-time to the Intacct format without a time zone shift. The time zone
 * suffix is dropped. Values that are not ISO dates stay unchanged.
 */
export function toIntacctDateValue(value: Scalar, type?: FieldType): Scalar {
	if (typeof value !== 'string') return value;
	const text = value.trim();
	const dateTime = ISO_DATE_TIME.exec(text);
	if (dateTime && type !== 'date') {
		const [, date, hh, mi, ss] = dateTime;
		return `${toIntacctDate(date)} ${hh}:${mi}:${ss ?? '00'}`;
	}
	if (dateTime) return toIntacctDate(dateTime[1]);
	if (ISO_DATE.test(text)) return toIntacctDate(text);
	return value;
}

/**
 * Writes the values of date fields as MM/DD/YYYY (DATE) or MM/DD/YYYY HH:MM:SS (TIMESTAMP).
 * Without field types, every value that is an ISO date or date-time is converted.
 */
export function normalizeFilterDates(
	filter: QueryFilter,
	types?: Record<string, FieldType>,
): QueryFilter {
	// Invalid trees stay unchanged here. The builders reject them with a clear message.
	if (typeof filter !== 'object' || filter === null) return filter;
	if ('and' in filter && Array.isArray(filter.and)) {
		return { and: filter.and.map((child) => normalizeFilterDates(child, types)) };
	}
	if ('or' in filter && Array.isArray(filter.or)) {
		return { or: filter.or.map((child) => normalizeFilterDates(child, types)) };
	}
	if (!('field' in filter)) return filter;
	const type = types?.[filter.field];
	if (types && type !== 'date' && type !== 'datetime') return filter;
	const convert = (value: Scalar) => (isScalar(value) ? toIntacctDateValue(value, type) : value);
	if ('value' in filter) return { ...filter, value: convert(filter.value) };
	if ('values' in filter && Array.isArray(filter.values)) {
		return { ...filter, values: filter.values.map(convert) } as QueryFilter;
	}
	return filter;
}

function toCondition(filter: unknown, depth: number): string {
	if (depth > 16) throw new XmlBuildError('Filter is nested too deeply');
	if (typeof filter !== 'object' || filter === null || Array.isArray(filter)) {
		throw new XmlBuildError('A filter must be an object');
	}
	const node = filter as Record<string, unknown>;
	for (const logic of ['and', 'or'] as const) {
		if (logic in node) {
			const children = node[logic];
			if (!Array.isArray(children) || children.length < 2) {
				throw new XmlBuildError(`"${logic}" needs an array of at least two filters`);
			}
			const joined = children
				.map((child) => toCondition(child, depth + 1))
				.join(` ${logic.toUpperCase()} `);
			return `(${joined})`;
		}
	}
	const field = assertField(node.field);
	const op = node.op;
	if (typeof op !== 'string') throw new XmlBuildError('A filter needs an "op"');
	if (op === 'isnull') return `${field} IS NULL`;
	if (op === 'isnotnull') return `${field} IS NOT NULL`;
	if (op === 'between') {
		const values = node.values;
		if (!Array.isArray(values) || values.length !== 2 || !values.every(isScalar)) {
			throw new XmlBuildError('"between" needs exactly two values');
		}
		return `(${field} >= ${quoteValue(values[0])} AND ${field} <= ${quoteValue(values[1])})`;
	}
	if (op === 'in' || op === 'notin') {
		const values = node.values;
		if (!Array.isArray(values) || values.length === 0 || !values.every(isScalar)) {
			throw new XmlBuildError(`"${op}" needs a non-empty array of values`);
		}
		const list = values.map(quoteValue).join(',');
		return `${field} ${op === 'in' ? 'IN' : 'NOT IN'} (${list})`;
	}
	if (Object.prototype.hasOwnProperty.call(OPERATORS, op)) {
		if (!isScalar(node.value)) throw new XmlBuildError(`"${op}" needs a value`);
		const condition = `${field} ${OPERATORS[op as ComparisonOp]} ${quoteValue(node.value)}`;
		// The documented readByQuery operators have no "not equal", so the condition is negated.
		return op === 'notequalto' ? `NOT (${condition})` : condition;
	}
	throw new XmlBuildError(`Unknown filter operator: ${JSON.stringify(op.slice(0, 40))}`);
}

/** Converts a filter tree to the query string of the legacy readByQuery function. */
export function toReadByQueryString(filter: QueryFilter | undefined): string {
	return filter === undefined ? '' : toCondition(filter, 0);
}
