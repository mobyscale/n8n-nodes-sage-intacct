import type { INodePropertyOptions } from 'n8n-workflow';

import { getModules } from '../../catalog';
import { acrossEntities } from '../../shared/acrossEntities';
import { CUSTOM_OBJECT_RESOURCE } from '../../shared/restObject';
import type { OperationHandler, ResourceModule } from '../types';
import { createMany, deleteMany, updateMany } from './bulk';
import { restDescription } from './description';
import { get, getMany } from './operations';
import { runAction } from './runAction';
import { upsertMany } from './upsert';

const operations: Record<string, OperationHandler> = {
	get,
	getMany: acrossEntities(getMany),
	runAction,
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
		description: 'A custom object of the Platform Services',
	},
].sort((a, b) => a.name.localeCompare(b.name));

/**
 * One resource for each catalog module, plus Custom Object. They share one set of properties and
 * operations, so only the first resource carries the description.
 */
export const restResources: ResourceModule[] = options.map((option, index) => ({
	option,
	authentications: ['oAuth2'],
	description: index === 0 ? restDescription() : [],
	operations,
	bulkOperations: {
		create: createMany,
		delete: deleteMany,
		update: updateMany,
		upsert: upsertMany,
	},
}));
