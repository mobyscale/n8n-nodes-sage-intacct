import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IN8nHttpFullResponse,
	IPollFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';
import { REST_BASE_URL, REST_CREDENTIAL_TYPE } from '../shared/constants';
import { ENTITY_HEADER, getScopedEntityId, isValidEntityId } from '../shared/entity';
import { toSafeNetworkError } from '../shared/networkError';
import {
	getCredentialId,
	getRetryDelayMs,
	isRetryableNetworkError,
	isRetryableStatus,
	MAX_RETRIES,
	toConcurrencyLimit,
	withConcurrency,
} from './common';
import { markFailedWrite } from './possiblyWritten';

export type RestContext =
	IExecuteFunctions | ILoadOptionsFunctions | IPollFunctions | IHookFunctions;

export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';

const LIMIT_CACHE_TTL_MS = 60_000;
const limitCache = new Map<string, { limit: number; expiresAt: number }>();

export interface RestRequestOptions {
	method: IHttpRequestMethods;
	path: string;
	qs?: IDataObject;
	body?: IDataObject | IDataObject[];
	itemIndex?: number;
	/**
	 * Set to true for a POST or PATCH request that is safe to send again, such as a query. Other POST
	 * and PATCH requests are writes. A write goes again only when the server surely did not get it.
	 */
	idempotent?: boolean;
	/**
	 * The Idempotency-Key of a POST or PATCH write. The node makes one when it is not set. Sage Intacct
	 * returns the first response again for a request with the same key.
	 */
	idempotencyKey?: string;
	/** Returns the body as a Buffer and accepts any content type, for example for a file download. */
	binaryResponse?: boolean;
	/** Set to false to get a redirect response instead of the response of the redirect target. */
	followRedirects?: boolean;
	/**
	 * Runs the request in this entity of a multi-entity company. The default is the entity of a
	 * context from `withEntity`, else the top level.
	 */
	entityId?: string;
}

export function assertValidPath(ctx: RestContext, path: string, itemIndex?: number): void {
	const valid =
		typeof path === 'string' &&
		path.startsWith('/') &&
		!path.startsWith('//') &&
		!path.includes('..') &&
		!path.includes('://') &&
		!path.includes('\\') &&
		![...path].some((char) => char <= ' ' || char === '\u007f') &&
		!path.includes('#');
	if (!valid) {
		throw new NodeOperationError(ctx.getNode(), `Invalid REST API path "${String(path)}"`, {
			itemIndex,
		});
	}
}

/**
 * The key for a POST or PATCH write. Sage Intacct rejects the header on GET and DELETE. A request that
 * is idempotent by itself, such as a query, does not need a key.
 */
function getIdempotencyKey(options: RestRequestOptions): string | undefined {
	if (options.method !== 'POST' && options.method !== 'PATCH') return undefined;
	if (options.idempotencyKey) return options.idempotencyKey;
	return options.idempotent === true ? undefined : randomUUID();
}

/**
 * The Idempotency-Key alone does not make a retry safe. The first request can still run when the
 * retry arrives, and the API docs do not say what Sage Intacct does in that case.
 */
function isIdempotent(options: RestRequestOptions): boolean {
	return options.idempotent ?? (options.method !== 'POST' && options.method !== 'PATCH');
}

async function getConcurrencySettings(ctx: RestContext): Promise<{ key: string; limit: number }> {
	const key = getCredentialId(ctx, REST_CREDENTIAL_TYPE);
	const cached = limitCache.get(key);
	if (cached && cached.expiresAt > Date.now()) return { key, limit: cached.limit };

	let limit: number;
	try {
		const credentials = await ctx.getCredentials<{ maxConcurrentRequests?: number }>(
			REST_CREDENTIAL_TYPE,
		);
		limit = toConcurrencyLimit(credentials.maxConcurrentRequests);
	} catch {
		limit = toConcurrencyLimit(undefined);
	}
	limitCache.set(key, { limit, expiresAt: Date.now() + LIMIT_CACHE_TTL_MS });
	return { key, limit };
}

interface IntacctErrorDetail {
	code?: string;
	message?: string;
	errorId?: string;
	target?: string;
}

interface IntacctError extends IntacctErrorDetail {
	supportId?: string;
	details?: IntacctErrorDetail[];
}

function getErrorBody(body: unknown): IntacctError | undefined {
	let parsed: unknown = Buffer.isBuffer(body) ? body.toString('utf8') : body;
	if (typeof parsed === 'string') {
		const text: string = parsed;
		try {
			parsed = JSON.parse(text);
		} catch {
			return text ? { message: text.slice(0, 500) } : undefined;
		}
	}
	const result = (parsed as IDataObject | undefined)?.['ia::result'] as IDataObject | undefined;
	const error = result?.['ia::error'] as IntacctError | undefined;
	return error && typeof error === 'object' ? error : undefined;
}

function describeDetail(detail: IntacctErrorDetail): string {
	const text = [detail.errorId, detail.target, detail.message].filter(Boolean);
	return text.length > 0 ? text.join(' ') : (detail.code ?? '');
}

export function toRestApiError(
	ctx: RestContext,
	response: IN8nHttpFullResponse,
	itemIndex?: number,
): NodeApiError {
	const error = getErrorBody(response.body);
	const status = response.statusCode;
	const title = [error?.code, error?.errorId, error?.message].filter(Boolean).join(': ');
	const message = title || `Sage Intacct REST API request failed with status ${status}`;
	const lines = (error?.details ?? []).map(describeDetail).filter(Boolean);
	if (error?.supportId) lines.push(`Support ID: ${error.supportId}`);

	return new NodeApiError(ctx.getNode(), { statusCode: status, message } as JsonObject, {
		message,
		description: lines.join('\n') || undefined,
		httpCode: String(status),
		itemIndex,
	});
}

/**
 * Sends a request through n8n so that n8n owns OAuth 2.0 token handling. Status errors come back as
 * responses so that the Intacct error body can be read. A 401 is sent again without that flag,
 * because n8n renews the token only when the request throws a 401.
 */
export async function restRequestFull(
	this: RestContext,
	options: RestRequestOptions,
): Promise<IN8nHttpFullResponse> {
	assertValidPath(this, options.path, options.itemIndex);
	const entityId = options.entityId ?? getScopedEntityId(this);
	if (entityId !== undefined && !isValidEntityId(entityId)) {
		throw new NodeOperationError(this.getNode(), `Invalid entity ID "${entityId}"`, {
			itemIndex: options.itemIndex,
		});
	}
	const idempotencyKey = getIdempotencyKey(options);
	const idempotent = isIdempotent(options);
	const { key, limit } = await getConcurrencySettings(this);

	const requestOptions: IHttpRequestOptions = {
		method: options.method,
		url: `${REST_BASE_URL}${options.path}`,
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
	if (options.qs && Object.keys(options.qs).length > 0) requestOptions.qs = options.qs;
	if (options.body !== undefined) requestOptions.body = options.body;
	const headers: IDataObject = {};
	if (idempotencyKey) headers[IDEMPOTENCY_KEY_HEADER] = idempotencyKey;
	if (entityId !== undefined) headers[ENTITY_HEADER] = entityId;
	if (options.binaryResponse) {
		requestOptions.encoding = 'arraybuffer';
		headers.Accept = 'application/json, */*;q=0.8';
	}
	if (Object.keys(headers).length > 0) requestOptions.headers = headers;
	if (options.followRedirects === false) requestOptions.disableFollowRedirect = true;

	const send = async (overrides?: Partial<IHttpRequestOptions>) =>
		await withConcurrency(
			key,
			limit,
			async () =>
				(await this.helpers.httpRequestWithAuthentication.call(this, REST_CREDENTIAL_TYPE, {
					...requestOptions,
					...overrides,
				})) as IN8nHttpFullResponse,
		);

	for (let attempt = 0; ; attempt++) {
		let response: IN8nHttpFullResponse;
		try {
			response = await send();
			if (response.statusCode === 401) {
				response = await send({ ignoreHttpStatusErrors: false });
			}
		} catch (error) {
			if (attempt < MAX_RETRIES && isRetryableNetworkError(error, { idempotent })) {
				await sleep(getRetryDelayMs(attempt));
				continue;
			}
			throw markFailedWrite(toSafeNetworkError(this.getNode(), error, options.itemIndex), {
				write: !idempotent,
				cause: error,
			});
		}

		if (attempt < MAX_RETRIES && isRetryableStatus(response.statusCode, { idempotent })) {
			await sleep(getRetryDelayMs(attempt, response.headers?.['retry-after']));
			continue;
		}

		if (response.statusCode >= 400) {
			throw markFailedWrite(toRestApiError(this, response, options.itemIndex), {
				write: !idempotent,
			});
		}
		return response;
	}
}

export async function restRequest(
	this: RestContext,
	options: RestRequestOptions,
): Promise<IDataObject> {
	const response = await restRequestFull.call(this, options);
	let body = response.body;
	if (Buffer.isBuffer(body)) body = body.toString('utf8');
	if (typeof body === 'string') {
		if (body.trim() === '') return {};
		try {
			body = JSON.parse(body);
		} catch {
			return { data: body };
		}
	}
	return body !== null && typeof body === 'object' ? (body as IDataObject) : {};
}
