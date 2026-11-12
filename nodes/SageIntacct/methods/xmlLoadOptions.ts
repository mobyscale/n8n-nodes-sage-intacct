import type { ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';

import { getObjectFields } from '../discovery/xml';
import { getPickerDocparid, getPickerObject } from '../shared/xmlObject';

/** Fields of the selected object from `lookup`, for field, filter and sort pickers. */
export async function getXmlFieldOptions(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const object = getPickerObject(this);
	if (!object) return [];
	const { fields } = await getObjectFields(this, object, getPickerDocparid(this));
	return fields
		.map((field) => ({
			name: field.label === field.id ? field.id : `${field.label} (${field.id})`,
			value: field.id,
			description: field.description,
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
}
