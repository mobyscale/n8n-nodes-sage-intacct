import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { getObjects } from '../../nodes/SageIntacct/catalog';
import {
	clearRestDiscoveryCache,
	toCustomObjectPaths,
} from '../../nodes/SageIntacct/discovery/rest';
import {
	searchRestActions,
	searchRestCustomObjects,
	searchRestObjects,
} from '../../nodes/SageIntacct/methods/restListSearch';
import { createRestLoadOptionsContext, ok } from './rest-context';

beforeEach(() => clearRestDiscoveryCache());

describe('REST object list', () => {
	it('lists the catalog objects of the module without an API call', async () => {
		const { ctx, requests } = createRestLoadOptionsContext({ resource: 'accounts-receivable' }, []);
		const first = await searchRestObjects.call(ctx);
		const count = getObjects('accounts-receivable').length;
		expect(first.results).toHaveLength(Math.min(count, 50));
		expect(first.paginationToken).toBe(count > 50 ? '50' : undefined);
		const names = first.results.map((entry) => entry.name);
		expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
		expect(first.results.every((entry) => String(entry.value).startsWith('accounts-receivable/')));
		expect(requests).toHaveLength(0);
	});

	it('searches by name and by path', async () => {
		const { ctx } = createRestLoadOptionsContext({ resource: 'accounts-receivable' }, []);
		const byName = await searchRestObjects.call(ctx, 'CUSTOMER');
		expect(byName.results.map((entry) => entry.value)).toContain('accounts-receivable/customer');
		const byPath = await searchRestObjects.call(ctx, 'receivable/customer');
		expect(byPath.results.map((entry) => entry.value)).toContain('accounts-receivable/customer');
		expect((await searchRestObjects.call(ctx, 'no-such-object')).results).toEqual([]);
	});

	it('returns the next page with the pagination token', async () => {
		const { ctx } = createRestLoadOptionsContext({ resource: 'unknown-module' }, []);
		const first = await searchRestObjects.call(ctx);
		expect(first.paginationToken).toBe('50');
		const second = await searchRestObjects.call(ctx, undefined, first.paginationToken);
		expect(second.results[0]).not.toEqual(first.results[0]);
		expect(second.results).toHaveLength(Math.min(getObjects().length - 50, 50));
	});
});

describe('REST custom object list', () => {
	const modelList = {
		'ia::result': [
			{ apiObject: 'objects/accounts-receivable/customer', type: 'rootObject' },
			{ apiObject: 'objects/platform-apps/example_object', type: 'rootObject' },
			{ apiObject: 'platform-apps/another_object', type: 'rootObject' },
			{ apiObject: 'objects/platform-apps/example_object/line', type: 'ownedObject' },
			{ type: 'rootObject' },
		],
	};

	it('keeps only the custom object paths', () => {
		expect(toCustomObjectPaths(modelList['ia::result'])).toEqual([
			'platform-apps/another_object',
			'platform-apps/example_object',
		]);
		expect(toCustomObjectPaths({})).toEqual([]);
	});

	it('reads the model list once and filters it', async () => {
		const { ctx, requests } = createRestLoadOptionsContext({ resource: 'customObject' }, [
			ok(modelList),
		]);
		const all = await searchRestCustomObjects.call(ctx);
		expect(all.results).toEqual([
			{ name: 'another_object', value: 'platform-apps/another_object' },
			{ name: 'example_object', value: 'platform-apps/example_object' },
		]);
		const filtered = await searchRestCustomObjects.call(ctx, 'EXAMPLE');
		expect(filtered.results.map((entry) => entry.value)).toEqual(['platform-apps/example_object']);
		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({ method: 'GET', path: '/services/core/model' });
		expect(requests[0].qs).toEqual({ type: 'object' });
	});
});

describe('REST action list', () => {
	it('searches the actions by name and summary', async () => {
		const { ctx } = createRestLoadOptionsContext(
			{
				resource: 'accounts-receivable',
				object: { __rl: true, mode: 'list', value: 'accounts-receivable/invoice' },
			},
			[],
		);
		const result = await searchRestActions.call(ctx, 'reverse');
		expect(result.results.map((entry) => entry.value)).toEqual(['reverse']);
	});

	it('returns no actions without an object or for an expression', async () => {
		for (const object of ['', '={{ $json.path }}']) {
			const { ctx } = createRestLoadOptionsContext({ resource: 'accounts-receivable', object }, []);
			expect((await searchRestActions.call(ctx)).results).toEqual([]);
		}
	});
});
