import type { IExecuteFunctions } from 'n8n-workflow';

import { formatCents } from '../../shared/money';
import type { Values } from '../../shared/values';
import type { OperationContext, OperationResult } from '../types';
import type { PaymentSide } from './execute';
import {
	buildDetails,
	createPayment,
	mergeAdditionalFields,
	paymentOutput,
	planPayment,
	readAccount,
	readPaymentDate,
	runPaymentAction,
} from './execute';

export const AR_SIDE: PaymentSide = {
	paymentPath: 'accounts-receivable/payment',
	documentPath: 'accounts-receivable/invoice',
	partyParameter: 'paymentCustomer',
	partyField: 'customer',
	partyLabel: 'customer',
	documentsParameter: 'paymentInvoices',
	documentLabel: 'invoice',
	numberField: 'invoiceNumber',
	documentDateField: 'invoiceDate',
	detailsField: 'paymentDetails',
	detailReference: 'arInvoice',
	openFilters: [],
	outputKey: 'invoiceKey',
	outputNumber: 'invoiceNumber',
};

export const AP_SIDE: PaymentSide = {
	paymentPath: 'accounts-payable/payment',
	documentPath: 'accounts-payable/bill',
	partyParameter: 'paymentVendor',
	partyField: 'vendor',
	partyLabel: 'vendor',
	documentsParameter: 'paymentBills',
	documentLabel: 'bill',
	numberField: 'billNumber',
	documentDateField: 'createdDate',
	detailsField: 'details',
	detailReference: 'bill',
	openFilters: [{ $eq: { isOnHold: false } }],
	outputKey: 'billKey',
	outputNumber: 'billNumber',
};

function setText(body: Values, field: string, value: unknown): void {
	const text = String(value ?? '').trim();
	if (text) body[field] = text;
}

/** Creates one AR payment for the customer and applies it to open invoices. */
export async function receivePayment(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const date = readPaymentDate(this, itemIndex);
	const undeposited = this.getNodeParameter('paymentDepositTo', itemIndex) === 'undepositedFunds';
	const account = undeposited
		? readAccount(this, 'paymentUndepositedAccount', 'undeposited funds account', itemIndex)
		: readAccount(this, 'paymentBankAccount', 'bank account', itemIndex);
	const plan = await planPayment(this, AR_SIDE, itemIndex, true);

	const body: Values = {
		customer: plan.party,
		paymentMethod: this.getNodeParameter('paymentMethod', itemIndex),
		paymentSummary: { receiptDate: date },
		[undeposited ? 'undepositedGLAccount' : 'financialEntity']: { id: account },
		[AR_SIDE.detailsField]: buildDetails(AR_SIDE, plan),
	};
	if (plan.currency) body.txnCurrency = { currency: plan.currency };
	if (plan.result.leftoverCents > 0) {
		body.overPaymentAmount = formatCents(plan.result.leftoverCents);
	}
	setText(body, 'documentNumber', plan.options.documentNumber);
	setText(body, 'referenceNumber', plan.options.referenceNumber);
	setText(body, 'description', plan.options.memo);

	const created = await createPayment(
		this,
		AR_SIDE,
		plan,
		mergeAdditionalFields(this, body, plan, itemIndex),
		itemIndex,
	);
	return paymentOutput(AR_SIDE, plan, created);
}

/** Creates one AP payment to the vendor for open bills, and can submit it. */
export async function payBills(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const date = readPaymentDate(this, itemIndex);
	const account = readAccount(this, 'paymentBankAccount', 'bank account', itemIndex);
	const plan = await planPayment(this, AP_SIDE, itemIndex, false);

	// The AP payment uses financialEntity.entityId. The spec marks financialEntity.id as deprecated.
	const body: Values = {
		vendor: plan.party,
		paymentMethod: this.getNodeParameter('paymentMethod', itemIndex),
		paymentDate: date,
		financialEntity: { entityId: account },
		[AP_SIDE.detailsField]: buildDetails(AP_SIDE, plan),
	};
	if (plan.currency) body.txnCurrency = { currency: plan.currency };
	setText(body, 'documentNumber', plan.options.referenceNumber);
	setText(body, 'description', plan.options.memo);

	const created = await createPayment(
		this,
		AP_SIDE,
		plan,
		mergeAdditionalFields(this, body, plan, itemIndex),
		itemIndex,
	);
	if (plan.options.submit !== true) return paymentOutput(AP_SIDE, plan, created);
	const submitted = await runPaymentAction(this, AP_SIDE, 'submit', String(created.key), itemIndex);
	return paymentOutput(AP_SIDE, plan, created, submitted.state ? { state: submitted.state } : {});
}
