import type { IDisplayOptions, INodeProperties } from 'n8n-workflow';

import { REST_OBJECT_PARAMETER, restObjectLocator } from '../../shared/restObject';
import { restDescription } from '../rest/description';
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

export function documentDescription(): INodeProperties[] {
	return [
		operationProperty,
		objectProperty,
		documentRecordLocator('The document to read', ['get']),
		...getManyProperties(),
	];
}
