import { assertNoPlaceholders } from './envelope';
import { parseXml } from './parser';
import type { XmlPrimitive } from './writer';
import { el, isPrimitive, jsonToXml, textEl, XmlBuildError } from './writer';

export const MAX_KEYS = 100;
export const MAX_PAGE_SIZE = 2000;

const OBJECT_NAME = /^[A-Za-z_*][A-Za-z0-9_.:*-]*$/;
const FIELD_PATH = /^[A-Za-z0-9_.]+$/;

function fn(controlId: string, body: string): string {
	if (!controlId) throw new XmlBuildError('A control ID is required');
	return el('function', [body], { controlid: controlId });
}

function assertObject(object: string): string {
	if (typeof object !== 'string' || !OBJECT_NAME.test(object)) {
		throw new XmlBuildError(`Invalid object name: ${JSON.stringify(String(object).slice(0, 60))}`);
	}
	return object;
}

export function assertField(field: unknown): string {
	if (typeof field !== 'string' || !FIELD_PATH.test(field)) {
		throw new XmlBuildError(`Invalid field name: ${JSON.stringify(String(field).slice(0, 60))}`);
	}
	return field;
}

function keyList(keys: string[], label: string): string {
	if (keys.length === 0) throw new XmlBuildError(`At least one ${label} is required`);
	if (keys.length > MAX_KEYS) throw new XmlBuildError(`At most ${MAX_KEYS} ${label}s are allowed`);
	for (const key of keys) {
		if (typeof key !== 'string' || key.trim() === '' || key.includes(',')) {
			throw new XmlBuildError(`Each ${label} must be a non-empty string without a comma`);
		}
	}
	return keys.join(',');
}

function pageSizeValue(pagesize: number | undefined): number | undefined {
	if (pagesize === undefined) return undefined;
	if (!Number.isInteger(pagesize) || pagesize < 1 || pagesize > MAX_PAGE_SIZE) {
		throw new XmlBuildError(`Page size must be an integer from 1 to ${MAX_PAGE_SIZE}`);
	}
	return pagesize;
}

function fieldList(fields: string[]): string {
	if (fields.length === 0) throw new XmlBuildError('At least one field is required');
	return fields.map((field) => (field === '*' ? field : assertField(field))).join(',');
}

export function create(object: string, fields: Record<string, unknown>, controlId: string): string {
	return fn(controlId, el('create', [jsonToXml(fields, assertObject(object))]));
}

/** The caller must include RECORDNO or the key field in `fields`. */
export function update(object: string, fields: Record<string, unknown>, controlId: string): string {
	return fn(controlId, el('update', [jsonToXml(fields, assertObject(object))]));
}

export function deleteRecords(object: string, keys: string[], controlId: string): string {
	return fn(
		controlId,
		el('delete', [textEl('object', assertObject(object)), textEl('keys', keyList(keys, 'key'))]),
	);
}

export function read(
	object: string,
	keys: string[],
	fields: string[] = ['*'],
	docparid: string | undefined,
	controlId: string,
): string {
	return fn(
		controlId,
		el('read', [
			textEl('object', assertObject(object)),
			textEl('keys', keyList(keys, 'key')),
			textEl('fields', fieldList(fields)),
			textEl('returnFormat', 'xml'),
			textEl('docparid', docparid),
		]),
	);
}

export function readByName(
	object: string,
	names: string[],
	fields: string[] = ['*'],
	docparid: string | undefined,
	controlId: string,
): string {
	return fn(
		controlId,
		el('readByName', [
			textEl('object', assertObject(object)),
			textEl('keys', keyList(names, 'name')),
			textEl('fields', fieldList(fields)),
			textEl('returnFormat', 'xml'),
			textEl('docparid', docparid),
		]),
	);
}

export interface ReadByQueryOptions {
	object: string;
	/** Legacy SQL-like condition. The text is escaped. */
	query?: string;
	fields?: string[];
	pagesize?: number;
	docparid?: string;
	controlId: string;
}

export function readByQuery(options: ReadByQueryOptions): string {
	return fn(
		options.controlId,
		el('readByQuery', [
			textEl('object', assertObject(options.object)),
			textEl('fields', fieldList(options.fields ?? ['*'])),
			textEl('query', options.query ?? ''),
			textEl('pagesize', pageSizeValue(options.pagesize)),
			textEl('returnFormat', 'xml'),
			textEl('docparid', options.docparid),
		]),
	);
}

export function readMore(resultId: string, controlId: string): string {
	if (!resultId) throw new XmlBuildError('A result ID is required');
	return fn(controlId, el('readMore', [textEl('resultId', resultId)]));
}

const COMPARISON_OPS = [
	'equalto',
	'notequalto',
	'lessthan',
	'lessthanorequalto',
	'greaterthan',
	'greaterthanorequalto',
	'like',
	'notlike',
] as const;

export type ComparisonOp = (typeof COMPARISON_OPS)[number];

export type QueryFilter =
	| { and: QueryFilter[] }
	| { or: QueryFilter[] }
	| { field: string; op: ComparisonOp; value: string | number | boolean }
	| { field: string; op: 'isnull' | 'isnotnull' }
	| { field: string; op: 'between'; values: [string | number, string | number] }
	| { field: string; op: 'in' | 'notin'; values: Array<string | number> };

function filterToXml(filter: unknown, depth = 0): string {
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
			return el(
				logic,
				children.map((child) => filterToXml(child, depth + 1)),
			);
		}
	}
	const field = assertField(node.field);
	const op = node.op;
	if (typeof op !== 'string') throw new XmlBuildError('A filter needs an "op"');
	if (op === 'isnull' || op === 'isnotnull') return el(op, [textEl('field', field)]);
	if (op === 'between') {
		const values = node.values;
		if (!Array.isArray(values) || values.length !== 2 || !values.every(isPrimitive)) {
			throw new XmlBuildError('"between" needs exactly two values');
		}
		return el('between', [
			textEl('field', field),
			...values.map((value) => textEl('value', value as XmlPrimitive)),
		]);
	}
	if (op === 'in' || op === 'notin') {
		const values = node.values;
		if (!Array.isArray(values) || values.length === 0 || !values.every(isPrimitive)) {
			throw new XmlBuildError(`"${op}" needs a non-empty array of values`);
		}
		return el(op, [
			textEl('field', field),
			...values.map((value) => textEl('value', value as XmlPrimitive)),
		]);
	}
	if ((COMPARISON_OPS as readonly string[]).includes(op)) {
		if (!isPrimitive(node.value)) throw new XmlBuildError(`"${op}" needs a value`);
		return el(op, [textEl('field', field), textEl('value', node.value)]);
	}
	throw new XmlBuildError(`Unknown filter operator: ${JSON.stringify(op.slice(0, 40))}`);
}

export interface QueryOptions {
	object: string;
	select: string[];
	filter?: QueryFilter;
	orderBy?: Array<{ field: string; descending?: boolean }>;
	options?: { caseInsensitive?: boolean; showPrivate?: boolean };
	pagesize?: number;
	offset?: number;
	docparid?: string;
	controlId: string;
}

export function query(opts: QueryOptions): string {
	if (opts.select.length === 0) throw new XmlBuildError('At least one select field is required');
	if (opts.offset !== undefined && (!Number.isInteger(opts.offset) || opts.offset < 0)) {
		throw new XmlBuildError('Offset must be an integer of 0 or more');
	}
	const orderBy =
		opts.orderBy && opts.orderBy.length > 0
			? el(
					'orderby',
					opts.orderBy.map((order) =>
						el('order', [
							textEl('field', assertField(order.field)),
							order.descending ? '<descending/>' : '<ascending/>',
						]),
					),
				)
			: '';
	const flags = opts.options
		? el('options', [
				textEl('caseinsensitive', opts.options.caseInsensitive),
				textEl('showprivate', opts.options.showPrivate),
			])
		: '';
	return fn(
		opts.controlId,
		el('query', [
			textEl('object', assertObject(opts.object)),
			el(
				'select',
				opts.select.map((field) => textEl('field', assertField(field))),
			),
			opts.filter !== undefined ? el('filter', [filterToXml(opts.filter)]) : '',
			orderBy,
			flags,
			textEl('pagesize', pageSizeValue(opts.pagesize)),
			textEl('offset', opts.offset),
			textEl('docparid', opts.docparid),
		]),
	);
}

export function lookup(object: string, docparid: string | undefined, controlId: string): string {
	return fn(
		controlId,
		el('lookup', [textEl('object', assertObject(object)), textEl('docparid', docparid)]),
	);
}

export function inspect(object: string, detail: boolean, controlId: string): string {
	return fn(
		controlId,
		el('inspect', [textEl('object', assertObject(object))], detail ? { detail: '1' } : undefined),
	);
}

export function getApiSession(locationId: string | undefined, controlId: string): string {
	return fn(controlId, el('getAPISession', [locationId ? textEl('locationid', locationId) : '']));
}

/** Wraps the inner XML of exactly one function, for example `<readByQuery>...</readByQuery>`. */
export function rawFunction(innerXml: string, controlId: string): string {
	const trimmed = innerXml.trim();
	if (!trimmed) throw new XmlBuildError('Custom XML is empty');
	assertNoPlaceholders(trimmed);
	if (trimmed.startsWith('<?')) {
		throw new XmlBuildError('Custom XML must not start with an XML declaration');
	}
	const parsed = parseXml(trimmed);
	const roots = Object.keys(parsed);
	if (roots.length !== 1) throw new XmlBuildError('Custom XML must have exactly one root element');
	if (roots[0] === 'function' || roots[0] === 'request') {
		throw new XmlBuildError(
			`Custom XML must hold the function itself, not a <${roots[0]}> element`,
		);
	}
	// The session ID is a credential. The credential gets it, so it must not go to the node output.
	if (roots[0].toLowerCase() === 'getapisession') {
		throw new XmlBuildError(
			'Custom XML cannot call getAPISession. The credential keeps the session',
		);
	}
	return fn(controlId, trimmed);
}

export const MAX_TRANSACTION_FUNCTIONS = 100;

/**
 * Splits custom XML into its root elements, for example `<delete>...</delete><create>...</create>`.
 * The parts keep the text of the user exactly. Comments between the root elements are dropped.
 * The scan only finds the element limits. Each part must still pass `rawFunction`.
 */
export function splitRootElements(xml: string): string[] {
	assertNoPlaceholders(xml);
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	let i = 0;
	while (i < xml.length) {
		if (xml[i] !== '<') {
			if (depth === 0 && !/\s/.test(xml[i])) {
				throw new XmlBuildError('Custom XML must not have text between the functions');
			}
			i++;
			continue;
		}
		if (xml.startsWith('<!--', i)) {
			const end = xml.indexOf('-->', i + 4);
			if (end < 0) throw new XmlBuildError('Custom XML has a comment that is not closed');
			i = end + 3;
			continue;
		}
		if (xml.startsWith('<![CDATA[', i)) {
			const end = xml.indexOf(']]>', i + 9);
			if (depth === 0 || end < 0) {
				throw new XmlBuildError('Custom XML has a CDATA section outside a function or not closed');
			}
			i = end + 3;
			continue;
		}
		if (xml.startsWith('<?', i) || xml.startsWith('<!', i)) {
			throw new XmlBuildError(
				'Custom XML must not contain declarations or processing instructions',
			);
		}
		let j = i + 1;
		let quote = '';
		while (j < xml.length && (quote || xml[j] !== '>')) {
			if (quote) {
				if (xml[j] === quote) quote = '';
			} else if (xml[j] === '"' || xml[j] === "'") {
				quote = xml[j];
			}
			j++;
		}
		if (j >= xml.length) throw new XmlBuildError('Custom XML has a tag that is not closed');
		if (xml[i + 1] === '/') {
			depth--;
			if (depth < 0) throw new XmlBuildError('Custom XML has an end tag without a start tag');
			if (depth === 0) parts.push(xml.slice(start, j + 1));
		} else if (xml[j - 1] === '/') {
			if (depth === 0) parts.push(xml.slice(i, j + 1));
		} else {
			if (depth === 0) start = i;
			depth++;
		}
		i = j + 1;
	}
	if (depth !== 0) throw new XmlBuildError('Custom XML has an element that is not closed');
	return parts;
}
