import type {
	ICredentialDataDecryptedObject,
	IDataObject,
	IExecuteFunctions,
	IHttpRequestHelper,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IN8nHttpFullResponse,
	INode,
	INodeExecutionData,
	IPollFunctions,
} from 'n8n-workflow';
import { inject, it } from 'vitest';

import { SageIntacctApi } from '../../credentials/SageIntacctApi.credentials';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import { SageIntacctTrigger } from '../../nodes/SageIntacctTrigger/SageIntacctTrigger.node';

export interface IntegrationConfig {
	xml: {
		senderId: string;
		senderPassword: string;
		companyId: string;
		userId: string;
		userPassword: string;
		entityType: string;
		entityId: string;
		endpointUrl: string;
	} | null;
	rest: { accessToken: string } | null;
	/** RUN_WRITE_TESTS=true. Runs the tests that create, change and delete records. */
	runWriteTests: boolean;
	/** `__n8n-test-<timestamp>`, with the timestamp in base 36. A CLASS ID has at most 20 characters. */
	testPrefix: string;
	/** INTACCT_MAX_CALLS, default 20. The harness refuses a call above this number. */
	maxCalls: number;
}

declare module 'vitest' {
	export interface ProvidedContext {
		integration: IntegrationConfig;
	}
}

export const config = inject('integration');
export const hasXml = config.xml !== null;
export const hasRest = config.rest !== null;
export const testPrefix = config.testPrefix;

/** For tests that change data. They run only with RUN_WRITE_TESTS=true and XML credentials. */
export const itWrite = config.runWriteTests && hasXml ? it : it.skip;

const XML_CREDENTIAL = 'sageIntacctApi';
const REST_CREDENTIAL = 'sageIntacctOAuth2Api';

let callCount = 0;

/** The number of HTTP calls so far. Never use it to read response data. */
export const getCallCount = (): number => callCount;

const node: INode = {
	id: 'integration',
	name: 'Sage Intacct',
	type: 'sageIntacct',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
	credentials: {
		[XML_CREDENTIAL]: { id: 'integration-xml', name: 'Integration XML' },
		[REST_CREDENTIAL]: { id: 'integration-rest', name: 'Integration REST' },
	},
};

function toHeaders(headers: IDataObject | undefined): Record<string, string> {
	return Object.fromEntries(
		Object.entries(headers ?? {}).map(([key, value]) => [key, String(value)]),
	);
}

function toUrl(options: IHttpRequestOptions): string {
	const url = new URL(options.url);
	for (const [key, value] of Object.entries(options.qs ?? {})) {
		if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
	}
	return url.toString();
}

function toBody(options: IHttpRequestOptions): string | undefined {
	const { body } = options;
	if (body === undefined || body === null) return undefined;
	return typeof body === 'string' ? body : JSON.stringify(body);
}

function parseBody(text: string, json: boolean | undefined): unknown {
	if (!json || text === '') return text;
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

// The error text has only the status code. A response body can hold company data.
async function rawRequest(options: IHttpRequestOptions): Promise<IN8nHttpFullResponse> {
	if (callCount >= config.maxCalls) {
		throw new Error(`The run reached the limit of ${config.maxCalls} API calls (INTACCT_MAX_CALLS)`);
	}
	callCount++;
	const response = await fetch(toUrl(options), {
		method: options.method ?? 'GET',
		headers: toHeaders(options.headers as IDataObject | undefined),
		body: toBody(options),
	});
	const text = await response.text();
	const headers: IDataObject = {};
	response.headers.forEach((value, key) => {
		headers[key] = value;
	});
	if (!options.ignoreHttpStatusErrors && !response.ok) {
		throw new Error(`Request failed with status ${response.status}`);
	}
	return {
		body: parseBody(text, options.json) as IN8nHttpFullResponse['body'],
		headers,
		statusCode: response.status,
		statusMessage: response.statusText,
	};
}

function toResult(response: IN8nHttpFullResponse, options: IHttpRequestOptions): unknown {
	return options.returnFullResponse ? response : response.body;
}

function xmlCredentialData(): ICredentialDataDecryptedObject {
	const xml = config.xml;
	if (!xml) throw new Error('XML integration settings are missing');
	return {
		senderId: xml.senderId,
		senderPassword: xml.senderPassword,
		companyId: xml.companyId,
		userId: xml.userId,
		userPassword: xml.userPassword,
		entityType: xml.entityType,
		locationId: xml.entityType === 'location' ? xml.entityId : '',
		clientId: xml.entityType === 'client' ? xml.entityId : '',
		endpointUrl: xml.endpointUrl,
		maxConcurrentRequests: 2,
	};
}

let session: Promise<ICredentialDataDecryptedObject> | undefined;

/**
 * The XML credential data with the session data of the real preAuthentication. One call, then cached,
 * like the credential cache of n8n.
 */
export function getXmlCredentials(): Promise<ICredentialDataDecryptedObject> {
	session ??= (async () => {
		const base = xmlCredentialData();
		const helper = {
			helpers: {
				httpRequest: async (options: IHttpRequestOptions) =>
					toResult(await rawRequest(options), options),
			},
		} as unknown as IHttpRequestHelper;
		const data = await new SageIntacctApi().preAuthentication.call(helper, base);
		return { ...base, ...data };
	})();
	return session;
}

async function httpRequestWithAuthentication(
	credentialType: string,
	options: IHttpRequestOptions,
): Promise<unknown> {
	if (credentialType === XML_CREDENTIAL) {
		const authenticated = await new SageIntacctApi().authenticate(
			await getXmlCredentials(),
			options,
		);
		return toResult(await rawRequest(authenticated), options);
	}
	if (credentialType === REST_CREDENTIAL && config.rest) {
		const response = await rawRequest({
			...options,
			headers: { ...options.headers, Authorization: `Bearer ${config.rest.accessToken}` },
		});
		return toResult(response, options);
	}
	throw new Error(`Unknown credential type ${credentialType}`);
}

async function getCredentials(type: string): Promise<ICredentialDataDecryptedObject> {
	if (type === XML_CREDENTIAL) return await getXmlCredentials();
	return { maxConcurrentRequests: 2 };
}

function getParameter(
	parameters: IDataObject,
	name: string,
	fallback: unknown,
	extractValue: boolean,
): unknown {
	const value = name in parameters ? parameters[name] : fallback;
	if (extractValue && value && typeof value === 'object' && '__rl' in (value as IDataObject)) {
		return (value as IDataObject).value;
	}
	return value;
}

const helpers = {
	httpRequestWithAuthentication,
	httpRequest: async (options: IHttpRequestOptions) => toResult(await rawRequest(options), options),
	returnJsonArray: (data: IDataObject | IDataObject[]): INodeExecutionData[] =>
		(Array.isArray(data) ? data : [data]).map((json) => ({ json })),
};

/** A minimal n8n execution context. Parameters have the shape that the node UI saves. */
export function createExecuteContext(
	parameters: IDataObject,
	items: INodeExecutionData[] = [{ json: {} }],
): IExecuteFunctions {
	const all: IDataObject = { authentication: 'webServices', ...parameters };
	return {
		getInputData: () => items,
		getNode: () => node,
		continueOnFail: () => false,
		getCredentials,
		getNodeParameter: (
			name: string,
			_itemIndex: number,
			fallback?: unknown,
			options?: { extractValue?: boolean },
		) => getParameter(all, name, fallback, options?.extractValue ?? false),
		helpers,
	} as unknown as IExecuteFunctions;
}

export function createLoadOptionsContext(parameters: IDataObject): ILoadOptionsFunctions {
	return {
		getNode: () => node,
		getCredentials,
		getCurrentNodeParameters: () => parameters,
		getNodeParameter: (name: string, fallback?: unknown, options?: { extractValue?: boolean }) =>
			getParameter(parameters, name, fallback, options?.extractValue ?? false),
		helpers,
	} as unknown as ILoadOptionsFunctions;
}

export function createPollContext(
	parameters: IDataObject,
	mode: 'manual' | 'trigger' = 'manual',
): IPollFunctions {
	const staticData: IDataObject = {};
	return {
		getNode: () => node,
		getMode: () => mode,
		getWorkflowStaticData: () => staticData,
		getCredentials,
		getNodeParameter: (name: string, fallback?: unknown, options?: { extractValue?: boolean }) =>
			getParameter(parameters, name, fallback, options?.extractValue ?? false),
		helpers,
	} as unknown as IPollFunctions;
}

export async function runNode(
	parameters: IDataObject,
	items?: INodeExecutionData[],
): Promise<INodeExecutionData[]> {
	const result = await new SageIntacct().execute.call(createExecuteContext(parameters, items));
	return result[0];
}

export async function runTrigger(parameters: IDataObject): Promise<INodeExecutionData[] | null> {
	const result = await new SageIntacctTrigger().poll.call(createPollContext(parameters));
	return result ? result[0] : null;
}

export const locator = (value: string) => ({ __rl: true, mode: 'name', value });
