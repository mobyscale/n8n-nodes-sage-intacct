import type { IDataObject, IExecuteFunctions, ResourceMapperField } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { deepMerge, setPath } from '../resources/record/write';

type Values = Record<string, unknown>;

interface MapperValue {
	mappingMode?: string;
	value?: Values | null;
	schema?: ResourceMapperField[];
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})/;

export function isPlainObject(value: unknown): value is Values {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/** Converts a date picker value to the YYYY-MM-DD form of the REST API. */
export function toRestDate(value: unknown): string | undefined {
	const candidate = value as { toISODate?: () => string | null } | null;
	if (candidate && typeof candidate.toISODate === 'function') {
		return candidate.toISODate() ?? undefined;
	}
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? undefined : value.toISOString().slice(0, 10);
	}
	const match = typeof value === 'string' ? ISO_DATE.exec(value.trim()) : null;
	return match ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
}

/** Sets each dotted field path, for example `customer.id`, as a nested value. */
export function expandDotted(values: Values): Values {
	const out: Values = {};
	for (const [path, value] of Object.entries(values)) setPath(out, path, value);
	return out;
}

/** Flattens nested plain objects into dotted paths. Arrays stay values. */
export function flattenDotted(values: Values, prefix = ''): Values {
	const out: Values = {};
	for (const [key, value] of Object.entries(values)) {
		const path = `${prefix}${key}`;
		if (isPlainObject(value) && Object.keys(value).length > 0) {
			Object.assign(out, flattenDotted(value, `${path}.`));
		} else {
			out[path] = value;
		}
	}
	return out;
}

export function parseJsonValue(
	ctx: IExecuteFunctions,
	raw: unknown,
	itemIndex: number,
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

export function parseJsonObject(
	ctx: IExecuteFunctions,
	raw: unknown,
	itemIndex: number,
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

/**
 * Reads the values of a field mapper by field ID. Mapper dates become YYYY-MM-DD and empty values are
 * skipped.
 */
export function readMapperValues(
	ctx: IExecuteFunctions,
	itemIndex: number,
	mapperParameter: string,
): Values {
	const mapper = ctx.getNodeParameter(mapperParameter, itemIndex, {}) as MapperValue;
	const schema = mapper.schema ?? [];
	const known = new Set(schema.map((field) => field.id));
	const dateFields = new Set(
		schema.filter((field) => field.type === 'dateTime').map((field) => field.id),
	);

	let source: Values;
	if (mapper.mappingMode === 'autoMapInputData') {
		const input = flattenDotted(ctx.getInputData()[itemIndex]?.json ?? {});
		source = Object.fromEntries(
			Object.entries(input).filter(([id]) => known.size === 0 || known.has(id)),
		);
	} else {
		source = mapper.value ?? {};
	}

	const values: Values = {};
	for (const [id, raw] of Object.entries(source)) {
		if (raw === null || raw === undefined || raw === '') continue;
		let value: unknown = raw;
		if (dateFields.has(id)) {
			value = toRestDate(raw);
			if (value === undefined) {
				throw new NodeOperationError(
					ctx.getNode(),
					`The value of "${id}" is not a valid date: ${JSON.stringify(String(raw).slice(0, 40))}`,
					{ itemIndex },
				);
			}
		}
		values[id] = value;
	}
	return values;
}

/**
 * Reads a field mapper and the Additional Fields (JSON) of an item and returns the request body.
 * Dotted field IDs become nested objects. The JSON values merge over the mapper values.
 */
export function readMappedBody(
	ctx: IExecuteFunctions,
	itemIndex: number,
	mapperParameter: string,
): IDataObject {
	const values = readMapperValues(ctx, itemIndex, mapperParameter);
	let body: Values;
	try {
		body = expandDotted(values);
	} catch (error) {
		throw new NodeOperationError(ctx.getNode(), (error as Error).message, { itemIndex });
	}
	const additional = parseJsonObject(
		ctx,
		ctx.getNodeParameter('additionalFieldsJson', itemIndex, '{}'),
		itemIndex,
		'Additional Fields (JSON)',
	);
	return deepMerge(body, additional) as IDataObject;
}
