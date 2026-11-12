import { XMLParser, XMLValidator } from 'fast-xml-parser';

export class XmlParseError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'XmlParseError';
	}
}

export const ATTRIBUTE_PREFIX = '@_';

export interface ParseXmlOptions {
	/** `jpath` is a dotted path from the root, for example `response.operation.result`. */
	isArray?: (tagName: string, jpath: string, isLeafNode: boolean, isAttribute: boolean) => boolean;
}

const DANGEROUS_DECLARATION = /<!\s*(DOCTYPE|ENTITY)/i;

function snippet(xml: string): string {
	return xml.replace(/\s+/g, ' ').trim().slice(0, 100);
}

/**
 * Parses XML into a plain object. All values stay strings. Attributes use the `@_` prefix.
 * Documents with a DOCTYPE or an ENTITY declaration are rejected, so no entity can expand.
 */
export function parseXml(xml: string, options: ParseXmlOptions = {}): Record<string, unknown> {
	if (typeof xml !== 'string' || !xml.trimStart().startsWith('<')) {
		throw new XmlParseError(`The body is not XML: "${snippet(String(xml))}"`);
	}
	if (DANGEROUS_DECLARATION.test(xml)) {
		throw new XmlParseError('XML with a DOCTYPE or ENTITY declaration is not allowed');
	}
	const validation = XMLValidator.validate(xml);
	if (validation !== true) {
		throw new XmlParseError(`The XML is not well-formed: ${validation.err.msg}`);
	}
	const userIsArray = options.isArray;
	const parser = new XMLParser({
		ignoreAttributes: false,
		attributeNamePrefix: ATTRIBUTE_PREFIX,
		parseTagValue: false,
		parseAttributeValue: false,
		trimValues: true,
		processEntities: true,
		htmlEntities: false,
		ignoreDeclaration: true,
		ignorePiTags: true,
		jPath: true,
		isArray: (tagName, jpath, isLeafNode, isAttribute) =>
			userIsArray ? userIsArray(tagName, String(jpath), isLeafNode, isAttribute) : false,
	});
	const result: unknown = parser.parse(xml);
	if (typeof result !== 'object' || result === null || Array.isArray(result)) {
		throw new XmlParseError(`The body is not XML: "${snippet(xml)}"`);
	}
	return result as Record<string, unknown>;
}
