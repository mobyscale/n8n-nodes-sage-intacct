import type { IDataObject, IHttpRequestOptions, IPollFunctions } from 'n8n-workflow';
import { vi } from 'vitest';

import { SageIntacctTrigger } from '../../nodes/SageIntacctTrigger/SageIntacctTrigger.node';

/** A mocked poll context. Each response is the body of one HTTP 200 response. */
export function createPollContext(
	parameters: IDataObject,
	responses: unknown[],
	options: { staticData?: IDataObject; mode?: 'trigger' | 'manual' } = {},
) {
	const staticData = options.staticData ?? {};
	const requests: IHttpRequestOptions[] = [];
	const httpRequestWithAuthentication = vi.fn(
		async (_type: string, request: IHttpRequestOptions) => {
			requests.push(request);
			if (responses.length === 0) throw new Error('No more mocked responses');
			const body = responses.shift();
			return { body, headers: {}, statusCode: 200 };
		},
	);
	const ctx = {
		getNode: () => ({
			id: 'trigger',
			name: 'Sage Intacct Trigger',
			type: 'sageIntacctTrigger',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
			credentials: {
				sageIntacctOAuth2Api: { id: 'cred-rest', name: 'c' },
				sageIntacctApi: { id: 'cred-xml', name: 'c' },
			},
		}),
		getMode: () => options.mode ?? 'trigger',
		getWorkflowStaticData: () => staticData,
		getCredentials: async () => ({ companyId: 'My Company', maxConcurrentRequests: 2 }),
		getNodeParameter: (name: string, fallback?: unknown, opts?: { extractValue?: boolean }) => {
			const value = name in parameters ? parameters[name] : fallback;
			if (opts?.extractValue && value && typeof value === 'object' && 'value' in value) {
				return (value as IDataObject).value;
			}
			return value;
		},
		helpers: {
			httpRequestWithAuthentication,
			returnJsonArray: (data: IDataObject[]) => data.map((json) => ({ json })),
		},
	} as unknown as IPollFunctions;
	return { ctx, staticData, requests, httpRequestWithAuthentication };
}

export async function poll(ctx: IPollFunctions) {
	return await new SageIntacctTrigger().poll.call(ctx);
}

export function outputJson(result: Awaited<ReturnType<typeof poll>>): IDataObject[] | null {
	return result ? result[0].map((item) => item.json) : null;
}
