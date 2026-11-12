import type { IExecuteFunctions, ILoadOptionsFunctions, INodeProperties } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import type { CatalogObject, CatalogOperation } from '../catalog';
import { getObject } from '../catalog';
import { locatorValue } from './values';

export const CUSTOM_OBJECT_RESOURCE = 'customObject';
export const CUSTOM_OBJECT_PREFIX = 'platform-apps/';
export const REST_OBJECT_PARAMETER = 'object';

export type RestOperation = CatalogOperation | 'runAction' | 'upsert';

export interface RestTarget {
	path: string;
	/** The catalog entry. It is undefined for custom objects and for objects that the catalog does not list. */
	catalog?: CatalogObject;
}

const SEGMENT_PATTERN = '[A-Za-z0-9_][A-Za-z0-9_.:-]*';
const SEGMENT = new RegExp(`^${SEGMENT_PATTERN}$`);

/** The UI check of a typed path. The node checks the path again with `normalizeObjectPath`. */
export const OBJECT_PATH_REGEX = `^\\s*/?(objects/)?${SEGMENT_PATTERN}/${SEGMENT_PATTERN}/?\\s*$`;
const CUSTOM_OBJECT_PATH_REGEX = `^\\s*/?(objects/)?(${SEGMENT_PATTERN}/)?${SEGMENT_PATTERN}/?\\s*$`;

/**
 * Returns the object path in the form `<module>/<object>`, or undefined when it is not valid. With
 * `customObject`, a name without a module gets the `platform-apps/` module.
 */
export function normalizeObjectPath(value: unknown, customObject = false): string | undefined {
	let path = locatorValue(value).replace(/^\/+|\/+$/g, '');
	if (path.startsWith('objects/')) path = path.slice('objects/'.length);
	if (customObject && !path.includes('/') && path) path = `${CUSTOM_OBJECT_PREFIX}${path}`;
	const segments = path.split('/');
	if (segments.length !== 2 || !segments.every((segment) => SEGMENT.test(segment)))
		return undefined;
	return path;
}

interface ObjectLocatorOptions {
	name: string;
	description: string;
	searchListMethod: string;
	listHint: string;
	customObject?: boolean;
}

/** An object picker with a searchable list and a "By Path" mode for any object path. */
export function restObjectLocator(options: ObjectLocatorOptions): INodeProperties {
	return {
		displayName: 'Object',
		name: options.name,
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		description: options.description,
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				hint: options.listHint,
				typeOptions: { searchListMethod: options.searchListMethod, searchable: true },
			},
			{
				displayName: 'By Path',
				name: 'path',
				type: 'string',
				placeholder: options.customObject
					? 'e.g. platform-apps/nsp::<name>'
					: 'e.g. accounts-receivable/customer',
				hint: options.customObject
					? 'The path of the custom object. A name without a module gets the platform-apps module.'
					: 'Any object path in the form module/object, also a custom object (platform-apps/nsp::<name>)',
				validation: [
					{
						type: 'regex',
						properties: {
							regex: options.customObject ? CUSTOM_OBJECT_PATH_REGEX : OBJECT_PATH_REGEX,
							errorMessage: 'Not a valid object path',
						},
					},
				],
			},
		],
	};
}

/** The object of an item. Throws when the object is not set or not valid. */
export function getRestTarget(ctx: IExecuteFunctions, itemIndex: number): RestTarget {
	const resource = ctx.getNodeParameter('resource', itemIndex) as string;
	const raw = ctx.getNodeParameter(REST_OBJECT_PARAMETER, itemIndex, '', { extractValue: true });
	const path = normalizeObjectPath(raw, resource === CUSTOM_OBJECT_RESOURCE);
	if (!path) {
		const text = locatorValue(raw);
		throw new NodeOperationError(
			ctx.getNode(),
			text ? `The object path "${text.slice(0, 80)}" is not valid` : 'Select an object',
			{
				itemIndex,
				description: 'Use the form <module>/<object>, for example accounts-receivable/customer.',
			},
		);
	}
	return { path, catalog: getObject(path) };
}

const OPERATION_NAMES: Record<RestOperation, string> = {
	get: 'Get',
	getMany: 'Get Many',
	create: 'Create',
	update: 'Update',
	delete: 'Delete',
	runAction: 'Run Action',
	upsert: 'Create or Update',
};

/** Create or Update finds the records with the query service, then creates or updates them. */
const UPSERT_OPERATIONS: CatalogOperation[] = ['getMany', 'create', 'update'];

function supports(catalog: CatalogObject, operation: RestOperation): boolean {
	if (operation === 'runAction') return catalog.actions.length > 0;
	if (operation === 'upsert') {
		return UPSERT_OPERATIONS.every((entry) => catalog.operations.includes(entry));
	}
	return catalog.operations.includes(operation);
}

/**
 * Checks the operation against the catalog. Custom objects and objects that the catalog does not
 * list allow all operations, because the catalog does not know them.
 */
export function assertOperationSupported(
	ctx: IExecuteFunctions,
	target: RestTarget,
	operation: RestOperation,
	itemIndex: number,
): void {
	const catalog = target.catalog;
	if (!catalog || supports(catalog, operation)) return;
	const available = [
		...catalog.operations.map((entry) => OPERATION_NAMES[entry]),
		...(catalog.actions.length > 0 ? [OPERATION_NAMES.runAction] : []),
		...(supports(catalog, 'upsert') ? [OPERATION_NAMES.upsert] : []),
	];
	throw new NodeOperationError(
		ctx.getNode(),
		`The object "${catalog.name}" (${catalog.path}) does not support the operation "${OPERATION_NAMES[operation]}"`,
		{ itemIndex, description: `Supported operations: ${available.join(', ')}.` },
	);
}

/** The object path that the pickers and field mappers use. It is undefined when no object is set. */
export function getPickerRestPath(ctx: ILoadOptionsFunctions): string | undefined {
	const resource = String(ctx.getNodeParameter('resource', '') ?? '');
	const raw = locatorValue(ctx.getNodeParameter(REST_OBJECT_PARAMETER, '', { extractValue: true }));
	if (!raw || raw.startsWith('=')) return undefined;
	return normalizeObjectPath(raw, resource === CUSTOM_OBJECT_RESOURCE);
}

export function encodeKey(key: string): string {
	return encodeURIComponent(key);
}
