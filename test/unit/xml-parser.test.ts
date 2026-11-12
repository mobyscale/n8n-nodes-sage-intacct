import { describe, expect, it } from 'vitest';

import { parseXml, XmlParseError } from '../../nodes/SageIntacct/xml/parser';

describe('parseXml', () => {
	it('keeps values as strings', () => {
		expect(parseXml('<a><n>007</n><b>true</b><d>10.100</d></a>')).toEqual({
			a: { n: '007', b: 'true', d: '10.100' },
		});
	});

	it('prefixes attributes and keeps them as strings', () => {
		expect(parseXml('<data count="2" listtype="objects"/>')).toEqual({
			data: { '@_count': '2', '@_listtype': 'objects' },
		});
	});

	it('trims values and ignores the declaration and comments', () => {
		expect(parseXml('<?xml version="1.0" encoding="UTF-8"?><a><!-- c --><b>  x  </b></a>')).toEqual(
			{
				a: { b: 'x' },
			},
		);
	});

	it('decodes the five XML entities', () => {
		expect(parseXml('<a>&lt;&gt;&amp;&quot;&apos;</a>')).toEqual({ a: '<>&"\'' });
	});

	it('does not decode HTML entities', () => {
		expect(parseXml('<a>&copy;</a>')).toEqual({ a: '&copy;' });
	});

	it('returns an empty string for an empty element', () => {
		expect(parseXml('<a><b/><c></c></a>')).toEqual({ a: { b: '', c: '' } });
	});

	it('supports an isArray hook with the dotted path', () => {
		const seen: string[] = [];
		const result = parseXml('<a><b><c>1</c></b></a>', {
			isArray: (name, jpath) => {
				seen.push(jpath);
				return name === 'c';
			},
		});
		expect(result).toEqual({ a: { b: { c: ['1'] } } });
		expect(seen).toContain('a.b.c');
	});

	it('rejects a DOCTYPE', () => {
		expect(() => parseXml('<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>')).toThrow(XmlParseError);
		expect(() => parseXml('<?xml version="1.0"?>\n<!doctype a><a/>')).toThrow(/DOCTYPE/);
	});

	it('rejects an ENTITY declaration', () => {
		expect(() => parseXml('<a><!ENTITY x "y"></a>')).toThrow(XmlParseError);
	});

	it('rejects text that is not XML', () => {
		expect(() => parseXml('Bad gateway')).toThrow(XmlParseError);
		expect(() => parseXml('')).toThrow(XmlParseError);
	});

	it('rejects XML that is not well-formed', () => {
		expect(() => parseXml('<a><b></a>')).toThrow(XmlParseError);
		expect(() => parseXml('<html><body><br></body></html>')).toThrow(XmlParseError);
	});
});
