import { afterAll } from 'vitest';

import { getCallCount } from './harness';

// All files share one worker, so the number is the total of the run so far. The last line is the final total.
afterAll(() => {
	const count = getCallCount();
	// eslint-disable-next-line no-console -- the reporter has no other way to show a number from the worker
	if (count > 0) console.log(`Sage Intacct API calls so far: ${count}`);
});
