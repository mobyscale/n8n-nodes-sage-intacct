import type { IDataObject, INode } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import { toSafeNetworkError } from './networkError';

interface HttpShapedError {
	httpCode?: string | number;
	statusCode?: string | number;
	status?: string | number;
	response?: { status?: string | number; statusCode?: string | number };
	isAxiosError?: boolean;
}

function getHttpStatus(error: unknown): number | undefined {
	if (typeof error !== 'object' || error === null) return undefined;
	const candidate = error as HttpShapedError;
	const raw =
		candidate.httpCode ??
		candidate.statusCode ??
		candidate.status ??
		candidate.response?.status ??
		candidate.response?.statusCode;
	const status = Number(raw);
	return raw !== undefined && raw !== '' && Number.isInteger(status) ? status : undefined;
}

export const POSSIBLY_WRITTEN_DESCRIPTION =
	'Sage Intacct may have done this write. Check before you run the item again.';

/**
 * Marks the error of a write that Sage Intacct possibly did, for example after HTTP 502 or a
 * connection reset. The description starts with the standard sentence.
 */
export function markPossiblyWritten<T extends NodeApiError | NodeOperationError>(error: T): T {
	error.context.possiblyWritten = true;
	const description = typeof error.description === 'string' ? error.description.trim() : '';
	if (!description.startsWith(POSSIBLY_WRITTEN_DESCRIPTION)) {
		error.description = [POSSIBLY_WRITTEN_DESCRIPTION, description].filter(Boolean).join(' ');
	}
	return error;
}

export function isPossiblyWritten(error: unknown): boolean {
	return (
		(error instanceof NodeApiError || error instanceof NodeOperationError) &&
		error.context.possiblyWritten === true
	);
}

/** The description of an error without the standard sentence of a possibly written error. */
export function errorDetails(error: unknown): string {
	const description = (error as { description?: unknown } | undefined)?.description;
	if (typeof description !== 'string') return '';
	return description.replace(POSSIBLY_WRITTEN_DESCRIPTION, '').trim();
}

/** The output of a failed item with Continue On Fail. The description holds the Intacct error details. */
export function toErrorJson(error: NodeApiError | NodeOperationError): IDataObject {
	const json: IDataObject = { error: error.message };
	if (typeof error.description === 'string' && error.description.trim()) {
		json.description = error.description;
	}
	if (isPossiblyWritten(error)) json.possiblyWritten = true;
	return json;
}

export function toNodeError(
	node: INode,
	error: unknown,
	itemIndex: number,
): NodeApiError | NodeOperationError {
	// n8n returns an existing NodeApiError when code wraps it again, so set the item index here.
	if (error instanceof NodeApiError || error instanceof NodeOperationError) {
		if (error.context.itemIndex === undefined) error.context.itemIndex = itemIndex;
		return error;
	}
	if (getHttpStatus(error) !== undefined || (error as HttpShapedError | undefined)?.isAxiosError) {
		return toSafeNetworkError(node, error, itemIndex);
	}
	const cause = error instanceof Error ? error : new Error(String(error));
	return new NodeOperationError(node, cause, { itemIndex });
}
