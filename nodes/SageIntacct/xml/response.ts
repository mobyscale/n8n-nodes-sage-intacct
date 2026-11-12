import type { IDataObject } from 'n8n-workflow';

import { normalizeRecord } from './convert';
import { parseXml, XmlParseError } from './parser';

export interface IntacctErrorDetail {
	errorNo?: string;
	description?: string;
	description2?: string;
	correction?: string;
}

export interface IntacctDataAttributes {
	listtype?: string;
	count?: number;
	totalcount?: number;
	numremaining?: number;
	resultId?: string;
	offset?: number;
}

export interface IntacctResult {
	status: string;
	function: string;
	controlId: string;
	data?: { attributes: IntacctDataAttributes; records: IDataObject[] };
	key?: string;
	errors: IntacctErrorDetail[];
}

export interface IntacctResponse {
	control: {
		status: string;
		senderId?: string;
		controlId?: string;
		uniqueId?: string;
		dtdVersion?: string;
	};
	authentication?: {
		status: string;
		userId?: string;
		companyId?: string;
		locationId?: string;
		sessionTimestamp?: string;
		sessionTimeout?: string;
	};
	results: IntacctResult[];
	/** Errors from the control level, the operation level and the authentication level. */
	errors: IntacctErrorDetail[];
}

type Node = Record<string, unknown>;

const ARRAY_PATHS = new Set([
	'response.operation.result',
	'response.operation.result.errormessage.error',
	'response.operation.errormessage.error',
	'response.operation.authentication.errormessage.error',
	'response.errormessage.error',
]);

function isNode(value: unknown): value is Node {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	if (typeof value === 'string') return value === '' ? undefined : value;
	if (isNode(value) && typeof value['#text'] === 'string') return value['#text'] || undefined;
	return undefined;
}

function toArray(value: unknown): unknown[] {
	if (value === undefined || value === null || value === '') return [];
	return Array.isArray(value) ? value : [value];
}

function readErrors(parent: unknown): IntacctErrorDetail[] {
	if (!isNode(parent)) return [];
	const message = parent.errormessage;
	if (!isNode(message)) return [];
	const errors: IntacctErrorDetail[] = [];
	for (const raw of toArray(message.error)) {
		if (!isNode(raw)) continue;
		const detail: IntacctErrorDetail = {};
		const errorNo = text(raw.errorno);
		const description = text(raw.description);
		const description2 = text(raw.description2);
		const correction = text(raw.correction);
		if (errorNo !== undefined) detail.errorNo = errorNo;
		if (description !== undefined) detail.description = description;
		if (description2 !== undefined) detail.description2 = description2;
		if (correction !== undefined) detail.correction = correction;
		errors.push(detail);
	}
	return errors;
}

function optionalNumber(value: unknown): number | undefined {
	if (typeof value !== 'string' || value.trim() === '') return undefined;
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : undefined;
}

function readData(data: unknown): IntacctResult['data'] {
	if (data === undefined) return undefined;
	const attributes: IntacctDataAttributes = {};
	const records: IDataObject[] = [];
	if (isNode(data)) {
		const listtype = text(data['@_listtype']);
		const resultId = text(data['@_resultId']) ?? text(data['@_resultid']);
		if (listtype !== undefined) attributes.listtype = listtype;
		if (resultId !== undefined) attributes.resultId = resultId;
		for (const name of ['count', 'totalcount', 'numremaining', 'offset'] as const) {
			const parsed = optionalNumber(data[`@_${name}`]);
			if (parsed !== undefined) attributes[name] = parsed;
		}
		for (const [name, value] of Object.entries(data)) {
			if (name.startsWith('@_') || name === '#text') continue;
			for (const item of toArray(value)) records.push(normalizeRecord(item, name));
		}
	}
	return { attributes, records };
}

function readResult(raw: unknown): IntacctResult {
	const node = isNode(raw) ? raw : {};
	const result: IntacctResult = {
		status: text(node.status) ?? '',
		function: text(node.function) ?? '',
		controlId: text(node.controlid) ?? '',
		errors: readErrors(node),
	};
	const data = readData(node.data);
	if (data) result.data = data;
	const key = text(node.key);
	if (key !== undefined) result.key = key;
	return result;
}

function withDefined<T extends object>(value: T): T {
	for (const key of Object.keys(value) as Array<keyof T>) {
		if (value[key] === undefined) delete value[key];
	}
	return value;
}

export function parseResponse(xml: string): IntacctResponse {
	const parsed = parseXml(xml, {
		isArray: (_name, jpath) => ARRAY_PATHS.has(jpath),
	});
	const root = parsed.response;
	if (!isNode(root)) {
		throw new XmlParseError('The body is XML but not an Intacct response (no <response> element)');
	}
	const controlNode = isNode(root.control) ? root.control : {};
	const operation = isNode(root.operation) ? root.operation : {};
	const authNode = isNode(operation.authentication) ? operation.authentication : undefined;

	const errors = [
		...readErrors(root),
		...readErrors(operation),
		...(authNode ? readErrors(authNode) : []),
	];

	const response: IntacctResponse = {
		control: withDefined({
			status: text(controlNode.status) ?? (errors.length > 0 ? 'failure' : ''),
			senderId: text(controlNode.senderid),
			controlId: text(controlNode.controlid),
			uniqueId: text(controlNode.uniqueid),
			dtdVersion: text(controlNode.dtdversion),
		}),
		results: toArray(operation.result).map(readResult),
		errors,
	};
	if (authNode) {
		response.authentication = withDefined({
			status: text(authNode.status) ?? '',
			userId: text(authNode.userid),
			companyId: text(authNode.companyid),
			locationId: text(authNode.locationid),
			sessionTimestamp: text(authNode.sessiontimestamp),
			sessionTimeout: text(authNode.sessiontimeout),
		});
	}
	return response;
}

export function isThrottled(errors: IntacctErrorDetail[]): boolean {
	return errors.some((error) => {
		if (error.errorNo?.toUpperCase().includes('GW-0010')) return true;
		const haystack = `${error.description ?? ''} ${error.description2 ?? ''}`;
		return /too many operations/i.test(haystack);
	});
}

const SESSION_MESSAGE =
	/(invalid|expired|expire|timed out|no longer valid|not valid|unknown)[^.]{0,40}session|session[^.]{0,40}(invalid|expired|expire|timed out|not valid|no longer)/i;

/**
 * True when authentication failed with a message about the session.
 * The documented message text is not stable, so this matcher is verified in the integration test.
 * Keep all session message matching here.
 */
export function isSessionFailure(response: IntacctResponse): boolean {
	if (!response.authentication || response.authentication.status === 'success') return false;
	return response.errors.some((error) =>
		SESSION_MESSAGE.test(`${error.description ?? ''} ${error.description2 ?? ''}`),
	);
}

export function formatErrors(errors: IntacctErrorDetail[]): string {
	return errors
		.map((error) => {
			const parts = [
				error.errorNo ? `[${error.errorNo}]` : '',
				error.description ?? '',
				error.description2 ?? '',
				error.correction ? `Correction: ${error.correction}` : '',
			].filter(Boolean);
			return parts.join(' ');
		})
		.filter(Boolean)
		.join('\n');
}
