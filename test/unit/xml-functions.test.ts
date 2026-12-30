import { describe, expect, it } from 'vitest';

import {
	create,
	deleteRecords,
	getApiSession,
	inspect,
	lookup,
	query,
	rawFunction,
	read,
	readByName,
	readByQuery,
	readMore,
	splitRootElements,
	update,
	type QueryFilter,
} from '../../nodes/SageIntacct/xml/functions';
import { XmlBuildError } from '../../nodes/SageIntacct/xml/writer';

describe('create and update', () => {
	it('builds a create function', () => {
		expect(create('CUSTOMER', { CUSTOMERID: 'C-0001', NAME: 'Example Customer & Co' }, 'f1')).toBe(
			'<function controlid="f1"><create><CUSTOMER><CUSTOMERID>C-0001</CUSTOMERID>' +
				'<NAME>Example Customer &amp; Co</NAME></CUSTOMER></create></function>',
		);
	});

	it('builds an update function with an owned collection', () => {
		expect(update('GLBATCH', { RECORDNO: 5, GLENTRY: [{ AMOUNT: 1.5 }] }, 'f2')).toBe(
			'<function controlid="f2"><update><GLBATCH><RECORDNO>5</RECORDNO>' +
				'<GLENTRY><AMOUNT>1.5</AMOUNT></GLENTRY></GLBATCH></update></function>',
		);
	});

	it('rejects invalid object names and control IDs', () => {
		expect(() => create('CUSTOMER><x', {}, 'f1')).toThrow(XmlBuildError);
		expect(() => create('CUSTOMER', {}, '')).toThrow(XmlBuildError);
	});

	it('escapes the control ID', () => {
		expect(create('CUSTOMER', {}, 'a"b')).toContain('controlid="a&quot;b"');
	});
});

describe('deleteRecords', () => {
	it('builds a delete function', () => {
		expect(deleteRecords('CUSTOMER', ['1', '2'], 'f1')).toBe(
			'<function controlid="f1"><delete><object>CUSTOMER</object><keys>1,2</keys></delete></function>',
		);
	});

	it('validates the keys', () => {
		expect(() => deleteRecords('CUSTOMER', [], 'f1')).toThrow(XmlBuildError);
		expect(() => deleteRecords('CUSTOMER', ['1,2'], 'f1')).toThrow(XmlBuildError);
		expect(() => deleteRecords('CUSTOMER', [''], 'f1')).toThrow(XmlBuildError);
		const many = Array.from({ length: 101 }, (_, index) => String(index + 1));
		expect(() => deleteRecords('CUSTOMER', many, 'f1')).toThrow(/At most 100/);
		expect(() => deleteRecords('CUSTOMER', many.slice(0, 100), 'f1')).not.toThrow();
	});
});

describe('read functions', () => {
	it('builds read with default fields', () => {
		expect(read('CUSTOMER', ['1'], undefined, undefined, 'f1')).toBe(
			'<function controlid="f1"><read><object>CUSTOMER</object><keys>1</keys><fields>*</fields>' +
				'<returnFormat>xml</returnFormat></read></function>',
		);
	});

	it('builds read with fields and docparid', () => {
		expect(read('SODOCUMENT', ['1', '2'], ['RECORDNO', 'DOCNO'], 'Sales Order', 'f1')).toContain(
			'<fields>RECORDNO,DOCNO</fields><returnFormat>xml</returnFormat><docparid>Sales Order</docparid>',
		);
	});

	it('builds readByName', () => {
		expect(readByName('CUSTOMER', ['C-0001', 'C-0002'], ['NAME'], undefined, 'f1')).toBe(
			'<function controlid="f1"><readByName><object>CUSTOMER</object><keys>C-0001,C-0002</keys>' +
				'<fields>NAME</fields><returnFormat>xml</returnFormat></readByName></function>',
		);
	});

	it('rejects invalid field names', () => {
		expect(() => read('CUSTOMER', ['1'], ['A</fields>'], undefined, 'f1')).toThrow(XmlBuildError);
		expect(() => read('CUSTOMER', ['1'], [], undefined, 'f1')).toThrow(XmlBuildError);
	});

	it('builds readByQuery and escapes the query text', () => {
		expect(
			readByQuery({
				object: 'CUSTOMER',
				query: "NAME = 'Example Customer' AND TOTALDUE > 5",
				fields: ['RECORDNO', 'NAME'],
				pagesize: 100,
				controlId: 'f1',
			}),
		).toBe(
			'<function controlid="f1"><readByQuery><object>CUSTOMER</object><fields>RECORDNO,NAME</fields>' +
				'<query>NAME = &apos;Example Customer&apos; AND TOTALDUE &gt; 5</query><pagesize>100</pagesize>' +
				'<returnFormat>xml</returnFormat></readByQuery></function>',
		);
	});

	it('validates the page size', () => {
		expect(() => readByQuery({ object: 'CUSTOMER', pagesize: 0, controlId: 'f' })).toThrow(
			XmlBuildError,
		);
		expect(() => readByQuery({ object: 'CUSTOMER', pagesize: 2001, controlId: 'f' })).toThrow(
			XmlBuildError,
		);
		expect(() => readByQuery({ object: 'CUSTOMER', pagesize: 1.5, controlId: 'f' })).toThrow(
			XmlBuildError,
		);
	});

	it('builds readMore', () => {
		expect(readMore('abc123', 'f1')).toBe(
			'<function controlid="f1"><readMore><resultId>abc123</resultId></readMore></function>',
		);
		expect(() => readMore('', 'f1')).toThrow(XmlBuildError);
	});
});

describe('query', () => {
	it('builds a query with every part', () => {
		const filter: QueryFilter = {
			and: [
				{ field: 'TOTALDUE', op: 'greaterthan', value: 500 },
				{ field: 'NAME', op: 'like', value: 'Example%' },
			],
		};
		expect(
			query({
				object: 'CUSTOMER',
				select: ['RECORDNO', 'NAME'],
				filter,
				orderBy: [{ field: 'NAME' }, { field: 'RECORDNO', descending: true }],
				options: { caseInsensitive: true, showPrivate: false },
				pagesize: 50,
				offset: 100,
				docparid: 'Sales Order',
				controlId: 'f1',
			}),
		).toBe(
			'<function controlid="f1"><query><object>CUSTOMER</object>' +
				'<select><field>RECORDNO</field><field>NAME</field></select>' +
				'<filter><and><greaterthan><field>TOTALDUE</field><value>500</value></greaterthan>' +
				'<like><field>NAME</field><value>Example%</value></like></and></filter>' +
				'<orderby><order><field>NAME</field><ascending/></order>' +
				'<order><field>RECORDNO</field><descending/></order></orderby>' +
				'<options><caseinsensitive>true</caseinsensitive><showprivate>false</showprivate></options>' +
				'<pagesize>50</pagesize><offset>100</offset><docparid>Sales Order</docparid></query></function>',
		);
	});

	it('serializes a nested filter tree', () => {
		const filter: QueryFilter = {
			or: [
				{ field: 'STATUS', op: 'in', values: ['active', 'on hold'] },
				{
					and: [
						{ field: 'WHENMODIFIED', op: 'between', values: ['01/01/2025', '01/31/2025'] },
						{ field: 'NAME', op: 'notlike', value: '%&%' },
						{ field: 'CUSTTYPE', op: 'isnull' },
					],
				},
				{ field: 'STATUS', op: 'notin', values: ['inactive'] },
			],
		};
		expect(query({ object: 'CUSTOMER', select: ['NAME'], filter, controlId: 'f' })).toContain(
			'<filter><or><in><field>STATUS</field><value>active</value><value>on hold</value></in>' +
				'<and><between><field>WHENMODIFIED</field><value>01/01/2025</value><value>01/31/2025</value></between>' +
				'<notlike><field>NAME</field><value>%&amp;%</value></notlike>' +
				'<isnull><field>CUSTTYPE</field></isnull></and>' +
				'<notin><field>STATUS</field><value>inactive</value></notin></or></filter>',
		);
	});

	it('writes a single condition without a wrapper', () => {
		expect(
			query({
				object: 'CUSTOMER',
				select: ['NAME'],
				filter: { field: 'NAME', op: 'isnotnull' },
				controlId: 'f',
			}),
		).toContain('<filter><isnotnull><field>NAME</field></isnotnull></filter>');
	});

	it('escapes filter values', () => {
		expect(
			query({
				object: 'CUSTOMER',
				select: ['NAME'],
				filter: { field: 'NAME', op: 'equalto', value: '</value><x/>' },
				controlId: 'f',
			}),
		).toContain('<value>&lt;/value&gt;&lt;x/&gt;</value>');
	});

	it('supports dotted field paths and rejects bad field names', () => {
		expect(() =>
			query({ object: 'GLBATCH', select: ['ENTRIES.AMOUNT'], controlId: 'f' }),
		).not.toThrow();
		expect(() => query({ object: 'CUSTOMER', select: ['NAME</field>'], controlId: 'f' })).toThrow(
			XmlBuildError,
		);
		expect(() =>
			query({
				object: 'CUSTOMER',
				select: ['NAME'],
				filter: { field: 'A B', op: 'equalto', value: '1' },
				controlId: 'f',
			}),
		).toThrow(XmlBuildError);
	});

	it('rejects invalid filter shapes', () => {
		const bad = (filter: unknown) =>
			expect(() =>
				query({
					object: 'CUSTOMER',
					select: ['NAME'],
					filter: filter as QueryFilter,
					controlId: 'f',
				}),
			).toThrow(XmlBuildError);
		bad(null);
		bad([]);
		bad({ and: [{ field: 'A', op: 'isnull' }] });
		bad({ or: 'x' });
		bad({ field: 'A', op: 'between', values: ['1'] });
		bad({ field: 'A', op: 'in', values: [] });
		bad({ field: 'A', op: 'equalto' });
		bad({ field: 'A', op: 'equalto', value: { x: 1 } });
		bad({ field: 'A', op: 'matches', value: '1' });
		bad({ field: 'A' });
	});

	it('rejects an empty select list and a negative offset', () => {
		expect(() => query({ object: 'CUSTOMER', select: [], controlId: 'f' })).toThrow(XmlBuildError);
		expect(() => query({ object: 'CUSTOMER', select: ['A'], offset: -1, controlId: 'f' })).toThrow(
			XmlBuildError,
		);
	});
});

describe('metadata and session functions', () => {
	it('builds lookup and inspect', () => {
		expect(lookup('CUSTOMER', undefined, 'f1')).toBe(
			'<function controlid="f1"><lookup><object>CUSTOMER</object></lookup></function>',
		);
		expect(inspect('CUSTOMER', true, 'f1')).toBe(
			'<function controlid="f1"><inspect detail="1"><object>CUSTOMER</object></inspect></function>',
		);
		expect(inspect('*', false, 'f1')).toBe(
			'<function controlid="f1"><inspect><object>*</object></inspect></function>',
		);
	});

	it('builds getAPISession', () => {
		expect(getApiSession(undefined, 'f1')).toBe(
			'<function controlid="f1"><getAPISession></getAPISession></function>',
		);
		expect(getApiSession('LOC-1', 'f1')).toBe(
			'<function controlid="f1"><getAPISession><locationid>LOC-1</locationid></getAPISession></function>',
		);
	});
});

describe('rawFunction', () => {
	it('wraps one function', () => {
		expect(
			rawFunction(
				'  <readByQuery><object>CUSTOMER</object><fields>*</fields></readByQuery> ',
				'f1',
			),
		).toBe(
			'<function controlid="f1"><readByQuery><object>CUSTOMER</object><fields>*</fields></readByQuery></function>',
		);
	});

	it('rejects placeholders', () => {
		expect(() => rawFunction('<a><!--n8n:auth--></a>', 'f1')).toThrow(/placeholders/);
		expect(() => rawFunction('<a>x</a><!--n8n:sender-->', 'f1')).toThrow(XmlBuildError);
	});

	it('rejects XML that is not well-formed', () => {
		expect(() => rawFunction('<a><b></a>', 'f1')).toThrow();
		expect(() => rawFunction('not xml', 'f1')).toThrow();
		expect(() => rawFunction('', 'f1')).toThrow(XmlBuildError);
	});

	it('rejects more than one root element', () => {
		expect(() => rawFunction('<a/><b/>', 'f1')).toThrow();
	});

	it('rejects a DOCTYPE, a declaration and wrappers', () => {
		expect(() => rawFunction('<!DOCTYPE a><a/>', 'f1')).toThrow();
		expect(() => rawFunction('<?xml version="1.0"?><a/>', 'f1')).toThrow(XmlBuildError);
		expect(() => rawFunction('<function controlid="x"><a/></function>', 'f1')).toThrow(
			XmlBuildError,
		);
		expect(() => rawFunction('<request><a/></request>', 'f1')).toThrow(XmlBuildError);
	});

	it('rejects getAPISession, because the session ID is a credential', () => {
		expect(() => rawFunction('<getAPISession/>', 'f1')).toThrow(/getAPISession/);
		expect(() => rawFunction('<getapisession></getapisession>', 'f1')).toThrow(XmlBuildError);
	});
});

describe('splitRootElements', () => {
	it('returns each root element with the text of the user', () => {
		expect(
			splitRootElements(
				' <delete><object>GLBATCH</object><keys>1</keys></delete>\n<create><GLBATCH><JOURNAL>GJ</JOURNAL></GLBATCH></create> ',
			),
		).toEqual([
			'<delete><object>GLBATCH</object><keys>1</keys></delete>',
			'<create><GLBATCH><JOURNAL>GJ</JOURNAL></GLBATCH></create>',
		]);
	});

	it('handles nested elements with the same name, self-closing elements and quoted attributes', () => {
		expect(splitRootElements(`<a x="1>2"><a/><a>t</a></a><b y='/'/>`)).toEqual([
			'<a x="1>2"><a/><a>t</a></a>',
			"<b y='/'/>",
		]);
	});

	it('keeps comments and CDATA inside a function and drops comments between functions', () => {
		expect(splitRootElements('<!-- first --><a><!-- c --><![CDATA[<x>]]></a>')).toEqual([
			'<a><!-- c --><![CDATA[<x>]]></a>',
		]);
	});

	it('returns no parts for whitespace only', () => {
		expect(splitRootElements('  ')).toEqual([]);
	});

	it('rejects text between functions, tags that are not closed and declarations', () => {
		expect(() => splitRootElements('<a/>text<b/>')).toThrow(/text between/);
		expect(() => splitRootElements('<a><b></a>')).toThrow(XmlBuildError);
		expect(() => splitRootElements('<a>')).toThrow(/not closed/);
		expect(() => splitRootElements('</a>')).toThrow(/end tag/);
		expect(() => splitRootElements('<a x="1>')).toThrow(/not closed/);
		expect(() => splitRootElements('<?xml version="1.0"?><a/>')).toThrow(/declarations/);
		expect(() => splitRootElements('<!DOCTYPE a><a/>')).toThrow(/declarations/);
	});

	it('rejects placeholders', () => {
		expect(() => splitRootElements('<a/><!--n8n:auth-->')).toThrow(/placeholders/);
	});
});
