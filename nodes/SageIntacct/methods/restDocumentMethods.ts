import type { ILoadOptionsFunctions, INodeListSearchResult } from 'n8n-workflow';

import { getModules, getObjectsWithLines } from '../catalog';
import { searchCatalogObjects } from './restListSearch';

/** The catalog objects with lines, from all modules. It does not call the API. */
export async function searchRestDocumentObjects(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const moduleNames = new Map(getModules().map((module) => [module.key, module.name]));
	return searchCatalogObjects(
		getObjectsWithLines(),
		filter,
		paginationToken,
		(object) => `${moduleNames.get(object.module) ?? object.module}: ${object.name}`,
	);
}
