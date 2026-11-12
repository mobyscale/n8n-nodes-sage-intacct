import { randomUUID } from 'node:crypto';
import type {
	IDataObject,
	IDisplayOptions,
	IExecuteFunctions,
	INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { getObjectFields, listObjects, toFieldTypes } from '../../discovery/xml';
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
import { MATCHING_FIELDS_LABELS, severalMatchesOption } from '../../shared/upsert';
import { locatorMode, locatorValue, toFieldList } from '../../shared/values';
import { getXmlObject, xmlObjectRLC } from '../../shared/xmlObject';
import { getResult, xmlRequest } from '../../transport/xml';
import { applyFieldTypes } from '../../xml/convert';
import { normalizeFilterDates, toReadByQueryString } from '../../xml/filterString';
import { MAX_KEYS, MAX_PAGE_SIZE, read, readByName } from '../../xml/functions';
import { XmlBuildError } from '../../xml/writer';
import type { OperationContext, OperationResult, ResourceModule } from '../types';
import type { FilterCondition } from './filters';
import { buildFilter, filtersProperty, matchOption } from './filters';
import { upsertMany } from './upsert';
import { createMany, DEFAULT_BATCH_SIZE, deleteMany, MAX_BATCH_SIZE, updateMany } from './write';

const RESOURCE = 'record';

const show = (operation: string[], extra: IDisplayOptions['show'] = {}): IDisplayOptions => ({
	show: { resource: [RESOURCE], operation, ...extra },
});

const convertTypesOption: INodeProperties = {
	displayName: 'Convert Types',
	name: 'convertTypes',
	type: 'boolean',
	default: true,
	description:
		'Whether to convert numbers, booleans and dates to JSON types with the field types of the object. This reads the field list of the object once and keeps it for 10 minutes. If off, all values stay strings as Sage Intacct sends them.',
};

const docparidOption: INodeProperties = {
	displayName: 'Document Type',
	name: 'docparid',
	type: 'string',
	default: '',
	description:
		'The transaction definition (docparid) of a transaction object such as SODOCUMENT or PODOCUMENT. Leave empty for other objects.',
};

const batchSizeOption: INodeProperties = {
	displayName: 'Batch Size',
	name: 'batchSize',
	type: 'number',
	typeOptions: { minValue: 1, maxValue: MAX_BATCH_SIZE },
	default: DEFAULT_BATCH_SIZE,
	description: `The number of input items that the node sends in one XML request. The maximum is ${MAX_BATCH_SIZE}.`,
};

const additionalFieldsJsonOption: INodeProperties = {
	displayName: 'Additional Fields (JSON)',
	name: 'additionalFieldsJson',
	type: 'json',
	default: '{}',
	description:
		'More fields as a JSON object. These values replace mapper values with the same name. Use nested objects and arrays for nested elements, for example {"DISPLAYCONTACT": {"EMAIL1": "user@example.com"}}.',
};

const selectFieldsOption = (hint: string): INodeProperties => ({
	displayName: 'Field Names or IDs',
	name: 'selectFields',
	type: 'multiOptions',
	typeOptions: {
		loadOptionsMethod: 'getXmlFieldOptions',
		loadOptionsDependsOn: ['xmlObject.value'],
	},
	default: [],
	description:
		'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
	hint,
});

const selectFieldNamesOption: INodeProperties = {
	displayName: 'Field Names (Comma-Separated)',
	name: 'selectFieldNames',
	type: 'string',
	default: '',
	placeholder: 'e.g. CUSTOMERID, NAME, DISPLAYCONTACT.EMAIL1',
	description:
		'More fields to return, separated by commas. Use it for fields that the list does not show. The node adds them to the Field Names or IDs.',
};

function selectedFields(options: RecordOptions): string[] {
	return toFieldList([
		...toFieldList(options.selectFields),
		...toFieldList(options.selectFieldNames),
	]);
}

const description: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: [RESOURCE] } },
		options: [
			{
				name: 'Create',
				value: 'create',
				description: 'Create a record. Many input items go in one request.',
				action: 'Create a record',
			},
			{
				name: 'Create or Update',
				value: 'upsert',
				description: 'Create a new record, or update the current one if it already exists (upsert)',
				action: 'Create or update a record',
			},
			{
				name: 'Delete',
				value: 'delete',
				description: 'Delete records by record number',
				action: 'Delete records',
			},
			{
				name: 'Get',
				value: 'get',
				description: 'Get a record by record number or by name',
				action: 'Get a record',
			},
			{
				name: 'Get Fields',
				value: 'getFields',
				description: 'Get the field definitions of an object',
				action: 'Get the fields of an object',
			},
			{
				name: 'Get Many',
				value: 'getAll',
				description: 'Get many records of an object',
				action: 'Get many records',
			},
			{
				name: 'List Objects',
				value: 'listObjects',
				description: 'List the objects of the company, also custom objects',
				action: 'List objects',
			},
			{
				name: 'Update',
				value: 'update',
				description: 'Update a record by record number. Many input items go in one request.',
				action: 'Update a record',
			},
		],
		default: 'get',
	},
	{
		...xmlObjectRLC,
		displayOptions: show(['create', 'delete', 'get', 'getAll', 'getFields', 'update', 'upsert']),
	},

	// Get
	{
		displayName: 'Record',
		name: 'record',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		description: 'The record to get',
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				hint: 'Searches the records of the object by name and ID. Each page of the list is one API transaction.',
				typeOptions: { searchListMethod: 'searchXmlRecords', searchable: true },
			},
			{
				displayName: 'By Record Number',
				name: 'recordNo',
				type: 'string',
				placeholder: 'e.g. 10',
				hint: 'The RECORDNO of the record',
			},
			{
				displayName: 'By Name or ID',
				name: 'name',
				type: 'string',
				placeholder: 'e.g. C-0001',
				hint: 'The value of the name or ID field of the object, for example a CUSTOMERID',
			},
		],
		displayOptions: show(['get']),
	},
	{
		displayName: 'Options',
		name: 'recordOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['get']),
		options: [
			convertTypesOption,
			docparidOption,
			selectFieldNamesOption,
			selectFieldsOption('The fields to return. Empty returns all fields.'),
		],
	},

	// Get Many
	...returnAllProperties(show(['getAll'])),
	...entityProperties(show(['getAll'])),
	filtersProperty(show(['getAll'])),
	{
		displayName: 'Options',
		name: 'recordOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['getAll']),
		options: [
			{
				displayName: 'API Function',
				name: 'apiFunction',
				type: 'options',
				options: [
					{
						name: 'Query',
						value: 'query',
						description: 'The query function with offset paging. Supports Sort.',
					},
					{
						name: 'Read By Query',
						value: 'readByQuery',
						description:
							'The legacy readByQuery function with readMore paging. Use it for objects that do not support the query function.',
					},
				],
				default: 'query',
			},
			{
				displayName: 'Case Insensitive',
				name: 'caseInsensitive',
				type: 'boolean',
				default: false,
				description:
					'Whether text comparisons in the filter ignore case. Only for the Query function.',
			},
			convertTypesOption,
			docparidOption,
			selectFieldNamesOption,
			selectFieldsOption(
				'The fields to return. Empty returns all fields of the object. The Query function then reads the field list of the object.',
			),
			{
				displayName: 'Filter (JSON)',
				name: 'filterJson',
				type: 'json',
				default: '',
				description:
					'An advanced filter as a JSON tree, for example {"and": [{"field": "STATUS", "op": "equalto", "value": "active"}, {"field": "NAME", "op": "like", "value": "Example%"}]}. Records must also match the Filters.',
			},
			matchOption,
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
			sortOption(),
		],
	},

	// Create and Update
	{
		displayName: 'Fields',
		name: 'recordFields',
		type: 'resourceMapper',
		noDataExpression: true,
		default: { mappingMode: 'defineBelow', value: null },
		required: true,
		typeOptions: {
			loadOptionsDependsOn: ['xmlObject.value', 'recordOptions.docparid'],
			resourceMapper: {
				resourceMapperMethod: 'getXmlRecordFields',
				mode: 'add',
				fieldWords: { singular: 'field', plural: 'fields' },
				addAllFields: false,
				multiKeyMatch: false,
				supportAutoMap: true,
			},
		},
		displayOptions: show(['create', 'update']),
	},
	{
		displayName: 'Fields',
		name: 'recordFields',
		type: 'resourceMapper',
		noDataExpression: true,
		default: { mappingMode: 'defineBelow', value: null },
		required: true,
		typeOptions: {
			loadOptionsDependsOn: ['xmlObject.value', 'recordOptions.docparid', 'operation'],
			resourceMapper: {
				resourceMapperMethod: 'getXmlRecordFields',
				mode: 'upsert',
				fieldWords: { singular: 'field', plural: 'fields' },
				addAllFields: false,
				multiKeyMatch: true,
				supportAutoMap: true,
				matchingFieldsLabels: MATCHING_FIELDS_LABELS,
			},
		},
		displayOptions: show(['upsert']),
	},
	{
		displayName: 'Options',
		name: 'recordOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['create', 'update']),
		options: [additionalFieldsJsonOption, batchSizeOption, docparidOption],
	},
	{
		displayName: 'Options',
		name: 'recordOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['upsert']),
		options: [
			additionalFieldsJsonOption,
			{
				...batchSizeOption,
				description: `The number of input items for one query and one XML request. The maximum is ${MAX_BATCH_SIZE}. A record that the query finds gets an update, and the other items get a create.`,
			},
			docparidOption,
			severalMatchesOption,
		],
	},

	// Delete
	{
		displayName: 'Records',
		name: 'recordNumbers',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		description: 'The record to delete, or the record numbers of more records',
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				hint: 'Searches the records of the object by name and ID. Each page of the list is one API transaction.',
				typeOptions: { searchListMethod: 'searchXmlRecords', searchable: true },
			},
			{
				displayName: 'By Record Numbers',
				name: 'recordNo',
				type: 'string',
				placeholder: 'e.g. 10, 11',
				hint: `The RECORDNO of each record to delete. Separate more than one with commas (maximum ${MAX_KEYS}).`,
			},
		],
		displayOptions: show(['delete']),
	},
	{
		displayName: 'Options',
		name: 'recordOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['delete']),
		options: [batchSizeOption],
	},

	// Get Fields
	{
		displayName: 'Options',
		name: 'recordOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['getFields']),
		options: [
			docparidOption,
			{
				displayName: 'Include Relationships',
				name: 'includeRelationships',
				type: 'boolean',
				default: false,
				description:
					'Whether to also return the relationships of the object, one item for each, with "kind" set to "relationship"',
			},
		],
	},
];

interface RecordOptions {
	apiFunction?: 'query' | 'readByQuery';
	caseInsensitive?: boolean;
	convertTypes?: boolean;
	docparid?: string;
	filterJson?: unknown;
	filterMatch?: string;
	includeRelationships?: boolean;
	pageSize?: number;
	selectFieldNames?: string;
	selectFields?: string[] | string;
	showPrivate?: boolean;
	sort?: unknown;
}

function readOptions(ctx: IExecuteFunctions, itemIndex: number): RecordOptions {
	return ctx.getNodeParameter('recordOptions', itemIndex, {}) as RecordOptions;
}

function docparidOf(options: RecordOptions): string | undefined {
	return typeof options.docparid === 'string' && options.docparid.trim()
		? options.docparid.trim()
		: undefined;
}

function buildError(ctx: IExecuteFunctions, error: unknown, itemIndex: number): unknown {
	return error instanceof XmlBuildError
		? new NodeOperationError(ctx.getNode(), error.message, { itemIndex })
		: error;
}

async function get(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const object = getXmlObject(this, itemIndex);
	const options = readOptions(this, itemIndex);
	const docparid = docparidOf(options);
	const fields = selectedFields(options);
	const select = fields.length > 0 ? fields : ['*'];
	const record = this.getNodeParameter('record', itemIndex, '');
	const byName = locatorMode(record) === 'name';
	const key = locatorValue(record);
	if (!key) {
		throw new NodeOperationError(
			this.getNode(),
			byName ? 'Set the name or ID of the record' : 'Set the record number',
			{ itemIndex },
		);
	}

	let fn: string;
	try {
		fn = byName
			? readByName(object, [key], select, docparid, randomUUID())
			: read(object, [key], select, docparid, randomUUID());
	} catch (error) {
		throw buildError(this, error, itemIndex);
	}
	const response = await xmlRequest.call(this, { functions: [fn], itemIndex });
	const records = getResult(this, response, 0, itemIndex).data?.records ?? [];
	if (records.length === 0) {
		throw new NodeOperationError(this.getNode(), `No ${object} record was found for "${key}"`, {
			itemIndex,
		});
	}
	if (options.convertTypes === false) return records;
	const types = toFieldTypes((await getObjectFields(this, object, docparid)).fields);
	return records.map((record) => applyFieldTypes(record, types));
}

async function getAll(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const object = getXmlObject(this, itemIndex);
	const options = readOptions(this, itemIndex);
	const docparid = docparidOf(options);
	const apiFunction = options.apiFunction ?? 'query';
	const convert = options.convertTypes !== false;
	const fields = selectedFields(options);
	const sort = readSort(options.sort);
	if (apiFunction === 'readByQuery' && sort.length > 0) {
		throw new NodeOperationError(this.getNode(), 'Only the Query function supports a sort', {
			itemIndex,
		});
	}

	const conditions =
		(this.getNodeParameter('filters', itemIndex, {}) as { conditions?: FilterCondition[] })
			.conditions ?? [];
	const match = options.filterMatch ?? 'and';
	const jsonFilter = parseXmlFilterJson(this, options.filterJson, itemIndex);

	const paging = {
		pageSize: readPageSize(options.pageSize),
		limit: readLimit(this, itemIndex),
		itemIndex,
	};

	const needsLookup = convert || (apiFunction === 'query' && fields.length === 0);
	const definition = needsLookup ? await getObjectFields(this, object, docparid) : undefined;
	const types = definition ? toFieldTypes(definition.fields) : undefined;

	let records: IDataObject[];
	try {
		const built = buildFilter(conditions, match, jsonFilter);
		const filter = built && normalizeFilterDates(built, types);
		if (apiFunction === 'readByQuery') {
			records = await readByQueryRecords(
				this,
				{
					object,
					query: toReadByQueryString(filter),
					fields: fields.length ? fields : ['*'],
					docparid,
				},
				paging,
			);
		} else {
			const select =
				fields.length > 0 ? fields : (definition?.fields ?? []).map((field) => field.id);
			if (select.length === 0) {
				throw new NodeOperationError(
					this.getNode(),
					`Sage Intacct returned no fields for ${object}. Set the fields in the options.`,
					{ itemIndex },
				);
			}
			const flags =
				options.caseInsensitive || options.showPrivate
					? { caseInsensitive: options.caseInsensitive, showPrivate: options.showPrivate }
					: undefined;
			records = await queryRecords(
				this,
				{ object, select, filter, orderBy: sort, options: flags, docparid },
				paging,
			);
		}
	} catch (error) {
		throw buildError(this, error, itemIndex);
	}

	if (!convert || !types) return records;
	return records.map((record) => applyFieldTypes(record, types));
}

function assertQueryFunction(ctx: IExecuteFunctions, itemIndex: number): void {
	if (readOptions(ctx, itemIndex).apiFunction === 'readByQuery') {
		throw readByQueryAcrossEntitiesError(ctx, itemIndex);
	}
}

async function getFields(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const object = getXmlObject(this, itemIndex);
	const options = readOptions(this, itemIndex);
	const definition = await getObjectFields(this, object, docparidOf(options));
	const output: IDataObject[] = definition.fields.map((field) => ({ ...field }));
	if (options.includeRelationships) {
		output.push(
			...definition.relationships.map((relationship) => ({
				kind: 'relationship',
				...relationship,
			})),
		);
	}
	return output;
}

async function listObjectsOperation(this: IExecuteFunctions): Promise<OperationResult> {
	const objects = await listObjects(this);
	return objects.map((object) => ({ name: object.name, label: object.label }));
}

export const recordResource: ResourceModule = {
	option: { name: 'Record', value: RESOURCE },
	authentications: ['webServices'],
	description,
	operations: {
		get,
		getAll: acrossEntities(getAll, assertQueryFunction),
		getFields,
		listObjects: listObjectsOperation,
	},
	bulkOperations: {
		create: createMany,
		update: updateMany,
		upsert: upsertMany,
		delete: deleteMany,
	},
};
