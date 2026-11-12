import { describe, expect, it } from 'vitest';

import { parseXml } from '../../nodes/SageIntacct/xml/parser';
import {
	el,
	escapeXml,
	isValidElementName,
	jsonToXml,
	sanitizeXmlText,
	textEl,
	XmlBuildError,
} from '../../nodes/SageIntacct/xml/writer';

describe('escapeXml and sanitizeXmlText', () => {
	it('escapes the five XML characters', () => {
		expect(escapeXml(`<a href="x">Tom & 'Jerry'</a>`)).toBe(
			'&lt;a href=&quot;x&quot;&gt;Tom &amp; &apos;Jerry&apos;&lt;/a&gt;',
		);
	});

	it('escapes a CDATA terminator and a placeholder', () => {
		expect(escapeXml(']]><!--n8n:auth-->')).toBe(']]&gt;&lt;!--n8n:auth--&gt;');
	});

	it('removes characters that XML 1.0 does not allow', () => {
		expect(sanitizeXmlText('a\u0000b\u0008c\u000Bd\u001Fe￾f￿g')).toBe('abcdefg');
	});

	it('keeps tab, line feed and carriage return', () => {
		expect(sanitizeXmlText('a\tb\nc\rd')).toBe('a\tb\nc\rd');
	});

	it('removes lone surrogates and keeps valid pairs', () => {
		expect(sanitizeXmlText('a\uD800b\uDC00c')).toBe('abc');
		expect(sanitizeXmlText('x\u{1F600}y')).toBe('x\u{1F600}y');
	});
});

describe('isValidElementName', () => {
	it.each(['CUSTOMER', 'GLBATCH', '_x', 'a.b-c', 'nsp:thing'])('accepts %s', (name) => {
		expect(isValidElementName(name)).toBe(true);
	});

	it.each(['', '1abc', 'a b', 'a<b', 'a>b', 'a/b', 'a"b', "a'b", 'a=b', '<x/><y', 'a\nb'])(
		'rejects %j',
		(name) => {
			expect(isValidElementName(name)).toBe(false);
		},
	);
});

describe('textEl and el', () => {
	it('writes text with escaping', () => {
		expect(textEl('NAME', 'A & B')).toBe('<NAME>A &amp; B</NAME>');
	});

	it('writes booleans and numbers', () => {
		expect(textEl('A', true)).toBe('<A>true</A>');
		expect(textEl('A', false)).toBe('<A>false</A>');
		expect(textEl('A', 12.5)).toBe('<A>12.5</A>');
		expect(textEl('A', 0)).toBe('<A>0</A>');
	});

	it('rejects numbers that are not finite', () => {
		expect(() => textEl('A', Number.NaN)).toThrow(XmlBuildError);
		expect(() => textEl('A', Infinity)).toThrow(XmlBuildError);
	});

	it('skips null and undefined', () => {
		expect(textEl('A', null)).toBe('');
		expect(textEl('A', undefined)).toBe('');
	});

	it('writes an empty string as an empty element', () => {
		expect(textEl('A', '')).toBe('<A></A>');
	});

	it('writes attributes with escaping and skips empty ones', () => {
		expect(textEl('A', 'x', { id: 'a"b', skip: undefined, n: 2 })).toBe(
			'<A id="a&quot;b" n="2">x</A>',
		);
	});

	it('nests built children and skips empty ones', () => {
		expect(el('create', [textEl('A', '1'), '', null, undefined, false, textEl('B', '2')])).toBe(
			'<create><A>1</A><B>2</B></create>',
		);
	});

	it('rejects invalid element and attribute names', () => {
		expect(() => textEl('A><B', 'x')).toThrow(XmlBuildError);
		expect(() => el('A B', [])).toThrow(XmlBuildError);
		expect(() => textEl('A', 'x', { 'a"b': '1' })).toThrow(XmlBuildError);
	});
});

describe('jsonToXml', () => {
	it('writes child elements in key order', () => {
		expect(jsonToXml({ CUSTOMERID: 'C-0001', NAME: 'Example Customer', ACTIVE: true })).toBe(
			'<CUSTOMERID>C-0001</CUSTOMERID><NAME>Example Customer</NAME><ACTIVE>true</ACTIVE>',
		);
	});

	it('writes nested objects', () => {
		expect(jsonToXml({ DISPLAYCONTACT: { CONTACTNAME: 'Example Customer' } }, 'CUSTOMER')).toBe(
			'<CUSTOMER><DISPLAYCONTACT><CONTACTNAME>Example Customer</CONTACTNAME></DISPLAYCONTACT></CUSTOMER>',
		);
	});

	it('repeats elements for arrays', () => {
		expect(jsonToXml({ GLENTRY: [{ AMOUNT: 1 }, { AMOUNT: 2 }] }, 'GLBATCH')).toBe(
			'<GLBATCH><GLENTRY><AMOUNT>1</AMOUNT></GLENTRY><GLENTRY><AMOUNT>2</AMOUNT></GLENTRY></GLBATCH>',
		);
	});

	it('writes @ keys as attributes and #text as text', () => {
		expect(jsonToXml({ '@id': '7', '#text': 'x & y' }, 'ITEM')).toBe(
			'<ITEM id="7">x &amp; y</ITEM>',
		);
	});

	it('skips null and undefined values and keeps empty strings', () => {
		expect(jsonToXml({ A: null, B: undefined, C: '' })).toBe('<C></C>');
	});

	it('escapes values', () => {
		expect(jsonToXml({ NAME: ']]><x/>' })).toBe('<NAME>]]&gt;&lt;x/&gt;</NAME>');
	});

	it('rejects keys that could inject XML', () => {
		expect(() => jsonToXml({ 'A><B>x</B><C': 'y' })).toThrow(XmlBuildError);
		expect(() => jsonToXml({ '<script>': 'y' })).toThrow(XmlBuildError);
		expect(() => jsonToXml({ A: { '@x" y="': '1' } }, 'ROOT')).toThrow(XmlBuildError);
	});

	it('rejects functions, symbols, dates, class instances and cycles', () => {
		expect(() => jsonToXml({ A: () => 1 })).toThrow(XmlBuildError);
		expect(() => jsonToXml({ A: Symbol('x') })).toThrow(XmlBuildError);
		expect(() => jsonToXml({ A: new Date() })).toThrow(XmlBuildError);
		expect(() => jsonToXml({ A: new Map() })).toThrow(XmlBuildError);
		const cyclic: Record<string, unknown> = {};
		cyclic.self = cyclic;
		expect(() => jsonToXml(cyclic)).toThrow(XmlBuildError);
	});

	it('rejects nested arrays and non-object input without an element name', () => {
		expect(() => jsonToXml({ A: [[1]] })).toThrow(XmlBuildError);
		expect(() => jsonToXml('text')).toThrow(XmlBuildError);
		expect(() => jsonToXml([1])).toThrow(XmlBuildError);
		expect(() => jsonToXml({ '@a': '1' })).toThrow(XmlBuildError);
	});

	it('keeps injection attempts as text', () => {
		const xml = jsonToXml({ NAME: '</NAME><EVIL>1</EVIL>' }, 'CUSTOMER');
		const parsed = parseXml(xml) as { CUSTOMER: { NAME: string } };
		expect(parsed.CUSTOMER.NAME).toBe('</NAME><EVIL>1</EVIL>');
	});
});
