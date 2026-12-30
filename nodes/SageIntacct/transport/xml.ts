import { randomUUID } from 'node:crypto';
import type {
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IN8nHttpFullResponse,
	IPollFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';

import { DEFAULT_XML_ENDPOINT, XML_CREDENTIAL_TYPE } from '../shared/constants';
import {
	getScopedEntityId,
	isValidEntityId,
	TOP_LEVEL_ONLY_DESCRIPTION,
	TOP_LEVEL_ONLY_MESSAGE,
} from '../shared/entity';
import { toSafeNetworkError } from '../shared/networkError';
import { buildRequest } from '../xml/envelope';
import { XmlParseError } from '../xml/parser';
import type { IntacctErrorDetail, IntacctResponse, IntacctResult } from '../xml/response';
import { formatErrors, isThrottled, parseResponse } from '../xml/response';
import { XmlBuildError } from '../xml/writer';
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

export type XmlContext =
	IExecuteFunctions | ILoadOptionsFunctions | IPollFunctions | IHookFunctions;

/**
 * n8n gets a new session only after an HTTP 401, but Intacct answers HTTP 200 when a session is no
 * longer valid. When a request with the session fails and the same request with the login block
 * succeeds, this process uses the login block for that credential for a time. After that time it
 * tries the session again, because n8n can have a new session then.
 */
const STALE_SESSION_TTL_MS = 30 * 60 * 1000;
const staleSessions = new Map<string, number>();

function isSessionStale(credentialKey: string): boolean {
	const expiresAt = staleSessions.get(credentialKey);
	if (expiresAt === undefined) return false;
	if (expiresAt > Date.now()) return true;
	staleSessions.delete(credentialKey);
	return false;
}

export interface XmlRequestOptions {
	/** Function XML from the builders in xml/functions. */
	functions: string[];
	/** Writes send uniqueid=true, so Intacct rejects a second request with the same control ID. */
	write?: boolean;
	transaction?: boolean;
	itemIndex?: number;
	/**
	 * Signs in to this entity of a multi-entity company with the login block. The default is the
	 * entity of a context from `withEntity`, else the entity of the credential.
	 */
	entityId?: string;
}

// Credentials of the same company share one limiter, so the lowest limit of these credentials applies.
const companyLimits = new Map<string, Map<string, number>>();

async function getConcurrencySettings(
	ctx: XmlContext,
): Promise<{ key: string; limit: number; topLevel: boolean }> {
	const credentials = await ctx.getCredentials(XML_CREDENTIAL_TYPE);
	const limit = toConcurrencyLimit(credentials.maxConcurrentRequests);
	const credentialKey = getCredentialId(ctx, XML_CREDENTIAL_TYPE);
	const company = typeof credentials.companyId === 'string' ? credentials.companyId.trim() : '';
	const key = `xml:${company.toLowerCase() || credentialKey}`;
	let limits = companyLimits.get(key);
	if (!limits) {
		limits = new Map();
		companyLimits.set(key, limits);
	}
	limits.set(credentialKey, limit);
	const topLevel = (credentials.entityType ?? 'topLevel') === 'topLevel';
	return { key, limit: Math.min(...limits.values()), topLevel };
}

function bodyToString(body: unknown): string {
	if (typeof body === 'string') return body;
	if (Buffer.isBuffer(body)) return body.toString('utf8');
	return '';
}

function apiError(
	ctx: XmlContext,
	message: string,
	errors: IntacctErrorDetail[],
	itemIndex?: number,
	httpCode?: string,
): NodeApiError {
	const details = formatErrors(errors);
	return new NodeApiError(ctx.getNode(), { message, description: details } as JsonObject, {
		message,
		description: details || undefined,
		httpCode,
		itemIndex,
	});
}

function toOperationError(ctx: XmlContext, error: unknown, itemIndex?: number): Error {
	if (error instanceof XmlBuildError || error instanceof XmlParseError) {
		return new NodeOperationError(ctx.getNode(), error.message, { itemIndex });
	}
	return error as Error;
}

function assertEntityLogin(
	ctx: XmlContext,
	entityId: string,
	topLevel: boolean,
	itemIndex?: number,
): void {
	if (!isValidEntityId(entityId)) {
		throw new NodeOperationError(ctx.getNode(), `Invalid entity ID "${entityId}"`, { itemIndex });
	}
	if (!topLevel) {
		throw new NodeOperationError(ctx.getNode(), TOP_LEVEL_ONLY_MESSAGE, {
			itemIndex,
			description: TOP_LEVEL_ONLY_DESCRIPTION,
		});
	}
}

/**
 * Sends one XML request through n8n with the Sage Intacct API credential. It retries throttled and
 * transient failures, checks the control and authentication status, and returns the parsed
 * response. The caller checks the status of each function result, for example with getResult.
 */
export async function xmlRequest(
	this: XmlContext,
	options: XmlRequestOptions,
): Promise<IntacctResponse> {
	const { itemIndex } = options;
	const write = options.write === true;
	const credentialKey = getCredentialId(this, XML_CREDENTIAL_TYPE);
	const { key, limit, topLevel } = await getConcurrencySettings(this);
	const entityId = options.entityId ?? getScopedEntityId(this);
	if (entityId !== undefined) assertEntityLogin(this, entityId, topLevel, itemIndex);
	let controlId = randomUUID();

	// An entity request always uses the login block, so it never uses or marks the session.
	let forceLogin = entityId !== undefined || isSessionStale(credentialKey);
	let sessionFailed = false;
	const build = () => {
		try {
			return buildRequest({
				controlId,
				uniqueId: write,
				transaction: options.transaction,
				functions: options.functions,
				forceLogin,
				loginEntityId: entityId,
			});
		} catch (error) {
			throw toOperationError(this, error, itemIndex);
		}
	};
	let body = build();

	for (let attempt = 0; ; attempt++) {
		const requestOptions: IHttpRequestOptions = {
			method: 'POST',
			url: DEFAULT_XML_ENDPOINT,
			headers: { 'Content-Type': 'application/xml' },
			body,
			json: false,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
		};

		let response: IN8nHttpFullResponse;
		try {
			response = await withConcurrency(
				key,
				limit,
				async () =>
					(await this.helpers.httpRequestWithAuthentication.call(
						this,
						XML_CREDENTIAL_TYPE,
						requestOptions,
					)) as IN8nHttpFullResponse,
			);
		} catch (error) {
			if (attempt < MAX_RETRIES && isRetryableNetworkError(error, { idempotent: !write })) {
				await sleep(getRetryDelayMs(attempt));
				continue;
			}
			throw markFailedWrite(toSafeNetworkError(this.getNode(), error, itemIndex), {
				write,
				cause: error,
			});
		}

		if (attempt < MAX_RETRIES && isRetryableStatus(response.statusCode, { idempotent: !write })) {
			await sleep(getRetryDelayMs(attempt, response.headers?.['retry-after']));
			continue;
		}
		if (response.statusCode >= 400) {
			throw markFailedWrite(
				apiError(
					this,
					`Sage Intacct answered with HTTP ${response.statusCode}`,
					[],
					itemIndex,
					String(response.statusCode),
				),
				{ write },
			);
		}

		let parsed: IntacctResponse;
		try {
			parsed = parseResponse(bodyToString(response.body));
		} catch (error) {
			throw toOperationError(this, error, itemIndex);
		}

		const throttled =
			isThrottled(parsed.errors) ||
			(parsed.results.length > 0 &&
				parsed.results.every(
					(result) => result.status !== 'success' && isThrottled(result.errors),
				));
		if (throttled && attempt < MAX_RETRIES) {
			// No function ran. Intacct can reject a known control ID when uniqueid is true.
			controlId = randomUUID();
			body = build();
			await sleep(getRetryDelayMs(attempt));
			continue;
		}

		if (parsed.control.status !== 'success') {
			throw apiError(
				this,
				'Sage Intacct rejected the sender credentials or the request',
				parsed.errors,
				itemIndex,
			);
		}

		if (parsed.authentication && parsed.authentication.status !== 'success') {
			// The session error text is not stable, so every authentication failure of a session request
			// gets one more try with the login block. No function ran, so a new control ID is safe.
			if (!forceLogin) {
				sessionFailed = true;
				forceLogin = true;
				controlId = randomUUID();
				body = build();
				attempt--;
				continue;
			}
			const message =
				entityId === undefined
					? 'Sage Intacct rejected the user login'
					: `Sage Intacct rejected the user login for entity "${entityId}"`;
			throw apiError(this, message, parsed.errors, itemIndex);
		}

		if (sessionFailed) staleSessions.set(credentialKey, Date.now() + STALE_SESSION_TTL_MS);
		return parsed;
	}
}

/** Returns the result at the index and throws a NodeApiError when that function failed. */
export function getResult(
	ctx: XmlContext,
	response: IntacctResponse,
	index = 0,
	itemIndex?: number,
): IntacctResult {
	const result = response.results[index];
	if (!result) {
		throw new NodeOperationError(ctx.getNode(), 'Sage Intacct returned no function result', {
			itemIndex,
		});
	}
	if (result.status !== 'success') {
		throw apiError(
			ctx,
			`The Sage Intacct function "${result.function}" failed`,
			result.errors,
			itemIndex,
		);
	}
	return result;
}

/**
 * Returns the results of a request with `transaction="true"`. If one function fails, Sage Intacct
 * rolls back all functions of the request, so the item fails with the errors of all functions.
 */
export function getTransactionResults(
	ctx: XmlContext,
	response: IntacctResponse,
	count: number,
	itemIndex?: number,
): IntacctResult[] {
	if (response.results.length !== count) {
		throw new NodeOperationError(
			ctx.getNode(),
			`Sage Intacct returned ${response.results.length} function results for ${count} functions`,
			{ itemIndex },
		);
	}
	const failed = response.results.filter((result) => result.status !== 'success');
	if (failed.length > 0) {
		throw apiError(
			ctx,
			'The transaction failed. Sage Intacct rolled back all functions of the request',
			failed.flatMap((result) => result.errors),
			itemIndex,
		);
	}
	return response.results;
}

/** For tests only. */
export function resetStaleSessions(): void {
	staleSessions.clear();
	companyLimits.clear();
}
