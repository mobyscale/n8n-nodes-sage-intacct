import type {
	IDataObject,
	IExecuteFunctions,
	INodeProperties,
	INodePropertyOptions,
} from 'n8n-workflow';

import type { ExecutionItems } from '../shared/utils';

export type Authentication = 'oAuth2' | 'webServices';

export interface OperationContext {
	itemIndex: number;
	authentication: Authentication;
}

export type OperationResult = IDataObject | IDataObject[] | ExecutionItems;

export type OperationHandler = (
	this: IExecuteFunctions,
	context: OperationContext,
) => Promise<OperationResult>;

export interface BulkOperationContext {
	authentication: Authentication;
	/** The indexes of the input items that use this authentication, in input order. */
	itemIndexes: number[];
}

/** The result of one input item. An `error` is handled like an error of a per-item operation. */
export type BulkItemOutcome =
	{ itemIndex: number; result: OperationResult } | { itemIndex: number; error: unknown };

export type BulkOperationHandler = (
	this: IExecuteFunctions,
	context: BulkOperationContext,
) => Promise<BulkItemOutcome[]>;

export interface ResourceModule {
	option: INodePropertyOptions;
	/** The authentication types that support this resource. */
	authentications: Authentication[];
	/** The first entry must be the resource's "operation" property. */
	description: INodeProperties[];
	operations: Record<string, OperationHandler>;
	/**
	 * Operations that get all input items of the node run in one call, for example to send many
	 * functions in one XML request. The node calls the handler once for each authentication.
	 */
	bulkOperations?: Record<string, BulkOperationHandler>;
}
