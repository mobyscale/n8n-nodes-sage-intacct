import type { ILoadOptionsFunctions, INodeListSearchResult } from 'n8n-workflow';

import type { XmlFieldDefinition } from '../discovery/xml';
import { getObjectFields, listObjects, toFieldType } from '../discovery/xml';
import { getRowField } from '../shared/locators';
import { matchesSearch, pageByOffset } from '../shared/paging';
import { getPickerDocparid, getPickerObject } from '../shared/xmlObject';

/** Objects of the company from `inspect`, filtered by name or label, 50 for each page. */
export async function searchXmlObjects(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const objects = await listObjects(this);
	const entries = objects
		.filter((object) => matchesSearch(filter, object.name, object.label))
		.map((object) => ({
			name: object.label === object.name ? object.name : `${object.label} (${object.name})`,
			value: object.name,
		}));
	return pageByOffset(entries, paginationToken);
}

/** The fields of the selected object from `lookup`, for the field pickers of filter and sort rows. */
export async function searchXmlFields(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const object = getPickerObject(this);
	if (!object) return { results: [] };
	const { fields } = await getObjectFields(this, object, getPickerDocparid(this));
	const entries = fields
		.filter((field) => matchesSearch(filter, field.id, field.label))
		.map((field) => ({
			name: field.label === field.id ? field.id : `${field.label} (${field.id})`,
			value: field.id,
			description: field.description,
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
	return pageByOffset(entries, paginationToken);
}

/** The valid values of a field from `lookup`, or true and false for a boolean field. */
export function xmlFieldValues(field: XmlFieldDefinition | undefined): string[] {
	if (!field) return [];
	if (field.validValues && field.validValues.length > 0) return field.validValues;
	return toFieldType(field.dataType) === 'boolean' ? ['true', 'false'] : [];
}

/** The valid values of the field in the same filter row. It uses the cached `lookup` result. */
export async function searchXmlFilterValues(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const object = getPickerObject(this);
	const fieldId = getRowField(this).toUpperCase();
	if (!object || !fieldId || fieldId.startsWith('=')) return { results: [] };
	const { fields } = await getObjectFields(this, object, getPickerDocparid(this));
	const values = xmlFieldValues(fields.find((field) => field.id.toUpperCase() === fieldId));
	const entries = values
		.filter((value) => matchesSearch(filter, value))
		.map((value) => ({ name: value, value }));
	return pageByOffset(entries, paginationToken);
}
