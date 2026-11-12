import { randomUUID } from 'node:crypto';
import type { IDataObject, INodeProperties, IPollFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { getObjectFields, toFieldTypes } from '../SageIntacct/discovery/xml';
import {
	isValidObjectName,
	XML_OBJECT_PARAMETER,
	xmlObjectRLC,
} from '../SageIntacct/shared/xmlObject';
import { getResult, xmlRequest } from '../SageIntacct/transport/xml';
import { applyFieldTypes } from '../SageIntacct/xml/convert';
import type { QueryFilter } from '../SageIntacct/xml/functions';
import { MAX_PAGE_SIZE, query } from '../SageIntacct/xml/functions';
import type { PageRequest, TriggerSource } from './poll';
import { toFieldList } from './poll';
import type { TriggerEvent } from './state';
import { compareXmlTimestamps } from './state';

export const XML_KEY_FIELD = 'RECORDNO';

export const XML_TIMESTAMP_FIELDS: Record<TriggerEvent, string> = {
	created: 'WHENCREATED',
	createdOrUpdated: 'WHENMODIFIED',
};

export const xmlProperties: INodeProperties[] = [
	{ ...xmlObjectRLC, displayOptions: { show: { authentication: ['webServices'] } } },
];

function getObjectName(ctx: IPollFunctions): string {
	const value = String(
		ctx.getNodeParameter(XML_OBJECT_PARAMETER, '', { extractValue: true }) ?? '',
	).trim();
	if (!isValidObjectName(value)) {
		throw new NodeOperationError(
			ctx.getNode(),
			value ? `Not a valid object name: "${value.slice(0, 60)}"` : 'Select an object',
		);
	}
	return value;
}

/** Reads the Filter (JSON) option: a filter tree as in the Query resource. */
export function parseXmlFilter(ctx: IPollFunctions, value: unknown): QueryFilter | undefined {
	let parsed = value;
	if (typeof value === 'string') {
		if (!value.trim()) return undefined;
		try {
			parsed = JSON.parse(value);
		} catch {
			throw new NodeOperationError(ctx.getNode(), 'The "Filter (JSON)" value is not valid JSON');
		}
	}
	if (parsed === undefined || parsed === null) return undefined;
	if (typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new NodeOperationError(ctx.getNode(), 'The "Filter (JSON)" value must be an object');
	}
	return Object.keys(parsed).length === 0 ? undefined : (parsed as QueryFilter);
}

export function mergeXmlFilters(
	timestampFilter: QueryFilter | undefined,
	user: QueryFilter | undefined,
): QueryFilter | undefined {
	if (timestampFilter && user) return { and: [timestampFilter, user] };
	return timestampFilter ?? user;
}

export function createXmlSource(
	ctx: IPollFunctions,
	event: TriggerEvent,
	options: IDataObject,
): TriggerSource {
	const object = getObjectName(ctx);
	const docparid = String(options.docparid ?? '').trim() || undefined;
	const timestampField = XML_TIMESTAMP_FIELDS[event];
	const userFields = toFieldList(options.fields);
	const userFilter = parseXmlFilter(ctx, options.xmlFilter);
	const convert = options.convertTypes !== false;

	const allFields = async () => {
		const fields =
			userFields.length > 0
				? userFields
				: (await getObjectFields(ctx, object, docparid)).fields.map((field) => field.id);
		if (fields.length === 0) {
			throw new NodeOperationError(
				ctx.getNode(),
				`Sage Intacct returned no fields for ${object}. Set the fields in the options.`,
			);
		}
		return [...new Set([...fields, XML_KEY_FIELD, timestampField])];
	};

	const readPage = async (request: PageRequest) => {
		const select = request.keysOnly ? [XML_KEY_FIELD, timestampField] : await allFields();
		const timestampFilter: QueryFilter | undefined = request.since
			? {
					field: timestampField,
					op: request.since.after ? 'greaterthan' : 'greaterthanorequalto',
					value: request.since.mark,
				}
			: { field: timestampField, op: 'isnotnull' };
		let fn: string;
		try {
			fn = query({
				object,
				select,
				filter: mergeXmlFilters(timestampFilter, userFilter),
				orderBy: [
					{ field: timestampField, descending: request.descending },
					{ field: XML_KEY_FIELD, descending: request.descending },
				],
				pagesize: request.size,
				offset: request.offset,
				docparid,
				controlId: randomUUID(),
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new NodeOperationError(ctx.getNode(), message);
		}
		const response = await xmlRequest.call(ctx, { functions: [fn] });
		const data = getResult(ctx, response).data;
		const records = data?.records ?? [];
		const numremaining = data?.attributes.numremaining;
		const more =
			records.length > 0 &&
			(numremaining !== undefined ? numremaining > 0 : records.length >= request.size);
		return { records, nextOffset: more ? request.offset + records.length : undefined };
	};

	const toOutput = async (records: IDataObject[]) => {
		if (!convert || records.length === 0) return records;
		const types = toFieldTypes((await getObjectFields(ctx, object, docparid)).fields);
		return records.map((record) => applyFieldTypes(record, types));
	};

	return {
		config: { api: 'xml', object: docparid ? `${object}|${docparid}` : object, event },
		compare: compareXmlTimestamps,
		keyField: XML_KEY_FIELD,
		timestampField,
		maxPageSize: MAX_PAGE_SIZE,
		readPage,
		toOutput,
	};
}
