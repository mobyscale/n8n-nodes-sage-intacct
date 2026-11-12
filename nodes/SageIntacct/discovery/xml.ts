import { randomUUID } from 'node:crypto';
import type { IDataObject } from 'n8n-workflow';

import { isStandardXmlObject } from '../catalog';
import type { XmlContext } from '../transport/xml';
import { getResult, XML_CREDENTIAL_TYPE, xmlRequest } from '../transport/xml';
import type { FieldType } from '../xml/convert';
import { inspect, lookup } from '../xml/functions';

export interface XmlFieldDefinition {
	id: string;
	label: string;
	description?: string;
	required: boolean;
	readOnly: boolean;
	dataType: string;
	validValues?: string[];
	isCustom?: boolean;
}

export interface XmlRelationship {
	objectPath: string;
	objectName: string;
	label: string;
	relationshipType: string;
	relatedBy: string;
}

export interface XmlObjectDefinition {
	object: string;
	fields: XmlFieldDefinition[];
	relationships: XmlRelationship[];
}

export interface XmlObjectSummary {
	name: string;
	label: string;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

interface CacheEntry {
	expires: number;
	value: Promise<unknown>;
}

// Each lookup and inspect call is an Intacct API transaction, so the results are kept for a short time.
const cache = new Map<string, CacheEntry>();

export function clearDiscoveryCache(): void {
	cache.clear();
}

async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
	const now = Date.now();
	const entry = cache.get(key);
	if (entry && entry.expires > now) return (await entry.value) as T;
	if (cache.size >= MAX_CACHE_ENTRIES) {
		for (const [oldKey, oldEntry] of cache) {
			if (oldEntry.expires <= now) cache.delete(oldKey);
		}
		// A Map keeps insertion order, so the first key is the oldest entry.
		while (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
	}
	const value = load();
	cache.set(key, { expires: now + CACHE_TTL_MS, value });
	value.catch(() => {
		if (cache.get(key)?.value === value) cache.delete(key);
	});
	return await value;
}

function credentialText(value: unknown): string {
	return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Objects and fields depend on the company and the entity. A user can change both in the credential
 * and keep the credential ID.
 */
async function cacheScope(ctx: XmlContext): Promise<string> {
	const credentialId = ctx.getNode().credentials?.[XML_CREDENTIAL_TYPE]?.id ?? 'default';
	const credentials = await ctx.getCredentials(XML_CREDENTIAL_TYPE);
	const { entityType } = credentials;
	let entity = '';
	if (entityType === 'location') entity = `location:${credentialText(credentials.locationId)}`;
	if (entityType === 'client') entity = `client:${credentialText(credentials.clientId)}`;
	return `${credentialId}|${credentialText(credentials.companyId)}|${entity}`;
}

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toArray(value: unknown): unknown[] {
	if (value === undefined || value === null || value === '') return [];
	return Array.isArray(value) ? value : [value];
}

/** Finds a child element or attribute by name, without regard to case. */
function pick(node: Node, ...names: string[]): unknown {
	const wanted = new Set(names.map((name) => name.toLowerCase()));
	for (const [key, value] of Object.entries(node)) {
		const bare = key.startsWith('@') ? key.slice(1) : key;
		if (wanted.has(bare.toLowerCase())) return value;
	}
	return undefined;
}

function text(value: unknown): string | undefined {
	if (typeof value === 'string') return value.trim() === '' ? undefined : value.trim();
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	if (isNode(value)) return text(value['#text']);
	return undefined;
}

function flag(value: unknown): boolean {
	return /^(true|t|1|yes|y)$/i.test(text(value) ?? '');
}

function parseField(raw: unknown): XmlFieldDefinition | undefined {
	if (!isNode(raw)) return undefined;
	const id = text(pick(raw, 'ID', 'NAME'));
	if (!id) return undefined;
	const field: XmlFieldDefinition = {
		id,
		label: text(pick(raw, 'LABEL')) ?? id,
		required: flag(pick(raw, 'REQUIRED')),
		readOnly: flag(pick(raw, 'READONLY')),
		dataType: (text(pick(raw, 'DATATYPE')) ?? 'TEXT').toUpperCase(),
	};
	const description = text(pick(raw, 'DESCRIPTION'));
	if (description !== undefined) field.description = description;
	const validValuesNode = pick(raw, 'VALIDVALUES');
	const validValues = (
		isNode(validValuesNode)
			? toArray(pick(validValuesNode, 'VALIDVALUE'))
			: toArray(validValuesNode)
	)
		.map(text)
		.filter((value): value is string => value !== undefined);
	if (validValues.length > 0) field.validValues = validValues;
	const isCustom = pick(raw, 'ISCUSTOM');
	if (isCustom !== undefined && isCustom !== null) field.isCustom = flag(isCustom);
	return field;
}

function parseRelationship(raw: unknown): XmlRelationship | undefined {
	if (!isNode(raw)) return undefined;
	const objectPath = text(pick(raw, 'OBJECTPATH')) ?? '';
	const objectName = text(pick(raw, 'OBJECTNAME')) ?? '';
	if (!objectPath && !objectName) return undefined;
	return {
		objectPath,
		objectName,
		label: text(pick(raw, 'LABEL')) ?? (objectPath || objectName),
		relationshipType: text(pick(raw, 'RELATIONSHIPTYPE')) ?? '',
		relatedBy: text(pick(raw, 'RELATEDBY')) ?? '',
	};
}

/** The items of a list element, for example `<Fields><Field/><Field/></Fields>`, in any of the parsed shapes. */
function listItems(container: unknown, itemName: string): unknown[] {
	if (Array.isArray(container)) {
		return container.flatMap((entry) =>
			isNode(entry) && pick(entry, itemName) !== undefined
				? toArray(pick(entry, itemName))
				: [entry],
		);
	}
	if (!isNode(container)) return [];
	const items = pick(container, itemName);
	return items === undefined ? [] : toArray(items);
}

/**
 * Reads the records of a `lookup` result. The documented shape is
 * `<Type Name="..."><Fields><Field>...</Field></Fields><Relationships><Relationship>...`.
 */
export function parseLookupRecords(records: IDataObject[], object: string): XmlObjectDefinition {
	const type =
		records.find((record) => pick(record, 'Fields') !== undefined) ??
		records.map((record) => pick(record, 'Type')).find(isNode) ??
		{};
	const typeNode = (isNode(pick(type, 'Type')) ? pick(type, 'Type') : type) as Node;
	const fields = listItems(pick(typeNode, 'Fields'), 'Field')
		.map(parseField)
		.filter((field): field is XmlFieldDefinition => field !== undefined);
	const relationships = listItems(pick(typeNode, 'Relationships'), 'Relationship')
		.map(parseRelationship)
		.filter((relationship): relationship is XmlRelationship => relationship !== undefined);
	return { object: text(pick(typeNode, 'Name')) ?? object, fields, relationships };
}

function parseObjectSummary(raw: unknown): XmlObjectSummary | undefined {
	if (!isNode(raw)) return undefined;
	const name = text(pick(raw, 'typename', 'Name', 'object'));
	if (!name) return undefined;
	const label = text(raw['#text']) ?? text(pick(raw, 'label', 'printablename')) ?? name;
	return { name, label };
}

/**
 * Reads the records of an `inspect` result for the object `*`. The documented examples do not show
 * the response. Both `<type typename="CUSTOMER">Customer</type>` and child elements such as
 * `<Type><Name>CUSTOMER</Name><Label>Customer</Label></Type>` are read.
 */
export function parseInspectRecords(records: IDataObject[]): XmlObjectSummary[] {
	const objects = new Map<string, XmlObjectSummary>();
	for (const record of records) {
		const nested = pick(record, 'type');
		const candidates =
			parseObjectSummary(record) === undefined && nested !== undefined ? toArray(nested) : [record];
		for (const candidate of candidates) {
			const summary = parseObjectSummary(candidate);
			if (summary && !objects.has(summary.name)) objects.set(summary.name, summary);
		}
	}
	return [...objects.values()];
}

/** Sorts objects A-Z by label, then by name. */
/** Standard objects from the public object map come first, then the other objects of the company. */
export function sortObjects(objects: XmlObjectSummary[]): XmlObjectSummary[] {
	const rank = (object: XmlObjectSummary) => (isStandardXmlObject(object.name) ? 0 : 1);
	return [...objects].sort(
		(a, b) =>
			rank(a) - rank(b) || a.label.localeCompare(b.label) || a.name.localeCompare(b.name),
	);
}

/**
 * Runs `lookup` for the object. The result is cached for each credential, company, entity, object and
 * document type.
 */
export async function getObjectFields(
	ctx: XmlContext,
	object: string,
	docparid?: string,
): Promise<XmlObjectDefinition> {
	const key = `lookup|${await cacheScope(ctx)}|${object}|${docparid ?? ''}`;
	return await cached(key, async () => {
		const response = await xmlRequest.call(ctx, {
			functions: [lookup(object, docparid || undefined, randomUUID())],
		});
		const result = getResult(ctx, response);
		return parseLookupRecords(result.data?.records ?? [], object);
	});
}

/**
 * Runs `inspect` for all objects (`*`). The result is cached for each credential, company and
 * entity.
 */
export async function listObjects(ctx: XmlContext): Promise<XmlObjectSummary[]> {
	const key = `inspect|${await cacheScope(ctx)}`;
	return await cached(key, async () => {
		const response = await xmlRequest.call(ctx, { functions: [inspect('*', false, randomUUID())] });
		const result = getResult(ctx, response);
		return sortObjects(parseInspectRecords(result.data?.records ?? []));
	});
}

const NUMBER_TYPES = new Set(['INTEGER', 'DECIMAL', 'CURRENCY', 'PERCENT', 'NUMBER']);

export function toFieldType(dataType: string): FieldType {
	const type = dataType.toUpperCase();
	if (NUMBER_TYPES.has(type)) return 'number';
	if (type === 'BOOLEAN') return 'boolean';
	if (type === 'DATE') return 'date';
	if (type === 'TIMESTAMP') return 'datetime';
	return 'string';
}

/** The input for `applyFieldTypes` from `xml/convert`. */
export function toFieldTypes(fields: XmlFieldDefinition[]): Record<string, FieldType> {
	const types: Record<string, FieldType> = {};
	for (const field of fields) types[field.id] = toFieldType(field.dataType);
	return types;
}
