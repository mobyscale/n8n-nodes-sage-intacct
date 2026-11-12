import { randomUUID } from 'node:crypto';
import type { IDataObject, IExecuteFunctions, INodeProperties } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { getResult, xmlRequest } from '../../transport/xml';
import { rawFunction } from '../../xml/functions';
import { XmlBuildError } from '../../xml/writer';
import type { OperationContext, OperationResult, ResourceModule } from '../types';

const show = (operation: string[]) => ({ show: { resource: ['customXml'], operation } });

const description: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['customXml'] } },
		options: [
			{
				name: 'Execute',
				value: 'execute',
				description: 'Send one XML function to the XML Web Services API',
				action: 'Execute a custom XML function',
			},
		],
		default: 'execute',
	},
	{
		displayName: 'Function XML',
		name: 'functionXml',
		type: 'string',
		typeOptions: { rows: 8 },
		required: true,
		default: '',
		placeholder:
			'<readByQuery><object>CUSTOMER</object><fields>*</fields><query></query><pagesize>100</pagesize></readByQuery>',
		description:
			'The content of one function element, for example a readByQuery element. n8n adds the function element, the control block and the authentication.',
		displayOptions: show(['execute']),
	},
	{
		displayName: 'Options',
		name: 'customXmlOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['execute']),
		options: [
			{
				displayName: 'Split Records Into Items',
				name: 'splitRecords',
				type: 'boolean',
				default: true,
				description:
					'Whether to return one item for each record in the result. If false, the node returns one item with the full result.',
			},
			{
				displayName: 'Write Operation',
				name: 'write',
				type: 'boolean',
				default: false,
				description:
					'Whether the function creates, changes or deletes data. If true, Sage Intacct rejects a duplicate of the request, and the node sends the request again only when Sage Intacct surely did not get it.',
			},
		],
	},
];

async function execute(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const functionXml = this.getNodeParameter('functionXml', itemIndex) as string;
	const options = this.getNodeParameter('customXmlOptions', itemIndex, {}) as {
		splitRecords?: boolean;
		write?: boolean;
	};

	let fn: string;
	try {
		fn = rawFunction(functionXml.trim(), randomUUID());
	} catch (error) {
		const message = error instanceof XmlBuildError ? error.message : String(error);
		throw new NodeOperationError(this.getNode(), message, { itemIndex });
	}

	const response = await xmlRequest.call(this, {
		functions: [fn],
		write: options.write === true,
		itemIndex,
	});
	const result = getResult(this, response, 0, itemIndex);
	const records = result.data?.records ?? [];

	if (options.splitRecords !== false && records.length > 0) return records;

	const output: IDataObject = { status: result.status, function: result.function };
	if (result.key !== undefined) output.key = result.key;
	if (result.data) {
		output.data = { ...result.data.attributes } as IDataObject;
		output.records = records;
	}
	return output;
}

export const customXmlResource: ResourceModule = {
	option: { name: 'Custom XML Function', value: 'customXml' },
	authentications: ['webServices'],
	description,
	operations: { execute },
};
