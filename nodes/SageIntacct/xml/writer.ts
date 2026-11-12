export class XmlBuildError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'XmlBuildError';
	}
}

export type XmlPrimitive = string | number | boolean;

export type XmlAttributes = Record<string, XmlPrimitive | null | undefined>;

// Control characters except tab, line feed and carriage return; U+FFFE and U+FFFF; lone surrogates.
const INVALID_XML_CHARS =
	// eslint-disable-next-line no-control-regex
	/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function sanitizeXmlText(value: string): string {
	return value.replace(INVALID_XML_CHARS, '');
}

const XML_ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&apos;',
};

export function escapeXml(value: string): string {
	return sanitizeXmlText(value).replace(/[&<>"']/g, (char) => XML_ESCAPES[char]);
}

// Colons are allowed because custom object names contain them.
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;

export function isValidElementName(name: string): boolean {
	return typeof name === 'string' && name.length <= 256 && NAME_PATTERN.test(name);
}

function assertName(name: string, kind: string): void {
	if (!isValidElementName(name)) {
		throw new XmlBuildError(
			`Invalid XML ${kind} name: ${JSON.stringify(String(name).slice(0, 60))}`,
		);
	}
}

export function primitiveToText(value: XmlPrimitive): string {
	if (typeof value === 'boolean') return value ? 'true' : 'false';
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) throw new XmlBuildError('Numbers must be finite');
		return String(value);
	}
	return value;
}

function writeAttributes(attributes?: XmlAttributes): string {
	if (!attributes) return '';
	let out = '';
	for (const [key, value] of Object.entries(attributes)) {
		if (value === null || value === undefined) continue;
		assertName(key, 'attribute');
		out += ` ${key}="${escapeXml(primitiveToText(value))}"`;
	}
	return out;
}

/** Text element. Returns an empty string for null and undefined. */
export function textEl(
	name: string,
	value: XmlPrimitive | null | undefined,
	attributes?: XmlAttributes,
): string {
	if (value === null || value === undefined) return '';
	assertName(name, 'element');
	return `<${name}${writeAttributes(attributes)}>${escapeXml(primitiveToText(value))}</${name}>`;
}

/** Children must be XML that other builders made. Empty entries are skipped. */
export function el(
	name: string,
	children: ReadonlyArray<string | null | undefined | false>,
	attributes?: XmlAttributes,
): string {
	assertName(name, 'element');
	return `<${name}${writeAttributes(attributes)}>${children.filter(Boolean).join('')}</${name}>`;
}

const MAX_DEPTH = 32;

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function isPrimitive(value: unknown): value is XmlPrimitive {
	return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function elementFromValue(name: string, value: unknown, depth: number, path: string): string {
	if (depth > MAX_DEPTH) throw new XmlBuildError('JSON is nested too deeply');
	assertName(name, 'element');
	if (value === null || value === undefined) return '';
	if (isPrimitive(value)) return textEl(name, value);
	if (Array.isArray(value)) {
		return value
			.map((item, index) => {
				if (Array.isArray(item)) {
					throw new XmlBuildError(`Nested arrays are not supported at "${path}[${index}]"`);
				}
				return elementFromValue(name, item, depth + 1, `${path}[${index}]`);
			})
			.join('');
	}
	if (!isPlainObject(value)) {
		throw new XmlBuildError(`Unsupported value type "${typeof value}" at "${path}"`);
	}
	const attributes: XmlAttributes = {};
	let text = '';
	let children = '';
	for (const [key, child] of Object.entries(value)) {
		if (key.startsWith('@')) {
			if (child === null || child === undefined) continue;
			if (!isPrimitive(child)) {
				throw new XmlBuildError(
					`Attribute "${key}" at "${path}" must be a string, number or boolean`,
				);
			}
			attributes[key.slice(1)] = child;
		} else if (key === '#text') {
			if (child === null || child === undefined) continue;
			if (!isPrimitive(child)) throw new XmlBuildError(`"#text" at "${path}" must be a primitive`);
			text = escapeXml(primitiveToText(child));
		} else {
			children += elementFromValue(key, child, depth + 1, `${path}.${key}`);
		}
	}
	return `<${name}${writeAttributes(attributes)}>${text}${children}</${name}>`;
}

/**
 * With `elementName`, returns that element, or repeated elements for an array.
 * Without it, `value` must be a plain object and the result is its child elements.
 */
export function jsonToXml(value: unknown, elementName?: string): string {
	if (elementName !== undefined) return elementFromValue(elementName, value, 0, elementName);
	if (!isPlainObject(value)) {
		throw new XmlBuildError('A plain object is required when no element name is given');
	}
	let out = '';
	for (const [key, child] of Object.entries(value)) {
		if (key.startsWith('@') || key === '#text') {
			throw new XmlBuildError(`Key "${key}" needs a parent element`);
		}
		out += elementFromValue(key, child, 1, key);
	}
	return out;
}
