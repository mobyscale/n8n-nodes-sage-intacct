import type { ILoadOptionsFunctions, INodeListSearchResult } from 'n8n-workflow';

import type { CatalogObject } from '../catalog';
import { getModules, getObject, getObjects } from '../catalog';
import type { RestModelField } from '../discovery/rest';
import { getObjectModel, listCustomObjects } from '../discovery/rest';
import { getRowField } from '../shared/locators';
import { matchesSearch, pageByOffset } from '../shared/paging';
import { CUSTOM_OBJECT_PREFIX, getPickerRestPath } from '../shared/restObject';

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

/** The fields of the selected object from the model, for the field pickers of filter and sort rows. */
export async function searchRestFields(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const path = getPickerRestPath(this);
	if (!path) return { results: [] };
	const model = await getObjectModel(this, path);
	const entries = model.fields
		.filter((field) => matchesSearch(filter, field.path))
		.map((field) => ({
			name: field.path,
			value: field.path,
			description: [field.type, field.format, field.readOnly ? 'read-only' : undefined]
				.filter(Boolean)
				.join(', '),
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
	return pageByOffset(entries, paginationToken);
}

/** The valid values of a field from the model: the values of an enum field, or true and false. */
export function restFieldValues(field: RestModelField | undefined): string[] {
	if (!field) return [];
	if (field.enum && field.enum.length > 0) return field.enum;
	return field.type === 'boolean' ? ['true', 'false'] : [];
}

/** The valid values of the field in the same filter row. It uses the cached model of the object. */
export async function searchRestFilterValues(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const path = getPickerRestPath(this);
	const fieldPath = getRowField(this);
	if (!path || !fieldPath || fieldPath.startsWith('=')) return { results: [] };
	const model = await getObjectModel(this, path);
	const values = restFieldValues(model.fields.find((field) => field.path === fieldPath));
	const entries = values
		.filter((value) => matchesSearch(filter, value))
		.map((value) => ({ name: value, value }));
	return pageByOffset(entries, paginationToken);
}
