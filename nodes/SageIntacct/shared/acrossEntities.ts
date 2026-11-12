import type {
	IDataObject,
	IDisplayOptions,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { listEntities } from '../discovery/entities';
import type { OperationContext, OperationHandler } from '../resources/types';
import { XML_CREDENTIAL_TYPE } from './constants';
import { TOP_LEVEL_ONLY_DESCRIPTION, TOP_LEVEL_ONLY_MESSAGE, withEntity } from './entity';
import { toErrorJson, toNodeError } from './errors';
import { ExecutionItems, toExecutionData } from './utils';
import { locatorValue } from './values';

interface TargetEntity {
	id: string;
	name?: string;
}

function withShow(displayOptions: IDisplayOptions, show: IDisplayOptions['show']): IDisplayOptions {
	return { ...displayOptions, show: { ...displayOptions.show, ...show } };
}

/** The Entities parameters of a Get Many operation. */
export function entityProperties(displayOptions: IDisplayOptions): INodeProperties[] {
	return [
		{
			displayName: 'Entities',
			name: 'entityMode',
			type: 'options',
			options: [
				{
					name: 'All Entities',
					value: 'all',
					description: 'List the active entities, then read in each entity',
				},
				{
					name: 'Current Entity',
					value: 'current',
					description: 'Read in the entity of the credential',
				},
				{
					name: 'Selected Entities',
					value: 'selected',
					description: 'Read in each entity that you select',
				},
			],
			default: 'current',
			description:
				'The entities of a multi-entity company in which the node reads. Return All and Limit apply to each entity.',
			displayOptions,
		},
		{
			displayName: 'Selected Entities',
			name: 'selectedEntities',
			type: 'fixedCollection',
			typeOptions: { multipleValues: true },
			placeholder: 'Add Entity',
			default: {},
			description: 'The entities in which the node reads',
			displayOptions: withShow(displayOptions, { entityMode: ['selected'] }),
			options: [
				{
					displayName: 'Entity',
					name: 'entities',
					values: [
						{
							displayName: 'Entity',
							name: 'entity',
							type: 'resourceLocator',
							default: { mode: 'list', value: '' },
							modes: [
								{
									displayName: 'From List',
									name: 'list',
									type: 'list',
									hint: 'The list is one API transaction. The node keeps it for 10 minutes.',
									typeOptions: { searchListMethod: 'searchEntities', searchable: true },
								},
								{
									displayName: 'By ID',
									name: 'id',
									type: 'string',
									placeholder: 'e.g. E100',
								},
							],
						},
					],
				},
			],
		},
		{
			displayName: 'Entity IDs (Comma-Separated)',
			name: 'entityIdList',
			type: 'string',
			default: '',
			placeholder: 'e.g. E100, E200',
			description: 'Entity IDs, separated by commas. The node adds them to the Selected Entities.',
			displayOptions: withShow(displayOptions, { entityMode: ['selected'] }),
		},
		{
			displayName: 'Skip Entities With Errors',
			name: 'skipEntityErrors',
			type: 'boolean',
			default: false,
			description:
				'Whether to continue with the next entity when the read in one entity fails. The node then adds a last item with an errors array.',
			displayOptions: withShow(displayOptions, { entityMode: ['all', 'selected'] }),
		},
	];
}

function toIdList(value: unknown): string[] {
	const values = Array.isArray(value) ? value : String(value ?? '').split(',');
	return values.map((entry) => String(entry ?? '').trim()).filter((entry) => entry !== '');
}

async function assertTopLevel(
	ctx: IExecuteFunctions,
	{ authentication, itemIndex }: OperationContext,
): Promise<void> {
	if (authentication !== 'webServices') return;
	const credentials = await ctx.getCredentials(XML_CREDENTIAL_TYPE);
	if ((credentials.entityType ?? 'topLevel') !== 'topLevel') {
		throw new NodeOperationError(ctx.getNode(), TOP_LEVEL_ONLY_MESSAGE, {
			itemIndex,
			description: TOP_LEVEL_ONLY_DESCRIPTION,
		});
	}
}

async function readTargets(
	ctx: IExecuteFunctions,
	mode: string,
	context: OperationContext,
): Promise<TargetEntity[]> {
	const { itemIndex } = context;
	if (mode === 'all') {
		const entities = (await listEntities(ctx, context.authentication)).filter(
			(entity) => entity.active,
		);
		if (entities.length === 0) {
			throw new NodeOperationError(
				ctx.getNode(),
				'Sage Intacct returned no active entities. All Entities needs a multi-entity company.',
				{ itemIndex },
			);
		}
		return entities.map(({ id, name }) => (name ? { id, name } : { id }));
	}
	const selected =
		(
			ctx.getNodeParameter('selectedEntities', itemIndex, {}) as {
				entities?: Array<{ entity?: unknown }>;
			}
		).entities ?? [];
	const ids = [
		...toIdList(selected.map((row) => locatorValue(row.entity))),
		...toIdList(ctx.getNodeParameter('entityIdList', itemIndex, '')),
	];
	if (ids.length === 0) {
		throw new NodeOperationError(ctx.getNode(), 'Select at least one entity', { itemIndex });
	}
	const unique = new Map<string, string>();
	for (const id of ids) if (!unique.has(id.toLowerCase())) unique.set(id.toLowerCase(), id);
	return [...unique.values()].map((id) => ({ id }));
}

function entityFields(entity: TargetEntity): IDataObject {
	return entity.name ? { entityId: entity.id, entityName: entity.name } : { entityId: entity.id };
}

/**
 * The error of Read By Query with All Entities or Selected Entities. Sage Intacct possibly keeps the
 * result ID of `readMore` for one session only, and the node signs in again for each entity.
 */
export function readByQueryAcrossEntitiesError(
	ctx: Pick<IExecuteFunctions, 'getNode'>,
	itemIndex: number,
): NodeOperationError {
	return new NodeOperationError(
		ctx.getNode(),
		'Read By Query does not work with All Entities or Selected Entities',
		{
			itemIndex,
			description:
				'Use the Query function, or set Entities to Current Entity. The readMore paging of Read By Query is not confirmed for entity sign-ins.',
		},
	);
}

/**
 * Runs a read handler once in each entity of the Entities parameter, one entity after the other.
 * Each output item gets the entity ID, and the entity name when the node knows it. Current Entity
 * runs the handler once, without a change. `assertSupported` runs before the first request, only
 * for All Entities and Selected Entities.
 */
export function acrossEntities(
	handler: OperationHandler,
	assertSupported?: (ctx: IExecuteFunctions, itemIndex: number) => void,
): OperationHandler {
	return async function (this: IExecuteFunctions, context: OperationContext) {
		const { itemIndex } = context;
		const mode = this.getNodeParameter('entityMode', itemIndex, 'current') as string;
		if (mode !== 'all' && mode !== 'selected') return await handler.call(this, context);

		assertSupported?.(this, itemIndex);
		await assertTopLevel(this, context);
		const targets = await readTargets(this, mode, context);
		const skipErrors = this.getNodeParameter('skipEntityErrors', itemIndex, false) === true;
		const items: INodeExecutionData[] = [];
		const errors: IDataObject[] = [];
		for (const entity of targets) {
			let result;
			try {
				result = await handler.call(withEntity(this, entity.id), context);
			} catch (error) {
				const nodeError = toNodeError(this.getNode(), error, itemIndex);
				if (!skipErrors) {
					nodeError.message = `Entity "${entity.id}": ${nodeError.message}`;
					throw nodeError;
				}
				errors.push({ ...entityFields(entity), ...toErrorJson(nodeError) });
				continue;
			}
			for (const item of toExecutionData(result, itemIndex)) {
				items.push({ ...item, json: { ...item.json, ...entityFields(entity) } });
			}
		}
		if (errors.length > 0) {
			items.push({
				json: { entities: targets.length, failed: errors.length, errors },
				pairedItem: { item: itemIndex },
			});
		}
		return new ExecutionItems(items);
	};
}
