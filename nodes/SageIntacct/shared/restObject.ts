import type { IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import type { CatalogObject, CatalogOperation } from '../catalog';
import { getObject } from '../catalog';

export const CUSTOM_OBJECT_RESOURCE = 'customObject';
export const ANY_OBJECT_RESOURCE = 'anyObject';
export const CUSTOM_OBJECT_PREFIX = 'platform-apps/';

export type RestOperation = CatalogOperation | 'runAction';

export interface RestTarget {
	path: string;
	/** The catalog entry. It is undefined for custom objects and for objects that the catalog does not list. */
	catalog?: CatalogObject;
}

const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/;

export function isFreeTextResource(resource: string): boolean {
	return resource === CUSTOM_OBJECT_RESOURCE || resource === ANY_OBJECT_RESOURCE;
}

/**
 * Returns the object path in the form `<module>/<object>`, or undefined when it is not valid. A custom
 * object name without a module gets the `platform-apps/` module.
 */
export function normalizeObjectPath(resource: string, value: unknown): string | undefined {
	let path = String(value ?? '')
		.trim()
		.replace(/^\/+|\/+$/g, '');
	if (path.startsWith('objects/')) path = path.slice('objects/'.length);
	if (resource === CUSTOM_OBJECT_RESOURCE && !path.includes('/') && path) {
		path = `${CUSTOM_OBJECT_PREFIX}${path}`;
	}
	const segments = path.split('/');
	if (segments.length !== 2 || !segments.every((segment) => SEGMENT.test(segment)))
		return undefined;
	return path;
}

function selectedPath(resource: string, objectValue: unknown, objectPathValue: unknown): string {
	return isFreeTextResource(resource)
		? (normalizeObjectPath(resource, objectPathValue) ?? '')
		: String(objectValue ?? '');
}

/** The object of an item. Throws when the object is not set or not valid. */
export function getRestTarget(ctx: IExecuteFunctions, itemIndex: number): RestTarget {
	const resource = ctx.getNodeParameter('resource', itemIndex) as string;
	const free = isFreeTextResource(resource);
	const raw = free
		? ctx.getNodeParameter('objectPath', itemIndex, '')
		: ctx.getNodeParameter('object', itemIndex, '');
	const path = free ? normalizeObjectPath(resource, raw) : String(raw ?? '').trim();
	if (!path) {
		throw new NodeOperationError(
			ctx.getNode(),
			`The object path "${String(raw ?? '')}" is not valid`,
			{
				itemIndex,
				description: 'Use the form <module>/<object>, for example accounts-receivable/customer.',
			},
		);
	}
	const catalog = getObject(path);
	if (!free && (!catalog || catalog.module !== resource)) {
		throw new NodeOperationError(
			ctx.getNode(),
			`The object "${path}" is not in the module "${resource}"`,
			{ itemIndex },
		);
	}
	return { path, catalog };
}

const OPERATION_NAMES: Record<RestOperation, string> = {
	get: 'Get',
	getMany: 'Get Many',
	create: 'Create',
	update: 'Update',
	delete: 'Delete',
	runAction: 'Run Action',
};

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
	if (!catalog) return;
	const supported =
		operation === 'runAction' ? catalog.actions.length > 0 : catalog.operations.includes(operation);
	if (supported) return;
	const available = [
		...catalog.operations.map((entry) => OPERATION_NAMES[entry]),
		...(catalog.actions.length > 0 ? [OPERATION_NAMES.runAction] : []),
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
	const path = selectedPath(
		resource,
		isFreeTextResource(resource) ? undefined : ctx.getNodeParameter('object', ''),
		isFreeTextResource(resource) ? ctx.getNodeParameter('objectPath', '') : undefined,
	);
	if (!path || path.startsWith('=')) return undefined;
	return path;
}

export function encodeKey(key: string): string {
	return encodeURIComponent(key);
}
