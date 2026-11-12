import type { NodeContext } from '../shared/values';
import { DEFAULT_MAX_CONCURRENT_REQUESTS } from '../shared/constants';

export const MAX_RETRIES = 5;
export const MAX_RETRY_DELAY_MS = 60_000;

const RETRYABLE_STATUS_CODES = new Set([429, 502, 503, 504]);

// The server surely did not process a request that failed with one of these codes.
const NOT_PROCESSED_ERROR_CODES = new Set(['ECONNREFUSED', 'EAI_AGAIN']);
const TRANSIENT_ERROR_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EPIPE']);

export interface RetryOptions {
	/**
	 * False for a write. A write goes again only after HTTP 429 or a network error that occurs before
	 * the request is sent. After a gateway error or a lost connection, the server possibly wrote the data.
	 */
	idempotent: boolean;
}

/**
 * The ID of the credential of the node. Limiters and caches use it as their key. When n8n gives no
 * ID, the key is for this node only, so two credentials without an ID never share cached data.
 */
export function getCredentialId(ctx: NodeContext, credentialType: string): string {
	const node = ctx.getNode();
	const credential = node.credentials?.[credentialType];
	if (credential?.id) return credential.id;
	return `${credentialType}|node:${node.id || node.name}|${credential?.name ?? ''}`;
}

/** The Max Concurrent Requests of a credential. Values that are not 1 or more give the default. */
export function toConcurrencyLimit(value: unknown): number {
	const configured = Math.floor(Number(value));
	return Number.isFinite(configured) && configured >= 1
		? configured
		: DEFAULT_MAX_CONCURRENT_REQUESTS;
}

interface Limiter {
	limit: number;
	active: number;
	queue: Array<() => void>;
}

const limiters = new Map<string, Limiter>();

function drain(limiter: Limiter): void {
	while (limiter.queue.length > 0 && limiter.active < limiter.limit) {
		limiter.active++;
		limiter.queue.shift()?.();
	}
}

/**
 * Runs the task when fewer than `limit` tasks with the same key are active. Waiting tasks start in
 * first-in-first-out order. A later call with a different limit updates the limit for the key.
 */
export async function withConcurrency<T>(
	key: string,
	limit: number,
	task: () => Promise<T>,
): Promise<T> {
	let limiter = limiters.get(key);
	if (!limiter) {
		limiter = { limit: 1, active: 0, queue: [] };
		limiters.set(key, limiter);
	}
	limiter.limit = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
	const current = limiter;

	await new Promise<void>((resolve) => {
		current.queue.push(resolve);
		drain(current);
	});

	try {
		return await task();
	} finally {
		current.active--;
		drain(current);
		if (current.active === 0 && current.queue.length === 0 && limiters.get(key) === current) {
			limiters.delete(key);
		}
	}
}

export function isRetryableStatus(status: number, options?: RetryOptions): boolean {
	if (!RETRYABLE_STATUS_CODES.has(status)) return false;
	return options?.idempotent === false ? status === 429 : true;
}

export function getErrorCode(error: unknown): string | undefined {
	const candidate = error as { code?: unknown; cause?: { code?: unknown } } | null | undefined;
	const code = candidate?.code ?? candidate?.cause?.code;
	return typeof code === 'string' ? code : undefined;
}

export function isRetryableNetworkError(error: unknown, options: RetryOptions): boolean {
	const code = getErrorCode(error);
	if (!code) return false;
	if (NOT_PROCESSED_ERROR_CODES.has(code)) return true;
	return options.idempotent && TRANSIENT_ERROR_CODES.has(code);
}

function parseRetryAfterMs(retryAfter: unknown): number | undefined {
	const value = Array.isArray(retryAfter) ? retryAfter[0] : retryAfter;
	if (value === undefined || value === null || value === '') return undefined;
	const seconds = Number(value);
	if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : undefined;
	if (typeof value !== 'string') return undefined;
	const date = Date.parse(value);
	return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

export function getRetryDelayMs(attempt: number, retryAfter?: unknown): number {
	const fromHeader = parseRetryAfterMs(retryAfter);
	const delay = fromHeader ?? 1000 * 2 ** Math.max(0, attempt) + Math.floor(Math.random() * 250);
	return Math.min(delay, MAX_RETRY_DELAY_MS);
}
