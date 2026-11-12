import type { INode } from 'n8n-workflow';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	getCredentialId,
	getRetryDelayMs,
	isRetryableNetworkError,
	isRetryableStatus,
	MAX_RETRY_DELAY_MS,
	withConcurrency,
} from '../../nodes/SageIntacct/transport/common';

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

const flush = async () => {
	for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('withConcurrency', () => {
	it('never runs more tasks than the limit and keeps first-in-first-out order', async () => {
		const started: number[] = [];
		const gates = [deferred(), deferred(), deferred(), deferred()];
		let active = 0;
		let maxActive = 0;
		const run = (index: number) =>
			withConcurrency('order', 2, async () => {
				started.push(index);
				active++;
				maxActive = Math.max(maxActive, active);
				await gates[index].promise;
				active--;
				return index;
			});

		const results = [run(0), run(1), run(2), run(3)];
		await flush();
		expect(started).toEqual([0, 1]);

		gates[0].resolve();
		await flush();
		expect(started).toEqual([0, 1, 2]);

		gates[1].resolve();
		gates[2].resolve();
		await flush();
		expect(started).toEqual([0, 1, 2, 3]);

		gates[3].resolve();
		expect(await Promise.all(results)).toEqual([0, 1, 2, 3]);
		expect(maxActive).toBe(2);
	});

	it('uses separate queues for separate keys', async () => {
		const gate = deferred();
		const first = withConcurrency('key-a', 1, async () => await gate.promise);
		const second = withConcurrency('key-b', 1, async () => 'b');
		expect(await second).toBe('b');
		gate.resolve();
		await first;
	});

	it('releases the slot when a task throws', async () => {
		await expect(
			withConcurrency('throws', 1, async () => {
				throw new Error('failed');
			}),
		).rejects.toThrow('failed');
		expect(await withConcurrency('throws', 1, async () => 'next')).toBe('next');
	});

	it('uses a limit of at least 1', async () => {
		expect(await withConcurrency('zero', 0, async () => 'ok')).toBe('ok');
	});

	it('applies a larger limit from a later call to waiting tasks', async () => {
		const gate = deferred();
		const started: string[] = [];
		const first = withConcurrency('raise', 1, async () => {
			started.push('first');
			await gate.promise;
		});
		await flush();
		const second = withConcurrency('raise', 2, async () => {
			started.push('second');
		});
		await flush();
		expect(started).toEqual(['first', 'second']);
		gate.resolve();
		await Promise.all([first, second]);
	});
});

describe('retry policy', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	it('reads Retry-After in seconds', () => {
		expect(getRetryDelayMs(0, '3')).toBe(3000);
		expect(getRetryDelayMs(4, 7)).toBe(7000);
		expect(getRetryDelayMs(0, ['2'])).toBe(2000);
	});

	it('reads Retry-After as an HTTP date', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
		expect(getRetryDelayMs(0, 'Tue, 01 Jan 2030 00:00:10 GMT')).toBe(10_000);
		expect(getRetryDelayMs(0, 'Mon, 31 Dec 2029 23:00:00 GMT')).toBe(0);
	});

	it('uses exponential backoff with small jitter when there is no Retry-After', () => {
		vi.spyOn(Math, 'random').mockReturnValue(0);
		expect(getRetryDelayMs(0)).toBe(1000);
		expect(getRetryDelayMs(2)).toBe(4000);
		expect(getRetryDelayMs(1, 'not a date')).toBe(2000);
		vi.spyOn(Math, 'random').mockReturnValue(0.999);
		expect(getRetryDelayMs(0)).toBeLessThan(1250);
	});

	it('caps the delay', () => {
		expect(getRetryDelayMs(0, '100000')).toBe(MAX_RETRY_DELAY_MS);
		expect(getRetryDelayMs(20)).toBe(MAX_RETRY_DELAY_MS);
	});

	it('classifies HTTP statuses', () => {
		for (const status of [429, 502, 503, 504]) expect(isRetryableStatus(status)).toBe(true);
		for (const status of [200, 400, 401, 404, 500]) expect(isRetryableStatus(status)).toBe(false);
		expect(isRetryableStatus(429, { idempotent: false })).toBe(true);
		expect(isRetryableStatus(502, { idempotent: false })).toBe(false);
		expect(isRetryableStatus(503, { idempotent: true })).toBe(true);
	});

	it('classifies network errors', () => {
		const error = (code: string) => Object.assign(new Error(code), { code });
		for (const code of ['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EPIPE', 'EAI_AGAIN']) {
			expect(isRetryableNetworkError(error(code), { idempotent: true })).toBe(true);
		}
		expect(isRetryableNetworkError(error('ECONNRESET'), { idempotent: false })).toBe(false);
		expect(isRetryableNetworkError(error('ECONNREFUSED'), { idempotent: false })).toBe(true);
		expect(isRetryableNetworkError(error('EAI_AGAIN'), { idempotent: false })).toBe(true);
		expect(isRetryableNetworkError(error('EOTHER'), { idempotent: true })).toBe(false);
		expect(isRetryableNetworkError(new Error('x'), { idempotent: true })).toBe(false);
		expect(isRetryableNetworkError({ cause: { code: 'ETIMEDOUT' } }, { idempotent: true })).toBe(
			true,
		);
	});
});

describe('getCredentialId', () => {
	const context = (node: Partial<INode>) => ({ getNode: () => node as INode });

	it('returns the ID of the credential', () => {
		const ctx = context({ id: 'n1', name: 'Node', credentials: { api: { id: '7', name: 'A' } } });
		expect(getCredentialId(ctx, 'api')).toBe('7');
	});

	it('uses a key for the node and the credential type when n8n gives no ID', () => {
		const first = context({ id: 'n1', name: 'Node', credentials: { api: { id: null, name: 'A' } } });
		const second = context({ id: 'n2', name: 'Node', credentials: { api: { id: null, name: 'A' } } });
		expect(getCredentialId(first, 'api')).toBe('api|node:n1|A');
		expect(getCredentialId(second, 'api')).not.toBe(getCredentialId(first, 'api'));
		expect(getCredentialId(first, 'other')).not.toBe(getCredentialId(first, 'api'));
		expect(getCredentialId(context({ name: 'Node' }), 'api')).toBe('api|node:Node|');
	});
});
