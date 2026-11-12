import { describe, expect, it } from 'vitest';

import { restRequest } from '../../nodes/SageIntacct/transport/rest';
import { createExecuteContext, hasRest, runTrigger } from './harness';

describe.runIf(hasRest)('REST transport and trigger', () => {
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
			module: 'accounts-receivable',
			restObject: 'accounts-receivable/customer',
			options: {},
		});
		if (items === null) return;
		expect(items.length).toBeLessThanOrEqual(1);
		expect(items[0].json).toHaveProperty('key');
		expect(items[0].json).toHaveProperty('audit');
	});
});
