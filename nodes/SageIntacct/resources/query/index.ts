import type { IDisplayOptions, IExecuteFunctions, INodeProperties } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { getObjectFields } from '../../discovery/xml';
import {
	acrossEntities,
	entityProperties,
	readByQueryAcrossEntitiesError,
} from '../../shared/acrossEntities';
import {
	DEFAULT_PAGE_SIZE,
	parseXmlFilterJson,
	queryRecords,
	readByQueryRecords,
	readLimit,
	readPageSize,
	readSort,
	returnAllProperties,
	sortOption,
} from '../../shared/xmlRead';
import { toFieldList } from '../../shared/values';
import { getXmlObject, xmlObjectRLC } from '../../shared/xmlObject';
import { MAX_PAGE_SIZE } from '../../xml/functions';
import type { OperationContext, OperationResult, ResourceModule } from '../types';

const RESOURCE = 'query';

const show = (extra: IDisplayOptions['show'] = {}): IDisplayOptions => ({
	show: { resource: [RESOURCE], operation: ['run'], ...extra },
});

const description: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: [RESOURCE] } },
		options: [
			{
				name: 'Run',
				value: 'run',
				description: 'Run a query with a filter that you write',
				action: 'Run a query',
			},
		],
		default: 'run',
	},
	{ ...xmlObjectRLC, displayOptions: show() },
	{
		displayName: 'Function',
		name: 'queryFunction',
		type: 'options',
		options: [
			{
				name: 'Query',
				value: 'query',
				description: 'The query function with a filter tree and offset paging',
			},
			{
				name: 'Read By Query',
				value: 'readByQuery',
				description: 'The legacy readByQuery function with a query string and readMore paging',
			},
		],
		default: 'query',
		displayOptions: show(),
	},
	{
		displayName: 'Filter (JSON)',
		name: 'queryFilter',
		type: 'json',
		default: '',
		description:
			'The filter tree, for example {"and": [{"field": "STATUS", "op": "equalto", "value": "active"}, {"field": "WHENMODIFIED", "op": "greaterthan", "value": "01/01/2026"}]}. Write dates as MM/DD/YYYY. Empty returns all records.',
		displayOptions: show({ queryFunction: ['query'] }),
	},
	{
		displayName: 'Query',
		name: 'queryString',
		type: 'string',
		default: '',
		placeholder: "e.g. STATUS = 'active' AND WHENMODIFIED > '01/01/2026'",
		description:
			'The query string exactly as readByQuery expects it. Empty returns all records. The node does not change it.',
		displayOptions: show({ queryFunction: ['readByQuery'] }),
	},
	{
		displayName: 'Fields',
		name: 'queryFields',
		type: 'string',
		default: '*',
		placeholder: 'e.g. RECORDNO, CUSTOMERID, NAME',
		description:
			'The fields to return, separated by commas. With "*" the Query function reads the field list of the object first, and Read By Query returns all fields.',
		displayOptions: show(),
	},
	...returnAllProperties(show()),
	...entityProperties(show()),
	{
		displayName: 'Options',
		name: 'queryOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(),
		options: [
			{
				displayName: 'Case Insensitive',
				name: 'caseInsensitive',
				type: 'boolean',
				default: false,
				description:
					'Whether text comparisons in the filter ignore case. Only for the Query function.',
			},
			{
				displayName: 'Document Type',
				name: 'docparid',
				type: 'string',
				default: '',
				description:
					'The transaction definition (docparid) of a transaction object such as SODOCUMENT or PODOCUMENT. Leave empty for other objects.',
			},
			{
				displayName: 'Page Size',
				name: 'pageSize',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: MAX_PAGE_SIZE },
				default: DEFAULT_PAGE_SIZE,
				description: `The number of records in one request. Each request is one API transaction. The maximum is ${MAX_PAGE_SIZE}.`,
			},
			{
				displayName: 'Show Private',
				name: 'showPrivate',
				type: 'boolean',
				default: false,
				description:
					'Whether to include records that are private to entities. Only for the Query function.',
			},
			sortOption({ show: { '/queryFunction': ['query'] } }),
		],
	},
];

interface QueryResourceOptions {
	caseInsensitive?: boolean;
	docparid?: string;
	pageSize?: number;
	showPrivate?: boolean;
	sort?: unknown;
}

async function run(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const object = getXmlObject(this, itemIndex);
	const options = this.getNodeParameter('queryOptions', itemIndex, {}) as QueryResourceOptions;
	const docparid = options.docparid?.trim() || undefined;
	const fn = this.getNodeParameter('queryFunction', itemIndex, 'query') as string;
	const fields = toFieldList(this.getNodeParameter('queryFields', itemIndex, '*'));
	const allFields = fields.length === 0 || (fields.length === 1 && fields[0] === '*');
	const paging = {
		pageSize: readPageSize(options.pageSize),
		limit: readLimit(this, itemIndex),
		itemIndex,
	};

	// The node turns an XmlBuildError of the builders into a NodeOperationError with its message.
	if (fn === 'readByQuery') {
		const query = String(this.getNodeParameter('queryString', itemIndex, '') ?? '').trim();
		return await readByQueryRecords(
			this,
			{ object, query, fields: allFields ? ['*'] : fields, docparid },
			paging,
		);
	}

	const filter = parseXmlFilterJson(
		this,
		this.getNodeParameter('queryFilter', itemIndex, ''),
		itemIndex,
	);
	const select = allFields
		? (await getObjectFields(this, object, docparid)).fields.map((field) => field.id)
		: fields;
	if (select.length === 0) {
		throw new NodeOperationError(
			this.getNode(),
			`Sage Intacct returned no fields for ${object}. Set the fields.`,
			{ itemIndex },
		);
	}
	const flags =
		options.caseInsensitive || options.showPrivate
			? { caseInsensitive: options.caseInsensitive, showPrivate: options.showPrivate }
			: undefined;
	return await queryRecords(
		this,
		{
			object,
			select,
			filter,
			orderBy: readSort(options.sort),
			options: flags,
			docparid,
		},
		paging,
	);
}

function assertQueryFunction(ctx: IExecuteFunctions, itemIndex: number): void {
	if (ctx.getNodeParameter('queryFunction', itemIndex, 'query') === 'readByQuery') {
		throw readByQueryAcrossEntitiesError(ctx, itemIndex);
	}
}

export const queryResource: ResourceModule = {
	option: { name: 'Query', value: RESOURCE },
	authentications: ['webServices'],
	description,
	operations: { run: acrossEntities(run, assertQueryFunction) },
};
