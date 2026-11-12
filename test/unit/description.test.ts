import type { INodeProperties, INodeTypeDescription } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import { SageIntacctTrigger } from '../../nodes/SageIntacctTrigger/SageIntacctTrigger.node';

function collections(description: INodeTypeDescription): INodeProperties[] {
	return description.properties.filter((property) => property.type === 'collection');
}

describe.each([
	['Sage Intacct', new SageIntacct().description],
	['Sage Intacct Trigger', new SageIntacctTrigger().description],
])('%s description', (_name, description) => {
	it('sorts the options of each collection by name', () => {
		for (const collection of collections(description)) {
			const names = (collection.options as INodeProperties[]).map((option) => option.displayName);
			const sorted = [...names].sort((a, b) => a.localeCompare(b));
			expect(names, `${collection.name} ${JSON.stringify(collection.displayOptions)}`).toEqual(
				sorted,
			);
		}
	});

	it('shows only the required fields of a field mapper at first', () => {
		const mappers = description.properties.filter((property) => property.type === 'resourceMapper');
		for (const mapper of mappers) {
			expect(mapper.typeOptions?.resourceMapper?.addAllFields, mapper.name).toBe(false);
		}
	});

	it('keeps optional parameters such as Sort, Match and Additional Fields (JSON) in a collection', () => {
		const optional = /^(additionalFieldsJson|filterMatch|restFilterMatch|restSort|sort)$/;
		const topLevel = description.properties.map((property) => property.name);
		expect(topLevel.filter((name) => optional.test(name))).toEqual([]);
	});

	it('uses resource locators, not loaded dropdowns, for top-level pickers', () => {
		const pickers = description.properties.filter(
			(property) => property.typeOptions?.loadOptionsMethod,
		);
		expect(pickers.map((property) => `${property.name}:${property.type}`)).toEqual([]);
	});
});
