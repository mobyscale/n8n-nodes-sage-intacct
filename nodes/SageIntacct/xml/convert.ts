import type { IDataObject } from 'n8n-workflow';

import { XmlBuildError } from './writer';

export type FieldType = 'string' | 'number' | 'boolean' | 'date' | 'datetime';

const ATTRIBUTE_PREFIX = '@_';
const TEXT_KEY = '#text';

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function elementKeys(node: Node): string[] {
	return Object.keys(node).filter((key) => !key.startsWith(ATTRIBUTE_PREFIX) && key !== TEXT_KEY);
}

/**
 * A wrapper has an upper or mixed case name and only one kind of child element.
 * The child name is lowercase and the children are records, as in
 * `<ENTRIES><glentry>...</glentry></ENTRIES>`. A wrapper always becomes an array,
 * also when it holds one child.
 */
function collectionChildren(name: string, node: Node): unknown[] | undefined {
	if (name === name.toLowerCase()) return undefined;
	const keys = elementKeys(node);
	if (keys.length !== 1 || keys.length !== Object.keys(node).length) return undefined;
	const [childName] = keys;
	if (childName !== childName.toLowerCase()) return undefined;
	const raw = node[childName];
	const children = Array.isArray(raw) ? raw : [raw];
	if (!children.every((child) => isNode(child))) return undefined;
	return children;
}

function convertValue(name: string, value: unknown): unknown {
	if (value === '' || value === null || value === undefined) return null;
	if (Array.isArray(value)) return value.map((item) => convertValue(name, item));
	if (!isNode(value)) return value;
	const children = collectionChildren(name, value);
	if (children) return children.map((child) => convertValue(name, child));
	const out: IDataObject = {};
	for (const [key, child] of Object.entries(value)) {
		const outKey = key.startsWith(ATTRIBUTE_PREFIX)
			? `@${key.slice(ATTRIBUTE_PREFIX.length)}`
			: key;
		out[outKey] = convertValue(key, child) as IDataObject[string];
	}
	return out;
}

/**
 * Turns a node from `parseXml` into clean JSON. Empty elements become null.
 * Repeated elements are arrays. Attributes get an `@` prefix.
 * Wrapper elements around lowercase children are always arrays, see `collectionChildren`.
 */
export function normalizeRecord(node: unknown, name = ''): IDataObject {
	const converted = convertValue(name, node);
	if (isNode(converted)) return converted as IDataObject;
	if (converted === null) return {};
	return { [name || 'value']: converted as IDataObject[string] };
}

const DECIMAL = /^-?\d+(\.\d+)?$/;
const DATE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const DATETIME = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/;
const ISO_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/;

function isValidDay(year: number, month: number, day: number): boolean {
	if (month < 1 || month > 12 || day < 1) return false;
	const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
	const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
	return day <= days[month - 1];
}

function convertDate(value: string): string | undefined {
	const match = DATE.exec(value);
	if (!match) return undefined;
	const [, mm, dd, yyyy] = match;
	return isValidDay(Number(yyyy), Number(mm), Number(dd)) ? `${yyyy}-${mm}-${dd}` : undefined;
}

function convertDateTime(value: string): string | undefined {
	const match = DATETIME.exec(value);
	if (!match) return undefined;
	const [, mm, dd, yyyy, hh, mi, ss] = match;
	if (!isValidDay(Number(yyyy), Number(mm), Number(dd))) return undefined;
	if (Number(hh) > 23 || Number(mi) > 59 || Number(ss) > 59) return undefined;
	return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}`;
}

function convertNumber(value: string): number | undefined {
	if (!DECIMAL.test(value)) return undefined;
	// A leading zero, as in an ID such as 0042, is part of the value. Only "0" and "0.x" are numbers.
	if (/^-?0\d/.test(value)) return undefined;
	// More than 15 digits can lose precision as a double.
	if (value.replace(/[-.]/g, '').replace(/^0+/, '').length > 15) return undefined;
	return Number(value);
}

function convertScalar(value: string, type: FieldType): string | number | boolean {
	switch (type) {
		case 'number':
			return convertNumber(value) ?? value;
		case 'boolean':
			return value === 'true' ? true : value === 'false' ? false : value;
		case 'date':
			return convertDate(value) ?? value;
		case 'datetime':
			return convertDateTime(value) ?? value;
		default:
			return value;
	}
}

function applyTypes(
	value: unknown,
	path: string,
	types: Record<string, FieldType>,
): IDataObject[string] {
	if (Array.isArray(value)) {
		return value.map((item) => applyTypes(item, path, types)) as IDataObject[string];
	}
	if (isNode(value)) {
		const out: IDataObject = {};
		for (const [key, child] of Object.entries(value)) {
			out[key] = applyTypes(child, path ? `${path}.${key}` : key, types);
		}
		return out;
	}
	if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(types, path)) {
		return convertScalar(value, types[path]);
	}
	return value as IDataObject[string];
}

/**
 * Converts only listed fields. Top-level fields use their name. Fields in nested objects and
 * owned collections use a dotted path, for example `ENTRIES.AMOUNT`. Values that do not fit
 * the type stay unchanged. Unlisted fields are never converted.
 */
export function applyFieldTypes(
	record: IDataObject,
	types: Record<string, FieldType>,
): IDataObject {
	return applyTypes(record, '', types) as IDataObject;
}

/** Converts `YYYY-MM-DD` or an ISO date-time string to `MM/DD/YYYY` without a time zone shift. */
export function toIntacctDate(value: string): string {
	const text = typeof value === 'string' ? value.trim() : '';
	const iso = ISO_DATE_PREFIX.exec(text);
	if (iso) {
		const [, yyyy, mm, dd] = iso;
		if (isValidDay(Number(yyyy), Number(mm), Number(dd))) return `${mm}/${dd}/${yyyy}`;
	} else if (convertDate(text)) {
		return text;
	}
	throw new XmlBuildError(`Invalid date: ${JSON.stringify(String(value).slice(0, 40))}`);
}
