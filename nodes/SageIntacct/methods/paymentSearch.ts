import type { IDataObject, ILoadOptionsFunctions, INodeListSearchResult } from 'n8n-workflow';

import { OPEN_STATES } from '../resources/payment/execute';
import { locatorMode, locatorValue } from '../shared/values';
import { searchObjectRecords } from './restRecordSearch';

const OPEN_FILTERS: IDataObject[] = [
	{ $in: { state: OPEN_STATES } },
	{ $gt: { totalTxnAmountDue: '0' } },
];

/** The filter for the selected customer or vendor, or nothing when it is not set or an expression. */
function partyFilter(ctx: ILoadOptionsFunctions, parameter: string, field: string): IDataObject[] {
	let raw: unknown;
	try {
		raw = ctx.getNodeParameter(parameter, '');
	} catch {
		return [];
	}
	const value = locatorValue(raw);
	if (!value || value.startsWith('=')) return [];
	const reference = locatorMode(raw) === 'id' ? 'id' : 'key';
	return [{ $eq: { [`${field}.${reference}`]: value } }];
}

export async function searchPaymentCustomers(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	return await searchObjectRecords(this, 'accounts-receivable/customer', filter, paginationToken);
}

export async function searchPaymentVendors(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	return await searchObjectRecords(this, 'accounts-payable/vendor', filter, paginationToken);
}

/** The payment sends the ID of the account, so the list gives the ID. */
export async function searchPaymentBankAccounts(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	return await searchObjectRecords(
		this,
		'cash-management/checking-account',
		filter,
		paginationToken,
		{ valueField: 'id' },
	);
}

export async function searchPaymentGlAccounts(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	return await searchObjectRecords(this, 'general-ledger/account', filter, paginationToken, {
		valueField: 'id',
	});
}

export async function searchPaymentInvoices(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	return await searchObjectRecords(this, 'accounts-receivable/invoice', filter, paginationToken, {
		fields: { idField: 'invoiceNumber' },
		filters: [...partyFilter(this, 'paymentCustomer', 'customer'), ...OPEN_FILTERS],
	});
}

export async function searchPaymentBills(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	return await searchObjectRecords(this, 'accounts-payable/bill', filter, paginationToken, {
		fields: { idField: 'billNumber' },
		filters: [
			...partyFilter(this, 'paymentVendor', 'vendor'),
			...OPEN_FILTERS,
			{ $eq: { isOnHold: false } },
		],
	});
}
