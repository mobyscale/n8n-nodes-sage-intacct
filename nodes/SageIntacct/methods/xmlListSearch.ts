import type { ILoadOptionsFunctions, INodeListSearchResult } from 'n8n-workflow';

import { listObjects } from '../discovery/xml';
import { pageByOffset } from '../shared/paging';

/** Objects of the company from `inspect`, filtered by name or label, 50 for each page. */
export async function searchXmlObjects(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const objects = await listObjects(this);
	const text = filter?.trim().toLowerCase() ?? '';
	const entries = objects
		.filter(
			(object) =>
				!text ||
				object.name.toLowerCase().includes(text) ||
				object.label.toLowerCase().includes(text),
		)
		.map((object) => ({
			name: object.label === object.name ? object.name : `${object.label} (${object.name})`,
			value: object.name,
		}));
	return pageByOffset(entries, paginationToken);
}
