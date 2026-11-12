/** The REST API header that runs one request in an entity of a multi-entity company. */
export const ENTITY_HEADER = 'X-IA-API-Param-Entity';

const MAX_ENTITY_ID_LENGTH = 100;

const ENTITY_SCOPE = Symbol('sageIntacctEntity');

interface EntityScoped {
	[ENTITY_SCOPE]?: string;
}

/** True for a trimmed, non-empty entity ID without control characters. */
export function isValidEntityId(value: string): boolean {
	return (
		value !== '' &&
		value === value.trim() &&
		value.length <= MAX_ENTITY_ID_LENGTH &&
		![...value].some((char) => char < ' ' || char === '\u007f')
	);
}

/**
 * A view of the n8n context whose REST and XML requests run in the entity. The node calls an
 * existing read handler with this view, so the handler, its discovery calls and its pagination do
 * not need an entity parameter. Methods stay bound to the real context.
 */
export function withEntity<T extends object>(ctx: T, entityId: string): T {
	return new Proxy(ctx, {
		get(target, property) {
			if (property === ENTITY_SCOPE) return entityId;
			const value = Reflect.get(target, property, target) as unknown;
			return typeof value === 'function'
				? (value as (...args: unknown[]) => unknown).bind(target)
				: value;
		},
	});
}

/** The entity of a context from `withEntity`, or undefined for the entity of the credential. */
export function getScopedEntityId(ctx: object): string | undefined {
	return (ctx as EntityScoped)[ENTITY_SCOPE];
}

/** The part of a cache key that keeps the results of each entity apart. */
export function entityCacheKey(ctx: object): string {
	const entityId = getScopedEntityId(ctx);
	return entityId === undefined ? '' : `|entity:${entityId}`;
}

export const TOP_LEVEL_ONLY_MESSAGE =
	'Only a credential that signs in at the top level can select an entity';
export const TOP_LEVEL_ONLY_DESCRIPTION =
	'Set the Entity Type of the Sage Intacct API credential to Top Level, or use Current Entity.';
