import type { IDataObject } from 'n8n-workflow';

import { createTtlCache } from '../shared/cache';
import {
	DISCOVERY_CACHE_MAX_ENTRIES,
	DISCOVERY_CACHE_TTL_MS,
	REST_CREDENTIAL_TYPE,
} from '../shared/constants';
import { entityCacheKey } from '../shared/entity';
import { CUSTOM_OBJECT_PREFIX } from '../shared/restObject';
import { getCredentialId } from '../transport/common';
import type { RestContext } from '../transport/rest';
import { restRequest } from '../transport/rest';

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

const MODEL_PATH = '/services/core/model';
const MAX_DEPTH = 8;

// Each model request is an Intacct API transaction, so the models are kept for a short time.
const cache = createTtlCache(DISCOVERY_CACHE_TTL_MS, DISCOVERY_CACHE_MAX_ENTRIES);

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
	const key = `${getCredentialId(ctx, REST_CREDENTIAL_TYPE)}${entityCacheKey(ctx)}|${path}`;
	return await cache.get(key, async () => {
		const response = await restRequest.call(ctx, {
			method: 'GET',
			path: MODEL_PATH,
			qs: { name: path },
			itemIndex,
		});
		return flattenModel(path, response['ia::result']);
	});
}

/** The custom object paths in a short model list, for example `platform-apps/nsp::<name>`. */
export function toCustomObjectPaths(result: unknown): string[] {
	if (!Array.isArray(result)) return [];
	const paths = result
		.map((entry) => (isObject(entry) && typeof entry.apiObject === 'string' ? entry.apiObject : ''))
		.map((name) => name.replace(/^\/?objects\//, ''))
		.filter((path) => path.startsWith(CUSTOM_OBJECT_PREFIX) && path.split('/').length === 2);
	return [...new Set(paths)].sort((a, b) => a.localeCompare(b));
}

/**
 * Lists the custom objects of the company from the short model list of all objects. This is one API
 * transaction. The result is kept for 10 minutes for each credential.
 */
export async function listCustomObjects(ctx: RestContext): Promise<string[]> {
	const key = `${getCredentialId(ctx, REST_CREDENTIAL_TYPE)}${entityCacheKey(ctx)}|#custom-objects`;
	return await cache.get(key, async () => {
		const response = await restRequest.call(ctx, {
			method: 'GET',
			path: MODEL_PATH,
			qs: { type: 'object' },
		});
		return toCustomObjectPaths(response['ia::result']);
	});
}
