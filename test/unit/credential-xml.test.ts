import type { ICredentialDataDecryptedObject, IHttpRequestHelper } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';

import { SageIntacctApi } from '../../credentials/SageIntacctApi.credentials';
import { buildRequest } from '../../nodes/SageIntacct/xml/envelope';
import { readByQuery } from '../../nodes/SageIntacct/xml/functions';

const baseCredentials: ICredentialDataDecryptedObject = {
	senderId: 'sender-id',
	senderPassword: 'sender<pass>',
	companyId: 'My Company',
	userId: 'user',
	userPassword: 'user&pass',
	entityType: 'topLevel',
	endpointUrl: '',
	maxConcurrentRequests: 2,
};

const request = (forceLogin = false) =>
	buildRequest({
		controlId: 'c1',
		uniqueId: false,
		forceLogin,
		functions: [readByQuery({ object: 'CUSTOMER', controlId: 'f1' })],
	});

describe('SageIntacctApi credential', () => {
	const credential = new SageIntacctApi();

	it('fills a session and uses the session endpoint', async () => {
		const result = await credential.authenticate(
			{
				...baseCredentials,
				sessionToken: 'session-1',
				sessionEndpoint: 'https://api.intacct.com/ia/xml/xmlgw.phtml',
			},
			{ method: 'POST', url: 'https://example.invalid/', body: request() },
		);
		expect(result.body).toContain('<sessionid>session-1</sessionid>');
		expect(result.body).toContain('<senderid>sender-id</senderid>');
		expect(result.body).toContain('<password>sender&lt;pass&gt;</password>');
		expect(result.body).not.toContain('<login>');
		expect(result.url).toBe('https://api.intacct.com/ia/xml/xmlgw.phtml');
	});

	it('fills the login block when the request forces login', async () => {
		const result = await credential.authenticate(
			{ ...baseCredentials, sessionToken: 'session-1', entityType: 'location', locationId: 'E100' },
			{ method: 'POST', url: 'https://example.invalid/', body: request(true) },
		);
		expect(result.body).toContain('<login><userid>user</userid><companyid>My Company</companyid>');
		expect(result.body).toContain('<password>user&amp;pass</password>');
		expect(result.body).toContain('<locationid>E100</locationid>');
		expect(result.body).not.toContain('<sessionid>');
	});

	it('uses the endpoint override for a login request', async () => {
		const result = await credential.authenticate(
			{ ...baseCredentials, endpointUrl: 'https://partner.intacct.com/ia/xml/xmlgw.phtml' },
			{ method: 'POST', url: 'https://example.invalid/', body: request() },
		);
		expect(result.url).toBe('https://partner.intacct.com/ia/xml/xmlgw.phtml');
		expect(result.body).toContain('<login>');
	});

	it.each([
		'http://api.intacct.com/ia/xml/xmlgw.phtml',
		'https://gateway.example.com/xmlgw.phtml',
		'https://api.intacct.com.example.com/xmlgw.phtml',
		'https://notintacct.com/xmlgw.phtml',
		'https://user:pass@api.intacct.com/xmlgw.phtml',
		'not a url',
	])('rejects the endpoint override %s', async (endpointUrl) => {
		await expect(
			credential.authenticate(
				{ ...baseCredentials, endpointUrl },
				{ method: 'POST', url: 'https://example.invalid/', body: request() },
			),
		).rejects.toThrow(/Endpoint URL/);
		const httpRequest = vi.fn();
		const helper = { helpers: { httpRequest } } as unknown as IHttpRequestHelper;
		await expect(
			credential.preAuthentication.call(helper, { ...baseCredentials, endpointUrl }),
		).rejects.toThrow(/Endpoint URL/);
		expect(httpRequest).not.toHaveBeenCalled();
	});

	it('ignores a session endpoint that is not on intacct.com', async () => {
		const result = await credential.authenticate(
			{
				...baseCredentials,
				sessionToken: 'session-1',
				sessionEndpoint: 'https://gateway.example.com/xmlgw.phtml',
			},
			{ method: 'POST', url: 'https://example.invalid/', body: request() },
		);
		expect(result.url).toBe('https://api.intacct.com/ia/xml/xmlgw.phtml');
		expect(result.body).toContain('<sessionid>session-1</sessionid>');
	});

	it('does not change a request without placeholders', async () => {
		const options = { method: 'POST' as const, url: 'https://example.invalid/', body: '<a/>' };
		expect(await credential.authenticate(baseCredentials, options)).toBe(options);
	});

	it('gets a session with getAPISession in preAuthentication', async () => {
		const httpRequest = vi.fn(async () =>
			[
				'<response><control><status>success</status></control><operation>',
				'<authentication><status>success</status></authentication>',
				'<result><status>success</status><function>getAPISession</function><controlid>x</controlid>',
				'<data><api><sessionid>session-2</sessionid><endpoint>https://api.intacct.com/ia/xml/xmlgw.phtml</endpoint><locationid></locationid></api></data>',
				'</result></operation></response>',
			].join(''),
		);
		const helper = { helpers: { httpRequest } } as unknown as IHttpRequestHelper;

		const data = await credential.preAuthentication.call(helper, baseCredentials);

		expect(data).toEqual({
			sessionToken: 'session-2',
			sessionEndpoint: 'https://api.intacct.com/ia/xml/xmlgw.phtml',
		});
		const sent = (httpRequest.mock.calls[0] as unknown as [{ body: string }])[0].body;
		expect(sent).toContain('<getAPISession');
		expect(sent).toContain('<login>');
	});

	it('does not keep a session endpoint that is not on intacct.com', async () => {
		const httpRequest = vi.fn(async () =>
			[
				'<response><control><status>success</status></control><operation>',
				'<authentication><status>success</status></authentication>',
				'<result><status>success</status><function>getAPISession</function><controlid>x</controlid>',
				'<data><api><sessionid>session-2</sessionid><endpoint>http://api.intacct.com/ia/xml/xmlgw.phtml</endpoint></api></data>',
				'</result></operation></response>',
			].join(''),
		);
		const helper = { helpers: { httpRequest } } as unknown as IHttpRequestHelper;

		const data = await credential.preAuthentication.call(helper, baseCredentials);

		expect(data).toEqual({ sessionToken: 'session-2', sessionEndpoint: '' });
	});

	it('throws with the Intacct message when getAPISession fails', async () => {
		const httpRequest = vi.fn(
			async () =>
				'<response><control><status>success</status></control><operation><authentication><status>failure</status><errormessage><error><errorno>XL03000006</errorno><description>Sign-in information is incorrect</description></error></errormessage></authentication></operation></response>',
		);
		const helper = { helpers: { httpRequest } } as unknown as IHttpRequestHelper;
		await expect(credential.preAuthentication.call(helper, baseCredentials)).rejects.toThrow(
			/Sign-in information is incorrect/,
		);
	});
});
