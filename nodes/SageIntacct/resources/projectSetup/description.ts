import type { IDisplayOptions, INodeProperties } from 'n8n-workflow';

import { DEFAULT_BATCH_SIZE, MAX_BATCH_SIZE } from '../rest/bulk';

export const PROJECT_SETUP_RESOURCE = 'projectSetup';

const show = (operation: string[]): IDisplayOptions => ({
	show: { resource: [PROJECT_SETUP_RESOURCE], operation },
});

const operationProperty: INodeProperties = {
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	noDataExpression: true,
	displayOptions: { show: { resource: [PROJECT_SETUP_RESOURCE] } },
	options: [
		{
			name: 'Create From Template',
			value: 'createFromTemplate',
			description: 'Copy a project with its tasks and project resources',
			action: 'Create a project from a template',
		},
	],
	default: 'createFromTemplate',
};

const createProperties: INodeProperties[] = [
	{
		displayName: 'Template Project',
		name: 'templateProject',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		description: 'The project to copy',
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				hint: 'Searches the projects by name and ID. Each page of the list is one API transaction.',
				typeOptions: { searchListMethod: 'searchRestProjects', searchable: true },
			},
			{
				displayName: 'By Key',
				name: 'key',
				type: 'string',
				placeholder: 'e.g. 10',
				hint: 'The key of the project, a number that Sage Intacct assigns',
			},
			{
				displayName: 'By ID',
				name: 'id',
				type: 'string',
				placeholder: 'e.g. TEMPLATE-01',
				hint: 'The ID of the project. The node finds the key with one more API transaction.',
			},
		],
		displayOptions: show(['createFromTemplate']),
	},
	{
		displayName: 'New Project ID',
		name: 'newProjectId',
		type: 'string',
		default: '',
		required: true,
		placeholder: 'e.g. P-0001',
		description: 'The unique ID of the new project',
		displayOptions: show(['createFromTemplate']),
	},
	{
		displayName: 'New Project Name',
		name: 'newProjectName',
		type: 'string',
		default: '',
		required: true,
		placeholder: 'e.g. Example Project',
		description: 'The name of the new project',
		displayOptions: show(['createFromTemplate']),
	},
	{
		displayName: 'Options',
		name: 'restOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: show(['createFromTemplate']),
		options: [
			{
				displayName: 'Additional Project Fields (JSON)',
				name: 'additionalFieldsJson',
				type: 'json',
				default: '{}',
				description:
					'More fields of the new project as a JSON object. They merge over the copy of the template. Nested objects merge, and arrays replace.',
			},
			{
				displayName: 'Batch Size',
				name: 'batchSize',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: MAX_BATCH_SIZE },
				default: DEFAULT_BATCH_SIZE,
				description: `The number of tasks or resources in one composite request. The maximum is ${MAX_BATCH_SIZE}.`,
			},
			{
				displayName: 'Copy Resources',
				name: 'copyResources',
				type: 'boolean',
				default: true,
				description:
					'Whether to copy the project resources (employees) of the template. The node reads them with one query.',
			},
			{
				displayName: 'Customer ID',
				name: 'customerId',
				type: 'string',
				default: '',
				placeholder: 'e.g. C-0001',
				description:
					'The customer of the new project. The default is the customer of the template.',
			},
			{
				displayName: 'Start Date',
				name: 'startDate',
				type: 'dateTime',
				default: '',
				description:
					'The start date of the new project. The node moves all dates of the project, its tasks and its resources by the days between the start date of the template and this date.',
			},
			{
				displayName: 'Task Field Overrides (JSON)',
				name: 'taskOverridesJson',
				type: 'json',
				default: '{}',
				description:
					'Fields as a JSON object that merge over each task copy, for example {"taskStatus": "notStarted"}',
			},
		],
	},
];

export function projectSetupDescription(): INodeProperties[] {
	return [operationProperty, ...createProperties];
}
