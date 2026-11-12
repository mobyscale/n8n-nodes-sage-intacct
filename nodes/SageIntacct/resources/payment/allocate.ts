import { formatCents } from '../../shared/money';

/** An open invoice or bill. All amounts are whole cents. */
export interface OpenDocument {
	key: string;
	number: string;
	/** The date that sets the order for "oldest first", as YYYY-MM-DD. */
	sortDate?: string;
	openCents: number;
	currency?: string;
}

export interface Allocation {
	document: OpenDocument;
	cents: number;
}

export interface AllocationResult {
	allocations: Allocation[];
	leftoverCents: number;
}

/** A row of Specific Invoices or Specific Bills. Without cents, the row gets the rest of the amount. */
export interface DocumentRequest {
	document: OpenDocument;
	cents?: number;
}

/** A wrong allocation. The operation turns it into a node error. */
export class AllocationError extends Error {
	constructor(
		message: string,
		readonly description?: string,
	) {
		super(message);
	}
}

/** Oldest first: no sort date comes last, and the key breaks ties, so the order is always the same. */
export function sortOldestFirst(documents: OpenDocument[]): OpenDocument[] {
	return [...documents].sort((a, b) => {
		if (a.sortDate !== b.sortDate) {
			if (!a.sortDate) return 1;
			if (!b.sortDate) return -1;
			return a.sortDate < b.sortDate ? -1 : 1;
		}
		const keyA = Number(a.key);
		const keyB = Number(b.key);
		if (Number.isFinite(keyA) && Number.isFinite(keyB) && keyA !== keyB) return keyA - keyB;
		return a.key.localeCompare(b.key);
	});
}

/** Applies the amount to the documents in their order. Each document gets up to its open amount. */
export function allocateInOrder(documents: OpenDocument[], amountCents: number): AllocationResult {
	const allocations: Allocation[] = [];
	let remaining = amountCents;
	for (const document of documents) {
		if (remaining <= 0) break;
		const cents = Math.min(document.openCents, remaining);
		if (cents <= 0) continue;
		allocations.push({ document, cents });
		remaining -= cents;
	}
	return { allocations, leftoverCents: remaining };
}

/**
 * Applies the given amounts first. Then the rows without an amount get the rest, in the row order,
 * each up to its open amount.
 */
export function allocateSpecific(
	requests: DocumentRequest[],
	amountCents: number,
	label: string,
): AllocationResult {
	const fixed = requests.filter((request) => request.cents !== undefined);
	for (const { document, cents = 0 } of fixed) {
		if (cents > document.openCents) {
			throw new AllocationError(
				`The amount ${formatCents(cents)} for ${label} "${document.number || document.key}" is more than its open amount ${formatCents(document.openCents)}`,
			);
		}
	}
	const fixedCents = fixed.reduce((sum, request) => sum + (request.cents ?? 0), 0);
	if (fixedCents > amountCents) {
		throw new AllocationError(
			`The amounts of the ${label}s (${formatCents(fixedCents)}) are more than the payment amount ${formatCents(amountCents)}`,
		);
	}
	let remaining = amountCents - fixedCents;
	const allocations: Allocation[] = [];
	for (const request of requests) {
		if (request.cents !== undefined) {
			allocations.push({ document: request.document, cents: request.cents });
			continue;
		}
		const cents = Math.min(request.document.openCents, remaining);
		if (cents <= 0) continue;
		allocations.push({ document: request.document, cents });
		remaining -= cents;
	}
	return { allocations, leftoverCents: remaining };
}
