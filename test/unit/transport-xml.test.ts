import type { IExecuteFunctions, IN8nHttpFullResponse } from 'n8n-workflow';
import { NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { getResult, resetStaleSessions, xmlRequest } from '../../nodes/SageIntacct/transport/xml';
import { AUTH_LOGIN_PLACEHOLDER, AUTH_PLACEHOLDER } from '../../nodes/SageIntacct/xml/envelope';
import { readByQuery } from '../../nodes/SageIntacct/xml/functions';

function createContext(responses: Array<IN8nHttpFullResponse | Error>) {
	const bodies: string[] = [];
	const httpRequestWithAuthentication = vi.fn(async (_type: string, options: { body: string }) => {
		bodies.push(options.body);
		const next = responses.shift();
		if (next instanceof Error) throw next;
		return next;
	});
	const ctx = {
		getNode: () => ({
			name: 'Sage Intacct',
			type: 'sageIntacct',
			typeVersion: 1,
			parameters: {},
			credentials: { sageIntacctApi: { id: 'cred-1', name: 'c' } },
		}),
		getCredentials: vi.fn(async () => ({ companyId: 'My Company', maxConcurrentRequests: 2 })),
		helpers: { httpRequestWithAuthentication },
	} as unknown as IExecuteFunctions;
	return { ctx, httpRequestWithAuthentication, bodies };
}

const reply = (body: string, statusCode = 200): IN8nHttpFullResponse => ({
	body,
	headers: {},
	statusCode,
});

const control = (status = 'success') =>
	`<control><status>${status}</status><senderid>sender-id</senderid><controlid>c1</controlid><uniqueid>false</uniqueid><dtdversion>3.0</dtdversion></control>`;
const auth = (status = 'success') =>
	`<authentication><status>${status}</status><userid>user</userid><companyid>My Company</companyid></authentication>`;
const error = (errorNo: string, description: string) =>
	`<errormessage><error><errorno>${errorNo}</errorno><description>${description}</description></error></errormessage>`;

const successBody = `<?xml version="1.0" encoding="UTF-8"?><response>${control()}<operation>${auth()}<result><status>success</status><function>readByQuery</function><controlid>f1</controlid><data listtype="customer" count="1" totalcount="1" numremaining="0"><customer><CUSTOMERID>C-0001</CUSTOMERID><NAME>Example Customer</NAME></customer></data></result></operation></response>`;

const fn = () => readByQuery({ object: 'CUSTOMER', fields: ['CUSTOMERID'], controlId: 'f1' });

const controlIdOf = (body: string) => /<controlid>([^<]*)<\/controlid>/.exec(body)?.[1];

describe('xmlRequest', () => {
	beforeEach(() => {
		resetStaleSessions();
		vi.mocked(sleep).mockClear();
	});

	it('sends the envelope with placeholders and returns the parsed response', async () => {
		const { ctx, bodies, httpRequestWithAuthentication } = createContext([reply(successBody)]);
		const response = await xmlRequest.call(ctx, { functions: [fn()] });

		expect(httpRequestWithAuthentication).toHaveBeenCalledWith(
			'sageIntacctApi',
			expect.objectContaining({ method: 'POST', returnFullResponse: true }),
		);
		expect(bodies[0]).toContain(AUTH_PLACEHOLDER);
		expect(bodies[0]).toContain('<uniqueid>false</uniqueid>');
		const result = getResult(ctx, response);
		expect(result.data?.records).toEqual([{ CUSTOMERID: 'C-0001', NAME: 'Example Customer' }]);
	});

	it('sends uniqueid true for writes and keeps the control ID on a retry', async () => {
		const { ctx, bodies } = createContext([reply('', 429), reply(successBody)]);
		await xmlRequest.call(ctx, { functions: [fn()], write: true });

		expect(bodies[0]).toContain('<uniqueid>true</uniqueid>');
		expect(bodies[1]).toBe(bodies[0]);
		expect(sleep).toHaveBeenCalledTimes(1);
	});

	it('does not resend a write after HTTP 503', async () => {
		const { ctx } = createContext([reply('', 503)]);
		await expect(xmlRequest.call(ctx, { functions: [fn()], write: true })).rejects.toBeInstanceOf(
			NodeApiError,
		);
	});

	it('marks a write that Sage Intacct possibly did, but not a read', async () => {
		const reset = Object.assign(new Error('socket hang up'), { code: 'ETIMEDOUT' });
		for (const response of [reply('', 504), reset]) {
			const { ctx } = createContext([response]);
			const caught = (await xmlRequest
				.call(ctx, { functions: [fn()], write: true })
				.catch((value: unknown) => value)) as NodeApiError;
			expect(caught.context.possiblyWritten).toBe(true);
			expect(caught.description).toMatch(/^Sage Intacct may have done this write\./);
		}

		const read = createContext(Array.from({ length: 6 }, () => reply('', 504)));
		const readError = (await xmlRequest
			.call(read.ctx, { functions: [fn()] })
			.catch((value: unknown) => value)) as NodeApiError;
		expect(readError.context.possiblyWritten).toBeUndefined();
	});

	it('retries a throttled response', async () => {
		const throttled = `<response>${control()}<operation>${auth()}<result><status>failure</status><function>readByQuery</function><controlid>f1</controlid>${error('GW-0010', 'Rate limit exceeded')}</result></operation></response>`;
		const { ctx } = createContext([reply(throttled), reply(successBody)]);
		const response = await xmlRequest.call(ctx, { functions: [fn()] });
		expect(response.results[0].status).toBe('success');
		expect(sleep).toHaveBeenCalledTimes(1);
	});

	it('uses a new control ID for a write when all functions were throttled', async () => {
		const throttled = `<response>${control()}<operation>${auth()}<result><status>failure</status><function>readByQuery</function><controlid>f1</controlid>${error('GW-0010', 'Rate limit exceeded')}</result></operation></response>`;
		const { ctx, bodies } = createContext([reply(throttled), reply(successBody)]);
		await xmlRequest.call(ctx, { functions: [fn()], write: true });

		expect(controlIdOf(bodies[1])).not.toBe(controlIdOf(bodies[0]));
		expect(bodies[1]).toContain('<uniqueid>true</uniqueid>');
	});

	it('uses a new control ID after a throttle at the control level', async () => {
		const throttled = `<response><control><status>failure</status></control>${error('GW-0010', 'Too many operations')}</response>`;
		const { ctx, bodies } = createContext([reply(throttled), reply(successBody)]);
		await xmlRequest.call(ctx, { functions: [fn()], write: true });

		expect(controlIdOf(bodies[1])).not.toBe(controlIdOf(bodies[0]));
	});

	it('falls back to login after a session failure and keeps login for the credential', async () => {
		const sessionFailure = `<response>${control()}<operation><authentication><status>failure</status>${error('XL03000006', 'Invalid session')}</authentication></operation></response>`;
		const { ctx, bodies } = createContext([
			reply(sessionFailure),
			reply(successBody),
			reply(successBody),
		]);

		await xmlRequest.call(ctx, { functions: [fn()] });
		await xmlRequest.call(ctx, { functions: [fn()] });

		expect(bodies[0]).toContain(AUTH_PLACEHOLDER);
		expect(bodies[1]).toContain(AUTH_LOGIN_PLACEHOLDER);
		expect(bodies[2]).toContain(AUTH_LOGIN_PLACEHOLDER);
		expect(sleep).not.toHaveBeenCalled();
	});

	it('tries login once after any authentication failure of a session request', async () => {
		const failure = `<response>${control()}<operation><authentication><status>failure</status>${error('XL03000006', 'An unexpected text')}</authentication></operation></response>`;
		const { ctx, bodies } = createContext([reply(failure), reply(successBody)]);

		await xmlRequest.call(ctx, { functions: [fn()], write: true });

		expect(bodies[0]).toContain(AUTH_PLACEHOLDER);
		expect(bodies[1]).toContain(AUTH_LOGIN_PLACEHOLDER);
		expect(controlIdOf(bodies[1])).not.toBe(controlIdOf(bodies[0]));
	});

	it('does not keep login for the credential when the login also fails', async () => {
		const failure = `<response>${control()}<operation><authentication><status>failure</status>${error('XL03000006', 'Sign-in information is incorrect')}</authentication></operation></response>`;
		const { ctx, bodies } = createContext([reply(failure), reply(failure), reply(successBody)]);

		await expect(xmlRequest.call(ctx, { functions: [fn()] })).rejects.toThrow(/user login/);
		await xmlRequest.call(ctx, { functions: [fn()] });

		expect(bodies).toHaveLength(3);
		expect(bodies[2]).toContain(AUTH_PLACEHOLDER);
	});

	it('tries the session again after the stale session time', async () => {
		const sessionFailure = `<response>${control()}<operation><authentication><status>failure</status>${error('XL03000006', 'Invalid session')}</authentication></operation></response>`;
		const { ctx, bodies } = createContext([
			reply(sessionFailure),
			reply(successBody),
			reply(successBody),
		]);
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			await xmlRequest.call(ctx, { functions: [fn()] });
			vi.setSystemTime(Date.now() + 31 * 60 * 1000);
			await xmlRequest.call(ctx, { functions: [fn()] });
		} finally {
			vi.useRealTimers();
		}

		expect(bodies[1]).toContain(AUTH_LOGIN_PLACEHOLDER);
		expect(bodies[2]).toContain(AUTH_PLACEHOLDER);
	});

	it('uses the lowest limit of the credentials of one company', async () => {
		let active = 0;
		let maxActive = 0;
		const httpRequestWithAuthentication = vi.fn(async () => {
			active++;
			maxActive = Math.max(maxActive, active);
			await Promise.resolve();
			await Promise.resolve();
			active--;
			return reply(successBody);
		});
		const contextFor = (id: string, maxConcurrentRequests: number) =>
			({
				getNode: () => ({
					name: 'Sage Intacct',
					type: 'sageIntacct',
					typeVersion: 1,
					parameters: {},
					credentials: { sageIntacctApi: { id, name: id } },
				}),
				getCredentials: vi.fn(async () => ({ companyId: 'My Company', maxConcurrentRequests })),
				helpers: { httpRequestWithAuthentication },
			}) as unknown as IExecuteFunctions;
		const low = contextFor('cred-low', 1);
		const high = contextFor('cred-high', 5);

		await xmlRequest.call(low, { functions: [fn()] });
		await Promise.all(
			[1, 2, 3].map(async () => await xmlRequest.call(high, { functions: [fn()] })),
		);

		expect(maxActive).toBe(1);
	});

	it('throws a NodeApiError when the sender credentials fail', async () => {
		const body = `<response><control><status>failure</status></control>${error('XL03000006', 'Incorrect Intacct XML Partner ID or password.')}</response>`;
		const { ctx } = createContext([reply(body)]);
		await expect(xmlRequest.call(ctx, { functions: [fn()] })).rejects.toThrow(/sender credentials/);
	});

	it('throws a NodeApiError when the login fails', async () => {
		const body = `<response>${control()}<operation><authentication><status>failure</status>${error('XL03000006', 'Sign-in information is incorrect')}</authentication></operation></response>`;
		const { ctx } = createContext([reply(body), reply(body)]);
		await expect(xmlRequest.call(ctx, { functions: [fn()] })).rejects.toThrow(/user login/);
	});

	it('does not keep the request body of a network error', async () => {
		const networkError = Object.assign(new Error('socket hang up'), {
			code: 'ECONNRESET',
			config: { data: '<password>user-secret</password>' },
		});
		const { ctx } = createContext([networkError]);

		const error = (await xmlRequest
			.call(ctx, { functions: [fn()], write: true, itemIndex: 2 })
			.catch((caught: unknown) => caught)) as NodeApiError;

		expect(error).toBeInstanceOf(NodeApiError);
		expect(error.cause).toBeUndefined();
		expect(error.errorResponse).toEqual({ message: 'socket hang up', code: 'ECONNRESET' });
		expect(error.context.itemIndex).toBe(2);
	});

	it('throws a NodeOperationError for a body that is not XML', async () => {
		const { ctx } = createContext([reply('<html><body>Maintenance</body></html>')]);
		await expect(xmlRequest.call(ctx, { functions: [fn()] })).rejects.toBeInstanceOf(
			NodeOperationError,
		);
	});
});

describe('getResult', () => {
	it('throws with the Intacct error details when a function failed', async () => {
		const body = `<response>${control()}<operation>${auth()}<result><status>failure</status><function>readByQuery</function><controlid>f1</controlid>${error('BL01001973', 'Object not found')}</result></operation></response>`;
		const { ctx } = createContext([reply(body)]);
		const response = await xmlRequest.call(ctx, { functions: [fn()] });
		expect(() => getResult(ctx, response)).toThrow(/readByQuery/);
	});
});
