import type { IDataObject, IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { runQuery } from '../../shared/restQuery';
import { ExecutionItems } from '../../shared/utils';
import { locatorMode, locatorValue } from '../../shared/values';
import { getByKey } from '../rest/operations';
import type { OperationContext, OperationResult } from '../types';
import { ATTACHMENT_PATH, FILE_PATH } from './objects';

async function readAttachmentKey(ctx: IExecuteFunctions, itemIndex: number): Promise<string> {
	const raw = ctx.getNodeParameter('attachment', itemIndex, '');
	const value = locatorValue(raw);
	if (!value) throw new NodeOperationError(ctx.getNode(), 'Select an attachment', { itemIndex });
	if (locatorMode(raw) !== 'id') return value;
	const found = await runQuery(
		ctx,
		{ object: ATTACHMENT_PATH, fields: ['key'], filters: [{ $eq: { id: value } }] },
		{ limit: 1, itemIndex },
	);
	if (found.length === 0) {
		throw new NodeOperationError(ctx.getNode(), `No attachment was found with ID "${value}"`, {
			itemIndex,
		});
	}
	return String(found[0].key);
}

const isRecord = (value: unknown): value is IDataObject =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Reads an attachment with the Base64 data of its files and gives one item for each file. A file
 * without data in the attachment response is read by its key.
 */
export async function downloadFiles(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const property =
		String(this.getNodeParameter('binaryPropertyName', itemIndex, 'data') ?? '').trim() || 'data';
	const key = await readAttachmentKey(this, itemIndex);
	const attachment = await getByKey(this, ATTACHMENT_PATH, key, itemIndex);
	const info: IDataObject = { attachmentKey: String(attachment.key ?? key) };
	if (attachment.id !== undefined) info.attachmentId = attachment.id;
	if (attachment.name !== undefined) info.attachmentName = attachment.name;
	const files = Array.isArray(attachment.files) ? attachment.files.filter(isRecord) : [];
	if (files.length === 0) return { ...info, fileCount: 0 };

	const items: INodeExecutionData[] = [];
	for (const [index, listed] of files.entries()) {
		let file = listed;
		if (typeof file.data !== 'string' && file.key !== undefined) {
			file = await getByKey(this, FILE_PATH, String(file.key), itemIndex);
		}
		const fileName = String(file.name ?? listed.name ?? `file-${index + 1}`);
		if (typeof file.data !== 'string') {
			throw new NodeOperationError(
				this.getNode(),
				`The file "${fileName}" of the attachment (key ${key}) has no data`,
				{ itemIndex },
			);
		}
		const binary = await this.helpers.prepareBinaryData(Buffer.from(file.data, 'base64'), fileName);
		const json: IDataObject = { ...info, fileKey: file.key ?? listed.key, fileName };
		if (file.size !== undefined) json.size = file.size;
		items.push({ json, binary: { [property]: binary }, pairedItem: { item: itemIndex } });
	}
	return new ExecutionItems(items);
}
