import { randomUUID } from 'node:crypto';
import type {
	ICredentialDataDecryptedObject,
	ICredentialTestRequest,
	ICredentialType,
	IDataObject,
	IHttpRequestHelper,
	IHttpRequestOptions,
	Icon,
	INodeProperties,
} from 'n8n-workflow';

import {
	AUTH_LOGIN_PLACEHOLDER,
	AUTH_PLACEHOLDER,
	buildRequest,
	fillPlaceholders,
	type FillPlaceholdersOptions,
	SENDER_PLACEHOLDER,
} from '../nodes/SageIntacct/xml/envelope';
import { DEFAULT_XML_ENDPOINT } from '../nodes/SageIntacct/shared/constants';
import { getApiSession } from '../nodes/SageIntacct/xml/functions';
import { formatErrors, parseResponse } from '../nodes/SageIntacct/xml/response';

/** The credential sends passwords, so it sends them only over HTTPS to a Sage Intacct host. */
function isIntacctUrl(value: string): boolean {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	const host = url.hostname.toLowerCase();
	return (
		url.protocol === 'https:' &&
		url.username === '' &&
		url.password === '' &&
		(host === 'intacct.com' || host.endsWith('.intacct.com'))
	);
}

function getGatewayUrl(credentials: ICredentialDataDecryptedObject): string {
	const override =
		typeof credentials.endpointUrl === 'string' ? credentials.endpointUrl.trim() : '';
	if (!override) return DEFAULT_XML_ENDPOINT;
	if (!isIntacctUrl(override)) {
		throw new Error(
			'The Endpoint URL must be an https URL on intacct.com, for example ' + DEFAULT_XML_ENDPOINT,
		);
	}
	return override;
}

function getSessionEndpoint(value: unknown): string {
	const endpoint = typeof value === 'string' ? value.trim() : '';
	return endpoint && isIntacctUrl(endpoint) ? endpoint : '';
}

function getPlaceholderValues(
	credentials: ICredentialDataDecryptedObject,
): FillPlaceholdersOptions {
	const entityType = credentials.entityType as string;
	return {
		senderId: credentials.senderId as string,
		senderPassword: credentials.senderPassword as string,
		sessionId: (credentials.sessionToken as string) || undefined,
		login: {
			userId: credentials.userId as string,
			companyId: credentials.companyId as string,
			password: credentials.userPassword as string,
			locationId: entityType === 'location' ? (credentials.locationId as string) : undefined,
			clientId: entityType === 'client' ? (credentials.clientId as string) : undefined,
		},
	};
}

function hasPlaceholders(body: unknown): body is string {
	return (
		typeof body === 'string' &&
		body.includes(SENDER_PLACEHOLDER) &&
		(body.includes(AUTH_PLACEHOLDER) || body.includes(AUTH_LOGIN_PLACEHOLDER))
	);
}

const TEST_BODY = buildRequest({
	controlId: 'n8n-credential-test',
	uniqueId: false,
	functions: [getApiSession(undefined, 'n8n-credential-test')],
});

export class SageIntacctApi implements ICredentialType {
	name = 'sageIntacctApi';

	displayName = 'Sage Intacct API';

	icon: Icon = { light: 'file:icons/sage-intacct.svg', dark: 'file:icons/sage-intacct.svg' };

	documentationUrl =
		'https://github.com/mobyscale/n8n-nodes-sage-intacct/blob/main/docs/credentials.md#xml-web-services';

	properties: INodeProperties[] = [
		{
			displayName: 'Session Token',
			name: 'sessionToken',
			type: 'hidden',
			typeOptions: { expirable: true, password: true },
			default: '',
		},
		{
			displayName: 'Session Endpoint',
			name: 'sessionEndpoint',
			type: 'hidden',
			default: '',
		},
		{
			displayName: 'Sender ID',
			name: 'senderId',
			type: 'string',
			required: true,
			default: '',
			description: 'The Web Services sender ID. The company must authorize this sender ID.',
		},
		{
			displayName: 'Sender Password',
			name: 'senderPassword',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
		},
		{
			displayName: 'Company ID',
			name: 'companyId',
			type: 'string',
			required: true,
			default: '',
		},
		{
			displayName: 'User ID',
			name: 'userId',
			type: 'string',
			required: true,
			default: '',
			description: 'A Web Services user of the company',
		},
		{
			displayName: 'User Password',
			name: 'userPassword',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
		},
		{
			displayName: 'Entity Type',
			name: 'entityType',
			type: 'options',
			options: [
				{
					name: 'Top Level',
					value: 'topLevel',
					description: 'Sign in to the top level of the company',
				},
				{
					name: 'Location ID',
					value: 'location',
					description: 'Sign in to an entity of a shared multi-entity company',
				},
				{
					name: 'Client ID',
					value: 'client',
					description: 'Sign in to a distributed child company from a console',
				},
			],
			default: 'topLevel',
		},
		{
			displayName: 'Location ID',
			name: 'locationId',
			type: 'string',
			required: true,
			default: '',
			displayOptions: { show: { entityType: ['location'] } },
		},
		{
			displayName: 'Client ID',
			name: 'clientId',
			type: 'string',
			required: true,
			default: '',
			displayOptions: { show: { entityType: ['client'] } },
		},
		{
			displayName: 'Endpoint URL',
			name: 'endpointUrl',
			type: 'string',
			default: '',
			placeholder: DEFAULT_XML_ENDPOINT,
			description:
				'Leave empty to use the standard Sage Intacct XML gateway. The URL must use https and a host on intacct.com.',
		},
		{
			displayName: 'Max Concurrent Requests',
			name: 'maxConcurrentRequests',
			type: 'number',
			typeOptions: { minValue: 1 },
			default: 2,
			description:
				'The most requests that n8n sends at the same time with this credential. Sage Intacct limits concurrent requests for each company and each performance tier. A lower value is safer.',
		},
	];

	async preAuthentication(this: IHttpRequestHelper, credentials: ICredentialDataDecryptedObject) {
		const controlId = randomUUID();
		const request = buildRequest({
			controlId,
			uniqueId: false,
			forceLogin: true,
			functions: [getApiSession(undefined, controlId)],
		});
		const body = (await this.helpers.httpRequest({
			method: 'POST',
			url: getGatewayUrl(credentials),
			headers: { 'Content-Type': 'application/xml' },
			body: fillPlaceholders(request, getPlaceholderValues(credentials)),
			json: false,
		})) as unknown;

		const response = parseResponse(typeof body === 'string' ? body : String(body));
		const result = response.results[0];
		const failed =
			response.control.status !== 'success' ||
			response.authentication?.status !== 'success' ||
			result?.status !== 'success';
		if (failed) {
			const errors = response.errors.length > 0 ? response.errors : (result?.errors ?? []);
			throw new Error(
				`Sage Intacct did not create an API session. ${formatErrors(errors) || 'No error details.'}`,
			);
		}

		const record = (result.data?.records[0] ?? {}) as IDataObject;
		const sessionId = typeof record.sessionid === 'string' ? record.sessionid : '';
		if (!sessionId) throw new Error('Sage Intacct returned no session ID');
		return { sessionToken: sessionId, sessionEndpoint: getSessionEndpoint(record.endpoint) };
	}

	// The node puts placeholders into the XML body, so node code never sees a secret.
	async authenticate(
		credentials: ICredentialDataDecryptedObject,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> {
		if (!hasPlaceholders(requestOptions.body)) return requestOptions;
		const values = getPlaceholderValues(credentials);
		const useSession = Boolean(values.sessionId) && requestOptions.body.includes(AUTH_PLACEHOLDER);
		const sessionEndpoint = getSessionEndpoint(credentials.sessionEndpoint);
		return {
			...requestOptions,
			url: useSession && sessionEndpoint ? sessionEndpoint : getGatewayUrl(credentials),
			headers: { ...requestOptions.headers, 'Content-Type': 'application/xml' },
			body: fillPlaceholders(requestOptions.body, values),
		};
	}

	test: ICredentialTestRequest = {
		request: {
			method: 'POST',
			url: DEFAULT_XML_ENDPOINT,
			headers: { 'Content-Type': 'application/xml' },
			body: TEST_BODY,
		},
	};
}
