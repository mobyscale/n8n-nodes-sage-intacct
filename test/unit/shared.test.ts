import type { IExecuteFunctions, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readBatchSize } from '../../nodes/SageIntacct/shared/bulk';
import { createTtlCache } from '../../nodes/SageIntacct/shared/cache';
import { ExecutionItems, toExecutionData } from '../../nodes/SageIntacct/shared/utils';
import {
	deepMerge,
	parseJsonObject,
	setPath,
	toFieldList,
} from '../../nodes/SageIntacct/shared/values';
import { getCredentialId, toConcurrencyLimit } from '../../nodes/SageIntacct/transport/common';

const node = { name: 'Sage Intacct' } as INode;
const ctx = { getNode: () => node };

afterEach(() => {
	vi.useRealTimers();
});

describe('value helpers', () => {
	it('sets dotted paths and rejects unsafe keys', () => {
		const target: Record<string, unknown> = {};
		setPath(target, 'customer.id', 'C-0001');
		setPath(target, 'name', 'Example Customer');
		expect(target).toEqual({ customer: { id: 'C-0001' }, name: 'Example Customer' });
		expect(() => setPath(target, '__proto__.x', 1)).toThrow('Invalid field ID');
		expect(() => setPath(target, 'a..b', 1)).toThrow('Invalid field ID');
	});

	it('merges nested objects and replaces arrays', () => {
		expect(deepMerge({ a: { b: 1, c: 2 }, d: [1] }, { a: { c: 3 }, d: [2] })).toEqual({
			a: { b: 1, c: 3 },
			d: [2],
		});
	});

	it('reads field lists from text and arrays', () => {
		expect(toFieldList('NAME, CUSTOMERID,,NAME')).toEqual(['NAME', 'CUSTOMERID']);
		expect(toFieldList(['id', ' name '])).toEqual(['id', 'name']);
		expect(toFieldList(undefined)).toEqual([]);
	});

	it('parses JSON objects with and without an item index', () => {
		expect(parseJsonObject(ctx, '', 0, 'X')).toEqual({});
		expect(parseJsonObject(ctx, '{"a": 1}', undefined, 'X')).toEqual({ a: 1 });
		expect(() => parseJsonObject(ctx, '[1]', 0, 'X')).toThrow(NodeOperationError);
		expect(() => parseJsonObject(ctx, '{', undefined, 'X')).toThrow('not valid JSON');
	});
});

describe('execution data', () => {
	it('keeps a record with a json field as a record', () => {
		expect(toExecutionData({ json: { a: 1 }, name: 'x' }, 2)).toEqual([
			{ json: { json: { a: 1 }, name: 'x' }, pairedItem: { item: 2 } },
		]);
	});

	it('passes marked items through with the paired item', () => {
		const binary = { data: { data: '', mimeType: 'application/pdf' } };
		expect(toExecutionData(new ExecutionItems([{ json: { a: 1 }, binary }]), 1)).toEqual([
			{ json: { a: 1 }, binary, pairedItem: { item: 1 } },
		]);
	});
});

describe('TTL cache', () => {
	it('keeps a value until it expires and drops a failed load', async () => {
		vi.useFakeTimers();
		const cache = createTtlCache(1000, 10);
		const load = vi.fn(async () => 'value');
		expect(await cache.get('a', load)).toBe('value');
		expect(await cache.get('a', load)).toBe('value');
		expect(load).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(1001);
		await cache.get('a', load);
		expect(load).toHaveBeenCalledTimes(2);

		await expect(cache.get('b', async () => Promise.reject(new Error('x')))).rejects.toThrow('x');
		expect(await cache.get('b', async () => 'ok')).toBe('ok');
	});

	it('drops the oldest entry when it is full', async () => {
		const cache = createTtlCache(60_000, 2);
		await cache.get('a', async () => 1);
		await cache.get('b', async () => 2);
		await cache.get('c', async () => 3);
		const load = vi.fn(async () => 4);
		expect(await cache.get('a', load)).toBe(4);
		expect(load).toHaveBeenCalledTimes(1);
	});
});

describe('transport settings', () => {
	it('reads the concurrency limit', () => {
		expect(toConcurrencyLimit(4)).toBe(4);
		expect(toConcurrencyLimit(2.7)).toBe(2);
		expect(toConcurrencyLimit(0)).toBe(2);
		expect(toConcurrencyLimit('x')).toBe(2);
		expect(toConcurrencyLimit(undefined)).toBe(2);
	});

	it('reads the credential ID of the node', () => {
		const withCredential = {
			getNode: () => ({ ...node, credentials: { sageIntacctApi: { id: 'c1', name: 'XML' } } }),
		};
		expect(getCredentialId(withCredential, 'sageIntacctApi')).toBe('c1');
		expect(getCredentialId(ctx, 'sageIntacctApi')).toBe('sageIntacctApi|node:Sage Intacct|');
	});

	it('reads the batch size within its limits', () => {
		const withOptions = (batchSize: unknown) =>
			({
				getNodeParameter: () => ({ batchSize }),
			}) as unknown as IExecuteFunctions;
		const limits = { defaultSize: 10, maxSize: 10 };
		expect(readBatchSize(withOptions(5), 0, 'restOptions', limits)).toBe(5);
		expect(readBatchSize(withOptions(50), 0, 'restOptions', limits)).toBe(10);
		expect(readBatchSize(withOptions(0), 0, 'restOptions', limits)).toBe(10);
		expect(readBatchSize(withOptions(undefined), 0, 'restOptions', limits)).toBe(10);
	});
});
