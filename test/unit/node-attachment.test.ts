import type { IBinaryData, IDataObject, ILoadOptionsFunctions } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { getObject } from '../../nodes/SageIntacct/catalog';
import { clearRestDiscoveryCache } from '../../nodes/SageIntacct/discovery/rest';
import { searchRestAttachmentObjects } from '../../nodes/SageIntacct/methods/restAttachmentMethods';
import {
	ATTACHMENT_OBJECTS,
	TRANSACTION_DEFINITION_OBJECTS,
} from '../../nodes/SageIntacct/resources/attachment/objects';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import { apiError, createRestExecuteContext, ok, queryPage } from './rest-context';

beforeEach(() => clearRestDiscoveryCache());

const node = new SageIntacct();
const BILL = 'accounts-payable/bill';
const FILE_TEXT = 'hello world';
const FILE_BASE64 = Buffer.from(FILE_TEXT).toString('base64');

const attachItem = (parameters: Record<string, unknown> = {}) => ({
	authentication: 'oAuth2',
	resource: 'attachment',
	operation: 'attachFile',
	object: BILL,
	key: { mode: 'key', value: '6' },
	binaryPropertyName: 'data',
	folder: { mode: 'list', value: '4' },
	restOptions: {},
	...parameters,
});

const downloadItem = (parameters: Record<string, unknown> = {}) => ({
	authentication: 'oAuth2',
	resource: 'attachment',
	operation: 'downloadFiles',
	attachment: { mode: 'key', value: '17' },
	binaryPropertyName: 'data',
	...parameters,
});

type Responses = Parameters<typeof createRestExecuteContext>[1];

async function run(
	parameters: Array<Record<string, unknown>>,
	responses: Responses,
	options: { continueOnFail?: boolean; binary?: Partial<IBinaryData> } = {},
) {
	const { ctx, requests, prepareBinaryData } = createRestExecuteContext(parameters, responses, {
		continueOnFail: options.continueOnFail,
	});
	const binary: IBinaryData = {
		data: FILE_BASE64,
		mimeType: 'text/plain',
		fileName: 'invoice.txt',
		fileExtension: 'txt',
		...options.binary,
	};
	Object.assign(ctx.helpers, {
		assertBinaryData: vi.fn(() => binary),
		getBinaryDataBuffer: vi.fn(async () => Buffer.from(FILE_TEXT)),
	});
	const [output] = await node.execute.call(ctx);
	return { output, requests, prepareBinaryData };
}

const calls = (requests: Array<{ method: string; path: string }>) =>
	requests.map((request) => `${request.method} ${request.path}`);

const created = ok(
	{ 'ia::result': { key: '17', id: 'invoice.txt', href: '/objects/company-config/attachment/17' } },
	201,
);
const linked = ok({ 'ia::result': { key: '6', href: `/objects/${BILL}/6` } });

describe('Attachment: Attach File to Record', () => {
	it('creates an attachment with the file and links it to the record', async () => {
		const { output, requests } = await run([attachItem()], [created, linked]);
		expect(calls(requests)).toEqual([
			'POST /objects/company-config/attachment',
			`PATCH /objects/${BILL}/6`,
		]);
		expect(requests[0].body).toEqual({
			id: 'invoice.txt',
			name: 'invoice.txt',
			folder: { key: '4' },
			files: [{ name: 'invoice.txt', data: FILE_BASE64 }],
		});
		expect(requests[1].body).toEqual({ attachment: { id: 'invoice.txt' } });
		expect(output).toEqual([
			{
				json: {
					attachmentKey: '17',
					attachmentId: 'invoice.txt',
					recordKey: '6',
					fileName: 'invoice.txt',
					addedToExisting: false,
				},
				pairedItem: { item: 0 },
			},
		]);
	});

	it('uses the options for the ID, the name, the description and the file name', async () => {
		const { requests } = await run(
			[
				attachItem({
					folder: { mode: 'id', value: 'Invoices' },
					restOptions: {
						attachmentId: 'BILL-0001',
						attachmentName: 'Bill BILL-0001',
						attachmentDescription: 'Scanned bill',
						fileName: 'bill.txt',
					},
				}),
			],
			[ok({ 'ia::result': { key: '18', id: 'BILL-0001' } }, 201), linked],
		);
		expect(requests[0].body).toEqual({
			id: 'BILL-0001',
			name: 'Bill BILL-0001',
			description: 'Scanned bill',
			folder: { id: 'Invoices' },
			files: [{ name: 'bill.txt', data: FILE_BASE64 }],
		});
		expect(requests[1].body).toEqual({ attachment: { id: 'BILL-0001' } });
	});

	it('names a file without a file name after the binary field', async () => {
		const { requests } = await run([attachItem()], [created, linked], {
			binary: { fileName: undefined, fileExtension: 'pdf' },
		});
		expect((requests[0].body as IDataObject).files).toEqual([
			{ name: 'data.pdf', data: FILE_BASE64 },
		]);
	});

	it('finds the key of a record by ID', async () => {
		const { requests, output } = await run(
			[attachItem({ key: { mode: 'id', value: 'BILL-0001' } })],
			[queryPage([{ key: '6' }]), created, linked],
		);
		expect(calls(requests)).toEqual([
			'POST /services/core/query',
			'POST /objects/company-config/attachment',
			`PATCH /objects/${BILL}/6`,
		]);
		expect(requests[0].body).toMatchObject({
			object: BILL,
			fields: ['key'],
			filters: [{ $eq: { id: 'BILL-0001' } }],
		});
		expect(output[0].json.recordKey).toBe('6');
	});

	it('adds the file to the attachment that the record already has', async () => {
		const { requests, output } = await run(
			[attachItem({ restOptions: { addToExisting: true } })],
			[
				queryPage([{ key: '6', 'attachment.key': '17', 'attachment.id': 'ATT-0001' }]),
				ok({ 'ia::result': { key: '17', id: 'ATT-0001' } }),
			],
		);
		expect(calls(requests)).toEqual([
			'POST /services/core/query',
			'PATCH /objects/company-config/attachment/17',
		]);
		expect(requests[0].body).toMatchObject({
			fields: ['key', 'attachment.key', 'attachment.id'],
			filters: [{ $eq: { key: '6' } }],
		});
		expect(requests[1].body).toEqual({ files: [{ name: 'invoice.txt', data: FILE_BASE64 }] });
		expect(output[0].json).toEqual({
			attachmentKey: '17',
			attachmentId: 'ATT-0001',
			recordKey: '6',
			fileName: 'invoice.txt',
			addedToExisting: true,
		});
	});

	it('finds the attachment key when the record has only the attachment ID', async () => {
		const { requests } = await run(
			[attachItem({ restOptions: { addToExisting: true } })],
			[
				queryPage([{ key: '6', 'attachment.key': null, 'attachment.id': 'ATT-0001' }]),
				queryPage([{ key: '17' }]),
				ok({ 'ia::result': { key: '17', id: 'ATT-0001' } }),
			],
		);
		expect(calls(requests)).toEqual([
			'POST /services/core/query',
			'POST /services/core/query',
			'PATCH /objects/company-config/attachment/17',
		]);
		expect(requests[1].body).toMatchObject({
			object: 'company-config/attachment',
			filters: [{ $eq: { id: 'ATT-0001' } }],
		});
	});

	it('creates an attachment when the record has none and Add to Existing is on', async () => {
		const { requests, output } = await run(
			[attachItem({ restOptions: { addToExisting: true } })],
			[queryPage([{ key: '6', 'attachment.key': null, 'attachment.id': null }]), created, linked],
		);
		expect(calls(requests)).toEqual([
			'POST /services/core/query',
			'POST /objects/company-config/attachment',
			`PATCH /objects/${BILL}/6`,
		]);
		expect(output[0].json.addedToExisting).toBe(false);
	});

	it('creates the folder when it is missing', async () => {
		const { requests } = await run(
			[
				attachItem({
					folder: { mode: 'id', value: 'Invoices' },
					restOptions: { createFolder: true },
				}),
			],
			[queryPage([]), ok({ 'ia::result': { key: '40', id: 'Invoices' } }, 201), created, linked],
		);
		expect(calls(requests)).toEqual([
			'POST /services/core/query',
			'POST /objects/company-config/folder',
			'POST /objects/company-config/attachment',
			`PATCH /objects/${BILL}/6`,
		]);
		expect(requests[0].body).toMatchObject({
			object: 'company-config/folder',
			filters: [{ $eq: { id: 'Invoices' } }],
		});
		expect(requests[1].body).toEqual({ id: 'Invoices' });
		expect((requests[2].body as IDataObject).folder).toEqual({ key: '40' });
	});

	it('uses a folder that exists when Create Folder If Missing is on', async () => {
		const { requests } = await run(
			[
				attachItem({
					folder: { mode: 'id', value: 'Invoices' },
					restOptions: { createFolder: true },
				}),
			],
			[queryPage([{ key: '4', id: 'Invoices' }]), created, linked],
		);
		expect(calls(requests)).toEqual([
			'POST /services/core/query',
			'POST /objects/company-config/attachment',
			`PATCH /objects/${BILL}/6`,
		]);
		expect((requests[1].body as IDataObject).folder).toEqual({ key: '4' });
	});

	it('deletes the new attachment when Sage Intacct rejects the link', async () => {
		const { output, requests } = await run(
			[attachItem()],
			[created, apiError(404, 'notFound', 'The record was not found'), ok('', 204)],
			{ continueOnFail: true },
		);
		expect(calls(requests)).toEqual([
			'POST /objects/company-config/attachment',
			`PATCH /objects/${BILL}/6`,
			'DELETE /objects/company-config/attachment/17',
		]);
		expect(output[0].json.error).toBe(
			'The node could not link the attachment to the record (key 6), so it deleted the new attachment: notFound: REST-1000: The record was not found',
		);
		expect(output[0].json.description).toContain('so Sage Intacct has no change');
		expect(output[0].json.possiblyWritten).toBeUndefined();
	});

	it('gives the attachment key when the link and the delete fail', async () => {
		const { output, requests } = await run(
			[attachItem()],
			[
				created,
				apiError(400, 'invalidRequest', 'The record is locked'),
				apiError(400, 'invalidRequest', 'The attachment is in use'),
			],
			{ continueOnFail: true },
		);
		expect(requests).toHaveLength(3);
		expect(output[0].json.error).toBe(
			'The attachment (key 17, ID invoice.txt) exists, but the node could not link it to the record (key 6): invalidRequest: REST-1000: The record is locked',
		);
		expect(output[0].json.description).toContain('Do not run this item again');
		expect(output[0].json.description).toContain(
			'The node could not delete the attachment: invalidRequest: REST-1000: The attachment is in use.',
		);
		expect(output[0].json.description).toContain('Attachment key: 17');
	});

	it('keeps the attachment when the link fails without a clear rejection', async () => {
		const { output, requests } = await run(
			[attachItem()],
			[created, apiError(500, 'internalError', 'Internal error')],
			{ continueOnFail: true },
		);
		expect(requests).toHaveLength(2);
		expect(output[0].json.error).toContain('The attachment (key 17, ID invoice.txt) exists');
		expect(output[0].json.description).not.toContain('could not delete');
	});

	it('does not link the record when the attachment create fails', async () => {
		const { output, requests } = await run(
			[attachItem()],
			[apiError(400, 'invalidRequest', 'The ID is not unique')],
			{ continueOnFail: true },
		);
		expect(requests).toHaveLength(1);
		expect(output[0].json.error).not.toContain('exists');
	});

	it('says that the attachment possibly exists after a gateway error', async () => {
		const { output, requests } = await run([attachItem()], [ok('', 502)], {
			continueOnFail: true,
		});
		expect(requests).toHaveLength(1);
		expect(output[0].json.error).toMatch(
			/^Sage Intacct possibly created the attachment with ID invoice\.txt: /,
		);
		expect(output[0].json.description).toMatch(
			/^Sage Intacct may have done this write\. Check before you run the item again\. Look for the attachment/,
		);
		expect(output[0].json.possiblyWritten).toBe(true);
	});

	it('says that the link possibly exists after a connection reset', async () => {
		const reset = () => {
			throw Object.assign(new Error('socket hang up'), { code: 'ETIMEDOUT' });
		};
		const { output, requests } = await run([attachItem()], [created, reset], {
			continueOnFail: true,
		});
		expect(requests).toHaveLength(2);
		expect(output[0].json.error).toContain(
			'The attachment (key 17, ID invoice.txt) exists, and the node possibly linked it to the record (key 6)',
		);
		expect(output[0].json.description).toMatch(
			/^Sage Intacct may have done this write\. Check before you run the item again\. Do not run this item again/,
		);
		expect(output[0].json.possiblyWritten).toBe(true);
	});

	it('puts the transaction definition in the path of a document', async () => {
		const { requests } = await run(
			[
				attachItem({
					object: 'purchasing/document',
					restOptions: { documentName: 'Purchase Order' },
				}),
			],
			[created, linked],
		);
		expect(requests[1].path).toBe('/objects/purchasing/document::Purchase%20Order/6');
	});

	it('needs the transaction definition before it writes', async () => {
		const { output, requests } = await run([attachItem({ object: 'order-entry/document' })], [], {
			continueOnFail: true,
		});
		expect(requests).toHaveLength(0);
		expect(output[0].json.error).toBe('Set the Transaction Definition option');
	});

	it('rejects a catalog object without an attachment reference', async () => {
		const { output, requests } = await run([attachItem({ object: 'accounts-payable/term' })], [], {
			continueOnFail: true,
		});
		expect(requests).toHaveLength(0);
		expect(output[0].json.error).toContain('cannot have an attachment');
	});
});

describe('Attachment: Download Attachment Files', () => {
	const second = Buffer.from('second file').toString('base64');
	const attachment = {
		key: '17',
		id: 'ATT-0001',
		name: 'Bill files',
		files: [
			{ key: '29', id: '29', name: 'invoice.txt', size: 11, data: FILE_BASE64 },
			{ key: '30', id: '30', name: 'receipt.txt', size: 11, data: second },
		],
	};

	it('gives one item with binary data for each file', async () => {
		const { output, requests, prepareBinaryData } = await run(
			[downloadItem()],
			[ok({ 'ia::result': attachment })],
		);
		expect(calls(requests)).toEqual(['GET /objects/company-config/attachment/17']);
		expect(output.map((item) => item.json)).toEqual([
			{
				attachmentKey: '17',
				attachmentId: 'ATT-0001',
				attachmentName: 'Bill files',
				fileKey: '29',
				fileName: 'invoice.txt',
				size: 11,
			},
			{
				attachmentKey: '17',
				attachmentId: 'ATT-0001',
				attachmentName: 'Bill files',
				fileKey: '30',
				fileName: 'receipt.txt',
				size: 11,
			},
		]);
		expect(output[0].binary?.data.data).toBe(FILE_BASE64);
		expect(output[1].binary?.data.fileName).toBe('receipt.txt');
		expect(output.map((item) => item.pairedItem)).toEqual([{ item: 0 }, { item: 0 }]);
		expect(prepareBinaryData.mock.calls[0][0].toString()).toBe(FILE_TEXT);
	});

	it('finds the attachment by ID and uses the output field', async () => {
		const { output, requests } = await run(
			[downloadItem({ attachment: { mode: 'id', value: 'ATT-0001' }, binaryPropertyName: 'file' })],
			[queryPage([{ key: '17' }]), ok({ 'ia::result': attachment })],
		);
		expect(calls(requests)).toEqual([
			'POST /services/core/query',
			'GET /objects/company-config/attachment/17',
		]);
		expect(Object.keys(output[0].binary ?? {})).toEqual(['file']);
	});

	it('reads a file without data by its key', async () => {
		const { output, requests } = await run(
			[downloadItem()],
			[
				ok({ 'ia::result': { key: '17', files: [{ key: '29', name: 'invoice.txt' }] } }),
				ok({ 'ia::result': { key: '29', name: 'invoice.txt', data: FILE_BASE64 } }),
			],
		);
		expect(calls(requests)).toEqual([
			'GET /objects/company-config/attachment/17',
			'GET /objects/company-config/file/29',
		]);
		expect(output[0].binary?.data.data).toBe(FILE_BASE64);
	});

	it('gives one item without binary data for an attachment without files', async () => {
		const { output } = await run(
			[downloadItem()],
			[ok({ 'ia::result': { key: '17', files: [] } })],
		);
		expect(output).toEqual([
			{ json: { attachmentKey: '17', fileCount: 0 }, pairedItem: { item: 0 } },
		]);
	});
});

describe('Attachment objects', () => {
	it('lists only catalog objects that can be updated', () => {
		for (const path of ATTACHMENT_OBJECTS) {
			const object = getObject(path);
			expect(object, path).toBeDefined();
			if (!TRANSACTION_DEFINITION_OBJECTS.includes(path)) {
				expect(object?.operations, path).toContain('update');
			}
		}
	});

	it('searches the objects without an API call', async () => {
		const result = await searchRestAttachmentObjects.call({} as ILoadOptionsFunctions, 'bill');
		expect(result.results).toContainEqual({ name: 'Accounts Payable: Bill', value: BILL });
		expect(result.results.every((entry) => ATTACHMENT_OBJECTS.includes(String(entry.value)))).toBe(
			true,
		);
	});
});
