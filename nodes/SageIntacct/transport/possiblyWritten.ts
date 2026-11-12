import type { NodeApiError } from 'n8n-workflow';

import { markPossiblyWritten } from '../shared/errors';
import { isRetryableNetworkError, isRetryableStatus } from './common';

/**
 * A failure that a read retries but a write does not: a gateway error, a lost connection or a
 * timeout. Sage Intacct possibly did the write in these cases.
 */
function isPossiblyWrittenFailure(status: number | undefined, error?: unknown): boolean {
	if (status !== undefined && Number.isInteger(status)) {
		return (
			isRetryableStatus(status, { idempotent: true }) &&
			!isRetryableStatus(status, { idempotent: false })
		);
	}
	return (
		isRetryableNetworkError(error, { idempotent: true }) &&
		!isRetryableNetworkError(error, { idempotent: false })
	);
}

/** Marks the error of a failed write when Sage Intacct possibly did the write. */
export function markFailedWrite(
	error: NodeApiError,
	options: { write: boolean; cause?: unknown },
): NodeApiError {
	if (!options.write) return error;
	const status = error.httpCode ? Number(error.httpCode) : undefined;
	return isPossiblyWrittenFailure(status, options.cause) ? markPossiblyWritten(error) : error;
}
