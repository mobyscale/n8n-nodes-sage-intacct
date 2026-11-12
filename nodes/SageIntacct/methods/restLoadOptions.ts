import type { ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';

import { getObject } from '../catalog';
import { getObjectModel } from '../discovery/rest';
import { getPickerRestPath } from '../shared/restObject';

/** Fields of the selected object from the model service, for field, filter and sort pickers. */
export async function getRestFieldOptions(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const path = getPickerRestPath(this);
	if (!path) return [];
	const model = await getObjectModel(this, path);
	return model.fields
		.map((field) => ({
			name: field.path,
			value: field.path,
			description: [field.type, field.format, field.readOnly ? 'read-only' : undefined]
				.filter(Boolean)
				.join(', '),
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
}

/** Workflow actions of the selected object from the catalog. It does not call the API. */
export async function getRestActions(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const path = getPickerRestPath(this);
	const object = path ? getObject(path) : undefined;
	return (object?.actions ?? [])
		.map((action) => ({
			name: action.summary || action.name,
			value: action.name,
			description: `POST /workflows/${action.path}`,
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
}
