import type { INode } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import { isNotFoundError, toNodeError } from '../../nodes/SageIntacct/shared/errors';

const node: INode = {
	id: '00000000-0000-0000-0000-000000000000',
	name: 'Sage Intacct',
	type: 'sageIntacct',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

describe('toNodeError', () => {
	it('passes through n8n errors', () => {
		const api = new NodeApiError(node, { message: 'x' });
		const operation = new NodeOperationError(node, 'x');
		expect(toNodeError(node, api, 0)).toBe(api);
		expect(toNodeError(node, operation, 0)).toBe(operation);
	});

	it('wraps HTTP-shaped errors as NodeApiError', () => {
		const result = toNodeError(node, { message: 'Not found', statusCode: 404 }, 3);
		expect(result).toBeInstanceOf(NodeApiError);
		expect((result as NodeApiError).httpCode).toBe('404');
	});

	it('wraps other errors as NodeOperationError', () => {
		const result = toNodeError(node, new Error('broken'), 1);
		expect(result).toBeInstanceOf(NodeOperationError);
		expect(result.message).toBe('broken');
		expect(toNodeError(node, 'text', 0)).toBeInstanceOf(NodeOperationError);
	});
});

describe('isNotFoundError', () => {
	it('detects 404 in the common error shapes', () => {
		expect(isNotFoundError(new NodeApiError(node, {}, { httpCode: '404' }))).toBe(true);
		expect(isNotFoundError({ statusCode: 404 })).toBe(true);
		expect(isNotFoundError({ response: { status: 404 } })).toBe(true);
		expect(isNotFoundError({ httpCode: '500' })).toBe(false);
		expect(isNotFoundError(new Error('x'))).toBe(false);
		expect(isNotFoundError(undefined)).toBe(false);
	});
});
