import type {
	IDataObject,
	ILoadOptionsFunctions,
	INodeListSearchResult,
	INodePropertyOptions,
	ResourceMapperFields,
} from 'n8n-workflow';

import type { CatalogLines } from '../catalog';
import { getModules, getObject, getObjectsWithLines } from '../catalog';
import { getReferenceOptions } from '../discovery/references';
import { getObjectModel } from '../discovery/rest';
import { getPickerRestPath } from '../shared/restObject';
import { searchCatalogObjects } from './restListSearch';
import { requiredFieldPaths, toMapperField } from './restResourceMapping';

/** The catalog objects with lines, from all modules. It does not call the API. */
export async function searchRestDocumentObjects(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const moduleNames = new Map(getModules().map((module) => [module.key, module.name]));
	return searchCatalogObjects(
		getObjectsWithLines(),
		filter,
		paginationToken,
		(object) => `${moduleNames.get(object.module) ?? object.module}: ${object.name}`,
	);
}

/** The name of the reference from a line to its header, for example `invoice` for `invoice.key`. */
export function headerReferenceOf(lines: CatalogLines): string {
	return lines.headerField.replace(/\.[^.]+$/, '');
}

const isUnder = (path: string, name: string) => path === name || path.startsWith(`${name}.`);

/**
 * The writable fields of an object for a field mapper, without the fields under `exclude`. Required
 * fields come from the catalog, as in the Create mapper of the module resources.
 */
async function writableMapperFields(
	ctx: ILoadOptionsFunctions,
	path: string,
	exclude: string,
): Promise<ResourceMapperFields> {
	const model = await getObjectModel(ctx, path);
	const writable = model.fields.filter((field) => !field.readOnly && !isUnder(field.path, exclude));
	const required = requiredFieldPaths(
		[
			...(getObject(path)?.requiredFields ?? []).filter((name) => name !== exclude),
			...writable.filter((field) => field.required).map((field) => field.path),
		],
		writable,
	);
	const options = ctx.getCurrentNodeParameters()?.restOptions as IDataObject | undefined;
	const references =
		options?.loadReferenceValues !== false
			? await getReferenceOptions(ctx, writable)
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
	return { fields };
}

function selectedLines(ctx: ILoadOptionsFunctions): CatalogLines | undefined {
	const path = getPickerRestPath(ctx);
	return path ? getObject(path)?.lines : undefined;
}

const NO_LINES_NOTICE = 'Select a standard object with lines first';

/** The header fields of the selected document object. The line field is not in the list. */
export async function getRestDocumentHeaderFields(
	this: ILoadOptionsFunctions,
): Promise<ResourceMapperFields> {
	const path = getPickerRestPath(this);
	const lines = selectedLines(this);
	if (!path || !lines) return { fields: [], emptyFieldsNotice: NO_LINES_NOTICE };
	return await writableMapperFields(this, path, lines.field);
}

/** The fields of the line object. The reference back to the header is not in the list. */
export async function getRestDocumentLineFields(
	this: ILoadOptionsFunctions,
): Promise<ResourceMapperFields> {
	const lines = selectedLines(this);
	if (!lines) return { fields: [], emptyFieldsNotice: NO_LINES_NOTICE };
	return await writableMapperFields(this, lines.object, headerReferenceOf(lines));
}
