import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { getObject } from '../../nodes/SageIntacct/catalog';
import { clearRestDiscoveryCache, flattenModel } from '../../nodes/SageIntacct/discovery/rest';
import { buildCorrection } from '../../nodes/SageIntacct/resources/document/correct';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import { apiError, createRestExecuteContext, ok } from './rest-context';

beforeEach(() => clearRestDiscoveryCache());

const node = new SageIntacct();
const INVOICE = 'accounts-receivable/invoice';
const readOnly = { type: 'string', readOnly: true };
const writable = { type: 'string', readOnly: false };

const invoiceModel = {
	fields: {
		key: readOnly,
		id: readOnly,
		invoiceNumber: writable,
		invoiceDate: { ...writable, format: 'date' },
		state: { ...writable, enum: ['draft', 'posted', 'paid'] },
		totalTxnAmount: readOnly,
	},
	groups: { audit: { fields: { createdDateTime: readOnly } } },
	refs: {
		customer: {
			apiObject: 'accounts-receivable/customer',
			fields: { key: writable, id: writable, name: readOnly },
		},
	},
	lists: { lines: { apiObject: 'accounts-receivable/invoice-line' } },
};

const invoiceLineModel = {
	fields: { key: readOnly, lineNumber: readOnly, txnAmount: writable, memo: writable },
	refs: {
		glAccount: { apiObject: 'general-ledger/account', fields: { id: writable } },
		invoice: { apiObject: INVOICE, fields: { key: writable, id: readOnly } },
	},
};

const original = {
	key: '6',
	id: '6',
	invoiceNumber: 'INV-0001',
	invoiceDate: '2026-01-31',
	state: 'posted',
	totalTxnAmount: '10.00',
	customer: { key: '1', id: 'C-0001', name: 'Example Customer' },
	audit: { createdDateTime: '2026-01-31T10:00:00Z' },
	href: `/objects/${INVOICE}/6`,
	lines: [
		{
			key: '61',
			lineNumber: 1,
			txnAmount: '10.00',
			memo: null,
			glAccount: { id: '10.100' },
			invoice: { key: '6', id: '6' },
			taxEntries: [],
		},
	],
};

const correctItem = (parameters: Record<string, unknown> = {}) => ({
	authentication: 'oAuth2',
	resource: 'document',
	operation: 'correct',
	object: INVOICE,
	key: { mode: 'key', value: '6' },
	reversalDate: '2026-02-15',
	restOptions: { additionalFieldsJson: '{"invoiceNumber": "INV-0001-C"}' },
	...parameters,
});

async function run(
	parameters: Array<Record<string, unknown>>,
	responses: Parameters<typeof createRestExecuteContext>[1],
	options: Parameters<typeof createRestExecuteContext>[2] = {},
) {
	const { ctx, requests } = createRestExecuteContext(parameters, responses, options);
	const [output] = await node.execute.call(ctx);
	return { output, requests };
}

const readResponses = [
	ok({ 'ia::result': original }),
	ok({ 'ia::result': invoiceModel }),
	ok({ 'ia::result': invoiceLineModel }),
];

describe('Document Correct', () => {
	it('reverses the original and creates a corrected copy', async () => {
		const { output, requests } = await run(
			[correctItem()],
			[
				...readResponses,
				ok({ 'ia::result': { key: '6', state: 'reversed' } }),
				ok({ 'ia::result': { key: '9', href: `/objects/${INVOICE}/9` } }, 201),
			],
		);
		expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
			`GET /objects/${INVOICE}/6`,
			'GET /services/core/model',
			'GET /services/core/model',
			`POST /workflows/${INVOICE}/reverse`,
			`POST /objects/${INVOICE}`,
		]);
		expect(requests[3].body).toEqual({ key: '6', reversedDate: '2026-02-15' });
		expect(requests[4].body).toEqual({
			invoiceNumber: 'INV-0001-C',
			invoiceDate: '2026-01-31',
			customer: { key: '1', id: 'C-0001' },
			lines: [{ txnAmount: '10.00', glAccount: { id: '10.100' } }],
		});
		expect(output).toEqual([
			{
				json: { reversedKey: '6', newKey: '9', newHref: `/objects/${INVOICE}/9` },
				pairedItem: { item: 0 },
			},
		]);
	});

	it('says that the original is reversed when the create fails', async () => {
		const { output } = await run(
			[correctItem()],
			[
				...readResponses,
				ok({ 'ia::result': { key: '6' } }),
				apiError(400, 'invalidRequest', 'The invoice date is not valid'),
			],
			{ continueOnFail: true },
		);
		expect(output[0].json.error).toContain('The original document (key 6) is already reversed');
		expect(output[0].json.description).toContain('Original key: 6');
	});

	it('says that the new document possibly exists after a gateway error', async () => {
		const { output } = await run(
			[correctItem()],
			[...readResponses, ok({ 'ia::result': { key: '6' } }), ok('', 504)],
			{ continueOnFail: true },
		);
		expect(output[0].json.error).toMatch(
			/^The original document \(key 6\) is already reversed, and Sage Intacct possibly created the new document: /,
		);
		expect(output[0].json.description).toMatch(
			/^Sage Intacct may have done this write\. Check before you run the item again\. Do not run this item again/,
		);
		expect(output[0].json.description).toContain('Original key: 6');
		expect(output[0].json.possiblyWritten).toBe(true);
	});

	it('does not reverse when a step before the reverse fails', async () => {
		const { output, requests } = await run(
			[correctItem({ restOptions: { additionalFieldsJson: '[1]' } })],
			[],
			{ continueOnFail: true },
		);
		expect(requests).toHaveLength(0);
		expect(output[0].json.error).toContain('must be an object');

		const failedRead = await run([correctItem()], [apiError(404, 'notFound', 'Not found')], {
			continueOnFail: true,
		});
		expect(failedRead.requests).toHaveLength(1);
		expect(failedRead.output[0].json.error).not.toContain('reversed');
	});

	it('needs the Reversal Date when the action requires it', async () => {
		const reverse = getObject(INVOICE)?.actions.find((action) => action.name === 'reverse');
		expect(reverse?.fields.find((field) => field.name === 'reversedDate')?.required).toBe(true);
		const { output, requests } = await run([correctItem({ reversalDate: '' })], [], {
			continueOnFail: true,
		});
		expect(requests).toHaveLength(0);
		expect(output[0].json).toEqual({
			error: 'Set the Reversal Date',
			description: `The reverse action of ${INVOICE} requires reversedDate.`,
		});
	});

	it('fails for an object without a reverse action', async () => {
		const { output } = await run([correctItem({ object: 'general-ledger/journal-entry' })], [], {
			continueOnFail: true,
		});
		expect(output[0].json.error).toContain('has no reverse action');
	});
});

describe('buildCorrection', () => {
	it('keeps only writable fields and drops keys, audit fields and the state', () => {
		const lines = getObject(INVOICE)!.lines!;
		const copy = buildCorrection(
			original,
			lines,
			flattenModel(INVOICE, invoiceModel),
			flattenModel(lines.object, invoiceLineModel),
		);
		expect(copy).toEqual({
			invoiceNumber: 'INV-0001',
			invoiceDate: '2026-01-31',
			customer: { key: '1', id: 'C-0001' },
			lines: [{ txnAmount: '10.00', glAccount: { id: '10.100' } }],
		});
		expect(
			buildCorrection(
				{ key: '7' },
				lines,
				flattenModel(INVOICE, invoiceModel),
				flattenModel(lines.object, invoiceLineModel),
			),
		).toEqual({ lines: [] });
	});
});
