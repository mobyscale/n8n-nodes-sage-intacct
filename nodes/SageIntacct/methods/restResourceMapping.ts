import type {
	FieldType,
	IDataObject,
	ILoadOptionsFunctions,
	INodePropertyOptions,
	ResourceMapperField,
	ResourceMapperFields,
} from 'n8n-workflow';

import type { CatalogActionField, CatalogServiceField } from '../catalog';
import { getObject, getService } from '../catalog';
import { getReferenceOptions } from '../discovery/references';
import type { RestModelField } from '../discovery/rest';
import { getObjectModel } from '../discovery/rest';
import { getPickerRestPath } from '../shared/restObject';
import { locatorValue } from '../shared/values';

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

export function toMapperField(
	field: RestModelField,
	required: boolean,
	referenceOptions?: INodePropertyOptions[],
): ResourceMapperField {
	if (referenceOptions) {
		return {
			id: field.path,
			displayName: field.path,
			defaultMatch: false,
			canBeUsedToMatch: false,
			required,
			display: true,
			type: 'options',
			removed: !required,
			options: referenceOptions,
		};
	}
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

/** The Load Reference Values option of Create and Update. Expressions count as on. */
function loadReferenceValues(ctx: ILoadOptionsFunctions): boolean {
	const options = ctx.getCurrentNodeParameters()?.restOptions as IDataObject | undefined;
	return options?.loadReferenceValues !== false;
}

/**
 * Fields for Create, Update and Create or Update from the model service. Read-only fields are left
 * out. Update also leaves out fields that cannot change after create. Required fields come from the catalog and the
 * model. The spec says that the model service always returns required: false, so the catalog is the
 * main source. With Load Reference Values, the ID field of a small dimension, for example
 * `department.id`, shows the values of the dimension.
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
		operation === 'create' || operation === 'upsert'
			? requiredFieldPaths(
					[
						...(getObject(path)?.requiredFields ?? []),
						...writable.filter((field) => field.required).map((field) => field.path),
					],
					writable,
				)
			: new Set<string>();
	const references = loadReferenceValues(this)
		? await getReferenceOptions(this, writable)
		: new Map<string, INodePropertyOptions[]>();
	const fields = writable
		.map((field) =>
			toMapperField(
				field,
				required.has(field.path),
				field.reference && field.path.endsWith('.id') ? references.get(field.reference) : undefined,
			),
		)
		.sort((a, b) => Number(b.required) - Number(a.required) || a.id.localeCompare(b.id));
	return { fields: operation === 'upsert' ? fields.map(toMatchField) : fields };
}

/** Create or Update can match on each field with one value. The `id` field is the default. */
function toMatchField(field: ResourceMapperField): ResourceMapperField {
	return {
		...field,
		canBeUsedToMatch: field.type !== 'array' && field.type !== 'object',
		defaultMatch: field.id === 'id',
	};
}

/** The mapper type of an action field. Text fields with a name that ends in "Date" use the date picker. */
export function toActionMapperType(field: CatalogActionField): FieldType {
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
			return /Date$/.test(field.name) ? 'dateTime' : 'string';
	}
}

/**
 * Request fields of the selected workflow action from the catalog. It does not call the API. The
 * `key` field is not in the list, because the Record parameter sets it.
 */
export async function getRestActionFields(
	this: ILoadOptionsFunctions,
): Promise<ResourceMapperFields> {
	const path = getPickerRestPath(this);
	const actionName = locatorValue(this.getNodeParameter('restAction', '', { extractValue: true }));
	const action = path
		? getObject(path)?.actions.find((entry) => entry.name === actionName)
		: undefined;
	const actionFields = (action?.fields ?? []).filter((field) => field.name !== 'key');
	if (actionFields.length === 0) {
		return {
			fields: [],
			emptyFieldsNotice: action
				? 'This action needs only the record. Use Additional Fields (JSON) for more fields.'
				: 'The catalog has no fields for this action. Use Additional Fields (JSON).',
		};
	}
	const fields: ResourceMapperField[] = actionFields.map((field) => ({
		id: field.name,
		displayName: field.name,
		defaultMatch: false,
		canBeUsedToMatch: false,
		required: field.required,
		display: true,
		type: toActionMapperType(field),
		removed: !field.required,
	}));
	return { fields };
}

function toServiceMapperField(field: CatalogServiceField): ResourceMapperField {
	const hasEnum = (field.enum ?? []).length > 0;
	return {
		id: field.name,
		displayName: field.name,
		defaultMatch: false,
		canBeUsedToMatch: false,
		required: field.required,
		display: true,
		type: hasEnum ? 'options' : toActionMapperType(field),
		removed: !field.required,
		...(hasEnum ? { options: (field.enum ?? []).map((value) => ({ name: value, value })) } : {}),
	};
}

/** Request body fields of the selected service from the catalog. It does not call the API. */
export async function getRestServiceFields(
	this: ILoadOptionsFunctions,
): Promise<ResourceMapperFields> {
	const service = getService(String(this.getNodeParameter('service', '') ?? ''));
	if (!service || service.fields.length === 0) {
		return {
			fields: [],
			emptyFieldsNotice:
				'The catalog has no body fields for this service. Use Additional Fields (JSON).',
		};
	}
	return { fields: service.fields.map(toServiceMapperField) };
}

/** Query parameters of the selected service from the catalog. It does not call the API. */
export async function getRestServiceQueryParameters(
	this: ILoadOptionsFunctions,
): Promise<ResourceMapperFields> {
	const service = getService(String(this.getNodeParameter('service', '') ?? ''));
	if (!service || service.queryParameters.length === 0) {
		return { fields: [], emptyFieldsNotice: 'This service has no query parameters' };
	}
	return { fields: service.queryParameters.map(toServiceMapperField) };
}
