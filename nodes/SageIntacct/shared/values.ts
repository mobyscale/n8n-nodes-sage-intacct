import type { IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

/** The part of an n8n context that the shared helpers need. The node and the trigger both fit it. */
export type NodeContext = Pick<IExecuteFunctions, 'getNode'>;

export type Values = Record<string, unknown>;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isPlainObject(value: unknown): value is Values {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/** Sets a dotted field ID, for example `customer.id` or `DISPLAYCONTACT.EMAIL1`, as a nested value. */
export function setPath(target: Values, path: string, value: unknown): void {
	const parts = path.split('.');
	if (parts.some((part) => part === '' || UNSAFE_KEYS.has(part))) {
		throw new Error(`Invalid field ID: "${path.slice(0, 60)}"`);
	}
	let node = target;
	for (const part of parts.slice(0, -1)) {
		if (!isPlainObject(node[part])) node[part] = {};
		node = node[part] as Values;
	}
	node[parts[parts.length - 1]] = value;
}

/** Merges `over` into `base`. Nested objects merge. Arrays and other values replace. */
export function deepMerge(base: Values, over: Values): Values {
	const out: Values = { ...base };
	for (const [key, value] of Object.entries(over)) {
		if (UNSAFE_KEYS.has(key)) continue;
		out[key] =
			isPlainObject(value) && isPlainObject(out[key])
				? deepMerge(out[key] as Values, value)
				: value;
	}
	return out;
}

/** A field list from a multi-select, or from a text with names separated by commas. */
export function toFieldList(value: unknown): string[] {
	const entries = Array.isArray(value) ? value : String(value ?? '').split(',');
	return [...new Set(entries.map((entry) => String(entry).trim()).filter(Boolean))];
}

/**
 * The raw value of a resource locator. It also takes the plain value that `extractValue` gives, and
 * the locator object of a locator inside a collection, which `extractValue` does not resolve.
 */
export function unwrapLocator(raw: unknown): unknown {
	return isPlainObject(raw) && 'value' in raw ? raw.value : raw;
}

/** The value of a resource locator as trimmed text. */
export function locatorValue(raw: unknown): string {
	return String(unwrapLocator(raw) ?? '').trim();
}

/** The mode of a resource locator, or undefined for a plain value. */
export function locatorMode(raw: unknown): string | undefined {
	return isPlainObject(raw) && typeof raw.mode === 'string' ? raw.mode : undefined;
}

/** Parses a JSON parameter. An empty text gives undefined. Values that are not text stay as they are. */
export function parseJsonValue(
	ctx: NodeContext,
	raw: unknown,
	itemIndex: number | undefined,
	parameter: string,
): unknown {
	if (typeof raw !== 'string') return raw;
	if (!raw.trim()) return undefined;
	try {
		return JSON.parse(raw) as unknown;
	} catch {
		throw new NodeOperationError(ctx.getNode(), `The "${parameter}" value is not valid JSON`, {
			itemIndex,
		});
	}
}

/** Parses a JSON parameter that must be an object. An empty value gives an empty object. */
export function parseJsonObject(
	ctx: NodeContext,
	raw: unknown,
	itemIndex: number | undefined,
	parameter: string,
): Values {
	const parsed = parseJsonValue(ctx, raw, itemIndex, parameter);
	if (parsed === undefined || parsed === null) return {};
	if (!isPlainObject(parsed)) {
		throw new NodeOperationError(ctx.getNode(), `The "${parameter}" value must be an object`, {
			itemIndex,
		});
	}
	return parsed;
}

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * The date of a date picker value as YYYY-MM-DD, or undefined when the value has no date. A Luxon
 * DateTime keeps its own zone. A JS Date uses the local date of the n8n server, as the picker shows it.
 */
export function toIsoDate(value: unknown): string | undefined {
	const candidate = value as { toISODate?: () => string | null } | null;
	if (candidate && typeof candidate.toISODate === 'function') {
		return candidate.toISODate() ?? undefined;
	}
	if (value instanceof Date) {
		if (Number.isNaN(value.getTime())) return undefined;
		return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
	}
	const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim()) : null;
	return match ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
}
