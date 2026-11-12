import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import type {
	Authentication,
	BulkItemOutcome,
	BulkOperationHandler,
	ResourceModule,
} from '../resources/types';
import { toErrorJson, toNodeError } from './errors';
import { toExecutionData } from './utils';

/**
 * Marks the error of an item when Sage Intacct did the write, but a later step failed, for example
 * the read of the full record.
 */
export function markWritten<E extends NodeApiError | NodeOperationError>(error: E): E {
	error.context.written = true;
	return error;
}

export function isWritten(error: unknown): boolean {
	return (
		(error instanceof NodeApiError || error instanceof NodeOperationError) &&
		error.context.written === true
	);
}

/** Splits the entries into chunks of at most `size` entries. */
export function chunk<T>(entries: T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let start = 0; start < entries.length; start += size) {
		chunks.push(entries.slice(start, start + size));
	}
	return chunks;
}

/**
 * The Batch Size option of the options collection. A value that is not a whole number of 1 or more
 * gives the default. A value over the maximum gives the maximum.
 */
export function readBatchSize(
	ctx: IExecuteFunctions,
	itemIndex: number,
	collection: string,
	limits: { defaultSize: number; maxSize: number },
): number {
	const options = ctx.getNodeParameter(collection, itemIndex, {}) as { batchSize?: unknown };
	const size = Number(options.batchSize ?? limits.defaultSize);
	if (!Number.isInteger(size) || size < 1) return limits.defaultSize;
	return Math.min(size, limits.maxSize);
}

/**
 * Runs a bulk operation for all input items. Items are grouped by authentication, and the handler
 * gets each group in one call. The output has the items in input order, with pairedItem and
 * Continue On Fail handled for each input item.
 */
export async function executeBulk(
	this: IExecuteFunctions,
	resource: ResourceModule,
	handler: BulkOperationHandler,
): Promise<INodeExecutionData[]> {
	const count = this.getInputData().length;
	const outcomes = new Map<number, BulkItemOutcome>();
	const groups = new Map<Authentication, number[]>();

	for (let itemIndex = 0; itemIndex < count; itemIndex++) {
		try {
			const authentication = this.getNodeParameter('authentication', itemIndex) as Authentication;
			if (!resource.authentications.includes(authentication)) {
				throw new NodeOperationError(
					this.getNode(),
					`The resource "${String(resource.option.value)}" does not support this authentication`,
					{ itemIndex },
				);
			}
			groups.set(authentication, [...(groups.get(authentication) ?? []), itemIndex]);
		} catch (error) {
			outcomes.set(itemIndex, { itemIndex, error });
		}
	}

	for (const [authentication, itemIndexes] of groups) {
		try {
			const results = await handler.call(this, { authentication, itemIndexes });
			for (const outcome of results) outcomes.set(outcome.itemIndex, outcome);
		} catch (error) {
			for (const itemIndex of itemIndexes) {
				if (!outcomes.has(itemIndex)) outcomes.set(itemIndex, { itemIndex, error });
			}
		}
	}

	const returnData: INodeExecutionData[] = [];
	for (let itemIndex = 0; itemIndex < count; itemIndex++) {
		const outcome: BulkItemOutcome = outcomes.get(itemIndex) ?? {
			itemIndex,
			error: new Error('The operation returned no result for this item'),
		};
		if ('error' in outcome) {
			const nodeError = toNodeError(this.getNode(), outcome.error, itemIndex);
			if (this.continueOnFail()) {
				returnData.push({ json: toErrorJson(nodeError), pairedItem: { item: itemIndex } });
				continue;
			}
			throw nodeError;
		}
		returnData.push(...toExecutionData(outcome.result, itemIndex));
	}
	return returnData;
}
