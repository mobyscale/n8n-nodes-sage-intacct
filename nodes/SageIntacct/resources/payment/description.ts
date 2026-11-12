import type { IDisplayOptions, INodeProperties, INodePropertyOptions } from 'n8n-workflow';

export const PAYMENT_RESOURCE = 'payment';
export const RECEIVE_PAYMENT = 'receivePayment';
export const PAY_BILLS = 'payBills';

const show = (operation: string, extra: IDisplayOptions['show'] = {}): IDisplayOptions => ({
	show: { resource: [PAYMENT_RESOURCE], operation: [operation], ...extra },
});

/** The values of `paymentMethod` of `accounts-receivable/payment` in the public OpenAPI spec. */
const AR_PAYMENT_METHODS: INodePropertyOptions[] = [
	{ name: 'Cash', value: 'cash' },
	{ name: 'Credit Card', value: 'creditCard' },
	{ name: 'EFT', value: 'eft' },
	{ name: 'Online ACH Debit', value: 'onlineAchDebit' },
	{ name: 'Online Charge Card', value: 'onlineChargeCard' },
	{ name: 'Payment Acceptance Service', value: 'paymentAcceptanceService' },
	{ name: 'Printed Check', value: 'printedCheck' },
];

/**
 * The spec has no list of values for `paymentMethod` of `accounts-payable/payment`. These are the
 * values of `accounts-payable/advance`. The create example of the AP payment uses `creditCard`.
 */
const AP_PAYMENT_METHODS: INodePropertyOptions[] = [
	{ name: 'ACH', value: 'ach' },
	{ name: 'Cash', value: 'cash' },
	{ name: 'Credit Card', value: 'creditCard' },
	{ name: 'EFT', value: 'eft' },
	{ name: 'Printed Check', value: 'printedCheck' },
];

interface LocatorOptions {
	displayName: string;
	name: string;
	description: string;
	searchListMethod: string;
	listHint: string;
	/** The modes after From List. The list gives the key, except for accounts, where it gives the ID. */
	modes: Array<'key' | 'id' | 'number'>;
	idPlaceholder?: string;
	idHint?: string;
	/** The mode for the document number, for example of an invoice. */
	numberName?: string;
	numberPlaceholder?: string;
}

function recordLocator(options: LocatorOptions): INodeProperties {
	const shown = new Set<string>(['list', ...options.modes]);
	const locator: INodeProperties = {
		displayName: options.displayName,
		name: options.name,
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		description: options.description,
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				hint: options.listHint,
				typeOptions: { searchListMethod: options.searchListMethod, searchable: true },
			},
			{
				displayName: 'By Key',
				name: 'key',
				type: 'string',
				placeholder: 'e.g. 10',
				hint: 'The key of the record, a number that Sage Intacct assigns',
			},
			{
				displayName: 'By ID',
				name: 'id',
				type: 'string',
				placeholder: options.idPlaceholder,
				hint: options.idHint,
			},
			{
				displayName: options.numberName ?? 'By Number',
				name: 'number',
				type: 'string',
				placeholder: options.numberPlaceholder,
			},
		],
	};
	return { ...locator, modes: locator.modes?.filter((mode) => shown.has(mode.name)) };
}

const LIST_HINT = 'Each page of the list is one API transaction';

const customerLocator = recordLocator({
	displayName: 'Customer',
	name: 'paymentCustomer',
	description: 'The customer that pays',
	searchListMethod: 'searchPaymentCustomers',
	listHint: LIST_HINT,
	modes: ['key', 'id'],
	idPlaceholder: 'e.g. C-0001',
	idHint: 'The customer ID',
});

const vendorLocator = recordLocator({
	displayName: 'Vendor',
	name: 'paymentVendor',
	description: 'The vendor to pay',
	searchListMethod: 'searchPaymentVendors',
	listHint: LIST_HINT,
	modes: ['key', 'id'],
	idPlaceholder: 'e.g. V-0001',
	idHint: 'The vendor ID',
});

const bankAccountLocator = recordLocator({
	displayName: 'Bank Account',
	name: 'paymentBankAccount',
	description: 'The bank account of the payment',
	searchListMethod: 'searchPaymentBankAccounts',
	listHint: `The checking accounts. ${LIST_HINT}.`,
	modes: ['id'],
	idPlaceholder: 'e.g. BA-0001',
	idHint: 'The ID of a checking or savings account',
});

const undepositedAccountLocator = recordLocator({
	displayName: 'Undeposited Funds Account',
	name: 'paymentUndepositedAccount',
	description: 'The GL account for undeposited funds',
	searchListMethod: 'searchPaymentGlAccounts',
	listHint: `The GL accounts. ${LIST_HINT}.`,
	modes: ['id'],
	idPlaceholder: 'e.g. 1000',
	idHint: 'The GL account number',
});

const amountProperty: INodeProperties = {
	displayName: 'Amount',
	name: 'paymentAmount',
	type: 'number',
	required: true,
	default: 0,
	typeOptions: { minValue: 0, numberPrecision: 2 },
	description:
		'The total amount of the payment. The node rounds it to two decimals, half away from zero.',
};

const dateProperty: INodeProperties = {
	displayName: 'Payment Date',
	name: 'paymentDate',
	type: 'dateTime',
	required: true,
	default: '',
	description: 'The date of the payment. The node sends the date part only.',
};

const applyToInvoices: INodeProperties = {
	displayName: 'Apply To',
	name: 'paymentApplyTo',
	type: 'options',
	noDataExpression: true,
	options: [
		{
			name: 'Oldest Open Invoices First',
			value: 'oldestFirst',
			description: 'Apply the amount to the open invoices from the oldest to the newest',
		},
		{
			name: 'Specific Invoices',
			value: 'specific',
			description: 'Apply the amount to the invoices that you select',
		},
	],
	default: 'oldestFirst',
};

const applyToBills: INodeProperties = {
	displayName: 'Apply To',
	name: 'paymentApplyTo',
	type: 'options',
	noDataExpression: true,
	options: [
		{
			name: 'Oldest Open Bills First',
			value: 'oldestFirst',
			description: 'Apply the amount to the open bills from the oldest to the newest',
		},
		{
			name: 'Specific Bills',
			value: 'specific',
			description: 'Apply the amount to the bills that you select',
		},
	],
	default: 'oldestFirst',
};

function documentsProperty(
	name: string,
	singular: string,
	plural: string,
	locator: INodeProperties,
): INodeProperties {
	return {
		displayName: plural,
		name,
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		placeholder: `Add ${singular}`,
		default: {},
		required: true,
		options: [
			{
				displayName: singular,
				name: 'document',
				values: [
					locator,
					{
						displayName: 'Amount',
						name: 'amount',
						type: 'number',
						default: 0,
						typeOptions: { minValue: 0, numberPrecision: 2 },
						description: `The amount to apply to this ${singular.toLowerCase()}. It must not be more than the open amount. With 0, the node applies the rest of the payment amount, up to the open amount.`,
					},
				],
			},
		],
	};
}

const invoiceLocator = recordLocator({
	displayName: 'Invoice',
	name: 'record',
	description: 'An open invoice of the customer',
	searchListMethod: 'searchPaymentInvoices',
	listHint: `The open invoices of the customer. ${LIST_HINT}.`,
	modes: ['key', 'number'],
	numberName: 'By Invoice Number',
	numberPlaceholder: 'e.g. INV-0001',
});

const billLocator = recordLocator({
	displayName: 'Bill',
	name: 'record',
	description: 'An open bill of the vendor',
	searchListMethod: 'searchPaymentBills',
	listHint: `The open bills of the vendor. ${LIST_HINT}.`,
	modes: ['key', 'number'],
	numberName: 'By Bill Number',
	numberPlaceholder: 'e.g. BILL-0001',
});

const additionalFieldsOption: INodeProperties = {
	displayName: 'Additional Fields (JSON)',
	name: 'additionalFieldsJson',
	type: 'json',
	default: '{}',
	description:
		'More fields of the payment as a JSON object. The values merge over the fields that the node sets. The JSON cannot set the detail lines (paymentDetails or details) or overPaymentAmount, because the node sets them from the applied amounts.',
};

const currencyOption: INodeProperties = {
	displayName: 'Currency',
	name: 'currency',
	type: 'string',
	default: '',
	placeholder: 'e.g. USD',
	description:
		'The transaction currency of the payment. The node uses only documents in this currency. If empty, the node uses the currency of the documents.',
};

const memoOption: INodeProperties = {
	displayName: 'Memo',
	name: 'memo',
	type: 'string',
	default: '',
	description: 'A memo or note for the payment',
};

function sortOption(dateName: string): INodeProperties {
	return {
		displayName: 'Sort Oldest By',
		name: 'sortBy',
		type: 'options',
		options: [
			{ name: 'Due Date', value: 'dueDate' },
			{ name: dateName, value: 'documentDate' },
		],
		default: 'dueDate',
		description: 'The date that sets the order of the open documents',
		displayOptions: { show: { '/paymentApplyTo': ['oldestFirst'] } },
	};
}

const receiveProperties: INodeProperties[] = [
	{ ...customerLocator, displayOptions: show(RECEIVE_PAYMENT) },
	{ ...amountProperty, displayOptions: show(RECEIVE_PAYMENT) },
	{ ...dateProperty, displayOptions: show(RECEIVE_PAYMENT) },
	{
		displayName: 'Payment Method',
		name: 'paymentMethod',
		type: 'options',
		options: AR_PAYMENT_METHODS,
		default: 'printedCheck',
		description: 'How the customer paid',
		displayOptions: show(RECEIVE_PAYMENT),
	},
	{
		displayName: 'Deposit To',
		name: 'paymentDepositTo',
		type: 'options',
		options: [
			{
				name: 'Bank Account',
				value: 'bankAccount',
				description: 'Deposit the payment in a bank account',
			},
			{
				name: 'Undeposited Funds Account',
				value: 'undepositedFunds',
				description: 'Put the payment in a GL account for undeposited funds. Deposit it later.',
			},
		],
		default: 'bankAccount',
		displayOptions: show(RECEIVE_PAYMENT),
	},
	{
		...bankAccountLocator,
		displayOptions: show(RECEIVE_PAYMENT, { paymentDepositTo: ['bankAccount'] }),
	},
	{
		...undepositedAccountLocator,
		displayOptions: show(RECEIVE_PAYMENT, { paymentDepositTo: ['undepositedFunds'] }),
	},
	{ ...applyToInvoices, displayOptions: show(RECEIVE_PAYMENT) },
	{
		...documentsProperty('paymentInvoices', 'Invoice', 'Invoices', invoiceLocator),
		displayOptions: show(RECEIVE_PAYMENT, { paymentApplyTo: ['specific'] }),
	},
	{
		displayName: 'Options',
		name: 'paymentOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(RECEIVE_PAYMENT),
		options: [
			additionalFieldsOption,
			currencyOption,
			{
				displayName: 'Document Number',
				name: 'documentNumber',
				type: 'string',
				default: '',
				placeholder: 'e.g. 1001',
				description: 'The document number of the payment, for example the check number',
			},
			{
				displayName: 'Leftover Amount',
				name: 'leftover',
				type: 'options',
				options: [
					{
						name: 'Fail the Item',
						value: 'fail',
						description: 'Do not create the payment when a part of the amount is not applied',
					},
					{
						name: 'Keep as Unapplied',
						value: 'keepUnapplied',
						description:
							'Create the payment and send the rest as the overpayment amount. Sage Intacct keeps it for later invoices.',
					},
				],
				default: 'fail',
				description:
					'What to do when the amount is more than the open amount of the invoices to apply it to',
			},
			memoOption,
			{
				displayName: 'Reference Number',
				name: 'referenceNumber',
				type: 'string',
				default: '',
				description: 'A reference number, for example a transaction number from the bank',
			},
			sortOption('Invoice Date'),
		],
	},
];

const payProperties: INodeProperties[] = [
	{ ...vendorLocator, displayOptions: show(PAY_BILLS) },
	{ ...amountProperty, displayOptions: show(PAY_BILLS) },
	{ ...dateProperty, displayOptions: show(PAY_BILLS) },
	{
		displayName: 'Payment Method',
		name: 'paymentMethod',
		type: 'options',
		options: AP_PAYMENT_METHODS,
		default: 'printedCheck',
		description:
			'How to pay the vendor. To send a value that the list does not show, use an expression.',
		displayOptions: show(PAY_BILLS),
	},
	{ ...bankAccountLocator, displayOptions: show(PAY_BILLS) },
	{ ...applyToBills, displayOptions: show(PAY_BILLS) },
	{
		...documentsProperty('paymentBills', 'Bill', 'Bills', billLocator),
		displayOptions: show(PAY_BILLS, { paymentApplyTo: ['specific'] }),
	},
	{
		displayName: 'Options',
		name: 'paymentOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(PAY_BILLS),
		options: [
			additionalFieldsOption,
			currencyOption,
			memoOption,
			{
				displayName: 'Reference Number',
				name: 'referenceNumber',
				type: 'string',
				default: '',
				placeholder: 'e.g. 1001',
				description:
					'The reference number of the payment, for example the check number. The node sends it as the document number.',
			},
			sortOption('Bill Date'),
			{
				displayName: 'Submit After Create',
				name: 'submit',
				type: 'boolean',
				default: false,
				description:
					'Whether to run the submit action after the create. Sage Intacct creates an AP payment as a draft. This is one more API transaction.',
			},
		],
	},
];

export function paymentDescription(): INodeProperties[] {
	return [
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			noDataExpression: true,
			displayOptions: { show: { resource: [PAYMENT_RESOURCE] } },
			options: [
				{
					name: 'Pay Bills',
					value: PAY_BILLS,
					description: 'Create an AP payment to a vendor and apply it to open bills',
					action: 'Pay bills',
				},
				{
					name: 'Receive Payment',
					value: RECEIVE_PAYMENT,
					description: 'Create an AR payment from a customer and apply it to open invoices',
					action: 'Receive a payment',
				},
			],
			default: RECEIVE_PAYMENT,
		},
		...receiveProperties,
		...payProperties,
	];
}
