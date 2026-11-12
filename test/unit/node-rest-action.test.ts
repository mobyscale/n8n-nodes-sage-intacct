import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { clearRestDiscoveryCache } from '../../nodes/SageIntacct/discovery/rest';
import { searchRestActions } from '../../nodes/SageIntacct/methods/restListSearch';
import {
	getRestActionFields,
	toActionMapperType,
} from '../../nodes/SageIntacct/methods/restResourceMapping';
import { SageIntacct } from '../../nodes/SageIntacct/SageIntacct.node';
import { createRestExecuteContext, createRestLoadOptionsContext, ok } from './rest-context';

beforeEach(() => clearRestDiscoveryCache());

const node = new SageIntacct();
const invoice = {
	authentication: 'oAuth2',
	resource: 'accounts-receivable',
	object: 'accounts-receivable/invoice',
	operation: 'runAction',
};

describe('Run Action pickers', () => {
	it('lists the catalog actions without an API call', async () => {
		const { ctx, requests } = createRestLoadOptionsContext(invoice, []);
		const actions = (await searchRestActions.call(ctx)).results;
		expect(actions.map((action) => action.value)).toContain('reverse');
		expect(actions.find((action) => action.value === 'reverse')).toEqual({
			name: 'Reverse an invoice',
			value: 'reverse',
			description: 'POST /workflows/accounts-receivable/invoice/reverse',
		});
		expect(requests).toHaveLength(0);
	});

	it('builds the action fields from the catalog', async () => {
		const { ctx, requests } = createRestLoadOptionsContext(
			{ ...invoice, restAction: { __rl: true, mode: 'list', value: 'reverse' } },
			[],
		);
		const { fields } = await getRestActionFields.call(ctx);
		expect(fields.map((field) => [field.id, field.required, field.type, field.removed])).toEqual([
			['reversedDate', true, 'dateTime', false],
			['memo', false, 'string', true],
		]);
		expect(requests).toHaveLength(0);
	});

	it('shows a notice for an action that the catalog does not know', async () => {
		const { ctx } = createRestLoadOptionsContext(
			{ resource: 'customObject', object: 'example_object', restAction: 'submit' },
			[],
		);
		const result = await getRestActionFields.call(ctx);
		expect(result.fields).toEqual([]);
		expect(result.emptyFieldsNotice).toContain('Additional Fields (JSON)');
	});

	it('maps catalog types', () => {
		expect(toActionMapperType({ name: 'lines', type: 'array', required: false })).toBe('array');
		expect(toActionMapperType({ name: 'term', type: 'object', required: false })).toBe('object');
		expect(toActionMapperType({ name: 'flag', type: 'boolean', required: false })).toBe('boolean');
		expect(toActionMapperType({ name: 'memo', type: 'string', required: false })).toBe('string');
	});
});

describe('Run Action', () => {
	it('posts the action fields to the workflow path', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[
				{
					...invoice,
					restAction: 'reverse',
					key: { __rl: true, mode: 'list', value: '10' },
					actionFields: {
						mappingMode: 'defineBelow',
						value: { reversedDate: '2026-04-30T00:00:00', memo: '' },
						schema: [
							{ id: 'reversedDate', type: 'dateTime' },
							{ id: 'memo', type: 'string' },
						],
					},
					restOptions: { additionalFieldsJson: '{"memo": "Reversed by n8n"}' },
				},
			],
			[ok({ 'ia::result': { key: '10', href: '/objects/accounts-receivable/invoice/10' } })],
		);
		const [output] = await node.execute.call(ctx);
		expect(requests[0]).toMatchObject({
			method: 'POST',
			path: '/workflows/accounts-receivable/invoice/reverse',
			body: { key: '10', reversedDate: '2026-04-30', memo: 'Reversed by n8n' },
		});
		expect(output).toEqual([
			{
				json: { key: '10', href: '/objects/accounts-receivable/invoice/10' },
				pairedItem: { item: 0 },
			},
		]);
	});

	it('rejects an action that the catalog object does not have', async () => {
		const { ctx } = createRestExecuteContext([{ ...invoice, restAction: 'approve' }], []);
		await expect(node.execute.call(ctx)).rejects.toThrow('has no action "approve"');
	});

	it('rejects Run Action for an object without actions', async () => {
		const { ctx } = createRestExecuteContext(
			[
				{
					...invoice,
					object: 'accounts-receivable/account-label',
					restAction: 'submit',
				},
			],
			[],
		);
		await expect(node.execute.call(ctx)).rejects.toThrow(
			'does not support the operation "Run Action"',
		);
	});

	it('allows any action name for a custom object', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[
				{
					authentication: 'oAuth2',
					resource: 'customObject',
					object: { __rl: true, mode: 'path', value: 'example_object' },
					operation: 'runAction',
					restAction: { __rl: true, mode: 'name', value: 'submit' },
					key: { __rl: true, mode: 'key', value: '4' },
					restOptions: { additionalFieldsJson: '{"key": "5"}' },
				},
			],
			[ok({ 'ia::result': [{ key: '5' }] })],
		);
		const [output] = await node.execute.call(ctx);
		expect(requests[0].path).toBe('/workflows/platform-apps/example_object/submit');
		expect(requests[0].body).toEqual({ key: '5' });
		expect(output[0].json).toEqual({ key: '5' });
	});
});
