import type {
	IDataObject,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IPollFunctions,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { searchXmlObjects } from '../SageIntacct/methods/xmlListSearch';
import { REST_CREDENTIAL_TYPE, XML_CREDENTIAL_TYPE } from '../SageIntacct/shared/constants';
import { toNodeError } from '../SageIntacct/shared/errors';
import { DEFAULT_MAX_RECORDS, pollSource, readMaxRecords } from './poll';
import { createRestSource, restProperties, searchRestTriggerObjects } from './rest';
import type { TriggerEvent } from './state';
import { createXmlSource, xmlProperties } from './xml';

const showRest = { '/authentication': ['oAuth2'] };
const showXml = { '/authentication': ['webServices'] };

export class SageIntacctTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Sage Intacct Trigger',
		name: 'sageIntacctTrigger',
		icon: { light: 'file:sage-intacct.svg', dark: 'file:sage-intacct.svg' },
		group: ['trigger'],
		version: 1,
		subtitle:
			'={{$parameter["event"] === "created" ? "Record Created" : "Record Created or Updated"}}',
		description: 'Starts the workflow when Sage Intacct records are created or updated',
		defaults: { name: 'Sage Intacct Trigger' },
		polling: true,
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: REST_CREDENTIAL_TYPE,
				required: true,
				displayOptions: { show: { authentication: ['oAuth2'] } },
			},
			{
				name: XML_CREDENTIAL_TYPE,
				required: true,
				displayOptions: { show: { authentication: ['webServices'] } },
			},
		],
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				options: [
					{ name: 'OAuth2 (REST)', value: 'oAuth2' },
					{ name: 'Web Services (XML)', value: 'webServices' },
				],
				default: 'oAuth2',
			},
			{
				displayName: 'Event',
				name: 'event',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Record Created',
						value: 'created',
						description: 'Trigger when a record is created',
					},
					{
						name: 'Record Created or Updated',
						value: 'createdOrUpdated',
						description: 'Trigger when a record is created or changed',
					},
				],
				default: 'createdOrUpdated',
			},
			...restProperties,
			...xmlProperties,
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Additional Fields',
						name: 'additionalFields',
						type: 'string',
						displayOptions: { show: showRest },
						default: '',
						placeholder: 'e.g. creditLimit, contacts.default.email1',
						description:
							'More fields to return, separated by commas. The node always returns the key, the timestamp field and the default fields of the object.',
					},
					{
						displayName: 'Convert Types',
						name: 'convertTypes',
						type: 'boolean',
						displayOptions: { show: showXml },
						default: true,
						description:
							'Whether to convert numbers, booleans and dates with the field types from lookup. When off, all values stay text.',
					},
					{
						displayName: 'Document Type',
						name: 'docparid',
						type: 'string',
						displayOptions: { show: showXml },
						default: '',
						placeholder: 'e.g. Sales Invoice',
						description: 'The transaction definition (docparid) of a transaction object',
					},
					{
						displayName: 'Fields',
						name: 'fields',
						type: 'string',
						displayOptions: { show: showXml },
						default: '',
						placeholder: 'e.g. CUSTOMERID, NAME, STATUS',
						description:
							'The fields to return, separated by commas. Empty returns all fields from lookup. The node always adds RECORDNO and the timestamp field.',
					},
					{
						displayName: 'Filter (JSON)',
						name: 'restFilter',
						type: 'json',
						displayOptions: { show: showRest },
						default: '',
						placeholder: '[{ "$eq": { "status": "active" } }]',
						description:
							'More conditions for the query service. An array of filters, or an object with "filters", "filterExpression" and "filterParameters". A record must match these filters too.',
					},
					{
						displayName: 'Filter (JSON)',
						name: 'xmlFilter',
						type: 'json',
						displayOptions: { show: showXml },
						default: '',
						placeholder: '{ "field": "STATUS", "op": "equalto", "value": "active" }',
						description:
							'More conditions as a filter tree, as in the Query resource. A record must match this filter too.',
					},
					{
						displayName: 'Max Records per Poll',
						name: 'maxRecords',
						type: 'number',
						typeOptions: { minValue: 1 },
						default: DEFAULT_MAX_RECORDS,
						description:
							'The maximum number of records for one poll. The next poll returns the other records.',
					},
				],
			},
		],
	};

	methods = { listSearch: { searchRestTriggerObjects, searchXmlObjects } };

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		try {
			const authentication = this.getNodeParameter('authentication', 'oAuth2') as string;
			const event = this.getNodeParameter('event') as TriggerEvent;
			const options = this.getNodeParameter('options', {}) as IDataObject;
			const source =
				authentication === 'webServices'
					? createXmlSource(this, event, options)
					: createRestSource(this, event, options);
			return await pollSource(this, source, readMaxRecords(options.maxRecords));
		} catch (error) {
			throw toNodeError(this.getNode(), error, 0);
		}
	}
}
