import { randomUUID } from 'node:crypto';
import type { IDataObject } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import type { Authentication } from '../resources/types';
import { createTtlCache } from '../shared/cache';
import {
	DISCOVERY_CACHE_MAX_ENTRIES,
	DISCOVERY_CACHE_TTL_MS,
	QUERY_PATH,
	REST_CREDENTIAL_TYPE,
	XML_CREDENTIAL_TYPE,
} from '../shared/constants';
import { TOP_LEVEL_ONLY_DESCRIPTION, TOP_LEVEL_ONLY_MESSAGE } from '../shared/entity';
import { MAX_QUERY_SIZE } from '../shared/restQuery';
import { getCredentialId } from '../transport/common';
import type { RestContext } from '../transport/rest';
import { restRequest } from '../transport/rest';
import { getResult, xmlRequest } from '../transport/xml';
import { MAX_PAGE_SIZE, query } from '../xml/functions';
import { cacheScope } from './xml';

export interface EntitySummary {
	id: string;
	name: string;
	active: boolean;
}

/** A guard against a loop when Intacct keeps sending pages. */
const MAX_PAGES = 100;

const cache = createTtlCache(DISCOVERY_CACHE_TTL_MS, DISCOVERY_CACHE_MAX_ENTRIES);

export function clearEntityCache(): void {
	cache.clear();
}

function isActive(status: unknown): boolean {
	const value = String(status ?? '').toLowerCase();
	return value === 'active' || value === 't' || value === 'true';
}

function toSummary(id: unknown, name: unknown, status: unknown): EntitySummary | undefined {
	const entityId = String(id ?? '').trim();
	if (!entityId) return undefined;
	return { id: entityId, name: String(name ?? '').trim(), active: isActive(status) };
}

async function listRestEntities(ctx: RestContext): Promise<EntitySummary[]> {
	const entities: EntitySummary[] = [];
	let start = 1;
	for (let page = 0; page < MAX_PAGES; page++) {
		const response = await restRequest.call(ctx, {
			method: 'POST',
			path: QUERY_PATH,
			body: {
				object: 'company-config/entity',
				fields: ['id', 'name', 'status'],
				orderBy: [{ id: 'asc' }],
				start,
				size: MAX_QUERY_SIZE,
			},
			idempotent: true,
		});
		const records = Array.isArray(response['ia::result'])
			? (response['ia::result'] as IDataObject[])
			: [];
		for (const record of records) {
			const entity = toSummary(record.id, record.name, record.status);
			if (entity) entities.push(entity);
		}
		const next = Number((response['ia::meta'] as IDataObject | undefined)?.next);
		if (records.length === 0 || !Number.isInteger(next) || next <= start) break;
		start = next;
	}
	return entities;
}

async function listXmlEntities(ctx: RestContext): Promise<EntitySummary[]> {
	const credentials = await ctx.getCredentials(XML_CREDENTIAL_TYPE);
	if ((credentials.entityType ?? 'topLevel') !== 'topLevel') {
		throw new NodeOperationError(ctx.getNode(), TOP_LEVEL_ONLY_MESSAGE, {
			description: TOP_LEVEL_ONLY_DESCRIPTION,
		});
	}
	const entities: EntitySummary[] = [];
	let offset = 0;
	for (let page = 0; page < MAX_PAGES; page++) {
		const response = await xmlRequest.call(ctx, {
			functions: [
				query({
					object: 'LOCATIONENTITY',
					select: ['LOCATIONID', 'NAME', 'STATUS'],
					orderBy: [{ field: 'LOCATIONID' }],
					pagesize: MAX_PAGE_SIZE,
					offset,
					controlId: randomUUID(),
				}),
			],
		});
		const data = getResult(ctx, response).data;
		const records = data?.records ?? [];
		for (const record of records) {
			const entity = toSummary(record.LOCATIONID, record.NAME, record.STATUS);
			if (entity) entities.push(entity);
		}
		const remaining = data?.attributes.numremaining;
		if (records.length === 0) break;
		if (remaining !== undefined ? remaining <= 0 : records.length < MAX_PAGE_SIZE) break;
		offset += records.length;
	}
	return entities;
}

/**
 * The entities of a multi-entity company, active and inactive. REST reads `company-config/entity`
 * with the query service, XML reads LOCATIONENTITY with `query`. This is one API transaction for
 * up to 4000 (REST) or 2000 (XML) entities. The result is kept for 10 minutes for each credential.
 */
export async function listEntities(
	ctx: RestContext,
	authentication: Authentication,
): Promise<EntitySummary[]> {
	if (authentication === 'webServices') {
		const key = `xml|${await cacheScope(ctx)}|#entities`;
		return await cache.get(key, async () => await listXmlEntities(ctx));
	}
	const key = `rest|${getCredentialId(ctx, REST_CREDENTIAL_TYPE)}|#entities`;
	return await cache.get(key, async () => await listRestEntities(ctx));
}
