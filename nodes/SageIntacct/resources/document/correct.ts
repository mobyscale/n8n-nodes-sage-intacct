import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import type { CatalogLines } from '../../catalog';
import type { RestObjectModel } from '../../discovery/rest';
import { getObjectModel } from '../../discovery/rest';
import { errorDetails, isPossiblyWritten, markPossiblyWritten } from '../../shared/errors';
import { expandDotted, flattenDotted } from '../../shared/restValues';
import { deepMerge, parseJsonObject, toIsoDate } from '../../shared/values';
import { restRequest } from '../../transport/rest';
import { objectPath, resultOf } from '../rest/operations';
import type { OperationContext, OperationResult } from '../types';
import { getDocumentTarget } from './lines';
import { readDocument, readDocumentKey } from './read';

// The state of the original, for example paid, is not a valid state for a new document.
const DROPPED_FIELDS = new Set(['key', 'id', 'href', 'state']);

function isDropped(path: string): boolean {
	return DROPPED_FIELDS.has(path) || path === 'audit' || path.startsWith('audit.');
}

/** The writable fields of a record from the model, without keys, audit fields and empty values. */
function writableCopy(
	record: IDataObject,
	model: RestObjectModel,
	skip: (path: string) => boolean,
): IDataObject {
	const writable = new Set(
		model.fields.filter((field) => !field.readOnly).map((field) => field.path),
	);
	const kept = Object.entries(flattenDotted(record)).filter(
		([path, value]) =>
			writable.has(path) &&
			!isDropped(path) &&
			!skip(path) &&
			value !== null &&
			value !== undefined &&
			value !== '',
	);
	return expandDotted(Object.fromEntries(kept)) as IDataObject;
}

/**
 * The body of the new document: a copy of the original without read-only fields, keys, audit fields
 * and the state. The lines keep their writable fields, without their keys and the reference to the
 * header.
 */
export function buildCorrection(
	original: IDataObject,
	lines: CatalogLines,
	headerModel: RestObjectModel,
	lineModel: RestObjectModel,
): IDataObject {
	const { [lines.field]: originalLines, ...header } = original;
	const headerReference = lines.headerField.replace(/\.[^.]+$/, '');
	const isHeaderReference = (path: string) =>
		path === headerReference || path.startsWith(`${headerReference}.`);
	const copy = writableCopy(header, headerModel, (path) => path === lines.field);
	copy[lines.field] = (Array.isArray(originalLines) ? originalLines : [])
		.filter((line): line is IDataObject => typeof line === 'object' && line !== null)
		.map((line) => writableCopy(line, lineModel, isHeaderReference));
	return copy;
}

/**
 * Reverses a posted document and creates a corrected copy. The node reads the original and the
 * models and builds the copy before the reverse, so that only the create can fail after it.
 */
export async function correct(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const target = getDocumentTarget(this, itemIndex);
	const action = target.catalog.actions.find((entry) => entry.name === 'reverse');
	if (!action || !target.catalog.operations.includes('create')) {
		throw new NodeOperationError(
			this.getNode(),
			`The object "${target.catalog.name}" (${target.path}) has no reverse action or no Create`,
			{
				itemIndex,
				description:
					'Correct needs an object with lines, a reverse action and Create, for example accounts-receivable/invoice or accounts-payable/bill.',
			},
		);
	}

	const dateField = action.fields.find((field) => field.name !== 'key' && /Date$/.test(field.name));
	const rawDate = this.getNodeParameter('reversalDate', itemIndex, '');
	const date = rawDate ? toIsoDate(rawDate) : undefined;
	if (rawDate && !date) {
		throw new NodeOperationError(this.getNode(), 'The Reversal Date is not a valid date', {
			itemIndex,
		});
	}
	if (dateField?.required && !date) {
		throw new NodeOperationError(this.getNode(), 'Set the Reversal Date', {
			itemIndex,
			description: `The reverse action of ${target.path} requires ${dateField.name}.`,
		});
	}
	const options = this.getNodeParameter('restOptions', itemIndex, {}) as IDataObject;
	const changes = parseJsonObject(
		this,
		options.additionalFieldsJson ?? '{}',
		itemIndex,
		'Additional Fields (JSON)',
	);

	const key = await readDocumentKey(this, target, itemIndex);
	const original = await readDocument(this, target, key, itemIndex);
	const headerModel = await getObjectModel(this, target.path, itemIndex);
	const lineModel = await getObjectModel(this, target.lines.object, itemIndex);
	const body = deepMerge(
		buildCorrection(original, target.lines, headerModel, lineModel),
		changes,
	) as IDataObject;

	const reverseBody: IDataObject = { key };
	if (dateField && date) reverseBody[dateField.name] = date;
	await restRequest.call(this, {
		method: 'POST',
		path: `/workflows/${action.path}`,
		body: reverseBody,
		itemIndex,
	});

	let created: IDataObject;
	try {
		created = resultOf(
			await restRequest.call(this, {
				method: 'POST',
				path: objectPath(target.path),
				body,
				itemIndex,
			}),
		);
	} catch (error) {
		const message = (error as { message?: string }).message ?? 'unknown error';
		const details = errorDetails(error);
		const detailText = details ? ` Error details: ${details}` : '';
		if (isPossiblyWritten(error)) {
			throw markPossiblyWritten(
				new NodeOperationError(
					this.getNode(),
					`The original document (key ${key}) is already reversed, and Sage Intacct possibly created the new document: ${message}`,
					{
						itemIndex,
						description: `Do not run this item again, because the original is already reversed. Look for the new document in Sage Intacct. If it does not exist, create it with the Create operation. Original key: ${key}.${detailText}`,
					},
				),
			);
		}
		throw new NodeOperationError(
			this.getNode(),
			`The original document (key ${key}) is already reversed, but the node could not create the new document: ${message}`,
			{
				itemIndex,
				description: `Do not run this item again, because the original is already reversed. Create the new document with the Create operation. Original key: ${key}.${detailText}`,
			},
		);
	}

	const output: IDataObject = { reversedKey: key, newKey: created.key };
	if (created.id !== undefined) output.newId = created.id;
	if (created.href !== undefined) output.newHref = created.href;
	return output;
}
