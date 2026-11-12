import type { IDisplayOptions, INodeProperties, INodePropertyOptions } from 'n8n-workflow';

import type { CatalogService } from '../../catalog';
import { getModules, getServices, serviceId } from '../../catalog';

export const SERVICE_RESOURCE = 'service';
export const DEFAULT_MAX_WAIT_MINUTES = 5;

const REPORT_PREFIX = 'services/reports/';
const REPORT_HELPER_PATHS = new Set(['services/reports/cancel']);

/** A service that starts a report job: it returns a report ID with the status "submitted". */
export function isReportService(service: Pick<CatalogService, 'method' | 'path'>): boolean {
	return (
		service.method === 'POST' &&
		service.path.startsWith(REPORT_PREFIX) &&
		!REPORT_HELPER_PATHS.has(service.path)
	);
}

function titleCase(segment: string): string {
	return segment
		.split('-')
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(' ');
}

/** A readable name from the path, for example "Reports: General Ledger Trial Balance". */
export function serviceName(service: Pick<CatalogService, 'method' | 'path'>): string {
	const [group = '', ...rest] = service.path.replace(/^services\//, '').split('/');
	const groupName = getModules().find((module) => module.key === group)?.name ?? titleCase(group);
	const name = rest.map(titleCase).join(' ');
	return name ? `${groupName}: ${name}` : groupName;
}

function optionDescription(service: CatalogService): string {
	const text = `${service.method} /${service.path}. ${service.description}`.trim();
	return /[.!?]$/.test(text) ? text : `${text}.`;
}

function serviceOptions(): INodePropertyOptions[] {
	const services = getServices();
	const names = services.map(serviceName);
	return services
		.map((service, index) => {
			const duplicate = names.indexOf(names[index]) !== names.lastIndexOf(names[index]);
			return {
				name: duplicate ? `${names[index]} (${service.method})` : names[index],
				value: serviceId(service),
				description: optionDescription(service),
			};
		})
		.sort((a, b) => a.name.localeCompare(b.name));
}

const ids = (filter: (service: CatalogService) => boolean) =>
	getServices().filter(filter).map(serviceId);

const show = (services?: string[]): IDisplayOptions => ({
	show: { resource: [SERVICE_RESOURCE], ...(services ? { service: services } : {}) },
});

export function serviceDescription(): INodeProperties[] {
	const options = serviceOptions();
	const postServices = ids((service) => service.method === 'POST');
	const queryServices = ids((service) => service.queryParameters.length > 0);
	const reportServices = ids(isReportService);
	return [
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			noDataExpression: true,
			displayOptions: show(),
			options: [
				{
					name: 'Call',
					value: 'call',
					description: 'Call a service of the REST API, for example a report',
					action: 'Call a service',
				},
			],
			default: 'call',
		},
		{
			displayName: 'Service',
			name: 'service',
			type: 'options',
			noDataExpression: true,
			options,
			default: String(options[0]?.value ?? ''),
			description: 'The service to call. The list comes from the catalog of the node.',
			displayOptions: show(),
		},
		{
			displayName: 'Query Parameters',
			name: 'serviceQueryParameters',
			type: 'resourceMapper',
			noDataExpression: true,
			default: { mappingMode: 'defineBelow', value: null },
			required: true,
			typeOptions: {
				loadOptionsDependsOn: ['service'],
				resourceMapper: {
					resourceMapperMethod: 'getRestServiceQueryParameters',
					mode: 'add',
					fieldWords: { singular: 'parameter', plural: 'parameters' },
					addAllFields: false,
					multiKeyMatch: false,
					supportAutoMap: false,
				},
			},
			displayOptions: show(queryServices),
		},
		{
			displayName: 'Service Fields',
			name: 'serviceFields',
			type: 'resourceMapper',
			noDataExpression: true,
			default: { mappingMode: 'defineBelow', value: null },
			required: true,
			typeOptions: {
				loadOptionsDependsOn: ['service'],
				resourceMapper: {
					resourceMapperMethod: 'getRestServiceFields',
					mode: 'add',
					fieldWords: { singular: 'field', plural: 'fields' },
					addAllFields: false,
					multiKeyMatch: false,
					supportAutoMap: true,
				},
			},
			displayOptions: show(postServices),
		},
		{
			displayName: 'Options',
			name: 'serviceOptions',
			type: 'collection',
			placeholder: 'Add Option',
			default: {},
			displayOptions: show(),
			options: [
				{
					displayName: 'Additional Fields (JSON)',
					name: 'additionalFieldsJson',
					type: 'json',
					default: '{}',
					description:
						'More request fields as a JSON object. These values merge over the service fields. For a service that takes a list, for example the composite service, enter a JSON array.',
					displayOptions: { show: { '/service': postServices } },
				},
				{
					displayName: 'Download Report',
					name: 'downloadReport',
					type: 'boolean',
					default: true,
					description:
						'Whether to download a completed report that is stored in Sage Intacct. This is one more API transaction. If off, the node returns the final status.',
					displayOptions: { show: { '/service': reportServices, waitForCompletion: [true] } },
				},
				{
					displayName: 'Max Wait Time (Minutes)',
					name: 'maxWaitMinutes',
					type: 'number',
					typeOptions: { minValue: 1 },
					default: DEFAULT_MAX_WAIT_MINUTES,
					description:
						'The maximum time to wait for the report. After this time, the item fails with the report ID.',
					displayOptions: { show: { '/service': reportServices, waitForCompletion: [true] } },
				},
				{
					displayName: 'Put Output File in Field',
					name: 'binaryPropertyName',
					type: 'string',
					default: 'data',
					description: 'The name of the binary field for a file that the service returns',
				},
				{
					displayName: 'Split Results Into Items',
					name: 'splitResults',
					type: 'boolean',
					default: true,
					description:
						'Whether to return one item for each entry when the result is a list. If off, the node returns one item with the result and the metadata.',
				},
				{
					displayName: 'Wait for Completion',
					name: 'waitForCompletion',
					type: 'boolean',
					default: false,
					description:
						'Whether to check the report status until the report is completed, failed or canceled. Each status check is one API transaction.',
					displayOptions: { show: { '/service': reportServices } },
				},
			],
		},
	];
}
