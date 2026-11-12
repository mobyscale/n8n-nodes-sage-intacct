import type { IExecuteFunctions } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	sleep: vi.fn(async () => {}),
}));

import { SageIntacctApi } from '../../credentials/SageIntacctApi.credentials';
import { clearRestDiscoveryCache, getObjectModel } from '../../nodes/SageIntacct/discovery/rest';
import { clearDiscoveryCache, getObjectFields } from '../../nodes/SageIntacct/discovery/xml';
import {
	clearRestRecordSearchCache,
	searchObjectRecords,
} from '../../nodes/SageIntacct/methods/restRecordSearch';
import {
	ENTITY_HEADER,
	entityCacheKey,
	getScopedEntityId,
	withEntity,
} from '../../nodes/SageIntacct/shared/entity';
import { restRequest } from '../../nodes/SageIntacct/transport/rest';
import { resetStaleSessions, xmlRequest } from '../../nodes/SageIntacct/transport/xml';
import {
	AUTH_LOGIN_ENTITY_PREFIX,
	AUTH_PLACEHOLDER,
	assertNoPlaceholders,
	buildRequest,
	entityLoginPlaceholder,
	fillPlaceholders,
} from '../../nodes/SageIntacct/xml/envelope';
import { readByQuery } from '../../nodes/SageIntacct/xml/functions';
import {
	createRestExecuteContext,
	createRestLoadOptionsContext,
	customerModel,
	ok,
	queryPage,
} from './rest-context';
import { createExecuteContext, customerLookup, response, result } from './xml-context';

beforeEach(() => {
	clearRestDiscoveryCache();
	clearDiscoveryCache();
	clearRestRecordSearchCache();
	resetStaleSessions();
});

const fn = () => readByQuery({ object: 'CUSTOMER', fields: ['CUSTOMERID'], controlId: 'f1' });

const login = { userId: 'user', companyId: 'My Company', password: 'user&pass' };
const placeholderValues = { senderId: 'sender-id', senderPassword: 'sender-pass', login };

const emptyRead = response(
	result('readByQuery', 'f1', '<data listtype="customer" count="0" numremaining="0"></data>'),
);

describe('withEntity', () => {
	it('adds the entity and keeps the methods bound to the real context', () => {
		const target = {
			value: 1,
			read(this: { value: number }) {
				return this.value;
			},
		};
		const scoped = withEntity(target, 'E100');
		expect(getScopedEntityId(scoped)).toBe('E100');
		expect(getScopedEntityId(target)).toBeUndefined();
		expect(scoped.read()).toBe(1);
		expect(entityCacheKey(scoped)).toBe('|entity:E100');
		expect(entityCacheKey(target)).toBe('');
	});
});

describe('REST entity header', () => {
	it('sends the header of the entity option or the scoped entity on each request', async () => {
		const { ctx, requests } = createRestExecuteContext([{}], [ok({}), ok({}), ok({}), ok({})]);
		await restRequest.call(ctx, { method: 'GET', path: '/objects/company-config/entity' });
		await restRequest.call(ctx, {
			method: 'GET',
			path: '/objects/company-config/entity',
			entityId: 'E100',
		});
		const scoped = withEntity(ctx, 'E200');
		await restRequest.call(scoped, { method: 'GET', path: '/objects/company-config/entity' });
		await restRequest.call(scoped, {
			method: 'GET',
			path: '/objects/company-config/entity',
			entityId: 'E100',
		});
		expect(requests.map((request) => request.headers?.[ENTITY_HEADER])).toEqual([
			undefined,
			'E100',
			'E200',
			'E100',
		]);
	});

	it('rejects an entity ID with a line break before it sends a request', async () => {
		const { ctx, requests } = createRestExecuteContext([{}], []);
		await expect(
			restRequest.call(ctx, { method: 'GET', path: '/objects/x/y', entityId: 'E100\r\nX: 1' }),
		).rejects.toThrow(NodeOperationError);
		expect(requests).toHaveLength(0);
	});
});

describe('XML entity login placeholder', () => {
	it('writes a hex placeholder that the credential fills with an escaped location ID', () => {
		const xml = buildRequest({
			controlId: 'c1',
			uniqueId: false,
			functions: [fn()],
			loginEntityId: 'E&100',
		});
		expect(xml).toContain(`${AUTH_LOGIN_ENTITY_PREFIX}4526313030-->`);
		expect(xml).not.toContain(AUTH_PLACEHOLDER);
		expect(xml).not.toContain('E&100');

		const filled = fillPlaceholders(xml, { ...placeholderValues, sessionId: 'session-1' });
		expect(filled).toContain(
			'<login><userid>user</userid><companyid>My Company</companyid><password>user&amp;pass</password><locationid>E&amp;100</locationid></login>',
		);
		expect(filled).not.toContain('<sessionid>');
		expect(filled).not.toContain('<!--');
	});

	it('works only when the credential signs in at the top level', () => {
		const xml = buildRequest({
			controlId: 'c1',
			uniqueId: false,
			functions: [fn()],
			loginEntityId: 'E100',
		});
		expect(() =>
			fillPlaceholders(xml, { ...placeholderValues, login: { ...login, locationId: 'E200' } }),
		).toThrow('top level');
		expect(() =>
			fillPlaceholders(xml, { ...placeholderValues, login: { ...login, clientId: 'C-0001' } }),
		).toThrow('top level');
	});

	it('rejects a repeated, mixed or changed placeholder', () => {
		const xml = buildRequest({
			controlId: 'c1',
			uniqueId: false,
			functions: [fn()],
			loginEntityId: 'E100',
		});
		const placeholder = entityLoginPlaceholder('E100');
		expect(() => fillPlaceholders(xml + placeholder, placeholderValues)).toThrow('exactly once');
		expect(() => fillPlaceholders(xml + AUTH_PLACEHOLDER, placeholderValues)).toThrow(
			'more than one auth placeholder',
		);
		expect(() =>
			fillPlaceholders(
				xml.replace(placeholder, `${AUTH_LOGIN_ENTITY_PREFIX}zz-->`),
				placeholderValues,
			),
		).toThrow('not valid');
		expect(() =>
			fillPlaceholders(
				xml.replace(placeholder, `${AUTH_LOGIN_ENTITY_PREFIX}453-->`),
				placeholderValues,
			),
		).toThrow('not valid');
	});

	it('rejects user XML that holds an entity placeholder', () => {
		expect(() => assertNoPlaceholders(entityLoginPlaceholder('E100'))).toThrow();
		expect(() =>
			buildRequest({
				controlId: 'c1',
				uniqueId: false,
				functions: [entityLoginPlaceholder('E100')],
			}),
		).toThrow('placeholders');
	});
});

describe('XML credential with an entity login', () => {
	const credential = new SageIntacctApi();
	const credentials = {
		senderId: 'sender-id',
		senderPassword: 'sender-pass',
		companyId: 'My Company',
		userId: 'user',
		userPassword: 'user-pass',
		entityType: 'topLevel',
		endpointUrl: '',
		sessionToken: 'session-1',
		sessionEndpoint: 'https://partner.intacct.com/ia/xml/xmlgw.phtml',
	};
	const body = buildRequest({
		controlId: 'c1',
		uniqueId: false,
		functions: [fn()],
		loginEntityId: 'E100',
	});

	it('fills the login block of the entity and uses the gateway, not the session', async () => {
		const filled = await credential.authenticate(credentials, {
			method: 'POST',
			url: 'https://example.invalid/',
			body,
		});
		expect(filled.body).toContain('<locationid>E100</locationid>');
		expect(filled.body).not.toContain('<sessionid>');
		expect(filled.url).toBe('https://api.intacct.com/ia/xml/xmlgw.phtml');
	});

	it('rejects the entity login for a credential that signs in to an entity', async () => {
		await expect(
			credential.authenticate(
				{ ...credentials, entityType: 'location', locationId: 'E200' },
				{ method: 'POST', url: 'https://example.invalid/', body },
			),
		).rejects.toThrow('top level');
	});
});

describe('xmlRequest with an entity', () => {
	it('sends the entity login placeholder for the option and for a scoped context', async () => {
		const { ctx, bodies } = createExecuteContext([{}], [emptyRead, emptyRead]);
		await xmlRequest.call(ctx, { functions: [fn()], entityId: 'E100' });
		await xmlRequest.call(withEntity(ctx, 'E200'), { functions: [fn()] });
		expect(bodies[0]).toContain(entityLoginPlaceholder('E100'));
		expect(bodies[1]).toContain(entityLoginPlaceholder('E200'));
		expect(bodies.join('')).not.toContain(AUTH_PLACEHOLDER);
	});

	it('stops before a request when the credential does not sign in at the top level', async () => {
		const { ctx, bodies } = createExecuteContext([{}], [emptyRead]);
		(ctx as unknown as { getCredentials: unknown }).getCredentials = async () => ({
			companyId: 'My Company',
			entityType: 'location',
			locationId: 'E200',
		});
		await expect(xmlRequest.call(ctx, { functions: [fn()], entityId: 'E100' })).rejects.toThrow(
			'top level',
		);
		expect(bodies).toHaveLength(0);
	});

	it('names the entity when the login fails and does not try a session', async () => {
		const failed =
			'<?xml version="1.0" encoding="UTF-8"?><response><control><status>success</status></control><operation><authentication><status>failure</status></authentication><errormessage><error><errorno>XL03000006</errorno><description>Sign-in failed</description></error></errormessage></operation></response>';
		const { ctx, bodies } = createExecuteContext([{}], [failed]);
		const error = await xmlRequest
			.call(ctx, { functions: [fn()], entityId: 'E100' })
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(NodeApiError);
		expect((error as NodeApiError).message).toContain('entity "E100"');
		expect(bodies).toHaveLength(1);
	});
});

describe('cache keys for each entity', () => {
	it('keeps the REST model of each entity apart', async () => {
		const { ctx, requests } = createRestExecuteContext(
			[{}],
			[ok(customerModel), ok(customerModel)],
		);
		const path = 'accounts-receivable/customer';
		await getObjectModel(withEntity(ctx, 'E100'), path);
		await getObjectModel(withEntity(ctx, 'E100'), path);
		await getObjectModel(withEntity(ctx, 'E200'), path);
		expect(requests.map((request) => request.headers?.[ENTITY_HEADER])).toEqual(['E100', 'E200']);
	});

	it('keeps the XML lookup of each entity apart', async () => {
		const { ctx, bodies } = createExecuteContext([{}], [customerLookup, customerLookup]);
		await getObjectFields(withEntity(ctx as IExecuteFunctions, 'E100'), 'CUSTOMER');
		await getObjectFields(withEntity(ctx as IExecuteFunctions, 'E100'), 'CUSTOMER');
		await getObjectFields(withEntity(ctx as IExecuteFunctions, 'E200'), 'CUSTOMER');
		expect(bodies).toHaveLength(2);
		expect(bodies[1]).toContain(entityLoginPlaceholder('E200'));
	});

	it('keeps the record picker pages of each entity apart', async () => {
		const page = queryPage([{ key: '1', id: 'C-0001', name: 'Example Customer' }]);
		const { ctx, requests } = createRestLoadOptionsContext({}, [page, page]);
		const options = { fields: ['key', 'id', 'name'] };
		const path = 'accounts-receivable/customer';
		await searchObjectRecords(withEntity(ctx, 'E100'), path, '', undefined, options);
		await searchObjectRecords(withEntity(ctx, 'E100'), path, '', undefined, options);
		await searchObjectRecords(withEntity(ctx, 'E200'), path, '', undefined, options);
		expect(requests.map((request) => request.headers?.[ENTITY_HEADER])).toEqual(['E100', 'E200']);
	});
});
