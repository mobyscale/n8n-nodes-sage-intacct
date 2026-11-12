import type { IDataObject, INodePropertyOptions } from 'n8n-workflow';
import { sleep } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import {
	getRestServiceFields,
	getRestServiceQueryParameters,
} from '../../nodes/SageIntacct/methods/restResourceMapping';
import {
	parseServiceResponse,
	toServiceItems,
} from '../../nodes/SageIntacct/resources/service/call';
import {
	isReportService,
	serviceName,
} from '../../nodes/SageIntacct/resources/service/description';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import { createRestExecuteContext, createRestLoadOptionsContext } from './rest-context';

const node = new SageIntacct();
const TRIAL_BALANCE = 'POST services/reports/general-ledger/trial-balance';
const REPORT_STATUS = 'GET services/reports/status';
const QUERY = 'POST services/core/query';

/** The parameters of a call. Additional Fields (JSON) goes into the Options collection. */
const base = (service: string, extra: IDataObject = {}): IDataObject => {
	const { additionalFieldsJson, serviceOptions, ...rest } = extra;
	return {
		authentication: 'oAuth2',
		resource: 'service',
		operation: 'call',
		service,
		...rest,
		serviceOptions: {
			...(serviceOptions as IDataObject | undefined),
			...(additionalFieldsJson === undefined ? {} : { additionalFieldsJson }),
		},
	};
};

const json = (value: unknown, statusCode = 200) => ({
	statusCode,
	body: Buffer.from(JSON.stringify(value)),
	headers: { 'content-type': 'application/json' },
});

const submitted = {
	'ia::result': {
		reportId: '120',
		status: 'submitted',
		outputType: 'pdf',
		outputLocation: 'intacct',
		href: '/services/reports/status?reportId=120&outputType=pdf&outputLocation=intacct',
	},
	'ia::meta': { totalCount: 1, totalSuccess: 1, totalError: 0 },
};

const reportStatus = (status: string, extra: IDataObject = {}) => ({
	'ia::result': {
		reportId: '120',
		status,
		outputType: 'pdf',
		outputLocation: 'intacct',
		name: 'Example Report',
		...extra,
	},
	'ia::meta': { totalCount: 1, totalSuccess: 1, totalError: 0 },
});

const trialBalanceFields = {
	mappingMode: 'defineBelow',
	value: { reportName: 'Example Report', outputType: 'pdf', scheduledReportDate: '' },
	schema: [
		{ id: 'reportName', type: 'string' },
		{ id: 'outputType', type: 'options' },
		{ id: 'scheduledReportDate', type: 'dateTime' },
	],
};

beforeEach(() => vi.mocked(sleep).mockClear());

describe('Service description', () => {
	const properties = node.description.properties;

	it('lists the catalog services with readable names, sorted by name', () => {
		const service = properties.find((property) => property.name === 'service');
		const options = (service?.options ?? []) as INodePropertyOptions[];
		expect(options.length).toBeGreaterThan(40);
		expect(options).toContainEqual({
			name: 'Reports: General Ledger Trial Balance',
			value: TRIAL_BALANCE,
			description:
				'POST /services/reports/general-ledger/trial-balance. Run the trial balance report.',
		});
		expect(options.map((option) => option.value)).toContain(QUERY);
		expect(options.map((option) => option.value)).toContain('POST services/core/composite');
		const names = options.map((option) => option.name);
		expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
		expect(new Set(names).size).toBe(names.length);
		expect(options.map((option) => option.value)).toContain(service?.default);
	});

	it('names services from the path and the module names', () => {
		expect(serviceName({ method: 'POST', path: 'services/core/query' })).toBe(
			'Common Resources: Query',
		);
		expect(serviceName({ method: 'GET', path: 'services/bulk/job/status' })).toBe(
			'Bulk: Job Status',
		);
	});

	it('detects the services that start a report', () => {
		expect(
			isReportService({ method: 'POST', path: 'services/reports/general-ledger/details' }),
		).toBe(true);
		expect(isReportService({ method: 'POST', path: 'services/reports/stored-reports' })).toBe(true);
		expect(isReportService({ method: 'POST', path: 'services/reports/cancel' })).toBe(false);
		expect(isReportService({ method: 'GET', path: 'services/reports/status' })).toBe(false);
	});
});

describe('Service mappers', () => {
	it('builds the body fields from the catalog without an API call', async () => {
		const { ctx, requests } = createRestLoadOptionsContext({ service: TRIAL_BALANCE }, []);
		const { fields } = await getRestServiceFields.call(ctx);
		const reportName = fields.find((field) => field.id === 'reportName');
		expect(reportName).toMatchObject({ required: true, removed: false, type: 'string' });
		const outputType = fields.find((field) => field.id === 'outputType');
		expect(outputType?.type).toBe('options');
		expect(outputType?.options).toContainEqual({ name: 'pdf', value: 'pdf' });
		expect(fields.find((field) => field.id === 'scheduledReportDate')?.type).toBe('dateTime');
		expect(fields.find((field) => field.id === 'parameters')?.type).toBe('object');
		expect(requests).toHaveLength(0);
	});

	it('builds the query parameters from the catalog', async () => {
		const { ctx, requests } = createRestLoadOptionsContext({ service: REPORT_STATUS }, []);
		const { fields } = await getRestServiceQueryParameters.call(ctx);
		expect(fields.map((field) => [field.id, field.required, field.type])).toEqual([
			['reportId', true, 'string'],
			['outputType', true, 'options'],
			['outputLocation', true, 'options'],
		]);
		expect(requests).toHaveLength(0);
	});

	it('shows a notice when the service has no fields', async () => {
		const { ctx } = createRestLoadOptionsContext({ service: 'POST services/core/composite' }, []);
		const result = await getRestServiceFields.call(ctx);
		expect(result.fields).toEqual([]);
		expect(result.emptyFieldsNotice).toContain('Additional Fields (JSON)');
		const query = await getRestServiceQueryParameters.call(ctx);
		expect(query.fields).toEqual([]);
	});
});

describe('Service: Call', () => {
	it('sends the query parameters of a GET service and returns the result object', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[
				base(REPORT_STATUS, {
					serviceQueryParameters: {
						mappingMode: 'defineBelow',
						value: { reportId: '120', outputType: 'pdf', outputLocation: 'intacct' },
						schema: [],
					},
				}),
			],
			[json(reportStatus('completed'))],
		);
		const [output] = await node.execute.call(ctx);
		expect(requests[0]).toMatchObject({
			method: 'GET',
			path: '/services/reports/status',
			qs: { reportId: '120', outputType: 'pdf', outputLocation: 'intacct' },
			body: undefined,
		});
		expect(requests[0].options.encoding).toBe('arraybuffer');
		expect(output).toEqual([
			{ json: reportStatus('completed')['ia::result'], pairedItem: { item: 0 } },
		]);
	});

	it('merges Additional Fields (JSON) into the body of a POST service', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[
				base(TRIAL_BALANCE, {
					serviceFields: {
						...trialBalanceFields,
						value: { ...trialBalanceFields.value, scheduledReportDate: '2026-03-31T00:00:00' },
					},
					additionalFieldsJson: '{"parameters": {"reportingBook": "ACCRUAL"}, "outputType": "csv"}',
				}),
			],
			[json(submitted, 202)],
		);
		const [output] = await node.execute.call(ctx);
		expect(requests[0]).toMatchObject({
			method: 'POST',
			path: '/services/reports/general-ledger/trial-balance',
			body: {
				reportName: 'Example Report',
				outputType: 'csv',
				scheduledReportDate: '2026-03-31',
				parameters: { reportingBook: 'ACCRUAL' },
			},
		});
		expect(output[0].json).toEqual(submitted['ia::result']);
		expect(sleep).not.toHaveBeenCalled();
	});

	it('splits a list result into items, or keeps the metadata when the split is off', async () => {
		const page = {
			'ia::result': [{ key: '1' }, { key: '2' }],
			'ia::meta': { totalCount: 2, start: 1, pageSize: 2, next: null },
		};
		const body = { object: 'accounts-receivable/customer', fields: ['key'] };
		const split = createRestExecuteContext(
			[base(QUERY, { additionalFieldsJson: JSON.stringify(body) })],
			[json(page)],
		);
		const [items] = await node.execute.call(split.ctx);
		expect(items.map((item) => item.json)).toEqual([{ key: '1' }, { key: '2' }]);
		expect(split.requests[0].body).toEqual(body);

		const whole = createRestExecuteContext(
			[
				base(QUERY, {
					additionalFieldsJson: JSON.stringify(body),
					serviceOptions: { splitResults: false },
				}),
			],
			[json(page)],
		);
		const [single] = await node.execute.call(whole.ctx);
		expect(single).toHaveLength(1);
		expect(single[0].json).toEqual(page);
	});

	it('sends a JSON array as the body, for example for the composite service', async () => {
		const subRequests = [
			{ method: 'GET', path: '/objects/accounts-receivable/customer/1' },
			{ method: 'GET', path: '/objects/accounts-receivable/customer/2' },
		];
		const { ctx, requests } = createRestExecuteContext(
			[
				base('POST services/core/composite', {
					additionalFieldsJson: JSON.stringify(subRequests),
				}),
			],
			[json({ 'ia::result': [{ 'ia::status': 200 }, { 'ia::status': 200 }] })],
		);
		const [output] = await node.execute.call(ctx);
		expect(requests[0].body).toEqual(subRequests);
		expect(output).toHaveLength(2);
	});

	it('rejects a JSON array together with service fields', async () => {
		const { ctx } = createRestExecuteContext(
			[
				base(TRIAL_BALANCE, {
					serviceFields: trialBalanceFields,
					additionalFieldsJson: '[{"a": 1}]',
				}),
			],
			[],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow('cannot merge');
	});

	it('returns a file for a response that is not JSON', async () => {
		const { ctx, prepareBinaryData } = createRestExecuteContext(
			[
				base('POST services/core/export', {
					additionalFieldsJson: '{"fileType": "csv"}',
					serviceOptions: { binaryPropertyName: 'file' },
				}),
			],
			[
				{
					statusCode: 200,
					body: Buffer.from('id,name\nC-0001,Example Customer\n'),
					headers: {
						'content-type': 'text/csv; charset=utf-8',
						'content-disposition': 'attachment; filename="customers.csv"',
					},
				},
			],
		);
		const [output] = await node.execute.call(ctx);
		expect(prepareBinaryData).toHaveBeenCalledWith(expect.any(Buffer), 'customers.csv', 'text/csv');
		expect(output[0].json).toEqual({ fileName: 'customers.csv', mimeType: 'text/csv' });
		expect(output[0].binary?.file).toMatchObject({ fileName: 'customers.csv' });
	});

	it('returns success for an empty response', async () => {
		const { ctx } = createRestExecuteContext(
			[
				base('POST services/cash-management/bank-file/generate', {
					additionalFieldsJson: '{"paymentKeys": ["1"]}',
				}),
			],
			[{ statusCode: 204, body: Buffer.alloc(0), headers: {} }],
		);
		const [output] = await node.execute.call(ctx);
		expect(output[0].json).toEqual({ success: true });
	});

	it('fails for a service that is not in the catalog', async () => {
		const { ctx } = createRestExecuteContext([base('POST services/not-a-service')], []);
		await expect(node.execute.call(ctx)).rejects.toThrow('is not in the catalog');
	});

	it('sends the query service again without an Idempotency-Key', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[base(QUERY, { additionalFieldsJson: '{"object": "accounts-receivable/customer"}' })],
			[{ statusCode: 503, body: '' }, json({ 'ia::result': [] })],
		);
		await node.execute.call(ctx);
		expect(requests).toHaveLength(2);
		expect(requests[0].headers?.['Idempotency-Key']).toBeUndefined();
	});

	it('sends a POST service again with the same Idempotency-Key after HTTP 429', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[base(TRIAL_BALANCE, { serviceFields: trialBalanceFields })],
			[{ statusCode: 429, body: '' }, json(submitted, 202)],
		);
		await node.execute.call(ctx);
		expect(requests).toHaveLength(2);
		expect(requests[0].headers?.['Idempotency-Key']).toBeDefined();
		expect(requests[1].headers?.['Idempotency-Key']).toBe(requests[0].headers?.['Idempotency-Key']);
	});

	it('does not send a POST service again after a gateway error', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[base(TRIAL_BALANCE, { serviceFields: trialBalanceFields })],
			[{ statusCode: 502, body: '' }, json(submitted, 202)],
		);
		await expect(node.execute.call(ctx)).rejects.toMatchObject({ httpCode: '502' });
		expect(requests).toHaveLength(1);
	});
});

describe('Service: Wait for Completion', () => {
	const waitParameters = (options: IDataObject = {}) =>
		base(TRIAL_BALANCE, {
			serviceFields: trialBalanceFields,
			serviceOptions: { waitForCompletion: true, ...options },
		});

	it('checks the status with a growing delay and downloads the completed report', async () => {
		const { ctx, requests, prepareBinaryData } = createRestExecuteContext(
			[waitParameters()],
			[
				json(submitted, 202),
				json(reportStatus('pending')),
				json(
					reportStatus('completed', {
						downloadURL: '/services/reports/download?reportId=120&outputType=pdf',
					}),
					303,
				),
				{
					statusCode: 200,
					body: Buffer.from('%PDF-1.7'),
					headers: { 'content-type': 'application/pdf' },
				},
			],
		);
		const [output] = await node.execute.call(ctx);
		expect(vi.mocked(sleep).mock.calls).toEqual([[2000], [4000]]);
		expect(requests.map((request) => request.path)).toEqual([
			'/services/reports/general-ledger/trial-balance',
			'/services/reports/status',
			'/services/reports/status',
			'/services/reports/download',
		]);
		expect(requests[1].qs).toEqual({
			reportId: '120',
			outputType: 'pdf',
			outputLocation: 'intacct',
		});
		expect(requests[1].options.disableFollowRedirect).toBe(true);
		expect(requests[3].qs).toEqual({ reportId: '120', outputType: 'pdf' });
		expect(prepareBinaryData).toHaveBeenCalledWith(
			expect.any(Buffer),
			'report-120.pdf',
			'application/pdf',
		);
		expect(output).toHaveLength(1);
		expect(output[0].json).toMatchObject({
			reportId: '120',
			status: 'completed',
			fileName: 'report-120.pdf',
		});
		expect(output[0].binary?.data).toBeDefined();
	});

	it('returns the final status without a download when Download Report is off', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[waitParameters({ downloadReport: false })],
			[json(submitted, 202), json(reportStatus('completed'))],
		);
		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(2);
		expect(output[0].json).toMatchObject({ reportId: '120', status: 'completed' });
		expect(output[0].binary).toBeUndefined();
	});

	it('returns a failed report as the final status', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[waitParameters()],
			[json(submitted, 202), json(reportStatus('failed'))],
		);
		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(2);
		expect(output[0].json).toMatchObject({ status: 'failed' });
	});

	it('fails with the report ID when the max wait time is over', async () => {
		const pending = Array.from({ length: 5 }, () => json(reportStatus('pending')));
		const { ctx, requests } = createRestExecuteContext(
			[waitParameters({ maxWaitMinutes: 1 })],
			[json(submitted, 202), ...pending],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'The report 120 did not complete in the max wait time',
		);
		expect(requests).toHaveLength(6);
		expect(vi.mocked(sleep).mock.calls.flat()).toEqual([2000, 4000, 8000, 16000, 30000]);
	});

	it('reads the report parameters from href when the fields are missing', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[waitParameters({ downloadReport: false })],
			[
				json(
					{
						'ia::result': {
							reportId: '7',
							status: 'submitted',
							href: '/services/reports/status?reportId=7&outputType=csv&outputLocation=cloud',
						},
					},
					202,
				),
				json(reportStatus('completed', { reportId: '7', outputLocation: 'cloud' })),
			],
		);
		await node.execute.call(ctx);
		expect(requests[1].qs).toEqual({ reportId: '7', outputType: 'csv', outputLocation: 'cloud' });
	});

	it('does not wait when the option is off', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[base(TRIAL_BALANCE, { serviceFields: trialBalanceFields })],
			[json(submitted, 202)],
		);
		await node.execute.call(ctx);
		expect(requests).toHaveLength(1);
	});
});

describe('Service response helpers', () => {
	it('parses JSON bodies and keeps other bodies as files', () => {
		expect(parseServiceResponse({ statusCode: 200, headers: {}, body: { a: 1 } })).toEqual({
			json: { a: 1 },
		});
		expect(
			parseServiceResponse({ statusCode: 200, headers: {}, body: Buffer.from('{"a": 1}') }),
		).toEqual({ json: { a: 1 } });
		const file = parseServiceResponse({
			statusCode: 200,
			headers: { 'content-type': 'application/pdf' },
			body: Buffer.from('%PDF'),
		});
		expect(file).toMatchObject({ mimeType: 'application/pdf' });
	});

	it('reads the file name of Content-Disposition', () => {
		const fileName = (disposition: string) =>
			(
				parseServiceResponse({
					statusCode: 200,
					headers: { 'content-type': 'text/csv', 'content-disposition': disposition },
					body: Buffer.from('a,b'),
				}) as { fileName?: string }
			).fileName;
		expect(fileName("attachment; filename*=UTF-8''report%20one.csv")).toBe('report one.csv');
		expect(fileName('attachment; filename="report%E0%A4%A.csv"')).toBe('report%E0%A4%A.csv');
	});

	it('builds the output items', () => {
		expect(toServiceItems({}, true)).toEqual([{ success: true }]);
		expect(toServiceItems({ 'ia::result': ['a'] }, true)).toEqual([{ value: 'a' }]);
		expect(toServiceItems({ 'ia::result': 'text' }, true)).toEqual([{ result: 'text' }]);
		expect(toServiceItems({ other: 1 }, true)).toEqual([{ other: 1 }]);
	});
});
