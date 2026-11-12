import { describe, expect, it } from 'vitest';

import {
	assertNoPlaceholders,
	AUTH_LOGIN_PLACEHOLDER,
	AUTH_PLACEHOLDER,
	buildRequest,
	fillPlaceholders,
	SENDER_PLACEHOLDER,
} from '../../nodes/SageIntacct/xml/envelope';
import { XmlBuildError } from '../../nodes/SageIntacct/xml/writer';

const login = { userId: 'user@example.com', companyId: 'My Company', password: 'p&ss<word>' };

describe('buildRequest', () => {
	it('builds the envelope with placeholders', () => {
		const xml = buildRequest({
			controlId: 'req-1',
			uniqueId: false,
			transaction: false,
			functions: ['<function controlid="f1"><getDimensions></getDimensions></function>'],
		});
		expect(xml).toBe(
			'<?xml version="1.0" encoding="UTF-8"?>' +
				'<request><control><!--n8n:sender--><controlid>req-1</controlid><uniqueid>false</uniqueid>' +
				'<dtdversion>3.0</dtdversion><includewhitespace>false</includewhitespace></control>' +
				'<operation transaction="false"><authentication><!--n8n:auth--></authentication>' +
				'<content><function controlid="f1"><getDimensions></getDimensions></function></content>' +
				'</operation></request>',
		);
	});

	it('uses the login placeholder when forced and omits transaction when unset', () => {
		const xml = buildRequest({
			controlId: 'req-1',
			uniqueId: true,
			functions: ['<function controlid="f1"></function>'],
			forceLogin: true,
		});
		expect(xml).toContain(`<authentication>${AUTH_LOGIN_PLACEHOLDER}</authentication>`);
		expect(xml).not.toContain(`${AUTH_PLACEHOLDER}</authentication>`);
		expect(xml).toContain('<operation>');
		expect(xml).toContain('<uniqueid>true</uniqueid>');
	});

	it('escapes the control ID', () => {
		const xml = buildRequest({ controlId: 'a<b>&', uniqueId: false, functions: ['<function/>'] });
		expect(xml).toContain('<controlid>a&lt;b&gt;&amp;</controlid>');
	});

	it('rejects functions that hold a placeholder and empty function lists', () => {
		expect(() =>
			buildRequest({ controlId: 'x', uniqueId: false, functions: [`<f>${AUTH_PLACEHOLDER}</f>`] }),
		).toThrow(XmlBuildError);
		expect(() => buildRequest({ controlId: 'x', uniqueId: false, functions: [] })).toThrow(
			XmlBuildError,
		);
		expect(() => buildRequest({ controlId: '', uniqueId: false, functions: ['<f/>'] })).toThrow(
			XmlBuildError,
		);
	});
});

describe('fillPlaceholders', () => {
	const base = (forceLogin = false) =>
		buildRequest({ controlId: 'c', uniqueId: false, functions: ['<function/>'], forceLogin });

	it('writes the sender and the session', () => {
		const xml = fillPlaceholders(base(), {
			senderId: 'sender-id',
			senderPassword: 'sender&pw',
			sessionId: 'session<1>',
			login,
		});
		expect(xml).toContain(
			'<control><senderid>sender-id</senderid><password>sender&amp;pw</password><controlid>',
		);
		expect(xml).toContain(
			'<authentication><sessionid>session&lt;1&gt;</sessionid></authentication>',
		);
		expect(xml).not.toContain('<!--n8n:');
	});

	it('writes the login block with location ID', () => {
		const xml = fillPlaceholders(base(), {
			senderId: 's',
			senderPassword: 'p',
			login: { ...login, locationId: 'LOC-1' },
		});
		expect(xml).toContain(
			'<login><userid>user@example.com</userid><companyid>My Company</companyid>' +
				'<password>p&amp;ss&lt;word&gt;</password><locationid>LOC-1</locationid></login>',
		);
	});

	it('writes the client ID instead of the location ID', () => {
		const xml = fillPlaceholders(base(), {
			senderId: 's',
			senderPassword: 'p',
			login: { ...login, clientId: 'CLIENT-1' },
		});
		expect(xml).toContain('<clientid>CLIENT-1</clientid>');
		expect(xml).not.toContain('<locationid>');
	});

	it('rejects a location ID and a client ID together', () => {
		expect(() =>
			fillPlaceholders(base(), {
				senderId: 's',
				senderPassword: 'p',
				login: { ...login, locationId: 'L', clientId: 'C' },
			}),
		).toThrow(/not both/);
	});

	it('uses login even with a session when the login placeholder is set', () => {
		const xml = fillPlaceholders(base(true), {
			senderId: 's',
			senderPassword: 'p',
			sessionId: 'stale-session',
			login,
		});
		expect(xml).toContain('<login>');
		expect(xml).not.toContain('stale-session');
	});

	it('does not interpret replacement patterns in values', () => {
		const xml = fillPlaceholders(base(), {
			senderId: "$&$'$`",
			senderPassword: 'p',
			sessionId: 's',
			login,
		});
		expect(xml).toContain('<senderid>$&amp;$&apos;$`</senderid>');
	});

	it('throws when a placeholder is missing or repeated', () => {
		const options = { senderId: 's', senderPassword: 'p', sessionId: 's', login };
		expect(() => fillPlaceholders('<request></request>', options)).toThrow(/exactly once/);
		expect(() =>
			fillPlaceholders(`${SENDER_PLACEHOLDER}${SENDER_PLACEHOLDER}${AUTH_PLACEHOLDER}`, options),
		).toThrow(/exactly once/);
		expect(() =>
			fillPlaceholders(`${SENDER_PLACEHOLDER}${AUTH_PLACEHOLDER}${AUTH_PLACEHOLDER}`, options),
		).toThrow(/exactly once/);
		expect(() =>
			fillPlaceholders(
				`${SENDER_PLACEHOLDER}${AUTH_PLACEHOLDER}${AUTH_LOGIN_PLACEHOLDER}`,
				options,
			),
		).toThrow(XmlBuildError);
	});

	it('requires login values and sender values', () => {
		expect(() =>
			fillPlaceholders(base(), {
				senderId: 's',
				senderPassword: 'p',
				login: { userId: '', companyId: 'c', password: 'p' },
			}),
		).toThrow(XmlBuildError);
		expect(() =>
			fillPlaceholders(base(), { senderId: '', senderPassword: 'p', sessionId: 's', login }),
		).toThrow(XmlBuildError);
	});

	it('cannot be tricked by a placeholder inside a value', () => {
		const xml = buildRequest({
			controlId: 'c',
			uniqueId: false,
			functions: [`<function><x>${'&lt;!--n8n:auth--&gt;'}</x></function>`],
		});
		expect(() =>
			fillPlaceholders(xml, { senderId: 's', senderPassword: 'p', sessionId: 's', login }),
		).not.toThrow();
	});
});

describe('assertNoPlaceholders', () => {
	it('accepts normal XML and rejects placeholders', () => {
		expect(() => assertNoPlaceholders('<a><!-- note --></a>')).not.toThrow();
		expect(() => assertNoPlaceholders('<a><!--n8n:auth--></a>')).toThrow(XmlBuildError);
		expect(() => assertNoPlaceholders('<a><!-- N8N:sender --></a>')).toThrow(XmlBuildError);
	});
});
