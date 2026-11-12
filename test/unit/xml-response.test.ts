import { describe, expect, it } from 'vitest';

import {
	formatErrors,
	isSessionFailure,
	isThrottled,
	parseResponse,
} from '../../nodes/SageIntacct/xml/response';

const header = `<?xml version="1.0" encoding="UTF-8"?><response><control><status>success</status>
<senderid>sender-id</senderid><controlid>req-1</controlid><uniqueid>false</uniqueid><dtdversion>3.0</dtdversion></control>`;

const auth = `<authentication><status>success</status><userid>user@example.com</userid>
<companyid>My Company</companyid><locationid></locationid><sessiontimestamp>2025-01-01T00:00:00+00:00</sessiontimestamp></authentication>`;

function wrap(results: string, authentication = auth): string {
	return `${header}<operation>${authentication}${results}</operation></response>`;
}

describe('parseResponse', () => {
	it('parses a read result with many records', () => {
		const response = parseResponse(
			wrap(`<result><status>success</status><function>readByQuery</function><controlid>f1</controlid>
<data listtype="customer" count="2" totalcount="5" numremaining="3" resultId="abc" offset="0">
<CUSTOMER><RECORDNO>1</RECORDNO><NAME>Example Customer</NAME><EMAIL1></EMAIL1></CUSTOMER>
<CUSTOMER><RECORDNO>2</RECORDNO><NAME>Example &amp; Co</NAME></CUSTOMER></data></result>`),
		);
		expect(response.control).toEqual({
			status: 'success',
			senderId: 'sender-id',
			controlId: 'req-1',
			uniqueId: 'false',
			dtdVersion: '3.0',
		});
		expect(response.authentication).toMatchObject({
			status: 'success',
			userId: 'user@example.com',
			companyId: 'My Company',
		});
		expect(response.authentication?.locationId).toBeUndefined();
		expect(response.errors).toEqual([]);
		expect(response.results).toHaveLength(1);
		const [result] = response.results;
		expect(result.function).toBe('readByQuery');
		expect(result.controlId).toBe('f1');
		expect(result.data?.attributes).toEqual({
			listtype: 'customer',
			count: 2,
			totalcount: 5,
			numremaining: 3,
			resultId: 'abc',
			offset: 0,
		});
		expect(result.data?.records).toEqual([
			{ RECORDNO: '1', NAME: 'Example Customer', EMAIL1: null },
			{ RECORDNO: '2', NAME: 'Example & Co' },
		]);
	});

	it('returns an array for one record and for no records', () => {
		const one = parseResponse(
			wrap(`<result><status>success</status><function>read</function><controlid>f1</controlid>
<data listtype="customer" count="1"><CUSTOMER><RECORDNO>1</RECORDNO></CUSTOMER></data></result>`),
		);
		expect(one.results[0].data?.records).toEqual([{ RECORDNO: '1' }]);
		const none = parseResponse(
			wrap(`<result><status>success</status><function>read</function><controlid>f1</controlid>
<data listtype="customer" count="0"/></result>`),
		);
		expect(none.results[0].data).toEqual({
			attributes: { listtype: 'customer', count: 0 },
			records: [],
		});
	});

	it('keeps numbers in values as strings', () => {
		const response = parseResponse(
			wrap(`<result><status>success</status><function>read</function><controlid>f1</controlid>
<data><GLACCOUNT><ACCOUNTNO>10.100</ACCOUNTNO><ZIP>00123</ZIP></GLACCOUNT></data></result>`),
		);
		expect(response.results[0].data?.records[0]).toEqual({ ACCOUNTNO: '10.100', ZIP: '00123' });
	});

	it('reads the key of a create result', () => {
		const response = parseResponse(
			wrap(
				`<result><status>success</status><function>create</function><controlid>f1</controlid><key>42</key></result>`,
			),
		);
		expect(response.results[0]).toEqual({
			status: 'success',
			function: 'create',
			controlId: 'f1',
			key: '42',
			errors: [],
		});
	});

	it('returns owned collections as arrays, also with one child', () => {
		const response = parseResponse(
			wrap(`<result><status>success</status><function>read</function><controlid>f1</controlid>
<data><GLBATCH><RECORDNO>1</RECORDNO><ENTRIES><glentry><AMOUNT>5</AMOUNT></glentry></ENTRIES></GLBATCH></data></result>`),
		);
		expect(response.results[0].data?.records[0]).toEqual({
			RECORDNO: '1',
			ENTRIES: [{ AMOUNT: '5' }],
		});
	});

	it('handles mixed status across results', () => {
		const response = parseResponse(
			wrap(
				`<result><status>success</status><function>create</function><controlid>f1</controlid><key>1</key></result>
<result><status>failure</status><function>create</function><controlid>f2</controlid>
<errormessage><error><errorno>BL01001973</errorno><description>Could not create record</description>
<description2>Field NAME is required</description2><correction>Provide a name</correction></error>
<error><errorno>BL34000061</errorno><description>Second problem</description></error></errormessage></result>
<result><status>aborted</status><function>delete</function><controlid>f3</controlid></result>`,
			),
		);
		expect(response.results.map((result) => result.status)).toEqual([
			'success',
			'failure',
			'aborted',
		]);
		expect(response.results[1].errors).toEqual([
			{
				errorNo: 'BL01001973',
				description: 'Could not create record',
				description2: 'Field NAME is required',
				correction: 'Provide a name',
			},
			{ errorNo: 'BL34000061', description: 'Second problem' },
		]);
		expect(response.errors).toEqual([]);
	});

	it('handles one error as an array', () => {
		const response = parseResponse(
			wrap(`<result><status>failure</status><function>read</function><controlid>f1</controlid>
<errormessage><error><errorno>X</errorno></error></errormessage></result>`),
		);
		expect(response.results[0].errors).toEqual([{ errorNo: 'X' }]);
	});

	it('handles a control level failure with errors under response', () => {
		const response = parseResponse(
			`<response><control><status>failure</status><senderid>sender-id</senderid><controlid>req-1</controlid></control>
<errormessage><error><errorno>XL03000006</errorno><description>Incorrect sender</description>
<description2>Sender is not authorized</description2></error></errormessage></response>`,
		);
		expect(response.control.status).toBe('failure');
		expect(response.results).toEqual([]);
		expect(response.authentication).toBeUndefined();
		expect(response.errors).toEqual([
			{
				errorNo: 'XL03000006',
				description: 'Incorrect sender',
				description2: 'Sender is not authorized',
			},
		]);
	});

	it('handles errors under the operation', () => {
		const response = parseResponse(
			`${header}<operation><errormessage><error><errorno>OP1</errorno><description>Operation failed</description></error></errormessage></operation></response>`,
		);
		expect(response.errors).toEqual([{ errorNo: 'OP1', description: 'Operation failed' }]);
	});

	it('handles an authentication failure', () => {
		const response = parseResponse(
			`${header}<operation><authentication><status>failure</status><userid>user@example.com</userid>
<companyid>My Company</companyid></authentication>
<errormessage><error><errorno>XL03000006</errorno><description>Invalid user</description></error></errormessage></operation></response>`,
		);
		expect(response.authentication?.status).toBe('failure');
		expect(response.errors).toHaveLength(1);
		expect(response.results).toEqual([]);
	});

	it('handles errors inside the authentication element', () => {
		const response = parseResponse(
			`${header}<operation><authentication><status>failure</status>
<errormessage><error><description>Invalid session</description></error></errormessage></authentication></operation></response>`,
		);
		expect(response.errors).toEqual([{ description: 'Invalid session' }]);
	});

	it('marks the control as failed when it has no status but has errors', () => {
		const response = parseResponse(
			`<response><errormessage><error><description>Bad</description></error></errormessage></response>`,
		);
		expect(response.control.status).toBe('failure');
	});

	it('reads getAPISession data', () => {
		const response = parseResponse(
			wrap(`<result><status>success</status><function>getAPISession</function><controlid>f1</controlid>
<data><api><sessionid>session-1</sessionid><endpoint>https://example.com/ia/xml/xmlgw.phtml</endpoint></api></data></result>`),
		);
		expect(response.results[0].data?.records).toEqual([
			{ sessionid: 'session-1', endpoint: 'https://example.com/ia/xml/xmlgw.phtml' },
		]);
	});

	it('throws a clear error for non-XML and HTML bodies', () => {
		expect(() => parseResponse('Service Unavailable')).toThrow(/not XML/);
		expect(() => parseResponse('<html><body><h1>502</h1><br></body></html>')).toThrow(
			/well-formed/,
		);
		expect(() => parseResponse('<html><body><h1>502</h1></body></html>')).toThrow(
			/not an Intacct response/,
		);
	});

	it('rejects a DOCTYPE in a response', () => {
		expect(() => parseResponse('<!DOCTYPE response [<!ENTITY x "y">]><response/>')).toThrow(
			/DOCTYPE/,
		);
	});
});

describe('isThrottled', () => {
	it('detects the gateway error number', () => {
		expect(isThrottled([{ errorNo: 'GW-0010', description: 'x' }])).toBe(true);
	});

	it('detects the text in any case', () => {
		expect(isThrottled([{ description: 'Too Many Operations in progress' }])).toBe(true);
		expect(isThrottled([{ description: 'x', description2: 'TOO MANY OPERATIONS' }])).toBe(true);
	});

	it('is false for other errors', () => {
		expect(isThrottled([{ errorNo: 'BL01001973', description: 'Not found' }])).toBe(false);
		expect(isThrottled([])).toBe(false);
	});
});

describe('isSessionFailure', () => {
	const failure = (description: string, status = 'failure') =>
		parseResponse(
			`${header}<operation><authentication><status>${status}</status></authentication>
<errormessage><error><errorno>XL03000009</errorno><description>${description}</description></error></errormessage></operation></response>`,
		);

	it.each(['Invalid session ID', 'Your session has expired', 'The session is no longer valid'])(
		'matches "%s"',
		(message) => {
			expect(isSessionFailure(failure(message))).toBe(true);
		},
	);

	it('does not match a login failure', () => {
		expect(isSessionFailure(failure('Incorrect user ID or password'))).toBe(false);
	});

	it('is false for a successful authentication', () => {
		expect(isSessionFailure(parseResponse(wrap('')))).toBe(false);
		expect(isSessionFailure(failure('Invalid session', 'success'))).toBe(false);
	});

	it('is false without an authentication element', () => {
		expect(
			isSessionFailure(
				parseResponse(
					'<response><control><status>failure</status></control><errormessage><error><description>Invalid session</description></error></errormessage></response>',
				),
			),
		).toBe(false);
	});
});

describe('formatErrors', () => {
	it('formats errors on separate lines', () => {
		expect(
			formatErrors([
				{ errorNo: 'A1', description: 'First', description2: 'Detail', correction: 'Fix it' },
				{ description: 'Second' },
				{},
			]),
		).toBe('[A1] First Detail Correction: Fix it\nSecond');
	});
});
