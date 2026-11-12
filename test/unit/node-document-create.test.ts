import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import type { IDataObject } from 'n8n-workflow';

import { clearRestDiscoveryCache } from '../../nodes/SageIntacct/discovery/rest';
import {
	getRestDocumentHeaderFields,
	getRestDocumentLineFields,
} from '../../nodes/SageIntacct/methods/restDocumentMethods';
import { checkBalance, formatAmounts } from '../../nodes/SageIntacct/resources/document/create';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import type { SentRequest } from './rest-context';
import {
	createRestExecuteContext,
	createRestLoadOptionsContext,
	ok,
	queryPage,
} from './rest-context';

beforeEach(() => clearRestDiscoveryCache());

const node = new SageIntacct();
const INVOICE = 'accounts-receivable/invoice';
const JOURNAL_ENTRY = 'general-ledger/journal-entry';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const mapperValue = (value: IDataObject) => ({ mappingMode: 'defineBelow', value, schema: [] });

function row(
	object: string,
	group: string,
	header: IDataObject,
	line: IDataObject,
	options: IDataObject = {},
) {
	return {
		authentication: 'oAuth2',
		resource: 'document',
		operation: 'createFromRows',
		object,
		groupBy: group,
		documentHeaderFields: mapperValue(header),
		documentLineFields: mapperValue(line),
		restOptions: options,
	};
}

const invoiceRow = (group: string, amount: string, options: IDataObject = {}) =>
	row(
		INVOICE,
		group,
		{ 'customer.id': 'C-0001', invoiceDate: '2026-01-31', dueDate: '2026-02-28' },
		{ 'glAccount.id': '10.100', txnAmount: amount },
		options,
	);

const jeRow = (group: string, type: string, amount: string, account = '10.100', options = {}) =>
	row(
		JOURNAL_ENTRY,
		group,
		{ 'glJournal.id': 'GJ', postingDate: '2026-01-31' },
		{ 'glAccount.id': account, txnType: type, txnAmount: amount },
		options,
	);

const created = (key: string, path = INVOICE) => ({
	'ia::result': { key, href: `/objects/${path}/${key}` },
	'ia::status': 201,
});

const subRequests = (request: SentRequest) =>
	request.body as Array<{
		method: string;
		path: string;
		headers?: IDataObject;
		body?: IDataObject;
	}>;

const MODEL_PATH = '/services/core/model';
const money = { type: 'string', format: 'decimal-precision-2', readOnly: false };
const modelReply = (fields: IDataObject) => ok({ 'ia::result': { fields } });
/** The models of the header object and the line object, which the node reads before it writes. */
const models = [
	modelReply({ totalTxnAmount: { ...money, readOnly: true }, invoiceDate: { type: 'string' } }),
	modelReply({ txnAmount: money, memo: { type: 'string' } }),
];

/** Runs the node. `requests` has the requests without the model reads, `all` has all requests. */
async function run(
	parameters: Array<Record<string, unknown>>,
	responses: Parameters<typeof createRestExecuteContext>[1],
	options: Parameters<typeof createRestExecuteContext>[2] = {},
) {
	const { ctx, requests } = createRestExecuteContext(parameters, responses, options);
	const [output] = await node.execute.call(ctx);
	return {
		output,
		all: requests,
		requests: requests.filter((request) => request.path !== MODEL_PATH),
	};
}

describe('Document Create From Rows', () => {
	it('creates one document for each group with one line for each row', async () => {
		const { output, requests } = await run(
			[invoiceRow('INV-1', '10.00'), invoiceRow('INV-2', '5.00'), invoiceRow('INV-1', '20.00')],
			[...models, ok({ 'ia::result': [created('6'), created('7')] }, 207)],
		);
		expect(requests).toHaveLength(1);
		expect(requests[0].path).toBe('/services/core/composite');
		const header = {
			customer: { id: 'C-0001' },
			invoiceDate: '2026-01-31',
			dueDate: '2026-02-28',
		};
		const line = (amount: string) => ({ glAccount: { id: '10.100' }, txnAmount: amount });
		expect(subRequests(requests[0])).toEqual([
			{
				method: 'POST',
				path: `/objects/${INVOICE}`,
				headers: { 'Idempotency-Key': expect.stringMatching(UUID) },
				body: { ...header, lines: [line('10.00'), line('20.00')] },
			},
			{
				method: 'POST',
				path: `/objects/${INVOICE}`,
				headers: { 'Idempotency-Key': expect.stringMatching(UUID) },
				body: { ...header, lines: [line('5.00')] },
			},
		]);
		expect(output).toEqual([
			{
				json: { key: '6', href: `/objects/${INVOICE}/6` },
				pairedItem: [{ item: 0 }, { item: 2 }],
			},
			{ json: { key: '7', href: `/objects/${INVOICE}/7` }, pairedItem: [{ item: 1 }] },
		]);
	});

	it('takes the header from the first row and merges the JSON options', async () => {
		const first = invoiceRow('INV-1', '10.00', {
			additionalHeaderFieldsJson: '{"referenceNumber": "PO-1", "customer": {"key": "1"}}',
			additionalLineFieldsJson: { memo: 'First' },
		});
		const second = {
			...invoiceRow('INV-1', '20.00', { additionalLineFieldsJson: '{"memo": "Second"}' }),
			documentHeaderFields: mapperValue({ invoiceDate: '2026-12-31' }),
		};
		const { requests } = await run([first, second], [...models, ok(created('6'), 201)]);
		expect(requests[0]).toMatchObject({ method: 'POST', path: `/objects/${INVOICE}` });
		expect(requests[0].body).toEqual({
			customer: { id: 'C-0001', key: '1' },
			invoiceDate: '2026-01-31',
			dueDate: '2026-02-28',
			referenceNumber: 'PO-1',
			lines: [
				{ glAccount: { id: '10.100' }, txnAmount: '10.00', memo: 'First' },
				{ glAccount: { id: '10.100' }, txnAmount: '20.00', memo: 'Second' },
			],
		});
	});

	it('returns one item for each row with the Output option', async () => {
		const { output } = await run(
			[
				invoiceRow('INV-1', '10.00', { output: 'row' }),
				invoiceRow('INV-1', '20.00', { output: 'row' }),
			],
			[...models, ok(created('6'), 201)],
		);
		expect(output.map((item) => [item.json.key, item.pairedItem])).toEqual([
			['6', { item: 0 }],
			['6', { item: 1 }],
		]);
	});

	it('gives the error of a failed document to all its rows', async () => {
		const failed = {
			'ia::error': { code: 'invalidRequest', message: 'The customer is not valid' },
			'ia::status': 400,
		};
		const { output } = await run(
			[invoiceRow('INV-1', '10.00'), invoiceRow('INV-2', '5.00'), invoiceRow('INV-1', '20.00')],
			[...models, ok({ 'ia::result': [failed, created('7')] }, 207)],
			{ continueOnFail: true },
		);
		expect(output.map((item) => item.pairedItem)).toEqual([
			{ item: 0 },
			[{ item: 1 }],
			{ item: 2 },
		]);
		expect(output[0].json.error).toContain('invalidRequest');
		expect(output[2].json.error).toBe(output[0].json.error);
		expect(output[1].json.key).toBe('7');
	});

	it('marks all rows of the documents of a composite request after a gateway error', async () => {
		const { output, requests } = await run(
			[invoiceRow('INV-1', '10.00'), invoiceRow('INV-2', '5.00'), invoiceRow('INV-1', '20.00')],
			[...models, ok('', 502)],
			{ continueOnFail: true },
		);
		expect(requests).toHaveLength(1);
		expect(output.map((item) => item.json.possiblyWritten)).toEqual([true, true, true]);
		expect(output[0].json.description).toMatch(/^Sage Intacct may have done this write\./);
	});

	it('sends a document with a transaction definition to the typed path', async () => {
		const sales = (amount: string) =>
			row(
				'order-entry/document',
				'SO-1',
				{ 'customer.id': 'C-0001', txnDate: '2026-01-31' },
				{ 'item.id': 'I-0001', quantity: amount },
				{ documentName: 'Sales Invoice' },
			);
		const { requests } = await run([sales('1')], [...models, ok(created('8'), 201)]);
		expect(requests[0].path).toBe('/objects/order-entry/document::Sales%20Invoice');

		const { output } = await run([{ ...sales('1'), restOptions: {} }], [], {
			continueOnFail: true,
		});
		expect(output[0].json.error).toContain('does not support Create');
	});

	it('fails a row with an empty Group By value and continues with the others', async () => {
		const { output, requests } = await run(
			[invoiceRow('', '10.00'), invoiceRow('INV-1', '20.00')],
			[...models, ok(created('6'), 201)],
			{ continueOnFail: true },
		);
		expect(requests).toHaveLength(1);
		expect(output[0].json.error).toContain('Group By value of this row is empty');
		expect(output[1].json.key).toBe('6');
	});
});

describe('Document Create From Rows amounts', () => {
	it('sends the amount fields of the models as text with two decimals', async () => {
		const { output, all } = await run(
			[
				invoiceRow('INV-1', 10 as unknown as string, { additionalLineFieldsJson: '{"memo": 7}' }),
				invoiceRow('INV-1', '10.005'),
				invoiceRow('INV-1', (0.1 + 0.2) as unknown as string),
				invoiceRow('INV-1', 'ten'),
				invoiceRow('INV-2', '-3.1'),
			],
			[...models, ok({ 'ia::result': [created('6'), created('7')] }, 207)],
		);
		expect(all.map((request) => `${request.method} ${request.path}`)).toEqual([
			`GET ${MODEL_PATH}`,
			`GET ${MODEL_PATH}`,
			'POST /services/core/composite',
		]);
		expect(all[0].qs).toEqual({ name: INVOICE });
		expect(all[1].qs).toEqual({ name: 'accounts-receivable/invoice-line' });
		const bodies = subRequests(all[2]).map((request) => request.body as IDataObject);
		expect((bodies[0].lines as IDataObject[]).map((line) => line.txnAmount)).toEqual([
			'10.00',
			'10.01',
			'0.30',
			'ten',
		]);
		expect((bodies[0].lines as IDataObject[])[0].memo).toBe(7);
		expect((bodies[1].lines as IDataObject[])[0].txnAmount).toBe('-3.10');
		expect(output).toHaveLength(2);
	});

	it('checks the balance with the rounded amounts', async () => {
		const validate = { validateJournalEntry: true };
		const { requests } = await run(
			[
				jeRow('JE-1', 'debit', '10.005', '10.100', validate),
				jeRow('JE-1', 'credit', '10.01', '20.100', validate),
			],
			[...models, ok(created('9', JOURNAL_ENTRY), 201)],
		);
		expect(requests[0].body).toMatchObject({
			lines: [{ txnAmount: '10.01' }, { txnAmount: '10.01' }],
		});
	});

	it('fails the rows of a document when the node cannot read a model', async () => {
		const { output, requests } = await run(
			[invoiceRow('INV-1', '10.00')],
			[{ statusCode: 403, body: { 'ia::result': { 'ia::error': { code: 'forbidden' } } } }],
			{ continueOnFail: true },
		);
		expect(requests).toHaveLength(0);
		expect(output[0].json.error).toContain('forbidden');
	});

	it('changes only number values of the given fields', () => {
		expect(
			formatAmounts({ txnAmount: 5, baseAmount: '1e2', memo: 3, txnCurrency: null }, [
				'txnAmount',
				'baseAmount',
				'txnCurrency',
				'missing.amount',
			]),
		).toEqual({ txnAmount: '5.00', baseAmount: '100.00', memo: 3, txnCurrency: null });
	});
});

describe('Document Create From Rows checks', () => {
	it('checks that the debits and credits of each journal entry are equal before any create', async () => {
		const validate = { validateJournalEntry: true };
		const { output, requests } = await run(
			[
				jeRow('JE-1', 'debit', '100.10', '10.100', validate),
				jeRow('JE-1', 'credit', '100.10', '20.100', validate),
				jeRow('JE-2', 'debit', '50.00', '10.100', validate),
				jeRow('JE-2', 'credit', '40.00', '20.100', validate),
			],
			[...models, ok(created('9', JOURNAL_ENTRY), 201)],
			{ continueOnFail: true },
		);
		expect(requests).toHaveLength(1);
		expect(requests[0].body).toMatchObject({
			glJournal: { id: 'GJ' },
			lines: [
				{ txnType: 'debit', txnAmount: '100.10' },
				{ txnType: 'credit', txnAmount: '100.10' },
			],
		});
		expect(output[0]).toMatchObject({ json: { key: '9' }, pairedItem: [{ item: 0 }, { item: 1 }] });
		expect(output[1]).toEqual({
			json: {
				error: 'The journal entry is not valid',
				description: 'The debits (50.00) and the credits (40.00) are not equal',
			},
			pairedItem: { item: 2 },
		});
		expect(output[2].pairedItem).toEqual({ item: 3 });
	});

	it('checks that the accounts exist with one query before any create', async () => {
		const check = { checkAccountsExist: true };
		const { output, requests } = await run(
			[
				jeRow('JE-1', 'debit', '10', '10.100', check),
				jeRow('JE-1', 'credit', '10', '20.100', check),
				jeRow('JE-2', 'debit', '10', '10.100', check),
				jeRow('JE-2', 'credit', '10', '99.999', check),
			],
			[
				...models,
				queryPage([{ id: '10.100' }, { id: '20.100' }]),
				ok(created('9', JOURNAL_ENTRY), 201),
			],
			{ continueOnFail: true },
		);
		expect(requests.map((request) => request.path)).toEqual([
			'/services/core/query',
			`/objects/${JOURNAL_ENTRY}`,
		]);
		expect(requests[0].body).toMatchObject({
			object: 'general-ledger/account',
			fields: ['id'],
			filters: [{ $in: { id: ['10.100', '20.100', '99.999'] } }],
		});
		expect(output[0].json.key).toBe('9');
		expect(output[1].json).toEqual({
			error: 'The journal entry uses accounts that do not exist',
			description: 'Accounts: 99.999.',
		});
		expect(output[2].pairedItem).toEqual({ item: 3 });
	});

	it('rejects the checks for an object without debit and credit lines', async () => {
		const { output, requests } = await run(
			[invoiceRow('INV-1', '10.00', { validateJournalEntry: true })],
			[],
			{ continueOnFail: true },
		);
		expect(requests).toHaveLength(0);
		expect(output[0].json.error).toContain('have no debit and credit fields');
	});

	it('reports each wrong line and sums decimals exactly', () => {
		const balance = { typeField: 'txnType', amountField: 'txnAmount' };
		expect(
			checkBalance(
				[
					{ txnType: 'debit', txnAmount: '0.1' },
					{ txnType: 'debit', txnAmount: '0.2' },
					{ txnType: 'credit', txnAmount: '0.3' },
				],
				balance,
			),
		).toEqual([]);
		expect(
			checkBalance(
				[
					{ txnType: 'other', txnAmount: '1' },
					{ txnType: 'credit', txnAmount: 'ten' },
				],
				balance,
			),
		).toEqual(['Line 1: txnType must be debit or credit', 'Line 2: txnAmount is not a number']);
	});
});

describe('Document field mappers', () => {
	const model = (fields: IDataObject, refs: IDataObject = {}) =>
		ok({ 'ia::result': { fields, refs, lists: { lines: { apiObject: 'x' } } } });
	const writable = { type: 'string', readOnly: false };

	it('lists the header fields without the lines and the line fields without the header', async () => {
		const parameters = {
			resource: 'document',
			object: INVOICE,
			restOptions: { loadReferenceValues: false },
		};
		const header = createRestLoadOptionsContext(parameters, [
			model(
				{ key: { type: 'string', readOnly: true }, invoiceDate: { ...writable, format: 'date' } },
				{ customer: { apiObject: 'accounts-receivable/customer', fields: { id: writable } } },
			),
		]);
		const headerFields = await getRestDocumentHeaderFields.call(header.ctx);
		expect(header.requests[0].qs).toEqual({ name: INVOICE });
		expect(headerFields.fields.map((field) => [field.id, field.required])).toEqual([
			['invoiceDate', true],
			['customer.id', false],
		]);

		const line = createRestLoadOptionsContext(parameters, [
			model(
				{ txnAmount: writable, memo: writable },
				{
					invoice: { apiObject: INVOICE, fields: { key: writable, id: writable } },
					glAccount: { apiObject: 'general-ledger/account', fields: { id: writable } },
				},
			),
		]);
		const lineFields = await getRestDocumentLineFields.call(line.ctx);
		expect(line.requests[0].qs).toEqual({ name: 'accounts-receivable/invoice-line' });
		expect(lineFields.fields.map((field) => [field.id, field.required])).toEqual([
			['glAccount.id', true],
			['txnAmount', true],
			['memo', false],
		]);
	});

	it('asks for an object with lines first', async () => {
		const { ctx } = createRestLoadOptionsContext(
			{ resource: 'document', object: 'accounts-receivable/customer' },
			[],
		);
		expect((await getRestDocumentLineFields.call(ctx)).emptyFieldsNotice).toContain('with lines');
	});
});
