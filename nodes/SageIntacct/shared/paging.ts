import type { INodeListSearchItems } from 'n8n-workflow';

/** Entries per page of a "From List" picker that pages. */
export const PICKER_PAGE_SIZE = 50;

/** True when the search text is empty or one of the values contains it, without regard to case. */
export function matchesSearch(filter: string | undefined, ...values: string[]): boolean {
	const text = filter?.trim().toLowerCase() ?? '';
	return !text || values.some((value) => value.toLowerCase().includes(text));
}

/** The offset that a pagination token holds. A missing or invalid token means the first page. */
export function parseOffset(token?: string): number {
	const offset = Number(token ?? 0);
	return Number.isInteger(offset) && offset > 0 ? offset : 0;
}

/**
 * Returns one page of a list that is fully loaded. The pagination token is the offset of the next page.
 * The entries must already have their final order.
 */
export function pageByOffset<T extends INodeListSearchItems>(
	entries: T[],
	token?: string,
	size = PICKER_PAGE_SIZE,
): { results: T[]; paginationToken?: string } {
	const start = parseOffset(token);
	const next = start + size;
	return {
		results: entries.slice(start, next),
		paginationToken: next < entries.length ? String(next) : undefined,
	};
}
