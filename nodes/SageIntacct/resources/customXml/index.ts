import { randomUUID } from 'node:crypto';
import type { IDataObject, IExecuteFunctions, INodeProperties } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { getResult, getTransactionResults, xmlRequest } from '../../transport/xml';
import { MAX_TRANSACTION_FUNCTIONS, rawFunction, splitRootElements } from '../../xml/functions';
import type { IntacctResult } from '../../xml/response';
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
				description:
					'Send one XML function, or more functions in one transaction, to the XML Web Services API',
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
			'The content of one function element, for example a readByQuery element. With Run as One Transaction, write the content of each function one after the other. n8n adds the function elements, the control block and the authentication.',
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
				displayName: 'Run as One Transaction',
				name: 'transaction',
				type: 'boolean',
				default: false,
				description:
					'Whether Function XML holds one or more functions that run as one transaction. If one function fails, Sage Intacct rolls back all functions of the request. The request is always a write operation. The node returns one item with the result of each function.',
			},
			{
				displayName: 'Split Records Into Items',
				name: 'splitRecords',
				type: 'boolean',
				default: true,
				description:
					'Whether to return one item for each record in the result. If false, the node returns one item with the full result. Not used with Run as One Transaction.',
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

interface CustomXmlOptions {
	splitRecords?: boolean;
	transaction?: boolean;
	write?: boolean;
}

function toOutput(result: IntacctResult): IDataObject {
	const output: IDataObject = { status: result.status, function: result.function };
	if (result.key !== undefined) output.key = result.key;
	if (result.data) {
		output.data = { ...result.data.attributes } as IDataObject;
		output.records = result.data.records;
	}
	return output;
}

function buildFunctions(functionXml: string, transaction: boolean): string[] {
	if (!transaction) return [rawFunction(functionXml.trim(), randomUUID())];
	const parts = splitRootElements(functionXml.trim());
	if (parts.length === 0) throw new XmlBuildError('Custom XML is empty');
	if (parts.length > MAX_TRANSACTION_FUNCTIONS) {
		throw new XmlBuildError(
			`A transaction can have a maximum of ${MAX_TRANSACTION_FUNCTIONS} functions, found ${parts.length}`,
		);
	}
	return parts.map((part) => rawFunction(part, randomUUID()));
}

async function execute(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const functionXml = this.getNodeParameter('functionXml', itemIndex) as string;
	const options = this.getNodeParameter('customXmlOptions', itemIndex, {}) as CustomXmlOptions;
	const transaction = options.transaction === true;

	let functions: string[];
	try {
		functions = buildFunctions(functionXml, transaction);
	} catch (error) {
		const message = error instanceof XmlBuildError ? error.message : String(error);
		throw new NodeOperationError(this.getNode(), message, { itemIndex });
	}

	if (transaction) {
		// A transaction exists to write data, so it always uses the write retry rule.
		const response = await xmlRequest.call(this, {
			functions,
			write: true,
			transaction: true,
			itemIndex,
		});
		const results = getTransactionResults(this, response, functions.length, itemIndex);
		return { status: 'success', transaction: true, results: results.map(toOutput) };
	}

	const response = await xmlRequest.call(this, {
		functions,
		write: options.write === true,
		itemIndex,
	});
	const result = getResult(this, response, 0, itemIndex);
	const records = result.data?.records ?? [];

	if (options.splitRecords !== false && records.length > 0) return records;
	return toOutput(result);
}

export const customXmlResource: ResourceModule = {
	option: { name: 'Custom XML Function', value: 'customXml' },
	authentications: ['webServices'],
	description,
	operations: { execute },
};
