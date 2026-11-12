import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { defineConfig } from 'vitest/config';

// Integration settings come from an uncommitted .env file (see .env.example).
// They are read here because the n8n lint rules do not allow process or fs in test files.
const envPath = resolve(import.meta.dirname, '.env');
if (existsSync(envPath)) loadEnvFile(envPath);

const env = (name: string): string => (process.env[name] ?? '').trim();

const hasXml = ['SENDER_ID', 'SENDER_PASSWORD', 'COMPANY_ID', 'USER_ID', 'USER_PASSWORD'].every(
	(name) => env(`INTACCT_${name}`) !== '',
);

const xml = hasXml
	? {
			senderId: env('INTACCT_SENDER_ID'),
			senderPassword: env('INTACCT_SENDER_PASSWORD'),
			companyId: env('INTACCT_COMPANY_ID'),
			userId: env('INTACCT_USER_ID'),
			userPassword: env('INTACCT_USER_PASSWORD'),
			entityType: env('INTACCT_ENTITY_TYPE') || 'topLevel',
			entityId: env('INTACCT_ENTITY_ID'),
			endpointUrl: env('INTACCT_ENDPOINT_URL'),
		}
	: null;

const rest = env('INTACCT_OAUTH_ACCESS_TOKEN')
	? { accessToken: env('INTACCT_OAUTH_ACCESS_TOKEN') }
	: null;

const integration = {
	xml,
	rest,
	runWriteTests: env('RUN_WRITE_TESTS') === 'true',
	testPrefix: `__n8n-test-${Date.now().toString(36)}`,
	// Each call is a billed Intacct API transaction. The harness refuses calls above this number.
	maxCalls: Number(env('INTACCT_MAX_CALLS')) || 20,
};

export default defineConfig({
	test: {
		include: ['test/integration/**/*.test.ts'],
		testTimeout: 120_000,
		hookTimeout: 120_000,
		fileParallelism: false,
		// One shared worker keeps the session and the discovery cache, so the run makes fewer calls.
		isolate: false,
		provide: { integration },
	},
});
