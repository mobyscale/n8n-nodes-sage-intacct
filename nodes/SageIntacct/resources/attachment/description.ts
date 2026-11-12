import type { IDisplayOptions, INodeProperties } from 'n8n-workflow';

import { REST_OBJECT_PARAMETER, restObjectLocator } from '../../shared/restObject';
import { documentRecordLocator } from '../document/description';
import { ATTACHMENT_RESOURCE } from './objects';

const show = (operation: string[]): IDisplayOptions => ({
	show: { resource: [ATTACHMENT_RESOURCE], operation },
});

const operationProperty: INodeProperties = {
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	noDataExpression: true,
	displayOptions: { show: { resource: [ATTACHMENT_RESOURCE] } },
	options: [
		{
			name: 'Attach File to Record',
			value: 'attachFile',
			description: 'Upload a file and link it to a record, for example a bill',
			action: 'Attach a file to a record',
		},
		{
			name: 'Download Attachment Files',
			value: 'downloadFiles',
			description: 'Get the files of an attachment, one item for each file',
			action: 'Download the files of an attachment',
		},
	],
	default: 'attachFile',
};

const objectProperty: INodeProperties = {
	...restObjectLocator({
		name: REST_OBJECT_PARAMETER,
		description:
			'The object of the record, for example accounts-payable/bill. It must have an attachment reference.',
		searchListMethod: 'searchRestAttachmentObjects',
		listHint:
			'The standard objects that can have an attachment, from the catalog. The list does not call the API.',
	}),
	displayOptions: show(['attachFile']),
};

function locator(
	displayName: string,
	name: string,
	description: string,
	searchListMethod: string,
	idPlaceholder: string,
	idHint: string,
	operation: string,
): INodeProperties {
	return {
		displayName,
		name,
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		description,
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				hint: 'Searches by name and ID. Each page of the list is one API transaction.',
				typeOptions: { searchListMethod, searchable: true },
			},
			{
				displayName: 'By Key',
				name: 'key',
				type: 'string',
				placeholder: 'e.g. 10',
				hint: 'The key that Sage Intacct assigns',
			},
			{
				displayName: 'By ID',
				name: 'id',
				type: 'string',
				placeholder: idPlaceholder,
				hint: idHint,
			},
		],
		displayOptions: show([operation]),
	};
}

const attachProperties: INodeProperties[] = [
	objectProperty,
	documentRecordLocator('The record to attach the file to', ['attachFile']),
	{
		displayName: 'Input Binary Field',
		name: 'binaryPropertyName',
		type: 'string',
		default: 'data',
		required: true,
		hint: 'The name of the input binary field that has the file',
		displayOptions: show(['attachFile']),
	},
	locator(
		'Folder',
		'folder',
		'The attachment folder of the new attachment. The node uses it only when it creates an attachment.',
		'searchRestFolders',
		'e.g. Invoices',
		'The ID of the folder, which is its name. The node sends it without an API transaction.',
		'attachFile',
	),
	{
		displayName: 'Options',
		name: 'restOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['attachFile']),
		options: [
			{
				displayName: 'Add to Existing Attachment',
				name: 'addToExisting',
				type: 'boolean',
				default: false,
				description:
					'Whether to add the file to the attachment that the record already has. The node reads the record to find it, which is one API transaction. When the record has no attachment, the node creates one.',
			},
			{
				displayName: 'Attachment Description',
				name: 'attachmentDescription',
				type: 'string',
				default: '',
				description: 'The description of a new attachment',
			},
			{
				displayName: 'Attachment ID',
				name: 'attachmentId',
				type: 'string',
				default: '',
				placeholder: 'e.g. BILL-0001',
				description:
					'The unique ID of a new attachment. The default is the file name. Use an expression with a unique value when files can have the same name.',
			},
			{
				displayName: 'Attachment Name',
				name: 'attachmentName',
				type: 'string',
				default: '',
				description: 'The name of a new attachment. The default is the file name.',
			},
			{
				displayName: 'Create Folder If Missing',
				name: 'createFolder',
				type: 'boolean',
				default: false,
				description:
					'Whether to create the folder when no folder has the ID. Only for the By ID mode of Folder. The node reads the folder first, which is one API transaction.',
			},
			{
				displayName: 'File Name',
				name: 'fileName',
				type: 'string',
				default: '',
				placeholder: 'e.g. invoice.pdf',
				description:
					'The name of the file in Sage Intacct, with the extension. The default is the file name of the binary data.',
			},
			{
				displayName: 'Transaction Definition',
				name: 'documentName',
				type: 'string',
				default: '',
				placeholder: 'e.g. Purchase Order',
				description:
					'The transaction definition of an order entry, purchasing or inventory control document. These objects require it.',
			},
		],
	},
];

const downloadProperties: INodeProperties[] = [
	locator(
		'Attachment',
		'attachment',
		'The attachment with the files',
		'searchRestAttachments',
		'e.g. ATT-0001',
		'The ID of the attachment. The node finds the key with one more API transaction.',
		'downloadFiles',
	),
	{
		displayName: 'Put Output File in Field',
		name: 'binaryPropertyName',
		type: 'string',
		default: 'data',
		required: true,
		hint: 'The name of the output binary field for each file',
		displayOptions: show(['downloadFiles']),
	},
];

export function attachmentDescription(): INodeProperties[] {
	return [operationProperty, ...attachProperties, ...downloadProperties];
}
