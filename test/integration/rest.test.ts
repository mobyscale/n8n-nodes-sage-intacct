import { describe, expect, it } from 'vitest';

import { restRequest } from '../../nodes/SageIntacct/transport/rest';
import { createExecuteContext, hasRest, runNode, runTrigger } from './harness';

describe.runIf(hasRest)('REST node, transport and trigger', () => {
	it('Get Many returns at most the limit', async () => {
		const items = await runNode({
			authentication: 'oAuth2',
			resource: 'accounts-receivable',
			operation: 'getMany',
			object: 'accounts-receivable/customer',
			returnAll: false,
			limit: 1,
		});
		expect(items.length).toBeLessThanOrEqual(1);
		if (items.length > 0) expect(items[0].json).toHaveProperty('key');
	});

	it('restRequest queries the customer object', async () => {
		const response = await restRequest.call(createExecuteContext({}), {
			method: 'POST',
			path: '/services/core/query',
			body: { object: 'accounts-receivable/customer', fields: ['key', 'id'], size: 1 },
			idempotent: true,
		});
		const result = response['ia::result'];
		expect(Array.isArray(result)).toBe(true);
		expect((result as unknown[]).length).toBeLessThanOrEqual(1);
		if ((result as unknown[]).length > 0) {
			expect(result as unknown[]).toEqual([
				expect.objectContaining({ key: expect.anything(), id: expect.anything() }),
			]);
		}
	});

	it('Trigger in manual mode returns at most one item with the timestamp field', async () => {
		const items = await runTrigger({
			authentication: 'oAuth2',
			event: 'createdOrUpdated',
			restObject: { __rl: true, mode: 'list', value: 'accounts-receivable/customer' },
			options: {},
		});
		if (items === null) return;
		expect(items.length).toBeLessThanOrEqual(1);
		expect(items[0].json).toHaveProperty('key');
		const json = items[0].json as Record<string, unknown>;
		const nested = (json.audit as Record<string, unknown> | undefined)?.modifiedDateTime;
		expect(json['audit.modifiedDateTime'] ?? nested).toBeDefined();
	});
});
