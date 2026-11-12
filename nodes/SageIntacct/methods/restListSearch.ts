import type { ILoadOptionsFunctions, INodeListSearchResult } from 'n8n-workflow';

import type { CatalogObject } from '../catalog';
import { getModules, getObject, getObjects } from '../catalog';
import { listCustomObjects } from '../discovery/rest';
import { pageByOffset } from '../shared/paging';
import { CUSTOM_OBJECT_PREFIX, getPickerRestPath } from '../shared/restObject';

/** True when the search text is empty or one of the values contains it, without regard to case. */
export function matchesSearch(filter: string | undefined, ...values: string[]): boolean {
	const text = filter?.trim().toLowerCase() ?? '';
	return !text || values.some((value) => value.toLowerCase().includes(text));
}

/** Catalog objects as list entries, filtered by name and path, sorted by name, 50 for each page. */
export function searchCatalogObjects(
	objects: CatalogObject[],
	filter: string | undefined,
	paginationToken: string | undefined,
	label: (object: CatalogObject) => string = (object) => object.name,
): INodeListSearchResult {
	const entries = objects
		.filter((object) => matchesSearch(filter, object.name, object.path))
		.map((object) => ({ name: label(object), value: object.path }))
		.sort((a, b) => a.name.localeCompare(b.name));
	return pageByOffset(entries, paginationToken);
}

/** The standard objects of the selected module from the catalog. It does not call the API. */
export async function searchRestObjects(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const module = String(this.getNodeParameter('resource', '') ?? '');
	const known = getModules().some((entry) => entry.key === module);
	return searchCatalogObjects(getObjects(known ? module : undefined), filter, paginationToken);
}

/** The custom objects of the company from the model service. One API transaction every 10 minutes. */
export async function searchRestCustomObjects(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const entries = (await listCustomObjects(this))
		.map((path) => ({ name: path.slice(CUSTOM_OBJECT_PREFIX.length), value: path }))
		.filter((entry) => matchesSearch(filter, entry.value));
	return pageByOffset(entries, paginationToken);
}

/** The workflow actions of the selected object from the catalog. It does not call the API. */
export async function searchRestActions(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const path = getPickerRestPath(this);
	const actions = (path ? getObject(path)?.actions : undefined) ?? [];
	const entries = actions
		.filter((action) => matchesSearch(filter, action.name, action.summary))
		.map((action) => ({
			name: action.summary || action.name,
			value: action.name,
			description: `POST /workflows/${action.path}`,
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
	return pageByOffset(entries, paginationToken);
}
