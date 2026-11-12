import type {
	FieldType,
	ILoadOptionsFunctions,
	ResourceMapperField,
	ResourceMapperFields,
} from 'n8n-workflow';

import type { XmlFieldDefinition } from '../discovery/xml';
import { getObjectFields, toFieldType } from '../discovery/xml';
import { getPickerDocparid, getPickerObject } from '../shared/xmlObject';

export const RECORD_KEY_FIELD = 'RECORDNO';

/**
 * TIMESTAMP fields stay strings, so the node writes only DATE fields from the date picker, as
 * MM/DD/YYYY. Writable TIMESTAMP fields are rare.
 */
export function toMapperType(field: XmlFieldDefinition): FieldType {
	if (field.validValues && field.validValues.length > 0) return 'options';
	const type = toFieldType(field.dataType);
	if (type === 'number' || type === 'boolean') return type;
	return type === 'date' ? 'dateTime' : 'string';
}

function toMapperField(field: XmlFieldDefinition, required: boolean): ResourceMapperField {
	const type = toMapperType(field);
	return {
		id: field.id,
		displayName: field.label === field.id ? field.id : `${field.label} (${field.id})`,
		defaultMatch: false,
		canBeUsedToMatch: false,
		required,
		display: true,
		type,
		removed: !required,
		...(type === 'options'
			? { options: (field.validValues ?? []).map((value) => ({ name: value, value })) }
			: {}),
	};
}

/**
 * Fields for Create, Update and Create or Update from `lookup`. Read-only fields are left out. Update
 * adds RECORDNO as the only required field, because the node identifies the record by it. Create or
 * Update can match on each field, and the ID field of the object, for example CUSTOMERID, is the
 * default.
 */
export async function getXmlRecordFields(
	this: ILoadOptionsFunctions,
): Promise<ResourceMapperFields> {
	const object = getPickerObject(this);
	if (!object) return { fields: [], emptyFieldsNotice: 'Select an object first' };
	const operation = String(this.getNodeParameter('operation', 'create'));
	const { fields } = await getObjectFields(this, object, getPickerDocparid(this));

	const writable = fields
		.filter((field) => !field.readOnly && field.id !== RECORD_KEY_FIELD)
		.sort((a, b) => a.label.localeCompare(b.label));

	if (operation === 'update') {
		const key = toMapperField(
			{
				id: RECORD_KEY_FIELD,
				label: 'Record Number',
				required: true,
				readOnly: false,
				dataType: 'TEXT',
			},
			true,
		);
		return { fields: [key, ...writable.map((field) => toMapperField(field, false))] };
	}
	if (operation === 'upsert') {
		const idField = `${object.toUpperCase()}ID`;
		return {
			fields: writable.map((field) => ({
				...toMapperField(field, field.required),
				canBeUsedToMatch: true,
				defaultMatch: field.id === idField,
			})),
		};
	}
	return { fields: writable.map((field) => toMapperField(field, field.required)) };
}
