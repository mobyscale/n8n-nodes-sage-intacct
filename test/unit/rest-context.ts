import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IN8nHttpFullResponse,
} from 'n8n-workflow';
import { vi } from 'vitest';

/** Synthetic REST responses and mocked n8n contexts for the REST API tests. */

export interface SentRequest {
	method: string;
	path: string;
	qs?: IDataObject;
	body?: unknown;
	headers?: IDataObject;
	options: IHttpRequestOptions;
}

type Reply = { statusCode?: number; body?: unknown; headers?: IDataObject };

export type RestResponder = Reply | ((request: SentRequest) => Reply);

export const ok = (body: unknown, statusCode = 200) => ({ statusCode, body });

export const queryPage = (records: IDataObject[], next: number | null = null, start = 1) =>
	ok({
		'ia::result': records,
		'ia::meta': {
			totalCount: records.length,
			start,
			pageSize: records.length,
			next,
			previous: null,
		},
	});

export const apiError = (statusCode: number, code: string, message: string) => ({
	statusCode,
	body: { 'ia::result': { 'ia::error': { code, message, errorId: 'REST-1000' } } },
});

/** A synthetic model with the shape of `/services/core/model`. */
export const customerModel = {
	'ia::result': {
		fields: {
			key: { type: 'string', readOnly: true, mutable: false, nullable: true, required: false },
			id: { type: 'string', readOnly: false, mutable: false, nullable: false, required: false },
			name: { type: 'string', readOnly: false, mutable: true, nullable: false, required: false },
			status: {
				type: 'string',
				enum: ['active', 'inactive'],
				readOnly: false,
				mutable: true,
				required: false,
			},
			creditLimit: { type: 'number', readOnly: false, mutable: true, required: false },
			onHold: { type: 'boolean', readOnly: false, mutable: true, required: false },
			activationDate: { type: 'string', format: 'date', readOnly: false, mutable: true },
		},
		groups: {
			audit: {
				fields: {
					createdDateTime: { type: 'string', format: 'date-time', readOnly: true },
					modifiedDateTime: { type: 'string', format: 'date-time', readOnly: true },
				},
			},
			contacts: {
				refs: {
					primary: {
						apiObject: 'company-config/contact',
						fields: {
							key: { type: 'string', readOnly: false, mutable: true },
							id: { type: 'string', readOnly: false, mutable: true },
						},
					},
				},
			},
		},
		refs: {
			term: {
				apiObject: 'accounts-receivable/term',
				fields: {
					key: { type: 'string', readOnly: false, mutable: true },
					id: { type: 'string', readOnly: false, mutable: true },
					name: { type: 'string', readOnly: true, mutable: false },
				},
			},
		},
		lists: { contactList: { apiObject: 'accounts-receivable/customer-contact' } },
		httpMethods: 'OPTIONS,GET,POST,DELETE,PATCH',
	},
	'ia::meta': { totalCount: 1 },
};

export function createRestHttpMock(responses: RestResponder[]) {
	const requests: SentRequest[] = [];
	const httpRequestWithAuthentication = vi.fn(
		async (_type: string, options: IHttpRequestOptions): Promise<IN8nHttpFullResponse> => {
			const request: SentRequest = {
				method: String(options.method),
				path: String(options.url).replace('https://api.intacct.com/ia/api/v1', ''),
				qs: options.qs as IDataObject | undefined,
				body: options.body,
				headers: options.headers,
				options,
			};
			requests.push(request);
			const next = responses.shift();
			if (next === undefined) throw new Error(`No more mocked responses for ${request.path}`);
			const reply = typeof next === 'function' ? next(request) : next;
			return {
				statusCode: reply.statusCode ?? 200,
				body: reply.body ?? '',
				headers: reply.headers ?? {},
			};
		},
	);
	return { requests, httpRequestWithAuthentication };
}

const node = {
	name: 'Sage Intacct',
	type: 'sageIntacct',
	typeVersion: 1,
	parameters: {},
	credentials: { sageIntacctOAuth2Api: { id: 'rest-cred-1', name: 'c' } },
};

export function createRestExecuteContext(
	parameters: Array<Record<string, unknown>>,
	responses: RestResponder[],
	options: { continueOnFail?: boolean; inputs?: IDataObject[] } = {},
) {
	const http = createRestHttpMock(responses);
	const prepareBinaryData = vi.fn(async (data: Buffer, fileName?: string, mimeType?: string) => ({
		data: data.toString('base64'),
		fileName,
		mimeType: mimeType ?? 'application/octet-stream',
	}));
	const ctx = {
		getInputData: () => parameters.map((_, index) => ({ json: options.inputs?.[index] ?? {} })),
		getNodeParameter: (name: string, itemIndex: number, fallback?: unknown) =>
			parameters[itemIndex]?.[name] ?? fallback,
		getNode: () => node,
		getCredentials: async () => ({ maxConcurrentRequests: 2 }),
		continueOnFail: () => options.continueOnFail === true,
		helpers: {
			httpRequestWithAuthentication: http.httpRequestWithAuthentication,
			prepareBinaryData,
		},
	} as unknown as IExecuteFunctions;
	return { ctx, prepareBinaryData, ...http };
}

export function createRestLoadOptionsContext(
	parameters: Record<string, unknown>,
	responses: RestResponder[],
) {
	const http = createRestHttpMock(responses);
	const ctx = {
		getNodeParameter: (name: string, fallback?: unknown) => parameters[name] ?? fallback,
		getCurrentNodeParameters: () => parameters,
		getNode: () => node,
		getCredentials: async () => ({ maxConcurrentRequests: 2 }),
		helpers: { httpRequestWithAuthentication: http.httpRequestWithAuthentication },
	} as unknown as ILoadOptionsFunctions;
	return { ctx, ...http };
}
