import type { IDataObject } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import {
	searchPaymentBankAccounts,
	searchPaymentBills,
	searchPaymentInvoices,
} from '../../nodes/SageIntacct/methods/paymentSearch';
import { clearRestRecordSearchCache } from '../../nodes/SageIntacct/methods/restRecordSearch';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import {
	apiError,
	createRestExecuteContext,
	createRestLoadOptionsContext,
	ok,
	queryPage,
} from './rest-context';

beforeEach(() => clearRestRecordSearchCache());

const node = new SageIntacct();

const receive = {
	authentication: 'oAuth2',
	resource: 'payment',
	operation: 'receivePayment',
	paymentCustomer: { __rl: true, mode: 'id', value: 'C-0001' },
	paymentAmount: 250,
	paymentDate: '2026-04-30T00:00:00',
	paymentMethod: 'printedCheck',
	paymentDepositTo: 'bankAccount',
	paymentBankAccount: { __rl: true, mode: 'list', value: 'BA-0001' },
	paymentApplyTo: 'oldestFirst',
	paymentOptions: {},
};

const pay = {
	authentication: 'oAuth2',
	resource: 'payment',
	operation: 'payBills',
	paymentVendor: { __rl: true, mode: 'list', value: '20' },
	paymentAmount: 150,
	paymentDate: '2026-04-30T00:00:00',
	paymentMethod: 'printedCheck',
	paymentBankAccount: { __rl: true, mode: 'id', value: 'BA-0001' },
	paymentApplyTo: 'oldestFirst',
	paymentOptions: {},
};

function invoice(key: string, due: string, dueDate: string, extra: IDataObject = {}): IDataObject {
	return {
		key,
		invoiceNumber: `INV-${key.padStart(4, '0')}`,
		invoiceDate: dueDate,
		dueDate,
		state: 'posted',
		totalTxnAmountDue: due,
		'paymentInformation.totalTxnAmountSelectedForPayment': '0.00',
		'currency.txnCurrency': 'USD',
		...extra,
	};
}

function bill(key: string, due: string, dueDate: string): IDataObject {
	return {
		key,
		billNumber: `BILL-${key.padStart(4, '0')}`,
		createdDate: dueDate,
		dueDate,
		state: 'partiallyPaid',
		totalTxnAmountDue: due,
		'paymentInformation.totalTxnAmountSelectedForPayment': null,
		'currency.txnCurrency': null,
	};
}

const created = (key: string, object = 'accounts-receivable/payment') =>
	ok({ 'ia::result': { key, id: key, href: `/objects/${object}/${key}` } }, 201);

describe('Payment: Receive Payment', () => {
	it('applies the amount to the oldest open invoices first with one query and one create', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[receive],
			[
				queryPage([
					invoice('12', '100.00', '2026-01-15'),
					invoice('11', '100.00', '2026-02-15'),
					invoice('13', '200.00', '2026-03-15'),
				]),
				created('500'),
			],
		);
		const [output] = await node.execute.call(ctx);

		expect(requests).toHaveLength(2);
		expect(requests[0]).toMatchObject({ method: 'POST', path: '/services/core/query' });
		expect(requests[0].body).toEqual({
			object: 'accounts-receivable/invoice',
			fields: [
				'key',
				'invoiceNumber',
				'invoiceDate',
				'dueDate',
				'state',
				'totalTxnAmountDue',
				'paymentInformation.totalTxnAmountSelectedForPayment',
				'currency.txnCurrency',
			],
			filters: [
				{ $eq: { 'customer.id': 'C-0001' } },
				{ $in: { state: ['posted', 'partiallyPaid'] } },
				{ $gt: { totalTxnAmountDue: '0' } },
			],
			filterExpression: '1 and 2 and 3',
			orderBy: [{ dueDate: 'asc' }, { key: 'asc' }],
			start: 1,
			size: 4000,
		});
		expect(requests[0].headers?.['Idempotency-Key']).toBeUndefined();

		expect(requests[1]).toMatchObject({
			method: 'POST',
			path: '/objects/accounts-receivable/payment',
		});
		expect(requests[1].headers?.['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
		expect(requests[1].body).toEqual({
			customer: { id: 'C-0001' },
			paymentMethod: 'printedCheck',
			paymentSummary: { receiptDate: '2026-04-30' },
			financialEntity: { id: 'BA-0001' },
			paymentDetails: [
				{ arInvoice: { key: '12' }, txnCurrency: { paymentAmount: '100.00' } },
				{ arInvoice: { key: '11' }, txnCurrency: { paymentAmount: '100.00' } },
				{ arInvoice: { key: '13' }, txnCurrency: { paymentAmount: '50.00' } },
			],
			txnCurrency: { currency: 'USD' },
		});

		expect(output).toEqual([
			{
				json: {
					key: '500',
					id: '500',
					href: '/objects/accounts-receivable/payment/500',
					amount: '250.00',
					appliedAmount: '250.00',
					unappliedAmount: '0.00',
					applied: [
						{ invoiceKey: '12', invoiceNumber: 'INV-0012', amount: '100.00' },
						{ invoiceKey: '11', invoiceNumber: 'INV-0011', amount: '100.00' },
						{ invoiceKey: '13', invoiceNumber: 'INV-0013', amount: '50.00' },
					],
					currency: 'USD',
				},
				pairedItem: { item: 0 },
			},
		]);
	});

	it('pays all open invoices when the amount is exact, and sorts by invoice date', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[
				{
					...receive,
					paymentCustomer: { __rl: true, mode: 'list', value: '7' },
					paymentAmount: 300,
					paymentDepositTo: 'undepositedFunds',
					paymentUndepositedAccount: { __rl: true, mode: 'id', value: '1000' },
					paymentOptions: {
						sortBy: 'documentDate',
						documentNumber: '1001',
						referenceNumber: 'REF-1',
						memo: 'Example payment',
					},
				},
			],
			[
				queryPage([
					invoice('2', '120.00', '2026-02-01', { invoiceDate: '2026-01-02' }),
					invoice('1', '180.00', '2026-01-01', { invoiceDate: '2026-01-05' }),
				]),
				created('501'),
			],
		);
		const [output] = await node.execute.call(ctx);
		const query = requests[0].body as IDataObject;
		expect(query.filters).toContainEqual({ $eq: { 'customer.key': '7' } });
		expect(query.orderBy).toEqual([{ invoiceDate: 'asc' }, { key: 'asc' }]);
		expect(requests[1].body).toMatchObject({
			customer: { key: '7' },
			undepositedGLAccount: { id: '1000' },
			documentNumber: '1001',
			referenceNumber: 'REF-1',
			description: 'Example payment',
			paymentDetails: [
				{ arInvoice: { key: '2' }, txnCurrency: { paymentAmount: '120.00' } },
				{ arInvoice: { key: '1' }, txnCurrency: { paymentAmount: '180.00' } },
			],
		});
		expect(requests[1].body).not.toHaveProperty('financialEntity');
		expect(output[0].json).toMatchObject({ appliedAmount: '300.00', unappliedAmount: '0.00' });
	});

	it('fails the item without a create when the amount is more than the open amount', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[{ ...receive, paymentAmount: 500 }],
			[queryPage([invoice('1', '100.00', '2026-01-01'), invoice('2', '200.00', '2026-02-01')])],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'The amount 500.00 is more than the open amount of the invoices. 200.00 is not applied.',
		);
		expect(requests).toHaveLength(1);
	});

	it('keeps the leftover as the overpayment amount', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[{ ...receive, paymentAmount: 500, paymentOptions: { leftover: 'keepUnapplied' } }],
			[queryPage([invoice('1', '100.00', '2026-01-01')]), created('502')],
		);
		const [output] = await node.execute.call(ctx);
		expect(requests[1].body).toMatchObject({
			overPaymentAmount: '400.00',
			paymentDetails: [{ arInvoice: { key: '1' }, txnCurrency: { paymentAmount: '100.00' } }],
		});
		expect(output[0].json).toMatchObject({
			amount: '500.00',
			appliedAmount: '100.00',
			unappliedAmount: '400.00',
		});
	});

	it('fails when the customer has no open invoices', async () => {
		const { ctx } = createRestExecuteContext([receive], [queryPage([])]);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'The customer has no open invoices to apply the amount to',
		);
	});

	it('does not count an amount that a draft payment already selected', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[{ ...receive, paymentAmount: 70 }],
			[
				queryPage([
					invoice('1', '100.00', '2026-01-01', {
						'paymentInformation.totalTxnAmountSelectedForPayment': '60.00',
					}),
					invoice('2', '100.00', '2026-02-01'),
				]),
				created('503'),
			],
		);
		await node.execute.call(ctx);
		expect((requests[1].body as IDataObject).paymentDetails).toEqual([
			{ arInvoice: { key: '1' }, txnCurrency: { paymentAmount: '40.00' } },
			{ arInvoice: { key: '2' }, txnCurrency: { paymentAmount: '30.00' } },
		]);
	});

	it('keeps cents exact for 0.1 + 0.2', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[{ ...receive, paymentAmount: 0.1 + 0.2 }],
			[
				queryPage([invoice('1', '0.10', '2026-01-01'), invoice('2', '0.20', '2026-02-01')]),
				created('504'),
			],
		);
		const [output] = await node.execute.call(ctx);
		expect((requests[1].body as IDataObject).paymentDetails).toEqual([
			{ arInvoice: { key: '1' }, txnCurrency: { paymentAmount: '0.10' } },
			{ arInvoice: { key: '2' }, txnCurrency: { paymentAmount: '0.20' } },
		]);
		expect(output[0].json).toMatchObject({ amount: '0.30', unappliedAmount: '0.00' });
	});

	it('rounds the amount to two decimals', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[{ ...receive, paymentAmount: 10.005 }],
			[queryPage([invoice('1', '50.00', '2026-01-01')]), created('505')],
		);
		await node.execute.call(ctx);
		expect((requests[1].body as IDataObject).paymentDetails).toEqual([
			{ arInvoice: { key: '1' }, txnCurrency: { paymentAmount: '10.01' } },
		]);
	});

	it('rejects an amount of 0 before it calls the API', async () => {
		const { ctx, requests } = createRestExecuteContext([{ ...receive, paymentAmount: 0.004 }], []);
		await expect(node.execute.call(ctx)).rejects.toThrow('The amount must be more than 0');
		expect(requests).toHaveLength(0);
	});

	it('applies the given amounts to specific invoices and the rest to rows without an amount', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[
				{
					...receive,
					paymentAmount: 150,
					paymentApplyTo: 'specific',
					paymentInvoices: {
						document: [
							{ record: { __rl: true, mode: 'number', value: 'INV-0003' }, amount: 0 },
							{ record: { __rl: true, mode: 'list', value: '1' }, amount: 25.5 },
						],
					},
				},
			],
			[
				queryPage([invoice('1', '100.00', '2026-01-01'), invoice('3', '300.00', '2026-03-01')]),
				created('506'),
			],
		);
		const [output] = await node.execute.call(ctx);
		const query = requests[0].body as IDataObject;
		expect(query.filters).toEqual([
			{ $eq: { 'customer.id': 'C-0001' } },
			{ $in: { state: ['posted', 'partiallyPaid'] } },
			{ $gt: { totalTxnAmountDue: '0' } },
			{ $in: { key: ['1'] } },
			{ $in: { invoiceNumber: ['INV-0003'] } },
		]);
		expect(query.filterExpression).toBe('1 and 2 and 3 and (4 or 5)');
		expect((requests[1].body as IDataObject).paymentDetails).toEqual([
			{ arInvoice: { key: '3' }, txnCurrency: { paymentAmount: '124.50' } },
			{ arInvoice: { key: '1' }, txnCurrency: { paymentAmount: '25.50' } },
		]);
		expect(output[0].json).toMatchObject({ appliedAmount: '150.00', unappliedAmount: '0.00' });
	});

	it('rejects a specific amount that is more than the open amount of the invoice', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[
				{
					...receive,
					paymentAmount: 150,
					paymentApplyTo: 'specific',
					paymentInvoices: {
						document: [{ record: { __rl: true, mode: 'key', value: '1' }, amount: 150 }],
					},
				},
			],
			[queryPage([invoice('1', '100.00', '2026-01-01')])],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'The amount 150.00 for invoice "INV-0001" is more than its open amount 100.00',
		);
		expect(requests).toHaveLength(1);
	});

	it('rejects a specific invoice that is not open', async () => {
		const { ctx } = createRestExecuteContext(
			[
				{
					...receive,
					paymentApplyTo: 'specific',
					paymentInvoices: { document: [{ record: { __rl: true, mode: 'key', value: '9' } }] },
				},
			],
			[queryPage([])],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'The invoice "9" (row 1) is not an open invoice of the customer',
		);
	});

	it('asks for the Currency option when the invoices have more than one currency', async () => {
		const { ctx } = createRestExecuteContext(
			[receive],
			[
				queryPage([
					invoice('1', '100.00', '2026-01-01'),
					invoice('2', '200.00', '2026-02-01', { 'currency.txnCurrency': 'EUR' }),
				]),
			],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow('more than one currency: USD, EUR');
	});

	it('uses only invoices of the Currency option', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[{ ...receive, paymentAmount: 50, paymentOptions: { currency: 'eur' } }],
			[
				queryPage([
					invoice('1', '100.00', '2026-01-01'),
					invoice('2', '200.00', '2026-02-01', { 'currency.txnCurrency': 'EUR' }),
				]),
				created('507'),
			],
		);
		await node.execute.call(ctx);
		expect(requests[1].body).toMatchObject({
			txnCurrency: { currency: 'EUR' },
			paymentDetails: [{ arInvoice: { key: '2' }, txnCurrency: { paymentAmount: '50.00' } }],
		});
	});

	it('merges Additional Fields (JSON) over the body', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[
				{
					...receive,
					paymentAmount: 10,
					paymentOptions: {
						additionalFieldsJson:
							'{"payerName": "Example Customer", "txnCurrency": {"currency": "CAD"}}',
					},
				},
			],
			[queryPage([invoice('1', '100.00', '2026-01-01')]), created('508')],
		);
		await node.execute.call(ctx);
		expect(requests[1].body).toMatchObject({
			payerName: 'Example Customer',
			txnCurrency: { currency: 'CAD' },
		});
	});

	it('continues with the next item when an item fails and Continue On Fail is on', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[{ ...receive, paymentAmount: 500 }, receive],
			[
				queryPage([invoice('1', '100.00', '2026-01-01')]),
				queryPage([invoice('1', '300.00', '2026-01-01')]),
				created('509'),
			],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(3);
		expect(output).toHaveLength(2);
		expect(output[0]).toMatchObject({
			json: { error: expect.stringContaining('400.00 is not applied') },
			pairedItem: { item: 0 },
		});
		expect(output[0].json.description).toContain('The node did not create a payment');
		expect(output[1]).toMatchObject({ json: { key: '509' }, pairedItem: { item: 1 } });
	});

	it('returns the API error of the create', async () => {
		const { ctx } = createRestExecuteContext(
			[receive],
			[
				queryPage([invoice('1', '300.00', '2026-01-01')]),
				apiError(400, 'invalidRequest', 'The bank account is not valid'),
			],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(output[0]).toMatchObject({
			json: { error: expect.stringContaining('The bank account is not valid') },
			pairedItem: { item: 0 },
		});
	});
});

describe('Payment: two items in one run', () => {
	const details = (body: unknown) =>
		((body as IDataObject).paymentDetails as IDataObject[]).map((line) => [
			(line.arInvoice as IDataObject).key,
			(line.txnCurrency as IDataObject).paymentAmount,
		]);

	it('does not apply an amount that an earlier item of the run paid', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[
				{ ...receive, paymentAmount: 100 },
				{ ...receive, paymentAmount: 30 },
			],
			[
				queryPage([invoice('1', '100.00', '2026-01-01')]),
				created('510'),
				queryPage([invoice('1', '100.00', '2026-01-01'), invoice('2', '50.00', '2026-02-01')]),
				created('511'),
			],
		);
		const [output] = await node.execute.call(ctx);
		expect(details(requests[1].body)).toEqual([['1', '100.00']]);
		expect(details(requests[3].body)).toEqual([['2', '30.00']]);
		expect(output[1].json.applied).toEqual([
			{ invoiceKey: '2', invoiceNumber: 'INV-0002', amount: '30.00' },
		]);
	});

	it('does not lower an open amount that Sage Intacct already lowered', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[
				{ ...receive, paymentAmount: 60 },
				{ ...receive, paymentAmount: 40 },
			],
			[
				queryPage([invoice('1', '100.00', '2026-01-01')]),
				created('512'),
				queryPage([invoice('1', '40.00', '2026-01-01')]),
				created('513'),
			],
		);
		await node.execute.call(ctx);
		expect(details(requests[3].body)).toEqual([['1', '40.00']]);
	});

	it('gives the amount back when the create of an earlier item surely failed', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[
				{ ...receive, paymentAmount: 100 },
				{ ...receive, paymentAmount: 30 },
			],
			[
				queryPage([invoice('1', '100.00', '2026-01-01')]),
				apiError(400, 'invalidRequest', 'The bank account is not valid'),
				queryPage([invoice('1', '100.00', '2026-01-01')]),
				created('514'),
			],
			{ continueOnFail: true },
		);
		await node.execute.call(ctx);
		expect(details(requests[3].body)).toEqual([['1', '30.00']]);
	});

	it('keeps the amount when Sage Intacct possibly created the earlier payment', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[
				{ ...receive, paymentAmount: 100 },
				{ ...receive, paymentAmount: 30 },
			],
			[
				queryPage([invoice('1', '100.00', '2026-01-01')]),
				ok('', 502),
				queryPage([invoice('1', '100.00', '2026-01-01'), invoice('2', '50.00', '2026-02-01')]),
				created('515'),
			],
			{ continueOnFail: true },
		);
		await node.execute.call(ctx);
		expect(details(requests[3].body)).toEqual([['2', '30.00']]);
	});

	it('starts each run with the open amounts of the query', async () => {
		const runOnce = async () => {
			const { ctx, requests } = createRestExecuteContext(
				[{ ...receive, paymentAmount: 100 }],
				[queryPage([invoice('1', '100.00', '2026-01-01')]), created('516')],
			);
			await node.execute.call(ctx);
			return details(requests[1].body);
		};
		expect(await runOnce()).toEqual([['1', '100.00']]);
		expect(await runOnce()).toEqual([['1', '100.00']]);
	});
});

describe('Payment: Additional Fields (JSON)', () => {
	it.each([
		['paymentDetails', receive, '{"paymentDetails": []}'],
		['overPaymentAmount', receive, '{"overPaymentAmount": "5.00"}'],
		['details', pay, '{"details": [], "memo": "x"}'],
	])('rejects %s before any request', async (field, item, json) => {
		const { ctx, requests } = createRestExecuteContext(
			[{ ...item, paymentOptions: { additionalFieldsJson: json } }],
			[],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(0);
		expect(output[0].json.error).toBe(`Additional Fields (JSON) cannot set ${field}`);
		expect(output[0].json.description).toContain('Use Apply To with Specific');
	});
});

describe('Payment: possibly written', () => {
	it('says that the payment possibly exists after a gateway error', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[receive],
			[queryPage([invoice('1', '300.00', '2026-01-01')]), ok('', 502)],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(2);
		expect(output[0].json).toMatchObject({
			error: expect.stringMatching(/^Sage Intacct possibly created the payment: /),
			description: expect.stringMatching(
				/^Sage Intacct may have done this write\. Check before you run the item again\. Look for the new payment of the customer in Sage Intacct\./,
			),
			possiblyWritten: true,
		});
	});

	it('says that the submit possibly ran after a connection reset', async () => {
		const { ctx } = createRestExecuteContext(
			[{ ...pay, paymentOptions: { submit: true } }],
			[
				queryPage([bill('31', '150.00', '2026-01-10')]),
				created('702', 'accounts-payable/payment'),
				() => {
					throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
				},
			],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(output[0].json.error).toContain(
			'The payment was created with key 702, and the submit action possibly ran',
		);
		expect(output[0].json.description).toMatch(
			/^Sage Intacct may have done this write\. Check before you run the item again\. Check the state of the payment with key 702\./,
		);
		expect(output[0].json.possiblyWritten).toBe(true);
	});
});

describe('Payment: Pay Bills', () => {
	it('pays the oldest open bills and submits the payment', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[{ ...pay, paymentOptions: { submit: true, referenceNumber: '2001', memo: 'Example' } }],
			[
				queryPage([bill('31', '100.00', '2026-01-10'), bill('32', '80.00', '2026-02-10')]),
				created('700', 'accounts-payable/payment'),
				ok({
					'ia::result': {
						key: '700',
						id: '700',
						href: '/objects/accounts-payable/payment/700',
						state: 'submitted',
					},
				}),
			],
		);
		const [output] = await node.execute.call(ctx);

		expect(requests).toHaveLength(3);
		const query = requests[0].body as IDataObject;
		expect(query.object).toBe('accounts-payable/bill');
		expect(query.fields).toContain('billNumber');
		expect(query.fields).toContain('createdDate');
		expect(query.filters).toEqual([
			{ $eq: { 'vendor.key': '20' } },
			{ $in: { state: ['posted', 'partiallyPaid'] } },
			{ $gt: { totalTxnAmountDue: '0' } },
			{ $eq: { isOnHold: false } },
		]);
		expect(query.filterExpression).toBe('1 and 2 and 3 and 4');

		expect(requests[1]).toMatchObject({
			method: 'POST',
			path: '/objects/accounts-payable/payment',
		});
		expect(requests[1].body).toEqual({
			vendor: { key: '20' },
			paymentMethod: 'printedCheck',
			paymentDate: '2026-04-30',
			financialEntity: { entityId: 'BA-0001' },
			details: [
				{ bill: { key: '31' }, txnCurrency: { paymentAmount: '100.00' } },
				{ bill: { key: '32' }, txnCurrency: { paymentAmount: '50.00' } },
			],
			documentNumber: '2001',
			description: 'Example',
		});

		expect(requests[2]).toMatchObject({
			method: 'POST',
			path: '/workflows/accounts-payable/payment/submit',
			body: { key: '700' },
		});
		expect(requests[2].headers?.['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
		expect(output[0].json).toEqual({
			key: '700',
			id: '700',
			href: '/objects/accounts-payable/payment/700',
			state: 'submitted',
			amount: '150.00',
			appliedAmount: '150.00',
			unappliedAmount: '0.00',
			applied: [
				{ billKey: '31', billNumber: 'BILL-0031', amount: '100.00' },
				{ billKey: '32', billNumber: 'BILL-0032', amount: '50.00' },
			],
		});
	});

	it('does not submit without the option', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[pay],
			[queryPage([bill('31', '150.00', '2026-01-10')]), created('701', 'accounts-payable/payment')],
		);
		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(2);
		expect(output[0].json).not.toHaveProperty('state');
	});

	it('always fails the item for a leftover amount', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[{ ...pay, paymentAmount: 200, paymentOptions: { leftover: 'keepUnapplied' } }],
			[queryPage([bill('31', '150.00', '2026-01-10')])],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow('50.00 is not applied');
		expect(requests).toHaveLength(1);
	});

	it('says the payment key when the create works but the submit fails', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[{ ...pay, paymentOptions: { submit: true } }],
			[
				queryPage([bill('31', '150.00', '2026-01-10')]),
				created('702', 'accounts-payable/payment'),
				apiError(400, 'invalidRequest', 'The payment cannot be submitted'),
			],
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(3);
		expect(output).toHaveLength(1);
		expect(output[0].pairedItem).toEqual({ item: 0 });
		expect(output[0].json.error).toContain(
			'The payment was created with key 702, but the submit action failed',
		);
		expect(output[0].json.error).toContain('The payment cannot be submitted');
		expect(output[0].json.description).toContain('Do not run the item again');
	});
});

describe('Payment pickers', () => {
	it('lists the open invoices of the selected customer', async () => {
		const { ctx, requests } = createRestLoadOptionsContext(
			{ ...receive, paymentCustomer: { __rl: true, mode: 'list', value: '7' } },
			[queryPage([{ key: '1', invoiceNumber: 'INV-0001' }])],
		);
		const page = await searchPaymentInvoices.call(ctx, 'INV');
		expect(page.results).toEqual([{ name: 'INV-0001', value: '1' }]);
		expect(requests[0].body).toMatchObject({
			object: 'accounts-receivable/invoice',
			fields: ['key', 'invoiceNumber'],
			filters: [
				{ $contains: { invoiceNumber: 'INV' } },
				{ $eq: { 'customer.key': '7' } },
				{ $in: { state: ['posted', 'partiallyPaid'] } },
				{ $gt: { totalTxnAmountDue: '0' } },
			],
			filterExpression: '1 and 2 and 3 and 4',
		});
	});

	it('lists open bills without a vendor filter when the vendor is an expression', async () => {
		const { ctx, requests } = createRestLoadOptionsContext(
			{ ...pay, paymentVendor: { __rl: true, mode: 'id', value: '={{ $json.vendor }}' } },
			[queryPage([])],
		);
		await searchPaymentBills.call(ctx);
		expect((requests[0].body as IDataObject).filters).toEqual([
			{ $in: { state: ['posted', 'partiallyPaid'] } },
			{ $gt: { totalTxnAmountDue: '0' } },
			{ $eq: { isOnHold: false } },
		]);
		expect((requests[0].body as IDataObject).filterExpression).toBe('1 and 2 and 3');
	});

	it('gives the ID of a bank account', async () => {
		const { ctx } = createRestLoadOptionsContext(receive, [
			queryPage([{ key: '4', id: 'BA-0001' }]),
		]);
		const page = await searchPaymentBankAccounts.call(ctx);
		expect(page.results).toEqual([{ name: 'BA-0001', value: 'BA-0001' }]);
	});
});
