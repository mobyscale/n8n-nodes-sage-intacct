import { describe, expect, it } from 'vitest';

import {
	distinctValueSets,
	findMatches,
	readField,
	sameValue,
	takeBatch,
	withoutPaths,
} from '../../nodes/SageIntacct/shared/upsert';

describe('upsert helpers', () => {
	it('reads flat dotted keys first and then nested values', () => {
		expect(readField({ 'customer.id': 'C-0001' }, 'customer.id')).toBe('C-0001');
		expect(readField({ customer: { id: 'C-0002' } }, 'customer.id')).toBe('C-0002');
		expect(readField({ customer: 'C-0003' }, 'customer.id')).toBeUndefined();
	});

	it('removes field paths and empty groups', () => {
		expect(
			withoutPaths(
				{ id: 'C-0001', name: 'Example Customer', customer: { id: 'C-0002' }, term: { id: 'N30' } },
				['id', 'customer.id'],
			),
		).toEqual({ name: 'Example Customer', term: { id: 'N30' } });
		expect(
			withoutPaths({ DISPLAYCONTACT: { EMAIL1: 'user@example.com', EMAIL2: 'x' } }, [
				'DISPLAYCONTACT.EMAIL1',
			]),
		).toEqual({ DISPLAYCONTACT: { EMAIL2: 'x' } });
	});

	it('compares numbers as numbers and text exactly', () => {
		expect(sameValue('100.00', 100)).toBe(true);
		expect(sameValue(100, '100')).toBe(true);
		expect(sameValue('0042', '42')).toBe(false);
		expect(sameValue('C-0001', 'c-0001')).toBe(false);
		expect(sameValue('true', true)).toBe(true);
		expect(sameValue(null, '')).toBe(false);
		expect(sameValue('', 0)).toBe(false);
	});

	it('finds the records that match all fields', () => {
		const records = [
			{ key: '1', name: 'Example Customer', status: 'active' },
			{ key: '2', name: 'Example Customer', status: 'inactive' },
		];
		expect(findMatches(records, ['name', 'status'], ['Example Customer', 'inactive'])).toEqual([
			records[1],
		]);
		expect(findMatches(records, ['name'], ['Example Customer'])).toHaveLength(2);
	});

	it('keeps distinct value sets in input order', () => {
		expect(distinctValueSets([['A'], ['B'], ['A'], [1], ['1']])).toEqual([['A'], ['B'], [1]]);
	});

	it('takes entries until their weights reach the size, in input order', () => {
		const weight = (entry: string) => entry.length;
		const { batch, rest } = takeBatch(['AA', 'B', 'CC', 'D', 'E'], 4, (entry) => entry, weight);
		expect(batch).toEqual(['AA', 'B']);
		expect(rest).toEqual(['CC', 'D', 'E']);
		expect(takeBatch(['AAAAA', 'B'], 4, (entry) => entry, weight).batch).toEqual(['AAAAA']);
	});

	it('moves an entry with a key that is already in the batch to the rest', () => {
		const { batch, rest } = takeBatch(['A', 'B', 'A', 'C', 'D'], 3, (entry) => entry);
		expect(batch).toEqual(['A', 'B', 'C']);
		expect(rest).toEqual(['A', 'D']);
	});
});
