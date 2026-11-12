import type { INodePropertyOptions } from 'n8n-workflow';

import { getModules } from '../../catalog';
import { ANY_OBJECT_RESOURCE, CUSTOM_OBJECT_RESOURCE } from '../../shared/restObject';
import type { OperationHandler, ResourceModule } from '../types';
import { createMany, deleteMany, updateMany } from './bulk';
import { restDescription } from './description';
import { create, deleteRecord, get, getMany, update } from './operations';
import { runAction } from './runAction';

const operations: Record<string, OperationHandler> = {
	create,
	delete: deleteRecord,
	get,
	getMany,
	runAction,
	update,
};

const options: INodePropertyOptions[] = [
	...getModules().map((module) => ({
		name: module.name,
		value: module.key,
		description: `Standard objects of the ${module.name} module`,
	})),
	{
		name: 'Custom Object',
		value: CUSTOM_OBJECT_RESOURCE,
		description: 'A custom object of the Platform Services, with the path that you type',
	},
	{
		name: 'Any Object',
		value: ANY_OBJECT_RESOURCE,
		description: 'An object that the module lists do not show, with the path that you type',
	},
].sort((a, b) => a.name.localeCompare(b.name));

/**
 * One resource for each catalog module, plus Custom Object and Any Object. They share one set of
 * properties and operations, so only the first resource carries the description.
 */
export const restResources: ResourceModule[] = options.map((option, index) => ({
	option,
	authentications: ['oAuth2'],
	description: index === 0 ? restDescription() : [],
	operations,
	bulkOperations: { create: createMany, delete: deleteMany, update: updateMany },
}));
