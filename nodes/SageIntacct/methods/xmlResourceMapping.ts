import type {
	FieldType,
	ILoadOptionsFunctions,
	ResourceMapperField,
	ResourceMapperFields,
} from 'n8n-workflow';

import type { XmlFieldDefinition } from '../discovery/xml';
import { getObjectFields } from '../discovery/xml';
import { getPickerDocparid, getPickerObject } from '../shared/xmlObject';

export const RECORD_KEY_FIELD = 'RECORDNO';

const NUMBER_TYPES = new Set(['INTEGER', 'DECIMAL', 'CURRENCY', 'PERCENT', 'NUMBER']);

/**
 * TIMESTAMP fields stay strings, so the node writes only DATE fields from the date picker, as
 * MM/DD/YYYY. Writable TIMESTAMP fields are rare.
 */
export function toMapperType(field: XmlFieldDefinition): FieldType {
	if (field.validValues && field.validValues.length > 0) return 'options';
	const type = field.dataType.toUpperCase();
	if (NUMBER_TYPES.has(type)) return 'number';
	if (type === 'BOOLEAN') return 'boolean';
	if (type === 'DATE') return 'dateTime';
	return 'string';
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
 * Fields for Create and Update from `lookup`. Read-only fields are left out. Update adds RECORDNO
 * as the only required field, because the node identifies the record by it.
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
	return { fields: writable.map((field) => toMapperField(field, field.required)) };
}
