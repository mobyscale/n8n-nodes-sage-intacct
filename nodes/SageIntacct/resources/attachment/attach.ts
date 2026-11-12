import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import {
	errorDetails,
	isPossiblyWritten,
	markPossiblyWritten,
	toNodeError,
} from '../../shared/errors';
import { encodeKey, getRestTarget } from '../../shared/restObject';
import { runQuery } from '../../shared/restQuery';
import { locatorMode, locatorValue } from '../../shared/values';
import { restRequest } from '../../transport/rest';
import { objectPath, readRecord, resultOf } from '../rest/operations';
import type { OperationContext, OperationResult } from '../types';
import {
	ATTACHMENT_OBJECTS,
	ATTACHMENT_PATH,
	FOLDER_PATH,
	TRANSACTION_DEFINITION_OBJECTS,
} from './objects';

interface AttachOptions {
	addToExisting?: boolean;
	attachmentDescription?: string;
	attachmentId?: string;
	attachmentName?: string;
	createFolder?: boolean;
	documentName?: string;
	fileName?: string;
}

export interface FileUpload {
	name: string;
	data: string;
}

const text = (value: unknown) =>
	value === undefined || value === null ? '' : String(value as string).trim();

/** Reads the binary input of the item as a file with a name and Base64 data. */
async function readFile(
	ctx: IExecuteFunctions,
	itemIndex: number,
	options: AttachOptions,
): Promise<FileUpload> {
	const property = text(ctx.getNodeParameter('binaryPropertyName', itemIndex, 'data')) || 'data';
	const binary = ctx.helpers.assertBinaryData(itemIndex, property);
	const buffer = await ctx.helpers.getBinaryDataBuffer(itemIndex, property);
	const extension = binary.fileExtension ? `.${binary.fileExtension}` : '';
	const name = text(options.fileName) || text(binary.fileName) || `${property}${extension}`;
	return { name, data: buffer.toString('base64') };
}

/**
 * The path part after the object of the update request. Some documents need the transaction
 * definition in the path, for example `order-entry/document::Purchase%20Order`.
 */
function definitionSuffix(
	ctx: IExecuteFunctions,
	path: string,
	options: AttachOptions,
	itemIndex: number,
): string {
	if (!TRANSACTION_DEFINITION_OBJECTS.includes(path)) return '';
	const documentName = text(options.documentName);
	if (!documentName) {
		throw new NodeOperationError(ctx.getNode(), 'Set the Transaction Definition option', {
			itemIndex,
			description: `The object ${path} needs the transaction definition, for example Purchase Order.`,
		});
	}
	return `::${encodeURIComponent(documentName)}`;
}

/** The folder reference of a new attachment. With Create Folder If Missing, the node finds or creates it. */
async function resolveFolder(
	ctx: IExecuteFunctions,
	itemIndex: number,
	options: AttachOptions,
): Promise<IDataObject> {
	const raw = ctx.getNodeParameter('folder', itemIndex, '');
	const value = locatorValue(raw);
	if (!value) throw new NodeOperationError(ctx.getNode(), 'Select a folder', { itemIndex });
	if (locatorMode(raw) !== 'id') return { key: value };
	if (!options.createFolder) return { id: value };

	const found = await runQuery(
		ctx,
		{ object: FOLDER_PATH, fields: ['key', 'id'], filters: [{ $eq: { id: value } }] },
		{ limit: 1, itemIndex },
	);
	if (found.length > 0) return { key: String(found[0].key) };
	const created = resultOf(
		await restRequest.call(ctx, {
			method: 'POST',
			path: objectPath(FOLDER_PATH),
			body: { id: value },
			itemIndex,
		}),
	);
	return created.key !== undefined ? { key: String(created.key) } : { id: value };
}

interface RecordInfo {
	key: string;
	attachmentKey?: string;
	attachmentId?: string;
}

/**
 * The key of the record and, with Add to Existing Attachment, its attachment. A record by key without
 * that option needs no API transaction.
 */
async function readRecordInfo(
	ctx: IExecuteFunctions,
	path: string,
	itemIndex: number,
	addToExisting: boolean,
): Promise<RecordInfo> {
	const record = readRecord(ctx, itemIndex);
	if (record.by === 'key' && !addToExisting) return { key: record.value };
	const fields = addToExisting ? ['key', 'attachment.key', 'attachment.id'] : ['key'];
	const found = await runQuery(
		ctx,
		{ object: path, fields, filters: [{ $eq: { [record.by]: record.value } }] },
		{ limit: 1, itemIndex },
	);
	if (found.length === 0) {
		throw new NodeOperationError(
			ctx.getNode(),
			`No ${path} record was found with ${record.by} "${record.value}"`,
			{ itemIndex },
		);
	}
	return {
		key: String(found[0].key),
		attachmentKey: text(found[0]['attachment.key']) || undefined,
		attachmentId: text(found[0]['attachment.id']) || undefined,
	};
}

/** The key of an attachment that the record references only by ID. */
async function attachmentKeyById(
	ctx: IExecuteFunctions,
	id: string,
	itemIndex: number,
): Promise<string> {
	const found = await runQuery(
		ctx,
		{ object: ATTACHMENT_PATH, fields: ['key'], filters: [{ $eq: { id } }] },
		{ limit: 1, itemIndex },
	);
	if (found.length === 0) {
		throw new NodeOperationError(ctx.getNode(), `No attachment was found with ID "${id}"`, {
			itemIndex,
		});
	}
	return String(found[0].key);
}

function messageOf(error: unknown): { message: string; details: string } {
	const details = errorDetails(error);
	return {
		message: (error as { message?: string }).message ?? 'unknown error',
		details: details ? ` Error details: ${details}` : '',
	};
}

/** An HTTP 4xx answer shows that Sage Intacct rejected the request and did not change the record. */
function isRejected(error: unknown): boolean {
	const status = Number((error as { httpCode?: unknown } | undefined)?.httpCode);
	return !isPossiblyWritten(error) && status >= 400 && status < 500;
}

/** Deletes the attachment. Returns the error message when the delete fails. */
async function deleteAttachment(
	ctx: IExecuteFunctions,
	key: string,
	itemIndex: number,
): Promise<string | undefined> {
	try {
		await restRequest.call(ctx, {
			method: 'DELETE',
			path: objectPath(ATTACHMENT_PATH, key),
			itemIndex,
		});
		return undefined;
	} catch (error) {
		return messageOf(error).message;
	}
}

/**
 * Creates an attachment with the file of the item and links it to the record with `attachment.id`.
 * With Add to Existing Attachment, a record that has an attachment gets the file in that attachment.
 */
export async function attachFile(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const target = getRestTarget(this, itemIndex);
	if (target.catalog && !ATTACHMENT_OBJECTS.includes(target.path)) {
		throw new NodeOperationError(
			this.getNode(),
			`The object "${target.catalog.name}" (${target.path}) cannot have an attachment`,
			{
				itemIndex,
				description:
					'Select an object from the list, for example accounts-payable/bill or general-ledger/journal-entry.',
			},
		);
	}
	const options = this.getNodeParameter('restOptions', itemIndex, {}) as AttachOptions;
	const suffix = definitionSuffix(this, target.path, options, itemIndex);
	const file = await readFile(this, itemIndex, options);
	const record = await readRecordInfo(this, target.path, itemIndex, options.addToExisting === true);
	const patchPath = `${objectPath(`${target.path}${suffix}`)}/${encodeKey(record.key)}`;

	const existingId = record.attachmentId;
	if (options.addToExisting && (record.attachmentKey || existingId)) {
		const attachmentKey =
			record.attachmentKey ?? (await attachmentKeyById(this, existingId ?? '', itemIndex));
		const updated = resultOf(
			await restRequest.call(this, {
				method: 'PATCH',
				path: objectPath(ATTACHMENT_PATH, attachmentKey),
				body: { files: [file] },
				itemIndex,
			}),
		);
		return {
			attachmentKey,
			attachmentId: updated.id ?? record.attachmentId,
			recordKey: record.key,
			fileName: file.name,
			addedToExisting: true,
		};
	}

	const folder = await resolveFolder(this, itemIndex, options);
	const attachmentId = text(options.attachmentId) || file.name;
	const body: IDataObject = {
		id: attachmentId,
		name: text(options.attachmentName) || file.name,
		folder,
		files: [file],
	};
	const description = text(options.attachmentDescription);
	if (description) body.description = description;
	let created: IDataObject;
	try {
		created = resultOf(
			await restRequest.call(this, {
				method: 'POST',
				path: objectPath(ATTACHMENT_PATH),
				body,
				itemIndex,
			}),
		);
	} catch (error) {
		if (!isPossiblyWritten(error)) throw toNodeError(this.getNode(), error, itemIndex);
		const { message, details } = messageOf(error);
		throw markPossiblyWritten(
			new NodeOperationError(
				this.getNode(),
				`Sage Intacct possibly created the attachment with ID ${attachmentId}: ${message}`,
				{
					itemIndex,
					description: `Look for the attachment with ID "${attachmentId}" before you run the item again. The node did not link it to the record (key ${record.key}).${details}`,
				},
			),
		);
	}
	const createdId = text(created.id) || attachmentId;
	const createdKey = text(created.key);

	try {
		await restRequest.call(this, {
			method: 'PATCH',
			path: patchPath,
			body: { attachment: { id: createdId } },
			itemIndex,
		});
	} catch (error) {
		const { message, details } = messageOf(error);
		if (isPossiblyWritten(error)) {
			throw markPossiblyWritten(
				new NodeOperationError(
					this.getNode(),
					`The attachment (key ${createdKey || 'unknown'}, ID ${createdId}) exists, and the node possibly linked it to the record (key ${record.key}): ${message}`,
					{
						itemIndex,
						description: `Do not run this item again, because the attachment already exists. Check attachment.id of the record. If it is not "${createdId}", set it with the Update operation of the record. Attachment key: ${createdKey || 'unknown'}.${details}`,
					},
				),
			);
		}
		let deleteProblem = '';
		if (createdKey && isRejected(error)) {
			const problem = await deleteAttachment(this, createdKey, itemIndex);
			if (problem === undefined) {
				throw new NodeOperationError(
					this.getNode(),
					`The node could not link the attachment to the record (key ${record.key}), so it deleted the new attachment: ${message}`,
					{
						itemIndex,
						description: `The node deleted the attachment (key ${createdKey}, ID ${createdId}) that it created for this item, so Sage Intacct has no change. Fix the cause, for example the record key, and run the item again.${details}`,
					},
				);
			}
			deleteProblem = ` The node could not delete the attachment: ${problem}.`;
		}
		throw new NodeOperationError(
			this.getNode(),
			`The attachment (key ${createdKey || 'unknown'}, ID ${createdId}) exists, but the node could not link it to the record (key ${record.key}): ${message}`,
			{
				itemIndex,
				description: `Do not run this item again, because the attachment already exists.${deleteProblem} Fix the cause, then set attachment.id to "${createdId}" with the Update operation of the record, or delete the attachment. Attachment key: ${createdKey || 'unknown'}.${details}`,
			},
		);
	}

	return {
		attachmentKey: createdKey,
		attachmentId: createdId,
		recordKey: record.key,
		fileName: file.name,
		addedToExisting: false,
	};
}
