import type { IExecuteFunctions, IN8nHttpFullResponse } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';

const records = `<data listtype="customer" count="2" totalcount="2" numremaining="0"><customer><CUSTOMERID>C-0001</CUSTOMERID></customer><customer><CUSTOMERID>C-0002</CUSTOMERID></customer></data>`;
const body = `<response><control><status>success</status></control><operation><authentication><status>success</status></authentication><result><status>success</status><function>readByQuery</function><controlid>f1</controlid>${records}</result></operation></response>`;

function createContext(
	parameters: Array<Record<string, unknown>>,
	responses: IN8nHttpFullResponse[],
	continueOnFail = false,
) {
	const httpRequestWithAuthentication = vi.fn(async () => responses.shift());
	return {
		getInputData: () => parameters.map(() => ({ json: {} })),
		getNodeParameter: (name: string, itemIndex: number, fallback?: unknown) =>
			parameters[itemIndex][name] ?? fallback,
		getNode: () => ({
			name: 'Sage Intacct',
			type: 'sageIntacct',
			typeVersion: 1,
			parameters: {},
			credentials: { sageIntacctApi: { id: 'cred-node', name: 'c' } },
		}),
		getCredentials: async () => ({ companyId: 'My Company', maxConcurrentRequests: 2 }),
		continueOnFail: () => continueOnFail,
		helpers: { httpRequestWithAuthentication },
	} as unknown as IExecuteFunctions;
}

const params = (extra: Record<string, unknown> = {}) => ({
	authentication: 'webServices',
	resource: 'customXml',
	operation: 'execute',
	functionXml: '<readByQuery><object>CUSTOMER</object><fields>CUSTOMERID</fields></readByQuery>',
	...extra,
});

describe('Custom XML Function', () => {
	it('returns one item for each record with pairedItem', async () => {
		const ctx = createContext([params()], [{ body, headers: {}, statusCode: 200 }]);
		const [output] = await new SageIntacct().execute.call(ctx);
		expect(output).toEqual([
			{ json: { CUSTOMERID: 'C-0001' }, pairedItem: { item: 0 } },
			{ json: { CUSTOMERID: 'C-0002' }, pairedItem: { item: 0 } },
		]);
	});

	it('returns the full result when split is off', async () => {
		const ctx = createContext(
			[params({ customXmlOptions: { splitRecords: false } })],
			[{ body, headers: {}, statusCode: 200 }],
		);
		const [output] = await new SageIntacct().execute.call(ctx);
		expect(output).toHaveLength(1);
		expect(output[0].json).toMatchObject({
			status: 'success',
			function: 'readByQuery',
			data: { count: 2, totalcount: 2, numremaining: 0 },
		});
	});

	it('rejects XML with n8n placeholders and continues on fail', async () => {
		const ctx = createContext(
			[params({ functionXml: '<readByQuery><!--n8n:auth--></readByQuery>' })],
			[],
			true,
		);
		const [output] = await new SageIntacct().execute.call(ctx);
		expect(output[0].pairedItem).toEqual({ item: 0 });
		expect(String(output[0].json.error)).toMatch(/placeholder/);
	});
});
