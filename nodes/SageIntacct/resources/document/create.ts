import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import type { CatalogLineBalance } from '../../catalog';
import { getObjectModel } from '../../discovery/rest';
import { chunk } from '../../shared/bulk';
import { formatCents, toCents } from '../../shared/money';
import { MAX_QUERY_SIZE, runQuery } from '../../shared/restQuery';
import { expandDotted, readMapperValues } from '../../shared/restValues';
import type { Values } from '../../shared/values';
import { deepMerge, isPlainObject, parseJsonObject } from '../../shared/values';
import { ExecutionItems } from '../../shared/utils';
import type { PreparedWrite } from '../rest/bulk';
import { prepareWrite, readRestBatchSize, sendWrites } from '../rest/bulk';
import { objectPath } from '../rest/operations';
import type { BulkItemOutcome, BulkOperationContext } from '../types';
import type { DocumentTarget } from './lines';
import { getDocumentTarget } from './lines';

export const HEADER_MAPPER = 'documentHeaderFields';
export const LINE_MAPPER = 'documentLineFields';
const ACCOUNT_OBJECT = 'general-ledger/account';
const MONEY_FORMAT = 'decimal-precision-2';

interface CreateOptions {
	additionalHeaderFieldsJson?: unknown;
	additionalLineFieldsJson?: unknown;
	checkAccountsExist?: boolean;
	documentName?: string;
	output?: 'document' | 'row';
	validateJournalEntry?: boolean;
}

interface PreparedDocument {
	rows: number[];
	target: DocumentTarget;
	lines: IDataObject[];
	write: PreparedWrite;
}

function readOptions(ctx: IExecuteFunctions, itemIndex: number): CreateOptions {
	return ctx.getNodeParameter('restOptions', itemIndex, {}) as CreateOptions;
}

function readGroupKey(ctx: IExecuteFunctions, itemIndex: number): string {
	const raw = ctx.getNodeParameter('groupBy', itemIndex, '');
	const key = typeof raw === 'object' && raw !== null ? JSON.stringify(raw) : String(raw ?? '');
	if (!key.trim()) {
		throw new NodeOperationError(ctx.getNode(), 'The Group By value of this row is empty', {
			itemIndex,
			description: 'Use an expression that gives the same value for all rows of one document.',
		});
	}
	return key;
}

/** Mapper values with dotted IDs as nested objects, and the JSON option merged over them. */
function readValues(
	ctx: IExecuteFunctions,
	itemIndex: number,
	mapper: string,
	json: unknown,
	parameter: string,
): IDataObject {
	let values: Values;
	try {
		values = expandDotted(readMapperValues(ctx, itemIndex, mapper));
	} catch (error) {
		throw new NodeOperationError(ctx.getNode(), (error as Error).message, { itemIndex });
	}
	return deepMerge(values, parseJsonObject(ctx, json ?? '{}', itemIndex, parameter)) as IDataObject;
}

function getPath(record: IDataObject, path: string): unknown {
	let node: unknown = record;
	for (const part of path.split('.')) {
		if (!isPlainObject(node)) return undefined;
		node = node[part];
	}
	return node;
}

/** The object that holds the last part of a dotted path, when it exists. */
function parentOf(record: IDataObject, parts: string[]): IDataObject | undefined {
	let node: unknown = record;
	for (const part of parts) {
		if (!isPlainObject(node)) return undefined;
		node = node[part];
	}
	return isPlainObject(node) ? (node as IDataObject) : undefined;
}

/** The fields of the model that the REST API sends as amounts with two decimals. */
async function moneyFields(
	ctx: IExecuteFunctions,
	path: string,
	itemIndex: number,
): Promise<string[]> {
	const model = await getObjectModel(ctx, path, itemIndex);
	return model.fields.filter((field) => field.format === MONEY_FORMAT).map((field) => field.path);
}

/**
 * Sets each amount field as text with two decimals, rounded half away from zero. Values that are
 * not numbers stay, so Sage Intacct gives its own error for them.
 */
export function formatAmounts(record: IDataObject, paths: string[]): IDataObject {
	for (const path of paths) {
		const parts = path.split('.');
		const name = parts.pop() ?? path;
		const parent = parentOf(record, parts);
		const cents = parent ? toCents(parent[name]) : undefined;
		if (parent && cents !== undefined) parent[name] = formatCents(cents);
	}
	return record;
}

/** The problems of the debit and credit lines of one document. An empty list means no problem. */
export function checkBalance(lines: IDataObject[], balance: CatalogLineBalance): string[] {
	const problems: string[] = [];
	const totals = { debit: 0, credit: 0 };
	lines.forEach((line, index) => {
		const type = getPath(line, balance.typeField);
		const amount = toCents(getPath(line, balance.amountField));
		if (type !== 'debit' && type !== 'credit') {
			problems.push(`Line ${index + 1}: ${balance.typeField} must be debit or credit`);
		} else if (amount === undefined) {
			problems.push(`Line ${index + 1}: ${balance.amountField} is not a number`);
		} else {
			totals[type] += amount;
		}
	});
	if (problems.length === 0 && totals.debit !== totals.credit) {
		problems.push(
			`The debits (${formatCents(totals.debit)}) and the credits (${formatCents(totals.credit)}) are not equal`,
		);
	}
	return problems;
}

async function prepareDocument(
	ctx: IExecuteFunctions,
	rows: number[],
	options: CreateOptions,
): Promise<PreparedDocument> {
	const first = rows[0];
	const target = getDocumentTarget(ctx, first);
	const groupOptions = readOptions(ctx, first);
	const documentName = String(groupOptions.documentName ?? '').trim();
	if (!documentName && !target.catalog.operations.includes('create')) {
		throw new NodeOperationError(
			ctx.getNode(),
			`The object "${target.catalog.name}" (${target.path}) does not support Create`,
			{
				itemIndex: first,
				description:
					'An order entry, purchasing or inventory control document needs its transaction definition. Set the Transaction Definition option, for example Sales Invoice.',
			},
		);
	}
	const balance = target.lines.balance;
	if ((options.validateJournalEntry || options.checkAccountsExist) && !balance) {
		throw new NodeOperationError(
			ctx.getNode(),
			`The lines of ${target.path} have no debit and credit fields`,
			{
				itemIndex: first,
				description:
					'Turn off Validate Journal Entry and Check Accounts Exist for this object, for example use general-ledger/journal-entry.',
			},
		);
	}

	const headerMoney = await moneyFields(ctx, target.path, first);
	const lineMoney = await moneyFields(ctx, target.lines.object, first);
	const header = readValues(
		ctx,
		first,
		HEADER_MAPPER,
		groupOptions.additionalHeaderFieldsJson,
		'Additional Header Fields (JSON)',
	);
	formatAmounts(header, headerMoney);
	const lines = rows.map((row) => {
		const line = readValues(
			ctx,
			row,
			LINE_MAPPER,
			readOptions(ctx, row).additionalLineFieldsJson,
			'Additional Line Fields (JSON)',
		);
		if (Object.keys(line).length === 0) {
			throw new NodeOperationError(ctx.getNode(), 'Set at least one line field for each row', {
				itemIndex: row,
			});
		}
		return formatAmounts(line, lineMoney);
	});

	if (options.validateJournalEntry && balance) {
		const problems = checkBalance(lines, balance);
		if (problems.length > 0) {
			throw new NodeOperationError(ctx.getNode(), 'The journal entry is not valid', {
				itemIndex: first,
				description: problems.join('. '),
			});
		}
	}

	const path = documentName ? `${target.path}::${encodeURIComponent(documentName)}` : target.path;
	const body = { ...header, [target.lines.field]: lines };
	return {
		rows,
		target,
		lines,
		write: prepareWrite(
			first,
			{ method: 'POST', path: objectPath(path), body },
			{ path, fullRecord: false, output: (result) => result },
		),
	};
}

/** Account IDs that the query service does not find, with one query for each 4000 IDs. */
async function findMissingAccounts(
	ctx: IExecuteFunctions,
	ids: string[],
	itemIndex: number,
): Promise<Set<string>> {
	const missing = new Set(ids);
	for (const part of chunk([...missing], MAX_QUERY_SIZE)) {
		const records = await runQuery(
			ctx,
			{ object: ACCOUNT_OBJECT, fields: ['id'], filters: [{ $in: { id: part } }] },
			{ itemIndex },
		);
		for (const record of records) missing.delete(String(record.id ?? ''));
	}
	return missing;
}

function accountIdsOf(document: PreparedDocument): string[] {
	const field = document.target.lines.balance?.accountField;
	if (!field) return [];
	const ids = document.lines
		.map((line) => getPath(line, field))
		.filter((value) => value !== undefined && value !== null && String(value).trim() !== '')
		.map((value) => String(value).trim());
	return [...new Set(ids)];
}

/**
 * Creates one document for each group of input rows. The header comes from the first row of the
 * group, and each row gives one line. All checks run before the first create request.
 */
export async function createFromRows(
	this: IExecuteFunctions,
	{ itemIndexes }: BulkOperationContext,
): Promise<BulkItemOutcome[]> {
	const outcomes: BulkItemOutcome[] = [];
	const fail = (rows: number[], error: unknown) => {
		for (const itemIndex of rows) outcomes.push({ itemIndex, error });
	};

	const groups = new Map<string, number[]>();
	for (const itemIndex of itemIndexes) {
		try {
			const key = readGroupKey(this, itemIndex);
			const rows = groups.get(key);
			if (rows) rows.push(itemIndex);
			else groups.set(key, [itemIndex]);
		} catch (error) {
			fail([itemIndex], error);
		}
	}
	if (groups.size === 0) return outcomes;

	const firstRow = [...groups.values()][0][0];
	const options = readOptions(this, firstRow);
	let documents: PreparedDocument[] = [];
	for (const rows of groups.values()) {
		try {
			documents.push(await prepareDocument(this, rows, options));
		} catch (error) {
			fail(rows, error);
		}
	}

	if (options.checkAccountsExist && documents.length > 0) {
		const ids = [...new Set(documents.flatMap(accountIdsOf))];
		let missing = new Set<string>();
		try {
			if (ids.length > 0) missing = await findMissingAccounts(this, ids, documents[0].rows[0]);
		} catch (error) {
			for (const document of documents) fail(document.rows, error);
			documents = [];
		}
		documents = documents.filter((document) => {
			const unknown = accountIdsOf(document).filter((id) => missing.has(id));
			if (unknown.length === 0) return true;
			fail(
				document.rows,
				new NodeOperationError(
					this.getNode(),
					'The journal entry uses accounts that do not exist',
					{
						itemIndex: document.rows[0],
						description: `Accounts: ${unknown.join(', ')}.`,
					},
				),
			);
			return false;
		});
	}
	if (documents.length === 0) return outcomes;

	const written = await sendWrites(
		this,
		documents.map((document) => document.write),
		readRestBatchSize(this, firstRow),
	);

	for (const document of documents) {
		const outcome = written.get(document.write);
		if (!outcome || 'error' in outcome) {
			fail(document.rows, outcome?.error ?? new Error('The create request returned no result'));
			continue;
		}
		const result = outcome.result as IDataObject;
		if (options.output === 'row') {
			for (const itemIndex of document.rows) outcomes.push({ itemIndex, result: { ...result } });
			continue;
		}
		const [first, ...others] = document.rows;
		outcomes.push({
			itemIndex: first,
			result: new ExecutionItems([
				{
					json: result,
					pairedItem: document.rows.map((item) => ({ item })),
				},
			]),
		});
		for (const itemIndex of others) outcomes.push({ itemIndex, result: [] });
	}
	return outcomes;
}
