import type {
	FieldType,
	ILoadOptionsFunctions,
	ResourceMapperField,
	ResourceMapperFields,
} from 'n8n-workflow';

import { getObject } from '../catalog';
import type { RestModelField } from '../discovery/rest';
import { getObjectModel } from '../discovery/rest';
import { getPickerRestPath } from '../shared/restObject';

/**
 * Only fields with the date format use the date picker, and the node sends them as YYYY-MM-DD.
 * Date-time fields stay text, because writable date-time fields are rare.
 */
export function toRestMapperType(
	field: Pick<RestModelField, 'type' | 'format' | 'enum'>,
): FieldType {
	if (field.enum && field.enum.length > 0) return 'options';
	switch (field.type) {
		case 'boolean':
			return 'boolean';
		case 'number':
		case 'integer':
			return 'number';
		case 'array':
			return 'array';
		case 'object':
			return 'object';
		default:
			return field.format === 'date' ? 'dateTime' : 'string';
	}
}

/**
 * Marks the fields that the create request requires. A required reference, for example `customer`,
 * marks its `id` field, or its `key` field when it has no `id`.
 */
export function requiredFieldPaths(required: string[], fields: RestModelField[]): Set<string> {
	const paths = new Set(fields.map((field) => field.path));
	const result = new Set<string>();
	for (const name of required) {
		if (paths.has(name)) result.add(name);
		else if (paths.has(`${name}.id`)) result.add(`${name}.id`);
		else if (paths.has(`${name}.key`)) result.add(`${name}.key`);
	}
	return result;
}

function toMapperField(field: RestModelField, required: boolean): ResourceMapperField {
	const type = toRestMapperType(field);
	return {
		id: field.path,
		displayName: field.path,
		defaultMatch: false,
		canBeUsedToMatch: false,
		required,
		display: true,
		type,
		removed: !required,
		...(type === 'options'
			? { options: (field.enum ?? []).map((value) => ({ name: value, value })) }
			: {}),
	};
}

/**
 * Fields for Create and Update from the model service. Read-only fields are left out. Update also
 * leaves out fields that cannot change after create. Required fields come from the catalog and the
 * model. The spec says that the model service always returns required: false, so the catalog is the
 * main source.
 */
export async function getRestRecordFields(
	this: ILoadOptionsFunctions,
): Promise<ResourceMapperFields> {
	const path = getPickerRestPath(this);
	if (!path) return { fields: [], emptyFieldsNotice: 'Select an object first' };
	const operation = String(this.getNodeParameter('operation', 'create'));
	const model = await getObjectModel(this, path);
	const writable = model.fields.filter(
		(field) => !field.readOnly && (operation !== 'update' || field.mutable),
	);
	const required =
		operation === 'create'
			? requiredFieldPaths(
					[
						...(getObject(path)?.requiredFields ?? []),
						...writable.filter((field) => field.required).map((field) => field.path),
					],
					writable,
				)
			: new Set<string>();
	const fields = writable
		.map((field) => toMapperField(field, required.has(field.path)))
		.sort((a, b) => Number(b.required) - Number(a.required) || a.id.localeCompare(b.id));
	return { fields };
}
