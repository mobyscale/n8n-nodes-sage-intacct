import type { IDisplayOptions, INodeProperties } from 'n8n-workflow';

import { getModules } from '../../catalog';
import { fieldLocator, valueLocator } from '../../shared/locators';
import { FILTER_OPERATORS } from '../../shared/restQuery';
import {
	CUSTOM_OBJECT_RESOURCE,
	REST_OBJECT_PARAMETER,
	restObjectLocator,
} from '../../shared/restObject';
import { MATCHING_FIELDS_LABELS, severalMatchesOption } from '../../shared/upsert';
import { entityProperties } from '../../shared/acrossEntities';
import { returnAllProperties } from '../../shared/xmlRead';
import { DEFAULT_BATCH_SIZE, MAX_BATCH_SIZE } from './bulk';

const MODULE_RESOURCES = getModules().map((module) => module.key);

export const REST_RESOURCES = [...MODULE_RESOURCES, CUSTOM_OBJECT_RESOURCE];

const show = (operation: string[], extra: IDisplayOptions['show'] = {}): IDisplayOptions => ({
	show: { resource: REST_RESOURCES, operation, ...extra },
});

const OBJECT_DEPENDENCY = `${REST_OBJECT_PARAMETER}.value`;

const fieldPicker = {
	loadOptionsMethod: 'getRestFieldOptions',
	loadOptionsDependsOn: [OBJECT_DEPENDENCY],
};

const PICKER_DESCRIPTION =
	'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>';

const operationProperty: INodeProperties = {
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	noDataExpression: true,
	displayOptions: { show: { resource: REST_RESOURCES } },
	options: [
		{
			name: 'Create',
			value: 'create',
			description: 'Create a record',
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
			description: 'Delete a record by key',
			action: 'Delete a record',
		},
		{
			name: 'Get',
			value: 'get',
			description: 'Get a record by key or by ID',
			action: 'Get a record',
		},
		{
			name: 'Get Many',
			value: 'getMany',
			description: 'Get many records with the query service',
			action: 'Get many records',
		},
		{
			name: 'Run Action',
			value: 'runAction',
			description: 'Run a workflow action on a record, for example submit or reverse',
			action: 'Run an action on a record',
		},
		{
			name: 'Update',
			value: 'update',
			description: 'Update a record by key',
			action: 'Update a record',
		},
	],
	default: 'get',
};

const objectProperties: INodeProperties[] = [
	{
		...restObjectLocator({
			name: REST_OBJECT_PARAMETER,
			description: 'The object of the module. By Path takes any object path.',
			searchListMethod: 'searchRestObjects',
			listHint:
				'The standard objects of the module from the catalog. The list does not call the API.',
		}),
		displayOptions: { show: { resource: MODULE_RESOURCES } },
	},
	{
		...restObjectLocator({
			name: REST_OBJECT_PARAMETER,
			description: 'A custom object of the Platform Services',
			searchListMethod: 'searchRestCustomObjects',
			listHint:
				'The custom objects of your company from the model service. This is one API transaction every 10 minutes.',
			customObject: true,
		}),
		displayOptions: { show: { resource: [CUSTOM_OBJECT_RESOURCE] } },
	},
];

const batchSizeOption: INodeProperties = {
	displayName: 'Batch Size',
	name: 'batchSize',
	type: 'number',
	typeOptions: { minValue: 1, maxValue: MAX_BATCH_SIZE },
	default: DEFAULT_BATCH_SIZE,
	description: `The number of input items that the node sends in one composite request. The maximum is ${MAX_BATCH_SIZE}. Use 1 to send one request for each item.`,
};

/** The record picker. Get also finds a record by the value of its ID field. */
function recordLocator(byId: boolean): INodeProperties {
	const locator: INodeProperties = {
		displayName: 'Record',
		name: 'key',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		description: 'The record to use',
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
				placeholder: 'e.g. C-0001',
				hint: 'The value of the ID field of the record, for example a customer ID',
			},
		],
	};
	return byId
		? locator
		: { ...locator, modes: locator.modes?.filter((mode) => mode.name !== 'id') };
}

const additionalFieldsOptions: INodeProperties[] = [
	{
		displayName: 'Additional Field Names (Comma-Separated)',
		name: 'additionalFieldNames',
		type: 'string',
		default: '',
		placeholder: 'e.g. creditLimit, totalDue',
		description:
			'More fields to return, separated by commas. Use it for fields that the list does not show. The node adds them to the Additional Field Names or IDs.',
	},
	{
		displayName: 'Additional Field Names or IDs',
		name: 'additionalFields',
		type: 'multiOptions',
		typeOptions: fieldPicker,
		default: [],
		description: `Fields to return in addition to the default fields. ${PICKER_DESCRIPTION}.`,
		hint: 'Use dotted names for fields of groups and references, for example audit.createdDateTime or customer.id',
	},
];

const returnAllFieldsOption: INodeProperties = {
	displayName: 'Return All Fields',
	name: 'returnAllFields',
	type: 'boolean',
	default: false,
	description:
		'Whether to return all fields of the object instead of the default fields. Get reads the full record. Get Many reads the field list of the object, which is one more API transaction every 10 minutes.',
};

const getProperties: INodeProperties[] = [
	{ ...recordLocator(true), displayOptions: show(['get']) },
	{
		displayName: 'Options',
		name: 'restOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['get']),
		options: [...additionalFieldsOptions, returnAllFieldsOption],
	},
];

const getManyProperties: INodeProperties[] = [
	...returnAllProperties(show(['getMany'])),
	...entityProperties(show(['getMany'])),
	{
		displayName: 'Filters',
		name: 'restFilters',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		placeholder: 'Add Condition',
		default: {},
		description: 'Conditions that the records must match',
		displayOptions: show(['getMany']),
		options: [
			{
				displayName: 'Condition',
				name: 'conditions',
				values: [
					fieldLocator('searchRestFields', 'e.g. status'),
					{
						displayName: 'Operator',
						name: 'operator',
						type: 'options',
						options: FILTER_OPERATORS,
						default: '$eq',
					},
					valueLocator('searchRestFilterValues', {
						hint: 'For In, Not In, Between and Not Between, separate the values with commas',
						description:
							'The value to compare. Write dates as YYYY-MM-DD. Equal and Not Equal send true and false as booleans.',
					}),
				],
			},
		],
	},
	{
		displayName: 'Options',
		name: 'restOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['getMany']),
		options: [
			...additionalFieldsOptions,
			{
				displayName: 'As Of Date',
				name: 'asOfDate',
				type: 'dateTime',
				default: '',
				description:
					'The date for relative date values in filters, such as priorMonth. The default is the current date.',
			},
			{
				displayName: 'Case Sensitive',
				name: 'caseSensitive',
				type: 'boolean',
				default: true,
				description: 'Whether text comparisons in the filter respect case',
			},
			{
				displayName: 'Filter (JSON)',
				name: 'filterJson',
				type: 'json',
				default: '',
				description:
					'An advanced filter that replaces the Filters. Use an array such as [{"$eq": {"status": "active"}}] or an object such as {"filters": [...], "filterExpression": "1 or 2", "filterParameters": {...}}.',
			},
			{
				displayName: 'Filter Expression',
				name: 'filterExpression',
				type: 'string',
				default: '',
				placeholder: 'e.g. (1 and 2) or 3',
				description:
					'How to combine the Filters conditions. The numbers are the positions of the conditions, from 1. Replaces Match.',
			},
			{
				displayName: 'Include Hierarchy Fields',
				name: 'includeHierarchyFields',
				type: 'boolean',
				default: false,
				description: 'Whether to include the hierarchy information of each record',
			},
			{
				displayName: 'Include Private',
				name: 'includePrivate',
				type: 'boolean',
				default: false,
				description:
					'Whether to include records of private entities when you query from the top level of a multi-entity company',
			},
			{
				displayName: 'Match',
				name: 'filterMatch',
				type: 'options',
				options: [
					{ name: 'All Conditions', value: 'and' },
					{ name: 'Any Condition', value: 'or' },
				],
				default: 'and',
				description: 'Whether a record must match all conditions of the Filters or at least one',
			},
			returnAllFieldsOption,
			{
				displayName: 'Sort',
				name: 'sort',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true, sortable: true },
				placeholder: 'Add Sort Rule',
				default: {},
				description: 'The order of the records',
				options: [
					{
						displayName: 'Rule',
						name: 'rules',
						values: [
							fieldLocator('searchRestFields', 'e.g. status'),
							{
								displayName: 'Direction',
								name: 'direction',
								type: 'options',
								options: [
									{ name: 'Ascending', value: 'asc' },
									{ name: 'Descending', value: 'desc' },
								],
								default: 'asc',
							},
						],
					},
				],
			},
		],
	},
];

const MAPPER_DEPENDENCIES = [OBJECT_DEPENDENCY, 'operation', 'restOptions.loadReferenceValues'];

const additionalFieldsJsonOption: INodeProperties = {
	displayName: 'Additional Fields (JSON)',
	name: 'additionalFieldsJson',
	type: 'json',
	default: '{}',
	description:
		'More fields as a JSON object. These values merge over the mapper values. Use nested objects for groups and references, and arrays for lines, for example {"lines": [{"txnAmount": "10.00"}]}.',
};

const loadReferenceValuesOption: INodeProperties = {
	displayName: 'Load Reference Values',
	name: 'loadReferenceValues',
	type: 'boolean',
	default: true,
	description:
		'Whether the field mapper lists the values of the department, location, class and other dimension references. Each dimension object is one API transaction every 10 minutes. A dimension with more than 200 values stays a text field. This option changes only the field mapper.',
};

const returnFullRecordOption: INodeProperties = {
	displayName: 'Return Full Record',
	name: 'returnFullRecord',
	type: 'boolean',
	default: false,
	description:
		'Whether to read the full record after the write. This is one more API transaction for each record. If off, the node returns the key, ID and href.',
};

const writeProperties: INodeProperties[] = [
	{ ...recordLocator(false), displayOptions: show(['update', 'delete']) },
	{
		displayName: 'Fields',
		name: 'restFields',
		type: 'resourceMapper',
		noDataExpression: true,
		default: { mappingMode: 'defineBelow', value: null },
		required: true,
		typeOptions: {
			loadOptionsDependsOn: MAPPER_DEPENDENCIES,
			resourceMapper: {
				resourceMapperMethod: 'getRestRecordFields',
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
		name: 'restFields',
		type: 'resourceMapper',
		noDataExpression: true,
		default: { mappingMode: 'defineBelow', value: null },
		required: true,
		typeOptions: {
			loadOptionsDependsOn: MAPPER_DEPENDENCIES,
			resourceMapper: {
				resourceMapperMethod: 'getRestRecordFields',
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
		name: 'restOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['create', 'update']),
		options: [
			additionalFieldsJsonOption,
			batchSizeOption,
			loadReferenceValuesOption,
			returnFullRecordOption,
		],
	},
	{
		displayName: 'Options',
		name: 'restOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['upsert']),
		options: [
			additionalFieldsJsonOption,
			{
				...batchSizeOption,
				description: `The number of input items for one query and one composite request. The maximum is ${MAX_BATCH_SIZE}. A record that the query finds gets an update, and the other items get a create.`,
			},
			severalMatchesOption,
			loadReferenceValuesOption,
			returnFullRecordOption,
		],
	},
	{
		displayName: 'Options',
		name: 'restOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['delete']),
		options: [batchSizeOption],
	},
];

const runActionProperties: INodeProperties[] = [
	{
		displayName: 'Action',
		name: 'restAction',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		description: 'The workflow action to run',
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				hint: 'The actions of the object from the catalog. The list does not call the API.',
				typeOptions: { searchListMethod: 'searchRestActions', searchable: true },
			},
			{
				displayName: 'By Name',
				name: 'name',
				type: 'string',
				placeholder: 'e.g. submit',
				hint: 'The action name, also for an object that is not in the catalog',
				validation: [
					{
						type: 'regex',
						properties: {
							regex: '^\\s*[A-Za-z0-9_][A-Za-z0-9_-]*\\s*$',
							errorMessage: 'Not a valid action name',
						},
					},
				],
			},
		],
		displayOptions: show(['runAction']),
	},
	{
		...recordLocator(false),
		description: 'The record to run the action on. The node sends its key in the key field.',
		displayOptions: show(['runAction']),
	},
	{
		displayName: 'Action Fields',
		name: 'actionFields',
		type: 'resourceMapper',
		noDataExpression: true,
		default: { mappingMode: 'defineBelow', value: null },
		required: true,
		typeOptions: {
			loadOptionsDependsOn: [OBJECT_DEPENDENCY, 'restAction.value'],
			resourceMapper: {
				resourceMapperMethod: 'getRestActionFields',
				mode: 'add',
				fieldWords: { singular: 'field', plural: 'fields' },
				addAllFields: false,
				multiKeyMatch: false,
				supportAutoMap: true,
			},
		},
		displayOptions: show(['runAction']),
	},
	{
		displayName: 'Options',
		name: 'restOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['runAction']),
		options: [
			{
				displayName: 'Additional Fields (JSON)',
				name: 'additionalFieldsJson',
				type: 'json',
				default: '{}',
				description:
					'More request fields as a JSON object. These values merge over the action field values and the key of the record.',
			},
		],
	},
];

export function restDescription(): INodeProperties[] {
	return [
		operationProperty,
		...objectProperties,
		...getProperties,
		...getManyProperties,
		...writeProperties,
		...runActionProperties,
	];
}
