import type { IDisplayOptions, INodeProperties } from 'n8n-workflow';

import { REST_OBJECT_PARAMETER, restObjectLocator } from '../../shared/restObject';
import { DEFAULT_BATCH_SIZE, MAX_BATCH_SIZE } from '../rest/bulk';
import { restDescription } from '../rest/description';
import { HEADER_MAPPER, LINE_MAPPER } from './create';
import { DOCUMENT_RESOURCE } from './lines';

const show = (operation: string[]): IDisplayOptions => ({
	show: { resource: [DOCUMENT_RESOURCE], operation },
});

const byName = (a: INodeProperties, b: INodeProperties) =>
	a.displayName.localeCompare(b.displayName);

const operationProperty: INodeProperties = {
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	noDataExpression: true,
	displayOptions: { show: { resource: [DOCUMENT_RESOURCE] } },
	options: [
		{
			name: 'Correct',
			value: 'correct',
			description: 'Reverse a posted document and create a corrected copy',
			action: 'Correct a posted document',
		},
		{
			name: 'Create From Rows',
			value: 'createFromRows',
			description: 'Create documents from input rows, one line for each row',
			action: 'Create documents from rows',
		},
		{
			name: 'Get',
			value: 'get',
			description: 'Get a document with its lines',
			action: 'Get a document',
		},
		{
			name: 'Get Many',
			value: 'getMany',
			description: 'Get many documents with their lines',
			action: 'Get many documents',
		},
	],
	default: 'get',
};

const objectProperty: INodeProperties = {
	...restObjectLocator({
		name: REST_OBJECT_PARAMETER,
		description:
			'The header object, for example accounts-receivable/invoice. It must be a standard object with lines.',
		searchListMethod: 'searchRestDocumentObjects',
		listHint: 'The standard objects with lines from the catalog. The list does not call the API.',
	}),
	displayOptions: { show: { resource: [DOCUMENT_RESOURCE] } },
};

/** The record picker of a document. */
export function documentRecordLocator(description: string, operation: string[]): INodeProperties {
	return {
		displayName: 'Record',
		name: 'key',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		description,
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				hint: 'Searches the records of the object by name and ID. Each page of the list is one API transaction.',
				typeOptions: { searchListMethod: 'searchRestRecords', searchable: true },
			},
			{
				displayName: 'By Key',
				name: 'key',
				type: 'string',
				placeholder: 'e.g. 10',
				hint: 'The key of the record, a number that Sage Intacct assigns',
			},
			{
				displayName: 'By ID',
				name: 'id',
				type: 'string',
				placeholder: 'e.g. INV-0001',
				hint: 'The value of the ID field of the record. The node finds the key with one more API transaction.',
			},
		],
		displayOptions: show(operation),
	};
}

const lineOptions: INodeProperties[] = [
	{
		displayName: 'Line Field Names (Comma-Separated)',
		name: 'lineFieldNames',
		type: 'string',
		default: '',
		placeholder: 'e.g. memo, txnAmount',
		description:
			'More fields of the lines to return. The node always returns the default fields of the line object.',
	},
	{
		displayName: 'Return All Line Fields',
		name: 'returnAllLineFields',
		type: 'boolean',
		default: false,
		description:
			'Whether to return all fields of the lines. The node reads the field list of the line object, which is one more API transaction every 10 minutes.',
	},
];

/**
 * The Filters, Return All, Limit and Options of REST Get Many, for the headers. The Options also have
 * the line options.
 */
function getManyProperties(): INodeProperties[] {
	return restDescription()
		.filter((property) => {
			const operations = property.displayOptions?.show?.operation;
			return Array.isArray(operations) && operations.length === 1 && operations[0] === 'getMany';
		})
		.map((property) => {
			const copy: INodeProperties = {
				...property,
				displayOptions: {
					show: { ...property.displayOptions?.show, ...show(['getMany']).show },
				},
			};
			if (property.name === 'restOptions') {
				copy.options = [...((property.options ?? []) as INodeProperties[]), ...lineOptions].sort(
					byName,
				);
			}
			return copy;
		});
}

const OBJECT_DEPENDENCY = `${REST_OBJECT_PARAMETER}.value`;

function mapper(
	displayName: string,
	name: string,
	method: string,
	description: string,
): INodeProperties {
	return {
		displayName,
		name,
		type: 'resourceMapper',
		noDataExpression: true,
		default: { mappingMode: 'defineBelow', value: null },
		required: true,
		description,
		typeOptions: {
			loadOptionsDependsOn: [OBJECT_DEPENDENCY, 'restOptions.loadReferenceValues'],
			resourceMapper: {
				resourceMapperMethod: method,
				mode: 'add',
				fieldWords: { singular: 'field', plural: 'fields' },
				addAllFields: false,
				multiKeyMatch: false,
				supportAutoMap: true,
			},
		},
		displayOptions: show(['createFromRows']),
	};
}

const createProperties: INodeProperties[] = [
	{
		displayName: 'Group By',
		name: 'groupBy',
		type: 'string',
		default: '',
		required: true,
		placeholder: 'e.g. {{ $json.invoiceNumber }}',
		description:
			'An expression with the document of each row. Rows with the same value become one document, and each row becomes one line.',
		displayOptions: show(['createFromRows']),
	},
	mapper(
		'Header Fields',
		HEADER_MAPPER,
		'getRestDocumentHeaderFields',
		'The header fields of each document. The node takes the values from the first row of the document.',
	),
	mapper(
		'Line Fields',
		LINE_MAPPER,
		'getRestDocumentLineFields',
		'The fields of the line object. The node takes the values from each row.',
	),
	{
		displayName: 'Options',
		name: 'restOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['createFromRows']),
		options: [
			{
				displayName: 'Additional Header Fields (JSON)',
				name: 'additionalHeaderFieldsJson',
				type: 'json',
				default: '{}',
				description:
					'More header fields as a JSON object. The node takes the value of the first row of each document and merges it over the Header Fields.',
			},
			{
				displayName: 'Additional Line Fields (JSON)',
				name: 'additionalLineFieldsJson',
				type: 'json',
				default: '{}',
				description:
					'More line fields as a JSON object. The node takes the value of each row and merges it over the Line Fields.',
			},
			{
				displayName: 'Batch Size',
				name: 'batchSize',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: MAX_BATCH_SIZE },
				default: DEFAULT_BATCH_SIZE,
				description: `The number of documents that the node sends in one composite request. The maximum is ${MAX_BATCH_SIZE}. Use 1 to send one request for each document.`,
			},
			{
				displayName: 'Check Accounts Exist',
				name: 'checkAccountsExist',
				type: 'boolean',
				default: false,
				description:
					'Whether to check that the general ledger accounts of the lines exist before the node creates a document. Only for objects with debit and credit lines, for example journal entries. This is one more API transaction for each 4000 accounts.',
			},
			{
				displayName: 'Load Reference Values',
				name: 'loadReferenceValues',
				type: 'boolean',
				default: true,
				description:
					'Whether the field mappers list the values of the department, location, class and other dimension references. Each dimension object is one API transaction every 10 minutes. This option changes only the field mappers.',
			},
			{
				displayName: 'Output',
				name: 'output',
				type: 'options',
				options: [
					{
						name: 'One Item per Document',
						value: 'document',
						description: 'The result of each document, paired with all its rows',
					},
					{
						name: 'One Item per Row',
						value: 'row',
						description: 'The result of the document for each row',
					},
				],
				default: 'document',
				description: 'The output items',
			},
			{
				displayName: 'Transaction Definition',
				name: 'documentName',
				type: 'string',
				default: '',
				placeholder: 'e.g. Sales Invoice',
				description:
					'The transaction definition of an order entry, purchasing or inventory control document. The node adds it to the object path, for example order-entry/document::Sales Invoice.',
			},
			{
				displayName: 'Validate Journal Entry',
				name: 'validateJournalEntry',
				type: 'boolean',
				default: false,
				description:
					'Whether to check that the debits and the credits of each document are equal before the node creates it. Only for objects with debit and credit lines, for example journal entries.',
			},
		],
	},
];

const correctProperties: INodeProperties[] = [
	documentRecordLocator('The posted document to reverse and copy', ['correct']),
	{
		displayName: 'Reversal Date',
		name: 'reversalDate',
		type: 'dateTime',
		default: '',
		description:
			'The date of the reversal. Most objects require it, for example the reversedDate of an invoice.',
		displayOptions: show(['correct']),
	},
	{
		displayName: 'Options',
		name: 'restOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['correct']),
		options: [
			{
				displayName: 'Additional Fields (JSON)',
				name: 'additionalFieldsJson',
				type: 'json',
				default: '{}',
				description:
					'Changes for the new document as a JSON object. They merge over the copy of the original. Nested objects merge, and arrays such as the lines replace.',
			},
		],
	},
];

export function documentDescription(): INodeProperties[] {
	return [
		operationProperty,
		objectProperty,
		documentRecordLocator('The document to read', ['get']),
		...getManyProperties(),
		...createProperties,
		...correctProperties,
	];
}
