import type { ILoadOptionsFunctions, INodeProperties } from 'n8n-workflow';

import { locatorValue } from './values';

/** A field picker for a filter or sort row: a searchable list of the fields, or a typed name. */
export function fieldLocator(searchListMethod: string, placeholder: string): INodeProperties {
	return {
		displayName: 'Field',
		name: 'field',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		description: 'The field of the object',
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				typeOptions: { searchListMethod, searchable: true },
			},
			{
				displayName: 'By Name',
				name: 'name',
				type: 'string',
				placeholder,
				hint: 'Any field name, also a field that the list does not show',
			},
		],
	};
}

/**
 * The value of a filter row. The text mode comes first, because most fields have no list. The list
 * mode shows the valid values of the field of the same row.
 */
export function valueLocator(
	searchListMethod: string,
	extra: Pick<INodeProperties, 'description' | 'hint' | 'displayOptions'>,
): INodeProperties {
	return {
		displayName: 'Value',
		name: 'value',
		type: 'resourceLocator',
		default: { mode: 'value', value: '' },
		...extra,
		modes: [
			{
				displayName: 'Value',
				name: 'value',
				type: 'string',
				placeholder: 'e.g. active',
			},
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				hint: 'The valid values of the field, when the field has a list of values',
				typeOptions: { searchListMethod, searchable: true },
			},
		],
	};
}

/**
 * The field of the filter row of a value picker. n8n resolves the `&` prefix relative to the path of
 * the parameter that loads the list. Without a path, n8n throws, so the field is then empty.
 */
export function getRowField(ctx: ILoadOptionsFunctions): string {
	try {
		return locatorValue(ctx.getCurrentNodeParameter('&field'));
	} catch {
		return '';
	}
}
