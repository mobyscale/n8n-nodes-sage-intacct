import type {
	IExecuteFunctions,
	INodeCredentialDescription,
	INodeExecutionData,
	INodeProperties,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { searchEntities } from './methods/entityListSearch';
import {
	searchPaymentBankAccounts,
	searchPaymentBills,
	searchPaymentCustomers,
	searchPaymentGlAccounts,
	searchPaymentInvoices,
	searchPaymentVendors,
} from './methods/paymentSearch';
import {
	searchRestActions,
	searchRestCustomObjects,
	searchRestFields,
	searchRestFilterValues,
	searchRestObjects,
} from './methods/restListSearch';
import {
	searchRestAttachmentObjects,
	searchRestAttachments,
	searchRestFolders,
} from './methods/restAttachmentMethods';
import {
	getRestDocumentHeaderFields,
	getRestDocumentLineFields,
	searchRestDocumentObjects,
} from './methods/restDocumentMethods';
import { getRestFieldOptions } from './methods/restLoadOptions';
import { searchRestProjects } from './methods/restProjectMethods';
import { searchRestRecords } from './methods/restRecordSearch';
import {
	getRestActionFields,
	getRestRecordFields,
	getRestServiceFields,
	getRestServiceQueryParameters,
} from './methods/restResourceMapping';
import { searchXmlFields, searchXmlFilterValues, searchXmlObjects } from './methods/xmlListSearch';
import { getXmlFieldOptions } from './methods/xmlLoadOptions';
import { searchXmlRecords } from './methods/xmlRecordSearch';
import { getXmlRecordFields } from './methods/xmlResourceMapping';
import { resources } from './resources';
import type { Authentication } from './resources/types';
import { executeBulk } from './shared/bulk';
import { REST_CREDENTIAL_TYPE, XML_CREDENTIAL_TYPE } from './shared/constants';
import { toErrorJson, toNodeError } from './shared/errors';
import { toExecutionData } from './shared/utils';

const resourceMap = new Map(resources.map((resource) => [resource.option.value, resource]));

const AUTHENTICATIONS: Array<{
	value: Authentication;
	name: string;
	credential: string;
}> = [
	{ value: 'oAuth2', name: 'OAuth2', credential: REST_CREDENTIAL_TYPE },
	{ value: 'webServices', name: 'Web Services (XML)', credential: XML_CREDENTIAL_TYPE },
];

const availableAuthentications = AUTHENTICATIONS.filter((authentication) =>
	resources.some((resource) => resource.authentications.includes(authentication.value)),
);

const credentials: INodeCredentialDescription[] = availableAuthentications.map(
	(authentication) => ({
		name: authentication.credential,
		required: true,
		displayOptions: { show: { authentication: [authentication.value] } },
	}),
);

function resourceOptions(authentication: Authentication): INodePropertyOptions[] {
	return resources
		.filter((resource) => resource.authentications.includes(authentication))
		.map((resource) => resource.option);
}

// Each authentication has its own resource list, because the REST API and the XML API do not
// support the same resources.
const resourceProperties: INodeProperties[] = [
	{
		displayName: 'Resource',
		name: 'resource',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { authentication: ['oAuth2'] } },
		options: resourceOptions('oAuth2'),
		default: 'accounts-payable',
	},
	{
		displayName: 'Resource',
		name: 'resource',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { authentication: ['webServices'] } },
		options: resourceOptions('webServices'),
		default: 'customXml',
	},
];

export class SageIntacct implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Sage Intacct',
		name: 'sageIntacct',
		icon: { light: 'file:sage-intacct.svg', dark: 'file:sage-intacct.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Work with Sage Intacct data through the REST API and the XML Web Services API',
		defaults: { name: 'Sage Intacct' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials,
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				options: availableAuthentications.map(({ name, value }) => ({ name, value })),
				default: 'oAuth2',
			},
			...resourceProperties,
			...resources.flatMap((resource) => resource.description),
		],
	};

	methods = {
		listSearch: {
			searchEntities,
			searchPaymentBankAccounts,
			searchPaymentBills,
			searchPaymentCustomers,
			searchPaymentGlAccounts,
			searchPaymentInvoices,
			searchPaymentVendors,
			searchRestActions,
			searchRestAttachmentObjects,
			searchRestAttachments,
			searchRestCustomObjects,
			searchRestDocumentObjects,
			searchRestFields,
			searchRestFilterValues,
			searchRestFolders,
			searchRestObjects,
			searchRestProjects,
			searchRestRecords,
			searchXmlFields,
			searchXmlFilterValues,
			searchXmlObjects,
			searchXmlRecords,
		},
		loadOptions: { getRestFieldOptions, getXmlFieldOptions },
		resourceMapping: {
			getRestActionFields,
			getRestDocumentHeaderFields,
			getRestDocumentLineFields,
			getRestRecordFields,
			getRestServiceFields,
			getRestServiceQueryParameters,
			getXmlRecordFields,
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const output: INodeExecutionData[] = [];

		// Resource and operation do not accept expressions, so the first item decides for all items.
		const bulkResource = items.length
			? resourceMap.get(this.getNodeParameter('resource', 0) as string)
			: undefined;
		const bulkHandler =
			bulkResource?.bulkOperations?.[this.getNodeParameter('operation', 0) as string];
		if (bulkResource && bulkHandler) {
			return [await executeBulk.call(this, bulkResource, bulkHandler)];
		}

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const authentication = this.getNodeParameter('authentication', itemIndex) as Authentication;
				const resourceName = this.getNodeParameter('resource', itemIndex) as string;
				const operationName = this.getNodeParameter('operation', itemIndex) as string;
				const resource = resourceMap.get(resourceName);
				const handler = resource?.operations[operationName];
				if (!resource || !handler || !resource.authentications.includes(authentication)) {
					throw new NodeOperationError(
						this.getNode(),
						`The operation "${operationName}" is not supported for "${resourceName}"`,
						{ itemIndex },
					);
				}

				const result = await handler.call(this, { itemIndex, authentication });
				output.push(...toExecutionData(result, itemIndex));
			} catch (error) {
				const nodeError = toNodeError(this.getNode(), error, itemIndex);
				if (this.continueOnFail()) {
					output.push({ json: toErrorJson(nodeError), pairedItem: { item: itemIndex } });
					continue;
				}
				throw nodeError;
			}
		}

		return [output];
	}
}
