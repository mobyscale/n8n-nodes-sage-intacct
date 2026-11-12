import type { INodeProperties } from 'n8n-workflow';

import type { ComparisonOp, QueryFilter } from '../../xml/functions';
import { XmlBuildError } from '../../xml/writer';

export interface FilterCondition {
	field?: string;
	operator?: string;
	value?: string | number | boolean;
	valueTo?: string | number | boolean;
}

const COMPARISONS = new Set<string>([
	'equalto',
	'notequalto',
	'lessthan',
	'lessthanorequalto',
	'greaterthan',
	'greaterthanorequalto',
	'like',
	'notlike',
]);

const NO_VALUE = ['isnull', 'isnotnull'];
const LIST_VALUE = ['in', 'notin'];

export const filtersProperty = (
	displayOptions: INodeProperties['displayOptions'],
): INodeProperties[] => [
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		placeholder: 'Add Condition',
		default: {},
		description: 'Conditions that the records must match',
		displayOptions,
		options: [
			{
				displayName: 'Condition',
				name: 'conditions',
				values: [
					{
						displayName: 'Field Name or ID',
						name: 'field',
						type: 'options',
						typeOptions: {
							loadOptionsMethod: 'getXmlFieldOptions',
							loadOptionsDependsOn: ['xmlObject.value'],
						},
						default: '',
						description:
							'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
					},
					{
						displayName: 'Operator',
						name: 'operator',
						type: 'options',
						options: [
							{ name: 'Between', value: 'between' },
							{ name: 'Equal', value: 'equalto' },
							{ name: 'Greater Than', value: 'greaterthan' },
							{ name: 'Greater Than or Equal', value: 'greaterthanorequalto' },
							{ name: 'In', value: 'in' },
							{ name: 'Is Empty', value: 'isnull' },
							{ name: 'Is Not Empty', value: 'isnotnull' },
							{ name: 'Less Than', value: 'lessthan' },
							{ name: 'Less Than or Equal', value: 'lessthanorequalto' },
							{ name: 'Like', value: 'like' },
							{ name: 'Not Equal', value: 'notequalto' },
							{ name: 'Not In', value: 'notin' },
							{ name: 'Not Like', value: 'notlike' },
						],
						default: 'equalto',
					},
					{
						displayName: 'Value',
						name: 'value',
						type: 'string',
						default: '',
						hint: 'For In and Not In, separate the values with commas. Like uses % as a wildcard.',
						description: 'The value to compare. Write dates as YYYY-MM-DD or MM/DD/YYYY.',
						displayOptions: { hide: { operator: NO_VALUE } },
					},
					{
						displayName: 'To Value',
						name: 'valueTo',
						type: 'string',
						default: '',
						description: 'The upper value of the range',
						displayOptions: { show: { operator: ['between'] } },
					},
				],
			},
		],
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
		description: 'Whether a record must match all conditions or at least one',
		displayOptions,
	},
];

function toValue(value: unknown): string | number | boolean {
	if (typeof value === 'number' || typeof value === 'boolean') return value;
	return String(value ?? '');
}

function conditionToFilter(condition: FilterCondition): QueryFilter {
	const field = String(condition.field ?? '').trim();
	if (!field) throw new XmlBuildError('Each filter condition needs a field');
	const op = condition.operator ?? 'equalto';
	if (op === 'isnull' || op === 'isnotnull') return { field, op };
	if (LIST_VALUE.includes(op)) {
		const values = String(condition.value ?? '')
			.split(',')
			.map((value) => value.trim())
			.filter(Boolean);
		if (values.length === 0) {
			throw new XmlBuildError(`The condition on "${field}" needs at least one value`);
		}
		return { field, op: op as 'in' | 'notin', values };
	}
	if (op === 'between') {
		const from = toValue(condition.value);
		const to = toValue(condition.valueTo);
		if (from === '' || to === '') {
			throw new XmlBuildError(`The "between" condition on "${field}" needs two values`);
		}
		return { field, op, values: [from, to] as [string | number, string | number] };
	}
	if (!COMPARISONS.has(op)) throw new XmlBuildError(`Unknown filter operator: ${op}`);
	return { field, op: op as ComparisonOp, value: toValue(condition.value) };
}

function combine(filters: QueryFilter[], match: 'and' | 'or'): QueryFilter | undefined {
	if (filters.length === 0) return undefined;
	if (filters.length === 1) return filters[0];
	return match === 'or' ? { or: filters } : { and: filters };
}

/** Builds one filter tree from the Filters conditions and the Filter (JSON) option. Both must match. */
export function buildFilter(
	conditions: FilterCondition[],
	match: string,
	jsonFilter?: QueryFilter,
): QueryFilter | undefined {
	const ui = combine(conditions.map(conditionToFilter), match === 'or' ? 'or' : 'and');
	return combine(
		[ui, jsonFilter].filter((filter): filter is QueryFilter => !!filter),
		'and',
	);
}
