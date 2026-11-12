import type { IDataObject } from 'n8n-workflow';

import type { RestContext } from '../transport/rest';
import { REST_CREDENTIAL_TYPE, restRequest } from '../transport/rest';

export interface RestModelField {
	/** The dotted path of the field, for example `name`, `audit.createdDateTime` or `customer.id`. */
	path: string;
	type: string;
	format?: string;
	required: boolean;
	readOnly: boolean;
	/** False for fields that cannot change after the record is created. */
	mutable: boolean;
	nullable: boolean;
	enum?: string[];
	/** The object that a reference field points to, for example `accounts-receivable/customer`. */
	reference?: string;
}

export interface RestModelList {
	name: string;
	object?: string;
}

export interface RestObjectModel {
	path: string;
	fields: RestModelField[];
	/** Lists of owned objects, for example the lines of an invoice. They are not in `fields`. */
	lists: RestModelList[];
	httpMethods?: string;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const MAX_DEPTH = 8;

interface CacheEntry {
	expires: number;
	value: Promise<RestObjectModel>;
}

// Each model request is an Intacct API transaction, so the models are kept for a short time.
const cache = new Map<string, CacheEntry>();

export function clearRestDiscoveryCache(): void {
	cache.clear();
}

function isObject(value: unknown): value is IDataObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toField(path: string, raw: IDataObject, reference?: string): RestModelField {
	const field: RestModelField = {
		path,
		type: typeof raw.type === 'string' ? raw.type : 'string',
		required: raw.required === true,
		readOnly: raw.readOnly === true,
		mutable: raw.mutable !== false,
		nullable: raw.nullable !== false,
	};
	if (typeof raw.format === 'string') field.format = raw.format;
	if (Array.isArray(raw.enum)) field.enum = raw.enum.map(String);
	if (reference) field.reference = reference;
	return field;
}

function collect(
	node: IDataObject,
	prefix: string,
	reference: string | undefined,
	out: RestObjectModel,
	depth: number,
): void {
	if (depth > MAX_DEPTH) return;
	if (isObject(node.fields)) {
		for (const [name, raw] of Object.entries(node.fields)) {
			if (isObject(raw)) out.fields.push(toField(`${prefix}${name}`, raw, reference));
		}
	}
	if (isObject(node.groups)) {
		for (const [name, group] of Object.entries(node.groups)) {
			if (isObject(group)) collect(group, `${prefix}${name}.`, reference, out, depth + 1);
		}
	}
	if (isObject(node.refs)) {
		for (const [name, ref] of Object.entries(node.refs)) {
			if (!isObject(ref)) continue;
			const target = typeof ref.apiObject === 'string' ? ref.apiObject : undefined;
			collect(ref, `${prefix}${name}.`, target, out, depth + 1);
		}
	}
	if (depth === 0 && isObject(node.lists)) {
		for (const [name, list] of Object.entries(node.lists)) {
			const object =
				isObject(list) && typeof list.apiObject === 'string' ? list.apiObject : undefined;
			out.lists.push(object ? { name, object } : { name });
		}
	}
}

/** Flattens the fields, groups and references of a model into dotted field paths. */
export function flattenModel(path: string, result: unknown): RestObjectModel {
	const model: RestObjectModel = { path, fields: [], lists: [] };
	if (!isObject(result)) return model;
	collect(result, '', undefined, model, 0);
	if (typeof result.httpMethods === 'string') model.httpMethods = result.httpMethods;
	return model;
}

/**
 * Reads the model of an object from `/services/core/model`. It also works for custom objects and
 * includes custom fields. The result is kept for 10 minutes for each credential and object.
 */
export async function getObjectModel(
	ctx: RestContext,
	path: string,
	itemIndex?: number,
): Promise<RestObjectModel> {
	const credentialId = ctx.getNode().credentials?.[REST_CREDENTIAL_TYPE]?.id ?? 'default';
	const key = `${credentialId}|${path}`;
	const now = Date.now();
	const entry = cache.get(key);
	if (entry && entry.expires > now) return await entry.value;

	if (cache.size >= MAX_CACHE_ENTRIES) {
		for (const [oldKey, oldEntry] of cache) {
			if (oldEntry.expires <= now) cache.delete(oldKey);
		}
		while (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
	}

	const value = restRequest
		.call(ctx, { method: 'GET', path: '/services/core/model', qs: { name: path }, itemIndex })
		.then((response) => flattenModel(path, response['ia::result']));
	cache.set(key, { expires: now + CACHE_TTL_MS, value });
	value.catch(() => {
		if (cache.get(key)?.value === value) cache.delete(key);
	});
	return await value;
}
