import type { INode, JsonObject } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

interface ErrorFields {
	message?: unknown;
	code?: unknown;
	httpCode?: unknown;
	statusCode?: unknown;
	status?: unknown;
	cause?: unknown;
	response?: { status?: unknown; statusCode?: unknown };
}

const MAX_DEPTH = 4;

function asFields(value: unknown): ErrorFields | undefined {
	return typeof value === 'object' && value !== null ? (value as ErrorFields) : undefined;
}

function findInChain<T>(
	error: unknown,
	read: (fields: ErrorFields) => T | undefined,
): T | undefined {
	let current = asFields(error);
	for (let depth = 0; current && depth < MAX_DEPTH; depth++) {
		const value = read(current);
		if (value !== undefined) return value;
		current = asFields(current.cause);
	}
	return undefined;
}

function readCode(fields: ErrorFields): string | undefined {
	return typeof fields.code === 'string' && fields.code ? fields.code : undefined;
}

function readHttpCode(fields: ErrorFields): string | undefined {
	const raw =
		fields.httpCode ??
		fields.statusCode ??
		fields.status ??
		fields.response?.status ??
		fields.response?.statusCode;
	if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;
	const status = Number(raw);
	return Number.isInteger(status) && status >= 100 && status <= 599 ? String(status) : undefined;
}

/**
 * An error of the HTTP client keeps the request options in the error or in its cause. An XML request
 * body holds the passwords that the credential added. So the new error keeps only the message, the
 * error code and the HTTP status, and it has no cause.
 */
export function toSafeNetworkError(node: INode, error: unknown, itemIndex?: number): NodeApiError {
	const fields = asFields(error);
	const message =
		typeof fields?.message === 'string' && fields.message.trim()
			? fields.message
			: 'The request to Sage Intacct failed';
	const safe: JsonObject = { message };
	const code = findInChain(error, readCode);
	if (code) safe.code = code;
	const httpCode = findInChain(error, readHttpCode);
	return new NodeApiError(node, safe, { itemIndex, httpCode });
}
