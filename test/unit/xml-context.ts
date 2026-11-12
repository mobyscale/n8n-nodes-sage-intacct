import type {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	IN8nHttpFullResponse,
	INodeParameters,
} from 'n8n-workflow';
import { vi } from 'vitest';

/** Synthetic XML responses and mocked n8n contexts for the XML Web Services tests. */

export const response = (results: string): string =>
	`<?xml version="1.0" encoding="UTF-8"?><response><control><status>success</status></control><operation><authentication><status>success</status></authentication>${results}</operation></response>`;

export const result = (fn: string, controlId: string, data = '', status = 'success'): string =>
	`<result><status>${status}</status><function>${fn}</function><controlid>${controlId}</controlid>${data}</result>`;

export const failure = (fn: string, controlId: string, errorNo: string, text: string): string =>
	result(
		fn,
		controlId,
		`<errormessage><error><errorno>${errorNo}</errorno><description>${text}</description></error></errormessage>`,
		'failure',
	);

export const field = (
	id: string,
	dataType: string,
	extra: { label?: string; required?: boolean; readOnly?: boolean; validValues?: string[] } = {},
): string =>
	`<Field><ID>${id}</ID><LABEL>${extra.label ?? id}</LABEL><DESCRIPTION>${extra.label ?? id}</DESCRIPTION><REQUIRED>${extra.required === true}</REQUIRED><READONLY>${extra.readOnly === true}</READONLY><DATATYPE>${dataType}</DATATYPE>${
		extra.validValues
			? `<VALIDVALUES>${extra.validValues.map((value) => `<VALIDVALUE>${value}</VALIDVALUE>`).join('')}</VALIDVALUES>`
			: ''
	}<ISCUSTOM>false</ISCUSTOM></Field>`;

export const customerFields = [
	field('RECORDNO', 'INTEGER', { label: 'Record number', readOnly: true }),
	field('CUSTOMERID', 'TEXT', { label: 'Customer ID', required: true }),
	field('NAME', 'TEXT', { label: 'Name', required: true }),
	field('STATUS', 'TEXT', { label: 'Status', validValues: ['active', 'inactive'] }),
	field('CREDITLIMIT', 'CURRENCY', { label: 'Credit limit' }),
	field('ONHOLD', 'BOOLEAN', { label: 'On hold' }),
	field('DISPLAYCONTACT.EMAIL1', 'TEXT', { label: 'Primary email address' }),
	field('WHENMODIFIED', 'TIMESTAMP', { label: 'When modified', readOnly: true }),
].join('');

export const customerRelationship =
	'<Relationship><OBJECTPATH>DISPLAYCONTACT</OBJECTPATH><OBJECTNAME>CONTACT</OBJECTNAME><LABEL>Contact</LABEL><RELATIONSHIPTYPE>MANY2ONE</RELATIONSHIPTYPE><RELATEDBY>DISPLAYCONTACTKEY</RELATEDBY></Relationship>';

export const lookupData = (object: string, fields: string, relationships = ''): string =>
	`<data listtype="All" count="1"><Type Name="${object}" DocumentType=""><Fields>${fields}</Fields><Relationships>${relationships}</Relationships></Type></data>`;

export const customerLookup = response(
	result('lookup', 'l1', lookupData('CUSTOMER', customerFields, customerRelationship)),
);

export const inspectAll = (objects: Array<[string, string]>): string =>
	response(
		result(
			'inspect',
			'i1',
			`<data listtype="All" count="${objects.length}">${objects
				.map(([name, label]) => `<type typename="${name}">${label}</type>`)
				.join('')}</data>`,
		),
	);

export type Responder = string | ((body: string) => string);

export function createHttpMock(responses: Responder[]) {
	const bodies: string[] = [];
	const httpRequestWithAuthentication = vi.fn(async (_type: string, options: { body: string }) => {
		bodies.push(options.body);
		const next = responses.shift();
		if (next === undefined) throw new Error('No more mocked responses');
		const body = typeof next === 'function' ? next(options.body) : next;
		return { body, headers: {}, statusCode: 200 } as IN8nHttpFullResponse;
	});
	return { bodies, httpRequestWithAuthentication };
}

const node = {
	name: 'Sage Intacct',
	type: 'sageIntacct',
	typeVersion: 1,
	parameters: {},
	credentials: { sageIntacctApi: { id: 'cred-1', name: 'c' } },
};

function readParameter(
	parameters: Record<string, unknown>,
	name: string,
	fallback: unknown,
	options?: { extractValue?: boolean },
): unknown {
	const value = parameters[name] ?? fallback;
	if (options?.extractValue && typeof value === 'object' && value !== null && 'value' in value) {
		return (value as { value: unknown }).value;
	}
	return value;
}

export function createExecuteContext(
	parameters: Array<Record<string, unknown>>,
	responses: Responder[],
	continueOnFail = false,
) {
	const http = createHttpMock(responses);
	const ctx = {
		getInputData: () => parameters.map(() => ({ json: {} })),
		getNodeParameter: (
			name: string,
			itemIndex: number,
			fallback?: unknown,
			options?: { extractValue?: boolean },
		) => readParameter(parameters[itemIndex], name, fallback, options),
		getNode: () => node,
		getCredentials: async () => ({ companyId: 'My Company', maxConcurrentRequests: 2 }),
		continueOnFail: () => continueOnFail,
		helpers: { httpRequestWithAuthentication: http.httpRequestWithAuthentication },
	} as unknown as IExecuteFunctions;
	return { ctx, ...http };
}

export function createLoadOptionsContext(
	parameters: Record<string, unknown>,
	responses: Responder[],
) {
	const http = createHttpMock(responses);
	const ctx = {
		getNodeParameter: (name: string, fallback?: unknown, options?: { extractValue?: boolean }) =>
			readParameter(parameters, name, fallback, options),
		getCurrentNodeParameters: () => parameters as INodeParameters,
		getNode: () => node,
		getCredentials: async () => ({ companyId: 'My Company', maxConcurrentRequests: 2 }),
		helpers: { httpRequestWithAuthentication: http.httpRequestWithAuthentication },
	} as unknown as ILoadOptionsFunctions;
	return { ctx, ...http };
}

export const locator = (value: string) => ({ __rl: true, mode: 'list', value });
