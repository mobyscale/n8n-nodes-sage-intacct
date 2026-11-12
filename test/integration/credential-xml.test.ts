import { describe, expect, it } from 'vitest';

import { getXmlCredentials, hasXml } from './harness';

describe.runIf(hasXml)('XML credential', () => {
	it('preAuthentication returns a session token and an endpoint', async () => {
		const credentials = await getXmlCredentials();
		expect(typeof credentials.sessionToken).toBe('string');
		expect((credentials.sessionToken as string).length).toBeGreaterThan(0);
		expect(typeof credentials.sessionEndpoint).toBe('string');
		expect(credentials.sessionEndpoint as string).toMatch(/^https:\/\//);
	});
});
