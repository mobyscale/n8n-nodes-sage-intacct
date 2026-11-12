import type { INode } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import {
	errorDetails,
	isPossiblyWritten,
	markPossiblyWritten,
	POSSIBLY_WRITTEN_DESCRIPTION,
	toErrorJson,
	toNodeError,
} from '../../nodes/SageIntacct/shared/errors';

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

describe('possibly written errors', () => {
	it('adds the standard sentence once and shows the flag in the error output', () => {
		const error = new NodeApiError(node, { message: 'Bad gateway' }, { description: 'Details' });
		expect(isPossiblyWritten(error)).toBe(false);
		markPossiblyWritten(markPossiblyWritten(error));
		expect(isPossiblyWritten(error)).toBe(true);
		expect(error.description).toBe(`${POSSIBLY_WRITTEN_DESCRIPTION} Details`);
		expect(errorDetails(error)).toBe('Details');
		expect(toErrorJson(error)).toEqual({
			error: error.message,
			description: `${POSSIBLY_WRITTEN_DESCRIPTION} Details`,
			possiblyWritten: true,
		});
	});

	it('keeps the error output of other errors', () => {
		const error = new NodeOperationError(node, 'Not valid');
		expect(isPossiblyWritten(new Error('x'))).toBe(false);
		expect(toErrorJson(error)).toEqual({ error: 'Not valid' });
	});
});
