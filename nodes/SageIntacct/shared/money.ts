/**
 * Money values as whole cents. The REST API sends amounts as decimal text with two decimals
 * (format `decimal-precision-2`). The node does all sums in cents, so it never adds float errors.
 */

const DECIMALS = 2;
const NUMBER_TEXT = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i;

/**
 * Converts a number or a decimal text to cents. More than two decimals round half away from zero.
 * The text form of a number is used, so 0.1 + 0.2 (0.30000000000000004) gives 30 cents and 1.005
 * gives 101 cents. Returns undefined when the value is not a finite amount.
 */
export function toCents(value: unknown): number | undefined {
	if (typeof value === 'number' && !Number.isFinite(value)) return undefined;
	if (typeof value !== 'number' && typeof value !== 'string') return undefined;
	const text = String(value).trim();
	const match = NUMBER_TEXT.exec(text);
	if (!match || (match[2] === '' && (match[3] ?? '') === '')) return undefined;
	const [, sign, whole, fraction = '', exponentText = '0'] = match;
	const exponent = Number(exponentText);
	if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 30) return undefined;

	let digits = `${whole}${fraction}`;
	let point = whole.length + exponent;
	if (point < 0) {
		digits = `${'0'.repeat(-point)}${digits}`;
		point = 0;
	}
	digits = digits.padEnd(point + DECIMALS + 1, '0');
	const kept = digits.slice(0, point + DECIMALS) || '0';
	const roundUp = Number(digits.charAt(point + DECIMALS)) >= 5;
	const cents = Number(kept) + (roundUp ? 1 : 0);
	if (!Number.isSafeInteger(cents)) return undefined;
	return sign === '-' && cents !== 0 ? -cents : cents;
}

/** Cents as decimal text with two decimals, for example 1050 gives "10.50". */
export function formatCents(cents: number): string {
	const sign = cents < 0 ? '-' : '';
	const text = String(Math.abs(cents)).padStart(DECIMALS + 1, '0');
	return `${sign}${text.slice(0, -DECIMALS)}.${text.slice(-DECIMALS)}`;
}
