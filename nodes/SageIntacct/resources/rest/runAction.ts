import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { assertOperationSupported, getRestTarget } from '../../shared/restObject';
import { readMappedBody } from '../../shared/restValues';
import { locatorValue } from '../../shared/values';
import { restRequest } from '../../transport/rest';
import type { OperationContext, OperationResult } from '../types';
import { readKey, resultOf } from './operations';

const ACTION_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;

/** Sends POST /workflows/<module>/<object>/<action> with the action fields as the body. */
export async function runAction(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const target = getRestTarget(this, itemIndex);
	assertOperationSupported(this, target, 'runAction', itemIndex);
	const name = locatorValue(
		this.getNodeParameter('restAction', itemIndex, '', { extractValue: true }),
	);
	if (!ACTION_NAME.test(name)) {
		throw new NodeOperationError(this.getNode(), `The action name "${name}" is not valid`, {
			itemIndex,
		});
	}
	if (target.catalog && !target.catalog.actions.some((action) => action.name === name)) {
		throw new NodeOperationError(
			this.getNode(),
			`The object "${target.catalog.name}" (${target.path}) has no action "${name}"`,
			{
				itemIndex,
				description: `Actions: ${target.catalog.actions.map((action) => action.name).join(', ')}.`,
			},
		);
	}
	// Additional Fields (JSON) can still replace the key of the Record parameter.
	const body = {
		key: readKey(this, itemIndex),
		...readMappedBody(this, itemIndex, 'actionFields', 'restOptions'),
	};
	const response = await restRequest.call(this, {
		method: 'POST',
		path: `/workflows/${target.path}/${name}`,
		body,
		itemIndex,
	});
	const result = response['ia::result'];
	return Array.isArray(result) ? (result as IDataObject[]) : resultOf(response);
}
