import { afterAll, describe, expect } from 'vitest';

import { config, hasXml, itWrite, locator, runNode, testPrefix } from './harness';

// Write tests act only on one CLASS record that the first test creates. Its ID and name start with
// the test prefix. afterAll deletes it, also when a test fails.
describe.runIf(hasXml)('XML write operations on a test CLASS record', () => {
	const xmlObject = locator('CLASS');
	const classId = testPrefix;
	let recordNo: string | undefined;

	const findByClassId = async (): Promise<string | undefined> => {
		const items = await runNode({
			resource: 'customXml',
			operation: 'execute',
			functionXml: `<readByQuery><object>CLASS</object><fields>RECORDNO</fields><query>CLASSID = '${classId}'</query><pagesize>1</pagesize></readByQuery>`,
			customXmlOptions: {},
		});
		const found = items[0]?.json.RECORDNO;
		return found === undefined ? undefined : String(found);
	};

	afterAll(async () => {
		if (!config.runWriteTests || !classId.startsWith('__n8n-test-')) return;
		const key = recordNo ?? (await findByClassId());
		if (!key) return;
		await runNode({
			resource: 'record',
			operation: 'delete',
			xmlObject,
			recordNumbers: key,
		});
	});

	itWrite('creates the record', async () => {
		const items = await runNode({
			resource: 'record',
			operation: 'create',
			xmlObject,
			recordFields: { mappingMode: 'defineBelow', value: { CLASSID: classId, NAME: classId } },
			additionalFieldsJson: '{}',
			recordOptions: {},
		});
		expect(items).toHaveLength(1);
		const json = items[0].json;
		const key = json.RECORDNO ?? json.key;
		expect(key).toBeDefined();
		recordNo = String(key);
	});

	itWrite('updates the record', async () => {
		expect(recordNo).toBeDefined();
		const items = await runNode({
			resource: 'record',
			operation: 'update',
			xmlObject,
			recordFields: {
				mappingMode: 'defineBelow',
				value: { RECORDNO: recordNo, DESCRIPTION: 'Updated by an integration test' },
			},
			additionalFieldsJson: '{}',
			recordOptions: {},
		});
		expect(items).toHaveLength(1);
	});

	itWrite('gets the record', async () => {
		expect(recordNo).toBeDefined();
		const items = await runNode({
			resource: 'record',
			operation: 'get',
			xmlObject,
			record: { __rl: true, mode: 'recordNo', value: recordNo },
			recordOptions: { selectFields: ['RECORDNO', 'CLASSID', 'DESCRIPTION'], convertTypes: false },
		});
		expect(items).toHaveLength(1);
		expect(items[0].json).toHaveProperty('RECORDNO');
		expect(items[0].json).toHaveProperty('DESCRIPTION');
	});

	itWrite('deletes the record', async () => {
		expect(recordNo).toBeDefined();
		const items = await runNode({
			resource: 'record',
			operation: 'delete',
			xmlObject,
			recordNumbers: recordNo,
			recordOptions: {},
		});
		expect(items).toHaveLength(1);
		expect(items[0].json.success).toBe(true);
		recordNo = undefined;
	});
});
