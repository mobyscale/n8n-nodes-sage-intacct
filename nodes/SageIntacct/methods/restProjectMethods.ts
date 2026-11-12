import type { ILoadOptionsFunctions, INodeListSearchResult } from 'n8n-workflow';

import { PROJECT_PATH } from '../resources/projectSetup/template';
import { searchObjectRecords } from './restRecordSearch';

/** The projects of the company. Each page is one API transaction. */
export async function searchRestProjects(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	return await searchObjectRecords(this, PROJECT_PATH, filter, paginationToken);
}
