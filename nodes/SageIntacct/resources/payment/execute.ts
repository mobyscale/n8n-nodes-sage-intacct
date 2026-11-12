import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import {
	errorDetails,
	isPossiblyWritten,
	markPossiblyWritten,
	toNodeError,
} from '../../shared/errors';
import { formatCents, toCents } from '../../shared/money';
import { runQuery } from '../../shared/restQuery';
import type { Values } from '../../shared/values';
import {
	deepMerge,
	isPlainObject,
	locatorMode,
	locatorValue,
	parseJsonObject,
	toIsoDate,
} from '../../shared/values';
import { restRequest } from '../../transport/rest';
import type { AllocationResult, DocumentRequest, OpenDocument } from './allocate';
import { allocateInOrder, allocateSpecific, AllocationError, sortOldestFirst } from './allocate';

/** The fields that differ between an AR payment and an AP payment. */
export interface PaymentSide {
	paymentPath: string;
	documentPath: string;
	partyParameter: string;
	/** The reference field of the party on the payment and on the documents. */
	partyField: string;
	partyLabel: string;
	documentsParameter: string;
	documentLabel: string;
	numberField: string;
	documentDateField: string;
	detailsField: string;
	detailReference: string;
	/** Conditions that an open document must also match. */
	openFilters: IDataObject[];
	outputKey: string;
	outputNumber: string;
}

/** The states of an invoice or a bill that has an open amount, from the public OpenAPI spec. */
export const OPEN_STATES = ['posted', 'partiallyPaid'];

export interface PaymentPlan {
	party: IDataObject;
	amountCents: number;
	currency?: string;
	result: AllocationResult;
	options: Values;
	/** The parsed Additional Fields (JSON). */
	additionalFields: Values;
}

/**
 * The open amount that each document has left after the payments of earlier items of the same run.
 * The query can return an open amount that does not include these payments yet, so the node uses
 * the lower of the two amounts. The key is the run context, so the amounts end with the run.
 */
const leftInRun = new WeakMap<IExecuteFunctions, Map<string, number>>();

function amountsLeft(ctx: IExecuteFunctions): Map<string, number> {
	let amounts = leftInRun.get(ctx);
	if (!amounts) {
		amounts = new Map();
		leftInRun.set(ctx, amounts);
	}
	return amounts;
}

const documentId = (side: PaymentSide, key: string) => `${side.documentPath}|${key}`;

/** The fields that the node sets from the applied amounts. Additional Fields (JSON) cannot set them. */
function protectedFields(side: PaymentSide): string[] {
	return [side.detailsField, 'overPaymentAmount'];
}

function readAdditionalFields(
	ctx: IExecuteFunctions,
	side: PaymentSide,
	options: Values,
	itemIndex: number,
): Values {
	const extra = parseJsonObject(
		ctx,
		options.additionalFieldsJson,
		itemIndex,
		'Additional Fields (JSON)',
	);
	const blocked = protectedFields(side).filter((field) => field in extra);
	if (blocked.length > 0) {
		throw new NodeOperationError(
			ctx.getNode(),
			`Additional Fields (JSON) cannot set ${blocked.join(' or ')}`,
			{
				itemIndex,
				description: `The node sets ${protectedFields(side).join(' and ')} from the amounts that it applies, and the output shows these amounts. Use Apply To with Specific ${side.documentLabel === 'invoice' ? 'Invoices' : 'Bills'} and the row amounts to set the amount of each ${side.documentLabel}.`,
			},
		);
	}
	return extra;
}

interface PartyReference {
	field: 'key' | 'id';
	value: string;
}

function readParty(ctx: IExecuteFunctions, side: PaymentSide, itemIndex: number): PartyReference {
	const raw = ctx.getNodeParameter(side.partyParameter, itemIndex, '');
	const value = locatorValue(raw);
	if (!value) {
		throw new NodeOperationError(ctx.getNode(), `Select the ${side.partyLabel}`, { itemIndex });
	}
	return { field: locatorMode(raw) === 'id' ? 'id' : 'key', value };
}

function readAmount(ctx: IExecuteFunctions, itemIndex: number): number {
	const raw = ctx.getNodeParameter('paymentAmount', itemIndex, 0);
	const cents = toCents(raw);
	if (cents === undefined || cents <= 0) {
		throw new NodeOperationError(
			ctx.getNode(),
			`The amount must be more than 0, not "${String(raw)}"`,
			{ itemIndex },
		);
	}
	return cents;
}

export function readPaymentDate(ctx: IExecuteFunctions, itemIndex: number): string {
	const raw = ctx.getNodeParameter('paymentDate', itemIndex, '');
	const date = toIsoDate(raw);
	if (!date) {
		throw new NodeOperationError(ctx.getNode(), 'Set the payment date', { itemIndex });
	}
	return date;
}

/** The account of the payment. Throws when it is not set. */
export function readAccount(
	ctx: IExecuteFunctions,
	parameter: string,
	label: string,
	itemIndex: number,
): string {
	const value = locatorValue(ctx.getNodeParameter(parameter, itemIndex, ''));
	if (!value) throw new NodeOperationError(ctx.getNode(), `Select the ${label}`, { itemIndex });
	return value;
}

interface RequestRow {
	mode: 'key' | 'number';
	value: string;
	cents?: number;
	row: number;
}

function readRequestRows(
	ctx: IExecuteFunctions,
	side: PaymentSide,
	itemIndex: number,
): RequestRow[] {
	const raw = ctx.getNodeParameter(side.documentsParameter, itemIndex, {}) as IDataObject;
	const rows = Array.isArray(raw?.document) ? (raw.document as IDataObject[]) : [];
	if (rows.length === 0) {
		throw new NodeOperationError(ctx.getNode(), `Add at least one ${side.documentLabel}`, {
			itemIndex,
		});
	}
	return rows.map((row, index) => {
		const value = locatorValue(row.record);
		if (!value) {
			throw new NodeOperationError(
				ctx.getNode(),
				`Select the ${side.documentLabel} of row ${index + 1}`,
				{ itemIndex },
			);
		}
		const amount = row.amount ?? 0;
		const cents = toCents(amount);
		if (cents === undefined || cents < 0) {
			throw new NodeOperationError(
				ctx.getNode(),
				`The amount of row ${index + 1} is not valid: "${String(amount)}"`,
				{ itemIndex },
			);
		}
		return {
			mode: locatorMode(row.record) === 'number' ? 'number' : 'key',
			value,
			cents: cents > 0 ? cents : undefined,
			row: index + 1,
		};
	});
}

function toOpenDocument(record: IDataObject, side: PaymentSide, sortField: string): OpenDocument {
	const due = toCents(record.totalTxnAmountDue) ?? 0;
	const selected = toCents(record['paymentInformation.totalTxnAmountSelectedForPayment']) ?? 0;
	const currency = String(record['currency.txnCurrency'] ?? '').trim();
	return {
		key: String(record.key ?? ''),
		number: String(record[side.numberField] ?? '').trim(),
		sortDate: toIsoDate(record[sortField]),
		// An amount that a draft payment already selected is not open for a second payment.
		openCents: Math.max(0, due - Math.max(0, selected)),
		currency: currency || undefined,
	};
}

/**
 * Reads the open documents of the party with one query. For Specific, the query reads only the
 * documents of the rows.
 */
async function readOpenDocuments(
	ctx: IExecuteFunctions,
	side: PaymentSide,
	party: PartyReference,
	sortField: string,
	rows: RequestRow[] | undefined,
	itemIndex: number,
): Promise<OpenDocument[]> {
	const filters: IDataObject[] = [
		{ $eq: { [`${side.partyField}.${party.field}`]: party.value } },
		{ $in: { state: OPEN_STATES } },
		{ $gt: { totalTxnAmountDue: '0' } },
		...side.openFilters,
	];
	let filterExpression = filters.map((_, index) => index + 1).join(' and ');
	if (rows) {
		const keys = rows.filter((row) => row.mode === 'key').map((row) => row.value);
		const numbers = rows.filter((row) => row.mode === 'number').map((row) => row.value);
		const choices: IDataObject[] = [];
		if (keys.length > 0) choices.push({ $in: { key: [...new Set(keys)] } });
		if (numbers.length > 0) choices.push({ $in: { [side.numberField]: [...new Set(numbers)] } });
		const first = filters.length + 1;
		filters.push(...choices);
		const choice = choices.map((_, index) => first + index).join(' or ');
		filterExpression += choices.length > 1 ? ` and (${choice})` : ` and ${choice}`;
	}
	const records = await runQuery(
		ctx,
		{
			object: side.documentPath,
			fields: [
				'key',
				side.numberField,
				side.documentDateField,
				'dueDate',
				'state',
				'totalTxnAmountDue',
				'paymentInformation.totalTxnAmountSelectedForPayment',
				'currency.txnCurrency',
			],
			filters,
			filterExpression,
			orderBy: [{ [sortField]: 'asc' }, { key: 'asc' }],
		},
		{ itemIndex },
	);
	const left = amountsLeft(ctx);
	return records
		.map((record) => {
			const document = toOpenDocument(record, side, sortField);
			const cap = left.get(documentId(side, document.key));
			if (cap !== undefined) document.openCents = Math.min(document.openCents, cap);
			return document;
		})
		.filter((document) => document.key && document.openCents > 0);
}

function sameCurrency(document: OpenDocument, currency: string | undefined): boolean {
	return !currency || !document.currency || document.currency.toUpperCase() === currency;
}

function matchRows(
	side: PaymentSide,
	rows: RequestRow[],
	documents: OpenDocument[],
	currency: string | undefined,
): DocumentRequest[] {
	const used = new Set<string>();
	return rows.map((row) => {
		const matches = documents.filter((document) =>
			row.mode === 'key' ? document.key === row.value : document.number === row.value,
		);
		const name = `${side.documentLabel} "${row.value}" (row ${row.row})`;
		if (matches.length === 0) {
			throw new AllocationError(
				`The ${name} is not an open ${side.documentLabel} of the ${side.partyLabel}`,
				`The node reads only ${side.documentLabel}s with the state ${OPEN_STATES.join(' or ')} and an open amount. An earlier item of this run possibly paid all of the open amount.`,
			);
		}
		if (matches.length > 1) {
			throw new AllocationError(
				`More than one open ${side.documentLabel} has the number "${row.value}" (row ${row.row})`,
				'Select the record from the list or by key.',
			);
		}
		const [document] = matches;
		if (!sameCurrency(document, currency)) {
			throw new AllocationError(
				`The ${name} has the currency ${document.currency}, not ${currency}`,
			);
		}
		if (used.has(document.key)) {
			throw new AllocationError(`The ${name} is in the list more than one time`);
		}
		used.add(document.key);
		return { document, cents: row.cents };
	});
}

/** One currency for the payment: the Currency option, or the currency of the applied documents. */
function paymentCurrency(
	side: PaymentSide,
	result: AllocationResult,
	option: string | undefined,
): string | undefined {
	if (option) return option;
	const currencies = [
		...new Set(
			result.allocations
				.map((allocation) => allocation.document.currency?.toUpperCase())
				.filter((currency): currency is string => !!currency),
		),
	];
	if (currencies.length > 1) {
		throw new AllocationError(
			`The ${side.documentLabel}s to pay have more than one currency: ${currencies.join(', ')}`,
			'Set the Currency option to pay the documents of one currency.',
		);
	}
	return currencies[0];
}

/** Reads the parameters, reads the open documents with one query and applies the amount. */
export async function planPayment(
	ctx: IExecuteFunctions,
	side: PaymentSide,
	itemIndex: number,
	canKeepUnapplied: boolean,
): Promise<PaymentPlan> {
	const party = readParty(ctx, side, itemIndex);
	const amountCents = readAmount(ctx, itemIndex);
	const options = ctx.getNodeParameter('paymentOptions', itemIndex, {}) as Values;
	const additionalFields = readAdditionalFields(ctx, side, options, itemIndex);
	const currencyOption =
		String(options.currency ?? '')
			.trim()
			.toUpperCase() || undefined;
	const specific = ctx.getNodeParameter('paymentApplyTo', itemIndex, 'oldestFirst') === 'specific';
	const rows = specific ? readRequestRows(ctx, side, itemIndex) : undefined;
	const sortField = options.sortBy === 'documentDate' ? side.documentDateField : 'dueDate';

	const documents = await readOpenDocuments(ctx, side, party, sortField, rows, itemIndex);
	try {
		const result = rows
			? allocateSpecific(
					matchRows(side, rows, documents, currencyOption),
					amountCents,
					side.documentLabel,
				)
			: allocateInOrder(
					sortOldestFirst(documents.filter((document) => sameCurrency(document, currencyOption))),
					amountCents,
				);
		const leftover = canKeepUnapplied && options.leftover === 'keepUnapplied';
		if (result.leftoverCents > 0 && !leftover) {
			if (result.allocations.length === 0) {
				throw new AllocationError(
					`The ${side.partyLabel} has no open ${side.documentLabel}s to apply the amount to`,
					'The node did not create a payment.',
				);
			}
			const applied = amountCents - result.leftoverCents;
			throw new AllocationError(
				`The amount ${formatCents(amountCents)} is more than the open amount of the ${side.documentLabel}s. ${formatCents(result.leftoverCents)} is not applied.`,
				`The node can apply ${formatCents(applied)} to ${result.allocations.length} open ${side.documentLabel}(s). Lower the amount${canKeepUnapplied ? ', or set the Leftover Amount option to Keep as Unapplied' : ''}. The node did not create a payment.`,
			);
		}
		const currency = paymentCurrency(side, result, currencyOption);
		return {
			party: { [party.field]: party.value },
			amountCents,
			currency,
			result,
			options,
			additionalFields,
		};
	} catch (error) {
		if (error instanceof AllocationError) {
			throw new NodeOperationError(ctx.getNode(), error.message, {
				itemIndex,
				description: error.description,
			});
		}
		throw toNodeError(ctx.getNode(), error, itemIndex);
	}
}

/** The detail lines of the payment: one for each document, with the amount as decimal text. */
export function buildDetails(side: PaymentSide, plan: PaymentPlan): IDataObject[] {
	return plan.result.allocations.map(({ document, cents }) => ({
		[side.detailReference]: { key: document.key },
		txnCurrency: { paymentAmount: formatCents(cents) },
	}));
}

/** Merges Additional Fields (JSON) over the body of the node. */
export function mergeAdditionalFields(body: Values, plan: PaymentPlan): IDataObject {
	return deepMerge(body, plan.additionalFields) as IDataObject;
}

/**
 * Lowers the open amounts of the run by the amounts of the plan. Returns a function that undoes
 * this, for a create that surely failed.
 */
function holdAmounts(ctx: IExecuteFunctions, side: PaymentSide, plan: PaymentPlan): () => void {
	const left = amountsLeft(ctx);
	const before = new Map<string, number | undefined>();
	for (const { document, cents } of plan.result.allocations) {
		const id = documentId(side, document.key);
		before.set(id, left.get(id));
		left.set(id, document.openCents - cents);
	}
	return () => {
		for (const [id, value] of before) {
			if (value === undefined) left.delete(id);
			else left.set(id, value);
		}
	};
}

/**
 * Sends one POST for the payment. Each try of the request has the same Idempotency-Key. The applied
 * amounts stay held for the next items of the run, unless the create surely failed.
 */
export async function createPayment(
	ctx: IExecuteFunctions,
	side: PaymentSide,
	plan: PaymentPlan,
	body: IDataObject,
	itemIndex: number,
): Promise<IDataObject> {
	const release = holdAmounts(ctx, side, plan);
	let response: IDataObject;
	try {
		response = await restRequest.call(ctx, {
			method: 'POST',
			path: `/objects/${side.paymentPath}`,
			body,
			itemIndex,
		});
	} catch (error) {
		if (!isPossiblyWritten(error)) {
			release();
			throw toNodeError(ctx.getNode(), error, itemIndex);
		}
		const details = errorDetails(error);
		throw markPossiblyWritten(
			new NodeOperationError(
				ctx.getNode(),
				`Sage Intacct possibly created the payment: ${(error as Error).message}`,
				{
					itemIndex,
					description: `Look for the new payment of the ${side.partyLabel} in Sage Intacct. A second run can create a second payment.${details ? ` Error details: ${details}` : ''}`,
				},
			),
		);
	}
	const result = response['ia::result'];
	const created = isPlainObject(result) ? (result as IDataObject) : {};
	if (!created.key) {
		throw new NodeOperationError(
			ctx.getNode(),
			'Sage Intacct did not return the key of the new payment',
			{
				itemIndex,
				description:
					'Do not run the item again before you check the payments in Sage Intacct. A second run can create a second payment.',
			},
		);
	}
	return created;
}

/** Runs a workflow action on the new payment. A failure says the payment key. */
export async function runPaymentAction(
	ctx: IExecuteFunctions,
	side: PaymentSide,
	action: string,
	key: string,
	itemIndex: number,
): Promise<IDataObject> {
	try {
		const response = await restRequest.call(ctx, {
			method: 'POST',
			path: `/workflows/${side.paymentPath}/${action}`,
			body: { key },
			itemIndex,
		});
		const result = response['ia::result'];
		return isPlainObject(result) ? (result as IDataObject) : {};
	} catch (error) {
		const cause = toNodeError(ctx.getNode(), error, itemIndex);
		const runAction = `Do not run the item again, because that creates a second payment. Run the ${action} action on the payment with key ${key} instead, for example with the Run Action operation of the ${side.paymentPath} object.`;
		if (isPossiblyWritten(cause)) {
			throw markPossiblyWritten(
				new NodeOperationError(
					ctx.getNode(),
					`The payment was created with key ${key}, and the ${action} action possibly ran: ${cause.message}`,
					{
						itemIndex,
						description: [
							`Check the state of the payment with key ${key}. If the ${action} action did not run: ${runAction}`,
							errorDetails(cause),
						]
							.filter(Boolean)
							.join('\n'),
					},
				),
			);
		}
		throw new NodeOperationError(
			ctx.getNode(),
			`The payment was created with key ${key}, but the ${action} action failed: ${cause.message}`,
			{
				itemIndex,
				description: [cause.description, runAction].filter(Boolean).join('\n'),
			},
		);
	}
}

export function paymentOutput(
	side: PaymentSide,
	plan: PaymentPlan,
	created: IDataObject,
	extra: IDataObject = {},
): IDataObject {
	const applied = plan.amountCents - plan.result.leftoverCents;
	const output: IDataObject = {
		key: created.key,
		id: created.id ?? created.key,
		href: created.href,
		...extra,
		amount: formatCents(plan.amountCents),
		appliedAmount: formatCents(applied),
		unappliedAmount: formatCents(plan.result.leftoverCents),
		applied: plan.result.allocations.map(({ document, cents }) => ({
			[side.outputKey]: document.key,
			[side.outputNumber]: document.number,
			amount: formatCents(cents),
		})),
	};
	if (plan.currency) output.currency = plan.currency;
	return output;
}
