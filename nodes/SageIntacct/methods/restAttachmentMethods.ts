import type { ILoadOptionsFunctions, INodeListSearchResult } from 'n8n-workflow';

import { getModules } from '../catalog';
import {
	ATTACHMENT_PATH,
	FOLDER_PATH,
	getAttachmentObjects,
} from '../resources/attachment/objects';
import { searchCatalogObjects } from './restListSearch';
import { searchObjectRecords } from './restRecordSearch';

/** The catalog objects that can reference an attachment. It does not call the API. */
export async function searchRestAttachmentObjects(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const moduleNames = new Map(getModules().map((module) => [module.key, module.name]));
	return searchCatalogObjects(
		getAttachmentObjects(),
		filter,
		paginationToken,
		(object) => `${moduleNames.get(object.module) ?? object.module}: ${object.name}`,
	);
}

/** The attachments of the company. Each page is one API transaction. */
export async function searchRestAttachments(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	return await searchObjectRecords(this, ATTACHMENT_PATH, filter, paginationToken);
}

/** The attachment folders of the company. Each page is one API transaction. */
export async function searchRestFolders(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	return await searchObjectRecords(this, FOLDER_PATH, filter, paginationToken);
}
