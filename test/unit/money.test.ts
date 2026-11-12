import { describe, expect, it } from 'vitest';

import {
	allocateInOrder,
	allocateSpecific,
	AllocationError,
	sortOldestFirst,
} from '../../nodes/SageIntacct/resources/payment/allocate';
import { formatCents, toCents } from '../../nodes/SageIntacct/shared/money';

describe('toCents', () => {
	it('reads decimal text and numbers', () => {
		expect(toCents('100.00')).toBe(10000);
		expect(toCents('0.5')).toBe(50);
		expect(toCents('.25')).toBe(25);
		expect(toCents(12)).toBe(1200);
		expect(toCents('-3.10')).toBe(-310);
	});

	it('removes float errors', () => {
		expect(toCents(0.1 + 0.2)).toBe(30);
		expect(toCents(1.1 * 3)).toBe(330);
		expect(toCents(1e-7)).toBe(0);
	});

	it('rounds to two decimals, half away from zero', () => {
		expect(toCents(1.005)).toBe(101);
		expect(toCents('2.675')).toBe(268);
		expect(toCents('12.344')).toBe(1234);
		expect(toCents('-12.345')).toBe(-1235);
		expect(toCents('-0.004')).toBe(0);
	});

	it('rejects values that are not amounts', () => {
		for (const value of ['', 'abc', '1,50', '1.2.3', Number.NaN, Infinity, null, undefined, {}]) {
			expect(toCents(value), String(value)).toBeUndefined();
		}
		expect(toCents(1e21)).toBeUndefined();
	});
});

describe('formatCents', () => {
	it('writes two decimals', () => {
		expect(formatCents(0)).toBe('0.00');
		expect(formatCents(5)).toBe('0.05');
		expect(formatCents(10050)).toBe('100.50');
		expect(formatCents(-310)).toBe('-3.10');
	});

	it('keeps the sum of 0.1 and 0.2 exact', () => {
		const cents = (toCents(0.1) ?? 0) + (toCents(0.2) ?? 0);
		expect(formatCents(cents)).toBe('0.30');
	});
});

const documents = [
	{ key: '3', number: 'INV-0003', sortDate: '2026-03-01', openCents: 5000 },
	{ key: '1', number: 'INV-0001', sortDate: '2026-01-01', openCents: 3000 },
	{ key: '2', number: 'INV-0002', sortDate: undefined, openCents: 1000 },
	{ key: '10', number: 'INV-0010', sortDate: '2026-01-01', openCents: 2000 },
];

describe('allocation', () => {
	it('sorts the oldest first, then by key, with no date last', () => {
		expect(sortOldestFirst(documents).map((document) => document.key)).toEqual([
			'1',
			'10',
			'3',
			'2',
		]);
	});

	it('applies the amount in order, up to each open amount', () => {
		const result = allocateInOrder(sortOldestFirst(documents), 6000);
		expect(result.allocations.map(({ document, cents }) => [document.key, cents])).toEqual([
			['1', 3000],
			['10', 2000],
			['3', 1000],
		]);
		expect(result.leftoverCents).toBe(0);
	});

	it('returns the leftover when the amount is more than the open amount', () => {
		expect(allocateInOrder(documents, 12000).leftoverCents).toBe(1000);
	});

	it('applies the given amounts first, then the rest in the row order', () => {
		const [first, second, third] = documents;
		const result = allocateSpecific(
			[{ document: first }, { document: second, cents: 2500 }, { document: third }],
			4000,
			'invoice',
		);
		expect(result.allocations.map(({ document, cents }) => [document.key, cents])).toEqual([
			['3', 1500],
			['1', 2500],
		]);
		expect(result.leftoverCents).toBe(0);
	});

	it('rejects an amount that is more than the open amount', () => {
		expect(() =>
			allocateSpecific([{ document: documents[1], cents: 3001 }], 5000, 'invoice'),
		).toThrow(
			new AllocationError(
				'The amount 30.01 for invoice "INV-0001" is more than its open amount 30.00',
			),
		);
	});

	it('rejects row amounts that are more than the payment amount', () => {
		expect(() =>
			allocateSpecific(
				[
					{ document: documents[0], cents: 3000 },
					{ document: documents[1], cents: 3000 },
				],
				5000,
				'invoice',
			),
		).toThrow('are more than the payment amount 50.00');
	});
});
