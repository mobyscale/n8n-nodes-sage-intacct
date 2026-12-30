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

	describe('Run as One Transaction', () => {
		const transactionXml =
			'<delete><object>GLBATCH</object><keys>1</keys></delete><create><GLBATCH><JOURNAL>GJ</JOURNAL></GLBATCH></create>';
		const transactionParams = params({
			functionXml: transactionXml,
			customXmlOptions: { transaction: true },
		});
		const sentBody = (ctx: IExecuteFunctions) =>
			String(
				(
					vi.mocked(ctx.helpers.httpRequestWithAuthentication).mock.calls[0] as unknown as [
						string,
						{ body: string },
					]
				)[1].body,
			);
		const reply = (results: string) => ({
			body: `<response><control><status>success</status></control><operation transaction="true"><authentication><status>success</status></authentication>${results}</operation></response>`,
			headers: {},
			statusCode: 200,
		});

		it('sends all functions in one write request and returns one item with all results', async () => {
			const ctx = createContext(
				[transactionParams],
				[
					reply(
						'<result><status>success</status><function>delete</function><controlid>c1</controlid></result>' +
							'<result><status>success</status><function>create</function><controlid>c2</controlid><key>101</key></result>',
					),
				],
			);
			const [output] = await new SageIntacct().execute.call(ctx);

			const body = sentBody(ctx);
			expect(body).toContain('<operation transaction="true">');
			expect(body).toContain('<uniqueid>true</uniqueid>');
			expect(body.match(/<function controlid=/g)).toHaveLength(2);
			expect(body).toContain('<delete><object>GLBATCH</object><keys>1</keys></delete>');
			expect(output).toEqual([
				{
					json: {
						status: 'success',
						transaction: true,
						results: [
							{ status: 'success', function: 'delete' },
							{ status: 'success', function: 'create', key: '101' },
						],
					},
					pairedItem: { item: 0 },
				},
			]);
		});

		it('fails the item with the errors of all failed functions when the transaction fails', async () => {
			const ctx = createContext(
				[transactionParams],
				[
					reply(
						'<result><status>aborted</status><function>delete</function><controlid>c1</controlid></result>' +
							'<result><status>failure</status><function>create</function><controlid>c2</controlid>' +
							'<errormessage><error><errorno>BL01001973</errorno><description2>Example error</description2></error></errormessage></result>',
					),
				],
				true,
			);
			const [output] = await new SageIntacct().execute.call(ctx);
			expect(output[0].pairedItem).toEqual({ item: 0 });
			expect(String(output[0].json.error)).toMatch(/rolled back all functions/);
			expect(String(output[0].json.description)).toMatch(/BL01001973/);
		});

		it('rejects more than the maximum number of functions before it sends a request', async () => {
			const ctx = createContext(
				[params({ functionXml: '<a/>'.repeat(101), customXmlOptions: { transaction: true } })],
				[],
				true,
			);
			const [output] = await new SageIntacct().execute.call(ctx);
			expect(String(output[0].json.error)).toMatch(/maximum of 100 functions/);
			expect(ctx.helpers.httpRequestWithAuthentication).not.toHaveBeenCalled();
		});

		it('still rejects more than one function without the option', async () => {
			const ctx = createContext([params({ functionXml: transactionXml })], [], true);
			const [output] = await new SageIntacct().execute.call(ctx);
			expect(String(output[0].json.error)).toMatch(/not well-formed|exactly one root/);
		});
	});
});
