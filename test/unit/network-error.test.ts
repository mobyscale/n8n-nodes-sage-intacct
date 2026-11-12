import type { INode } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { toNodeError } from '../../nodes/SageIntacct/shared/errors';
import { toSafeNetworkError } from '../../nodes/SageIntacct/shared/networkError';

const node: INode = {
	id: '00000000-0000-0000-0000-000000000000',
	name: 'Sage Intacct',
	type: 'sageIntacct',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const secretBody = '<login><password>user-secret</password></login>';

function networkError(code: string, status?: number): Error {
	return Object.assign(new Error(`connect ${code}`), {
		code,
		config: { data: secretBody, headers: { Authorization: 'Bearer token-secret' } },
		request: { body: secretBody },
		response: status === undefined ? undefined : { status, config: { data: secretBody } },
	});
}

function containsSecret(value: unknown, seen = new Set<unknown>()): boolean {
	if (typeof value === 'string') return value.includes('secret');
	if (typeof value !== 'object' || value === null || seen.has(value)) return false;
	seen.add(value);
	const keys = [...Object.getOwnPropertyNames(value), 'cause'];
	return keys.some((key) => containsSecret((value as Record<string, unknown>)[key], seen));
}

describe('toSafeNetworkError', () => {
	it('keeps the message and the code, but not the request', () => {
		const error = toSafeNetworkError(node, networkError('ECONNRESET'), 3);

		expect(error).toBeInstanceOf(NodeApiError);
		expect(error.cause).toBeUndefined();
		expect(error.errorResponse).toEqual({ message: 'connect ECONNRESET', code: 'ECONNRESET' });
		expect(error.context.itemIndex).toBe(3);
		expect(containsSecret(error)).toBe(false);
	});

	it('reads the code and the HTTP status from the cause', () => {
		const wrapped = new NodeApiError(node, networkError('ERR_BAD_REQUEST', 401));
		const error = toSafeNetworkError(node, wrapped, 0);

		expect(error).not.toBe(wrapped);
		expect(error.httpCode).toBe('401');
		expect(error.errorResponse).toMatchObject({ code: 'ERR_BAD_REQUEST' });
		expect(containsSecret(error)).toBe(false);
	});

	it('uses a default message for a value that is not an error', () => {
		expect(toSafeNetworkError(node, undefined).errorResponse).toEqual({
			message: 'The request to Sage Intacct failed',
		});
	});
});

describe('toNodeError', () => {
	it('sanitizes an HTTP client error', () => {
		const error = toNodeError(node, networkError('ERR_BAD_RESPONSE', 500), 2);

		expect(error).toBeInstanceOf(NodeApiError);
		expect((error as NodeApiError).httpCode).toBe('500');
		expect(error.context.itemIndex).toBe(2);
		expect(containsSecret(error)).toBe(false);
	});

	it('adds the item index to a node error that has none', () => {
		const apiError = new NodeApiError(node, { message: 'Failed' });
		const operationError = new NodeOperationError(node, 'Failed', { itemIndex: 1 });

		expect(toNodeError(node, apiError, 4).context.itemIndex).toBe(4);
		expect(toNodeError(node, operationError, 4).context.itemIndex).toBe(1);
	});
});
