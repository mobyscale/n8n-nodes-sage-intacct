import type { ILoadOptionsFunctions, INodeListSearchResult } from 'n8n-workflow';

import { listEntities } from '../discovery/entities';
import type { Authentication } from '../resources/types';
import { matchesSearch, pageByOffset } from '../shared/paging';

/** The entities of a multi-entity company for the entity picker, filtered by ID or name. */
export async function searchEntities(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const authentication = this.getNodeParameter('authentication', 'oAuth2') as Authentication;
	const entities = await listEntities(this, authentication);
	const entries = entities
		.filter((entity) => matchesSearch(filter, entity.id, entity.name))
		.map((entity) => ({
			name: entity.name && entity.name !== entity.id ? `${entity.name} (${entity.id})` : entity.id,
			value: entity.id,
			...(entity.active ? {} : { description: 'Inactive' }),
		}));
	return pageByOffset(entries, paginationToken);
}
