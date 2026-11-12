import type { IExecuteFunctions, IHttpRequestOptions, IN8nHttpFullResponse } from 'n8n-workflow';
import { NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { SageIntacctOAuth2Api } from '../../credentials/SageIntacctOAuth2Api.credentials';
import { restRequest, restRequestFull } from '../../nodes/SageIntacct/transport/rest';
import { REST_BASE_URL } from '../../nodes/SageIntacct/shared/constants';

let credentialCounter = 0;

function createContext(responses: Array<IN8nHttpFullResponse | Error>, maxConcurrent = 2) {
	const httpRequestWithAuthentication = vi.fn(async () => {
		const next = responses.shift();
		if (next instanceof Error) throw next;
		return next;
	});
	const getCredentials = vi.fn(async () => ({ maxConcurrentRequests: maxConcurrent }));
	const ctx = {
		getNode: () => ({
			name: 'Sage Intacct',
			type: 'sageIntacct',
			typeVersion: 1,
			parameters: {},
			credentials: { sageIntacctOAuth2Api: { id: `cred-${++credentialCounter}`, name: 'c' } },
		}),
		getCredentials,
		helpers: { httpRequestWithAuthentication },
	} as unknown as IExecuteFunctions;
	return { ctx, httpRequestWithAuthentication, getCredentials };
}

const ok = (body: unknown, statusCode = 200, headers = {}): IN8nHttpFullResponse => ({
	body,
	headers,
	statusCode,
});

const errorBody = {
	'ia::result': {
		'ia::error': {
			code: 'invalidRequest',
			message: 'Payload contains errors',
			errorId: 'REST-1064',
			supportId: 'support-1',
			details: [
				{
					code: 'invalidRequest',
					message: '/newDate is not a valid field',
					errorId: 'REST-1043',
					target: '/newDate',
				},
			],
		},
	},
	'ia::meta': { totalCount: 1, totalSuccess: 0, totalError: 1 },
};

beforeEach(() => {
	vi.mocked(sleep).mockClear();
});

describe('restRequest', () => {
	it('sends JSON through n8n authentication', async () => {
		const { ctx, httpRequestWithAuthentication } = createContext([
			ok({ 'ia::result': [{ key: '1', id: 'C-0001' }], 'ia::meta': { totalCount: 1 } }),
		]);
		const result = await restRequest.call(ctx, {
			method: 'GET',
			path: '/objects/accounts-receivable/customer',
			qs: { size: 1 },
		});

		expect(result['ia::result']).toEqual([{ key: '1', id: 'C-0001' }]);
		expect(httpRequestWithAuthentication).toHaveBeenCalledWith('sageIntacctOAuth2Api', {
			method: 'GET',
			url: `${REST_BASE_URL}/objects/accounts-receivable/customer`,
			qs: { size: 1 },
			json: true,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
		});
	});

	it('returns an empty object for an empty body', async () => {
		const { ctx } = createContext([ok('', 204)]);
		expect(
			await restRequest.call(ctx, {
				method: 'DELETE',
				path: '/objects/accounts-receivable/customer/1',
			}),
		).toEqual({});
	});

	it('returns the full response from restRequestFull', async () => {
		const { ctx } = createContext([ok({ a: 1 }, 200, { 'x-test': '1' })]);
		const response = await restRequestFull.call(ctx, {
			method: 'GET',
			path: '/services/core/model',
		});
		expect(response.statusCode).toBe(200);
		expect(response.headers).toEqual({ 'x-test': '1' });
	});

	it('reads the credential limit once for the same credential', async () => {
		const { ctx, getCredentials } = createContext([ok({}), ok({})]);
		await restRequest.call(ctx, { method: 'GET', path: '/services/core/model' });
		expect(getCredentials).toHaveBeenCalledTimes(1);
	});

	it('retries 429 and honors Retry-After', async () => {
		const throttled = ok('', 429, { 'retry-after': '3' });
		const { ctx, httpRequestWithAuthentication } = createContext([throttled, throttled, ok({})]);
		await restRequest.call(ctx, {
			method: 'POST',
			path: '/objects/accounts-receivable/customer',
			body: {},
		});
		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(3);
		expect(sleep).toHaveBeenNthCalledWith(1, 3000);
		expect(sleep).toHaveBeenNthCalledWith(2, 3000);
	});

	it('retries 503 for a GET request', async () => {
		const { ctx, httpRequestWithAuthentication } = createContext([ok('', 503), ok({})]);
		await restRequest.call(ctx, { method: 'GET', path: '/services/core/model' });
		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(2);
		expect(sleep).toHaveBeenCalledTimes(1);
	});

	it('sends one Idempotency-Key on each try of a POST write', async () => {
		const throttled = ok('', 429);
		const { ctx, httpRequestWithAuthentication } = createContext([
			throttled,
			Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
			ok({ 'ia::result': { key: '1' } }),
		]);
		await restRequest.call(ctx, {
			method: 'POST',
			path: '/objects/accounts-receivable/customer',
			body: { name: 'Example Customer' },
		});
		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(3);
		const keys = httpRequestWithAuthentication.mock.calls.map(
			(call) => (call as unknown as [string, IHttpRequestOptions])[1].headers?.['Idempotency-Key'],
		);
		expect(keys[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
		expect(new Set(keys).size).toBe(1);
	});

	it.each([502, 503, 504])(
		'does not send a POST or PATCH write again after HTTP %i',
		async (status) => {
			for (const method of ['POST', 'PATCH'] as const) {
				const { ctx, httpRequestWithAuthentication } = createContext([ok('', status), ok({})]);
				await expect(
					restRequest.call(ctx, {
						method,
						path: '/objects/accounts-receivable/customer/1',
						body: { name: 'Example Customer' },
						idempotencyKey: '00000000-0000-0000-0000-000000000000',
					}),
				).rejects.toMatchObject({ httpCode: String(status) });
				expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(1);
			}
			expect(sleep).not.toHaveBeenCalled();
		},
	);

	it.each(['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EPIPE'])(
		'does not send a POST or PATCH write again after %s',
		async (code) => {
			for (const method of ['POST', 'PATCH'] as const) {
				const { ctx, httpRequestWithAuthentication } = createContext([
					Object.assign(new Error(code), { code }),
					ok({}),
				]);
				await expect(
					restRequest.call(ctx, {
						method,
						path: '/objects/accounts-receivable/customer/1',
						body: { name: 'Example Customer' },
					}),
				).rejects.toBeInstanceOf(NodeApiError);
				expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(1);
			}
		},
	);

	it('marks a write that Sage Intacct possibly did after HTTP 502 or ECONNRESET', async () => {
		const reset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
		for (const response of [ok('', 502), reset]) {
			const { ctx } = createContext([response]);
			const error = (await restRequest
				.call(ctx, {
					method: 'POST',
					path: '/objects/accounts-receivable/customer',
					body: { id: 'C-0001' },
				})
				.catch((caught: unknown) => caught)) as NodeApiError;
			expect(error).toBeInstanceOf(NodeApiError);
			expect(error.context.possiblyWritten).toBe(true);
			expect(error.description).toMatch(
				/^Sage Intacct may have done this write\. Check before you run the item again\./,
			);
		}
	});

	it('does not mark a failed read or a write that surely did not reach Sage Intacct', async () => {
		const read = createContext(Array.from({ length: 6 }, () => ok('', 502)));
		const readError = (await restRequest
			.call(read.ctx, { method: 'GET', path: '/services/core/model' })
			.catch((caught: unknown) => caught)) as NodeApiError;
		expect(readError.context.possiblyWritten).toBeUndefined();

		const refused = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
		const throttled = createContext([...Array.from({ length: 5 }, () => ok('', 429)), refused]);
		const writeError = (await restRequest
			.call(throttled.ctx, {
				method: 'PATCH',
				path: '/objects/accounts-receivable/customer/1',
				body: { name: 'Example Customer' },
			})
			.catch((caught: unknown) => caught)) as NodeApiError;
		expect(writeError.context.possiblyWritten).toBeUndefined();

		const rejected = createContext([ok(errorBody, 400)]);
		const rejectedError = (await restRequest
			.call(rejected.ctx, {
				method: 'POST',
				path: '/objects/accounts-receivable/customer',
				body: { id: 'C-0001' },
			})
			.catch((caught: unknown) => caught)) as NodeApiError;
		expect(rejectedError.context.possiblyWritten).toBeUndefined();
	});

	it('sends a write again when the server surely did not get it', async () => {
		const error = (code: string) => Object.assign(new Error(code), { code });
		const { ctx, httpRequestWithAuthentication } = createContext([
			error('ECONNREFUSED'),
			error('EAI_AGAIN'),
			ok('', 429),
			ok({}),
		]);
		await restRequest.call(ctx, {
			method: 'PATCH',
			path: '/objects/accounts-receivable/customer/1',
			body: { name: 'Example Customer' },
		});
		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(4);
	});

	it('makes a new Idempotency-Key for each logical request', async () => {
		const { ctx, httpRequestWithAuthentication } = createContext([ok({}), ok({})]);
		const write = { method: 'PATCH' as const, path: '/objects/accounts-receivable/customer/1' };
		await restRequest.call(ctx, { ...write, body: { name: 'A' } });
		await restRequest.call(ctx, { ...write, body: { name: 'B' } });
		const keys = httpRequestWithAuthentication.mock.calls.map(
			(call) => (call as unknown as [string, IHttpRequestOptions])[1].headers?.['Idempotency-Key'],
		);
		expect(keys[0]).toBeDefined();
		expect(keys[1]).toBeDefined();
		expect(keys[0]).not.toBe(keys[1]);
	});

	it('uses the Idempotency-Key of the caller', async () => {
		const { ctx, httpRequestWithAuthentication } = createContext([ok({})]);
		await restRequest.call(ctx, {
			method: 'POST',
			path: '/objects/accounts-receivable/customer',
			body: {},
			idempotencyKey: '00000000-0000-0000-0000-000000000000',
		});
		expect(httpRequestWithAuthentication).toHaveBeenCalledWith(
			'sageIntacctOAuth2Api',
			expect.objectContaining({
				headers: { 'Idempotency-Key': '00000000-0000-0000-0000-000000000000' },
			}),
		);
	});

	it('sends no Idempotency-Key for GET, DELETE and queries', async () => {
		const { ctx, httpRequestWithAuthentication } = createContext([ok({}), ok({}), ok({})]);
		await restRequest.call(ctx, { method: 'GET', path: '/services/core/model' });
		await restRequest.call(ctx, {
			method: 'DELETE',
			path: '/objects/accounts-receivable/customer/1',
			idempotencyKey: 'ignored',
		});
		await restRequest.call(ctx, {
			method: 'POST',
			path: '/services/core/query',
			body: { object: 'accounts-receivable/customer' },
			idempotent: true,
		});
		for (const call of httpRequestWithAuthentication.mock.calls) {
			expect((call as unknown as [string, IHttpRequestOptions])[1].headers).toBeUndefined();
		}
	});

	it('retries a POST request on 502 when it is marked idempotent', async () => {
		const { ctx, httpRequestWithAuthentication } = createContext([ok('', 502), ok({})]);
		await restRequest.call(ctx, {
			method: 'POST',
			path: '/services/core/query',
			body: { object: 'accounts-receivable/customer' },
			idempotent: true,
		});
		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(2);
	});

	it('asks for a raw body and does not follow redirects when the caller says so', async () => {
		const { ctx, httpRequestWithAuthentication } = createContext([ok(Buffer.from('%PDF'), 303)]);
		const response = await restRequestFull.call(ctx, {
			method: 'GET',
			path: '/services/reports/status',
			binaryResponse: true,
			followRedirects: false,
		});
		expect(response.statusCode).toBe(303);
		expect(httpRequestWithAuthentication).toHaveBeenCalledWith(
			'sageIntacctOAuth2Api',
			expect.objectContaining({
				encoding: 'arraybuffer',
				headers: { Accept: 'application/json, */*;q=0.8' },
				disableFollowRedirect: true,
			}),
		);
	});

	it('retries a gateway error and a connection reset for GET and DELETE', async () => {
		const reset = () => Object.assign(new Error('reset'), { code: 'ECONNRESET' });
		const get = createContext([reset(), ok('', 502), ok({})]);
		await restRequest.call(get.ctx, { method: 'GET', path: '/services/core/model' });
		expect(get.httpRequestWithAuthentication).toHaveBeenCalledTimes(3);

		const remove = createContext([ok('', 504), reset(), ok({})]);
		await restRequest.call(remove.ctx, {
			method: 'DELETE',
			path: '/objects/accounts-receivable/customer/1',
		});
		expect(remove.httpRequestWithAuthentication).toHaveBeenCalledTimes(3);
	});

	it('stops after the maximum number of retries', async () => {
		const responses = Array.from({ length: 10 }, () => ok('', 503));
		const { ctx, httpRequestWithAuthentication } = createContext(responses);
		await expect(
			restRequest.call(ctx, { method: 'GET', path: '/services/core/model' }),
		).rejects.toMatchObject({ httpCode: '503' });
		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(6);
	});

	it('sends a 401 again without ignoring status errors so n8n can renew the token', async () => {
		const { ctx, httpRequestWithAuthentication } = createContext([ok('', 401), ok({ done: true })]);
		const result = await restRequest.call(ctx, { method: 'GET', path: '/services/core/model' });
		expect(result).toEqual({ done: true });
		expect(httpRequestWithAuthentication).toHaveBeenLastCalledWith(
			'sageIntacctOAuth2Api',
			expect.objectContaining({ ignoreHttpStatusErrors: false }),
		);
	});

	it('converts an error body into a NodeApiError', async () => {
		const { ctx } = createContext([ok(errorBody, 400)]);
		const error = await restRequest
			.call(ctx, { method: 'GET', path: '/services/core/model', itemIndex: 2 })
			.catch((e: unknown) => e as NodeApiError);

		expect(error).toBeInstanceOf(NodeApiError);
		expect(error.message).toBe('invalidRequest: REST-1064: Payload contains errors');
		expect(error.httpCode).toBe('400');
		expect(error.description).toContain('REST-1043 /newDate /newDate is not a valid field');
		expect(error.description).toContain('Support ID: support-1');
	});

	it('handles a string error body and an unknown body', async () => {
		const text = createContext([ok(JSON.stringify(errorBody), 400)]);
		await expect(
			restRequest.call(text.ctx, { method: 'GET', path: '/services/core/model' }),
		).rejects.toThrow('Payload contains errors');

		const unknown = createContext([ok('', 404)]);
		await expect(
			restRequest.call(unknown.ctx, { method: 'GET', path: '/services/core/model' }),
		).rejects.toMatchObject({
			httpCode: '404',
			message: 'Sage Intacct REST API request failed with status 404',
		});
	});

	it('rejects unsafe paths without sending a request', async () => {
		const { ctx, httpRequestWithAuthentication } = createContext([ok({})]);
		for (const path of [
			'objects/x',
			'//evil.example.com/x',
			'/objects/../services',
			'https://evil.example.com/x',
			'/objects/x\\y',
			'/objects/x y',
			'/objects/x#y',
			'/objects/x\n',
		]) {
			await expect(restRequest.call(ctx, { method: 'GET', path })).rejects.toBeInstanceOf(
				NodeOperationError,
			);
		}
		expect(httpRequestWithAuthentication).not.toHaveBeenCalled();
	});
});

describe('SageIntacctOAuth2Api credential', () => {
	const credential = new SageIntacctOAuth2Api();
	const property = (name: string) => credential.properties.find((entry) => entry.name === name);

	it('has the expected identity', () => {
		expect(credential.name).toBe('sageIntacctOAuth2Api');
		expect(credential.extends).toEqual(['oAuth2Api']);
		expect(credential.displayName).toBe('Sage Intacct OAuth2 API');
	});

	it('hides the fixed OAuth 2.0 fields', () => {
		expect(credential.properties.map((entry) => entry.name)).toEqual([
			'grantType',
			'authUrl',
			'accessTokenUrl',
			'scope',
			'authQueryParameters',
			'authentication',
			'maxConcurrentRequests',
		]);
		for (const name of ['grantType', 'authUrl', 'accessTokenUrl', 'scope', 'authQueryParameters']) {
			expect(property(name)?.type).toBe('hidden');
		}
		expect(property('grantType')?.default).toBe('authorizationCode');
		expect(property('authUrl')?.default).toBe(`${REST_BASE_URL}/oauth2/authorize`);
		expect(property('accessTokenUrl')?.default).toBe(`${REST_BASE_URL}/oauth2/token`);
		expect(property('scope')?.default).toBe('');
	});

	it('exposes client authentication and concurrency options', () => {
		expect(property('authentication')).toMatchObject({ type: 'options', default: 'header' });
		expect(property('maxConcurrentRequests')).toMatchObject({
			type: 'number',
			default: 2,
			typeOptions: { minValue: 1 },
		});
	});

	it('tests with a read-only model request', () => {
		expect(credential.test.request).toMatchObject({
			baseURL: REST_BASE_URL,
			method: 'GET',
		});
		expect(credential.test.request.url).toContain('/services/core/model');
	});
});
