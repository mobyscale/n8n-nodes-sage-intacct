import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	INodePropertyOptions,
} from 'n8n-workflow';

export type Authentication = 'oAuth2' | 'webServices';

export interface OperationContext {
	itemIndex: number;
	authentication: Authentication;
}

export type OperationResult = IDataObject | IDataObject[] | INodeExecutionData[];

export type OperationHandler = (
	this: IExecuteFunctions,
	context: OperationContext,
) => Promise<OperationResult>;

export interface ResourceModule {
	option: INodePropertyOptions;
	/** The authentication types that support this resource. */
	authentications: Authentication[];
	/** The first entry must be the resource's "operation" property. */
	description: INodeProperties[];
	operations: Record<string, OperationHandler>;
}
