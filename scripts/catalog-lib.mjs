const OPERATION_ORDER = ['get', 'getMany', 'create', 'update', 'delete'];
const SCALAR_TYPES = new Set(['string', 'number', 'integer', 'boolean']);
// Business dates rank before totals, so a document shows its own dates (for example invoiceDate).
const IMPORTANT_TIERS = [/^(amount|currency|state)$/i, /^(?!last).*date$/i, /^total/i, /number$/i];
const NAME_FIELDS = ['name', 'description', 'title'];
const MAX_EXTRA_FIELDS = 6;
const MAX_DESCRIPTION = 200;
const FORBIDDEN = /nsp::|platform-apps/;
// The session service returns a credential that could reach the output of a workflow.
const EXCLUDED_SERVICES = new Set(['/services/core/session/id']);

export function containsForbidden(value) {
	return FORBIDDEN.test(typeof value === 'string' ? value : JSON.stringify(value));
}

export function extractSpec(markdown) {
	const start = markdown.indexOf('```json');
	const end = markdown.lastIndexOf('```');
	if (start === -1 || end <= start) throw new Error('No json fence found in the spec file');
	return JSON.parse(markdown.slice(start + 7, end));
}

export function stripMarkdown(text) {
	return String(text ?? '')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/[*_`]/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

export function firstSentence(text, max = MAX_DESCRIPTION) {
	const plain = stripMarkdown(String(text ?? '').split(/\n\s*\n/)[0]);
	const match = /^(.+?[.!?])(\s|$)/.exec(plain);
	let sentence = match ? match[1] : plain;
	if (sentence.length > max) sentence = sentence.slice(0, max - 3).replace(/\s+\S*$/, '') + '...';
	return sentence;
}

export function singularize(label) {
	const words = String(label).trim().split(/\s+/);
	let last = words.pop() ?? '';
	if (/ies$/i.test(last)) last = last.replace(/ies$/i, 'y');
	else if (/(ss|us|is)es$/i.test(last)) last = last.slice(0, -2);
	else if (/(x|ch|sh|zz)es$/i.test(last)) last = last.slice(0, -2);
	else if (/s$/i.test(last) && !/(ss|us|is)$/i.test(last)) last = last.slice(0, -1);
	return [...words, last].join(' ');
}

export function nameFromPath(path) {
	const last = path.split('/').pop().replace(/-/g, ' ');
	return last.charAt(0).toUpperCase() + last.slice(1);
}

export function resolveRef(spec, node) {
	let current = node;
	for (let depth = 0; current && current.$ref && depth < 20; depth++) {
		const parts = current.$ref.replace(/^#\//, '').split('/');
		current = parts.reduce((acc, part) => acc?.[part], spec);
	}
	return current;
}

// Merges properties and required lists across $ref and allOf.
export function flattenSchema(spec, node, depth = 0) {
	const result = { properties: {}, required: [] };
	const resolved = resolveRef(spec, node);
	if (!resolved || depth > 10) return result;
	for (const part of resolved.allOf ?? []) {
		const flat = flattenSchema(spec, part, depth + 1);
		Object.assign(result.properties, flat.properties);
		result.required.push(...flat.required);
	}
	Object.assign(result.properties, resolved.properties ?? {});
	result.required.push(...(resolved.required ?? []));
	return result;
}

function fieldType(spec, schema) {
	const resolved = resolveRef(spec, schema);
	if (!resolved) return 'string';
	if (resolved.type) return resolved.type;
	if (resolved.properties || resolved.allOf) return 'object';
	return 'string';
}

export function pickDefaultFields(spec, schema) {
	const { properties } = flattenSchema(spec, schema);
	const names = Object.keys(properties);
	const isScalar = (name) => SCALAR_TYPES.has(fieldType(spec, properties[name]));
	const chosen = [];
	const add = (name) => {
		if (name in properties && !chosen.includes(name)) chosen.push(name);
	};
	add('key');
	add('id');
	add(NAME_FIELDS.find((name) => name in properties));
	add('status');
	let extra = 0;
	for (const tier of IMPORTANT_TIERS) {
		for (const name of names) {
			if (extra >= MAX_EXTRA_FIELDS) break;
			if (chosen.includes(name) || !isScalar(name) || !tier.test(name)) continue;
			chosen.push(name);
			extra++;
		}
	}
	if ('audit' in properties) {
		const audit = flattenSchema(spec, properties.audit);
		if ('modifiedDateTime' in audit.properties) chosen.push('audit.modifiedDateTime');
	}
	add('href');
	return chosen;
}

const TIMESTAMP_FIELDS = ['createdDateTime', 'modifiedDateTime'];

// The trigger reads these audit fields. Objects without them cannot be watched by timestamp.
export function pickTimestampFields(spec, schema) {
	const { properties } = flattenSchema(spec, schema);
	if (!('audit' in properties)) return [];
	const audit = flattenSchema(spec, properties.audit).properties;
	return TIMESTAMP_FIELDS.filter((name) => name in audit).map((name) => `audit.${name}`);
}

const OBJECT_SCHEMA_REF = /^#\/components\/schemas\/objects\.([a-z0-9-]+)\.([a-z0-9-]+)$/;

/** The object path of a `$ref` to an object schema, for example `accounts-receivable/invoice-line`. */
export function objectPathOfRef(ref) {
	const match = OBJECT_SCHEMA_REF.exec(ref ?? '');
	return match ? `${match[1]}/${match[2]}` : undefined;
}

const camelCase = (text) => text.replace(/-([a-z0-9])/g, (_, char) => char.toUpperCase());

// Some href examples use "module-object" and a document type, for example
// "/objects/order-entry-document::Sales%20Invoice/55".
function hrefTarget(href) {
	const match = /^\/?objects\/(.+)\/[^/]+$/.exec(String(href ?? ''));
	return match ? match[1].replace(/::.*$/, '') : undefined;
}

function referenceHref(spec, schema) {
	const { properties } = flattenSchema(spec, schema);
	if (!('key' in properties)) return undefined;
	return resolveRef(spec, properties.href)?.example ?? '';
}

/**
 * The field of a line object that points back to its header, for example `invoice` or
 * `documentHeader`. A name that ends in "Header" ranks first, then the camel-case name of the
 * header object, then a reference with an href example of the header path.
 */
export function findHeaderReference(spec, lineSchema, headerPath) {
	const [module, object] = headerPath.split('/');
	const name = camelCase(object);
	const suffix = name.charAt(0).toUpperCase() + name.slice(1);
	const { properties } = flattenSchema(spec, lineSchema);
	let best;
	for (const [field, schema] of Object.entries(properties)) {
		const href = referenceHref(spec, schema);
		if (href === undefined) continue;
		const target = hrefTarget(href);
		const hrefMatch = target === headerPath || target === `${module}-${object}`;
		let rank = 0;
		if (/Header$/.test(field)) rank = 4;
		else if (field === name) rank = 3;
		else if (hrefMatch && field.endsWith(suffix)) rank = 2;
		else if (hrefMatch) rank = 1;
		if (rank > (best?.rank ?? 0)) best = { field, rank };
	}
	return best?.field;
}

const BALANCE_TYPES = ['credit', 'debit'];
const AMOUNT_FIELDS = ['txnAmount', 'amount'];

/**
 * The debit and credit fields of a line, for example `txnType` with the values debit and credit and
 * the amount `txnAmount`. `accountField` is the ID of the general ledger account of the line.
 */
export function findBalanceFields(spec, lineSchema) {
	const { properties } = flattenSchema(spec, lineSchema);
	const writable = (field) => field in properties && !resolveRef(spec, properties[field])?.readOnly;
	const typeField = Object.keys(properties).find((field) => {
		const values = (resolveRef(spec, properties[field])?.enum ?? []).filter(Boolean);
		return writable(field) && [...values].sort().join() === BALANCE_TYPES.join();
	});
	const amountField = AMOUNT_FIELDS.find(writable);
	if (!typeField || !amountField) return undefined;
	const balance = { typeField, amountField };
	const account = Object.keys(properties).find(
		(field) => hrefTarget(referenceHref(spec, properties[field])) === 'general-ledger/account',
	);
	if (account) balance.accountField = `${account}.id`;
	return balance;
}

/**
 * The lines of a header object: a writable array field whose items are another catalog object that
 * points back to the header. A field named `lines` ranks first. Otherwise exactly one field must be
 * a line list by name (ends in "Lines" or "Line") or by object (`<header>-line`).
 */
export function findLines(spec, headerPath, schemas, objectSchema) {
	const candidates = [];
	for (const schema of schemas) {
		if (!schema) continue;
		const { properties } = flattenSchema(spec, schema);
		for (const [field, property] of Object.entries(properties)) {
			if (candidates.some((candidate) => candidate.field === field)) continue;
			const resolved = resolveRef(spec, property);
			if (resolved?.type !== 'array' || resolved.readOnly) continue;
			const object = objectPathOfRef(resolved.items?.$ref);
			const lineSchema = object && object !== headerPath ? objectSchema(object) : undefined;
			if (!lineSchema || containsForbidden(object)) continue;
			const headerReference = findHeaderReference(spec, lineSchema, headerPath);
			if (!headerReference) continue;
			candidates.push({ field, object, headerReference, lineSchema });
		}
	}
	const named = candidates.filter((candidate) => candidate.field === 'lines');
	const lineLike = candidates.filter(
		(candidate) => /Lines?$/.test(candidate.field) || candidate.object === `${headerPath}-line`,
	);
	const chosen = named.length === 1 ? named[0] : lineLike.length === 1 ? lineLike[0] : undefined;
	if (!chosen) return undefined;
	const lines = {
		field: chosen.field,
		object: chosen.object,
		headerField: `${chosen.headerReference}.key`,
	};
	const balance = findBalanceFields(spec, chosen.lineSchema);
	if (balance) lines.balance = balance;
	return lines;
}

export function parseObjectMap(markdown) {
	const map = new Map();
	for (const line of markdown.split('\n')) {
		if (!line.startsWith('|')) continue;
		const cells = line
			.split('|')
			.slice(1, -1)
			.map((cell) => cell.trim());
		if (cells.length !== 3) continue;
		const link = /^\[([^\]]+)\]/.exec(cells[2]);
		if (!link || !/^[a-z0-9-]+\/[a-z0-9-]+$/.test(link[1])) continue;
		if (!/^[A-Z0-9_]+$/.test(cells[1])) continue;
		map.set(link[1], cells[1]);
	}
	return map;
}

function operationsOf(spec, path) {
	const collection = spec.paths[`/objects/${path}`] ?? {};
	const item = spec.paths[`/objects/${path}/{key}`] ?? {};
	const operations = [];
	if (item.get) operations.push('get');
	if (collection.get) operations.push('getMany');
	if (collection.post) operations.push('create');
	if (item.patch) operations.push('update');
	if (item.delete) operations.push('delete');
	return operations.sort((a, b) => OPERATION_ORDER.indexOf(a) - OPERATION_ORDER.indexOf(b));
}

function responseResultSchema(operation) {
	const schema = operation?.responses?.['200']?.content?.['application/json']?.schema;
	return schema?.properties?.['ia::result'] ?? schema;
}

// The model service always returns required: false, so the create schema is the only source.
export function createRequiredFields(spec, operation) {
	const body = operation?.requestBody?.content?.['application/json']?.schema;
	if (!body) return [];
	const { required } = flattenSchema(spec, body);
	return [...new Set(required)].filter((name) => !containsForbidden(name)).sort();
}

function enumOf(spec, schema) {
	const values = resolveRef(spec, schema)?.enum;
	if (!Array.isArray(values)) return undefined;
	const strings = values.filter((value) => typeof value === 'string' && value !== '');
	return strings.length > 0 ? strings : undefined;
}

function toCatalogField(spec, name, schema, required, withEnum, text) {
	const field = { name, type: fieldType(spec, schema), required };
	const description = firstSentence(text || resolveRef(spec, schema)?.description);
	if (description) field.description = description;
	const values = withEnum ? enumOf(spec, schema) : undefined;
	if (values) field.enum = values;
	return field;
}

// A body with oneOf or anyOf gets the properties of all variants. None of them is required.
export function flattenBodySchema(spec, node) {
	const flat = flattenSchema(spec, node);
	const resolved = resolveRef(spec, node);
	for (const variant of [...(resolved?.oneOf ?? []), ...(resolved?.anyOf ?? [])]) {
		for (const [name, schema] of Object.entries(flattenSchema(spec, variant).properties)) {
			if (!(name in flat.properties)) flat.properties[name] = schema;
		}
	}
	return flat;
}

function buildActions(spec, path) {
	const actions = [];
	for (const [workflowPath, item] of Object.entries(spec.paths)) {
		const match = /^\/workflows\/(.+)\/([^/]+)$/.exec(workflowPath);
		if (!match || match[1] !== path || !item.post) continue;
		const body = item.post.requestBody?.content?.['application/json']?.schema;
		const { properties, required } = flattenSchema(spec, body);
		const fields = Object.keys(properties).map((name) =>
			toCatalogField(spec, name, properties[name], required.includes(name), false),
		);
		actions.push({
			name: match[2],
			path: workflowPath.replace(/^\/workflows\//, ''),
			summary: stripMarkdown(item.post.summary),
			fields,
		});
	}
	return actions.sort((a, b) => a.name.localeCompare(b.name));
}

export function buildService(spec, servicePath, method, item) {
	const operation = item[method];
	const parameters = [...(item.parameters ?? []), ...(operation.parameters ?? [])]
		.map((parameter) => resolveRef(spec, parameter))
		.filter((parameter) => parameter?.in === 'query' && !containsForbidden(parameter.name));
	const queryParameters = parameters.map((parameter) =>
		toCatalogField(
			spec,
			parameter.name,
			parameter.schema,
			parameter.required === true,
			true,
			parameter.description,
		),
	);
	const body = operation.requestBody?.content?.['application/json']?.schema;
	const { properties, required } = body
		? flattenBodySchema(spec, body)
		: { properties: {}, required: [] };
	const fields = Object.keys(properties)
		.filter((name) => !containsForbidden(name))
		.map((name) => toCatalogField(spec, name, properties[name], required.includes(name), true));
	return {
		path: servicePath.slice(1),
		method: method.toUpperCase(),
		summary: stripMarkdown(operation.summary),
		description: firstSentence(operation.description ?? operation.summary),
		queryParameters,
		fields,
	};
}

export function buildCatalog(spec, objectMapMarkdown, sourceInfo = {}) {
	const xmlByPath = parseObjectMap(objectMapMarkdown);
	const tags = new Map((spec.tags ?? []).map((tag) => [tag.name, tag]));
	const groupByTag = new Map();
	for (const group of spec['x-tagGroups'] ?? []) {
		for (const tag of group.tags) groupByTag.set(tag, group.name);
	}

	const moduleVotes = new Map();
	const objects = [];
	const objectPaths = Object.keys(spec.paths)
		.filter((p) => p.startsWith('/objects/') && !p.endsWith('}'))
		.map((p) => p.slice('/objects/'.length))
		.filter((p) => !containsForbidden(p))
		.sort();
	const catalogPaths = new Set(objectPaths.filter((path) => path.split('/').length === 2));
	const objectSchema = (path) => {
		if (!catalogPaths.has(path)) return undefined;
		const item = spec.paths[`/objects/${path}/{key}`] ?? {};
		return responseResultSchema(item.get ?? spec.paths[`/objects/${path}`].get);
	};

	for (const path of objectPaths) {
		const segments = path.split('/');
		if (segments.length !== 2) continue;
		const [module] = segments;
		const collection = spec.paths[`/objects/${path}`];
		const item = spec.paths[`/objects/${path}/{key}`] ?? {};
		const anyOperation = collection.get ?? collection.post ?? item.get ?? item.patch;
		const tag = tags.get(anyOperation?.tags?.[0]);
		const group = groupByTag.get(anyOperation?.tags?.[0]);
		if (group) {
			const votes = moduleVotes.get(module) ?? new Map();
			votes.set(group, (votes.get(group) ?? 0) + 1);
			moduleVotes.set(module, votes);
		}

		const resultSchema = responseResultSchema(item.get ?? collection.get);
		const { properties } = flattenSchema(spec, resultSchema);
		const object = {
			path,
			module,
			name: tag?.['x-displayName'] ? singularize(tag['x-displayName']) : nameFromPath(path),
			description: firstSentence(tag?.description ?? resolveRef(spec, resultSchema)?.description),
		};
		const xmlObject = xmlByPath.get(path);
		if (xmlObject) object.xmlObject = xmlObject;
		object.operations = operationsOf(spec, path);
		object.keyField = 'key';
		if ('id' in properties) object.idField = 'id';
		object.defaultFields = pickDefaultFields(spec, resultSchema);
		const timestampFields = pickTimestampFields(spec, resultSchema);
		if (timestampFields.length > 0) object.timestampFields = timestampFields;
		const requiredFields = createRequiredFields(spec, collection.post);
		if (requiredFields.length > 0) object.requiredFields = requiredFields;
		const createBody = collection.post?.requestBody?.content?.['application/json']?.schema;
		const lines = findLines(spec, path, [resultSchema, createBody], objectSchema);
		if (lines) object.lines = lines;
		object.actions = buildActions(spec, path);
		objects.push(object);
	}

	const modules = [...moduleVotes.entries()]
		.map(([key, votes]) => ({
			key,
			name: [...votes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
		}))
		.sort((a, b) => a.key.localeCompare(b.key));
	// Two module keys can share one tag group name. The key then gives the more specific name.
	const nameCounts = new Map();
	for (const entry of modules) nameCounts.set(entry.name, (nameCounts.get(entry.name) ?? 0) + 1);
	for (const entry of modules) {
		if (nameCounts.get(entry.name) > 1 && entry.key !== entry.name.toLowerCase().replace(/ /g, '-')) {
			entry.name = entry.key
				.split('-')
				.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
				.join(' ');
		}
	}

	const services = [];
	for (const [servicePath, item] of Object.entries(spec.paths)) {
		if (!servicePath.startsWith('/services/') || containsForbidden(servicePath)) continue;
		if (EXCLUDED_SERVICES.has(servicePath)) continue;
		for (const method of ['get', 'post']) {
			if (!item[method]) continue;
			services.push(buildService(spec, servicePath, method, item));
		}
	}
	services.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));

	return {
		source: {
			specVersion: String(spec.info?.version ?? ''),
			...sourceInfo,
		},
		modules,
		objects,
		services,
	};
}

// One record per line keeps the file small and the diffs clean.
export function serializeCatalog(catalog) {
	const lines = ['{', `\t"source": ${JSON.stringify(catalog.source)},`];
	const sections = ['modules', 'objects', 'services'];
	sections.forEach((key, index) => {
		const records = catalog[key].map((record) => `\t\t${JSON.stringify(record)}`);
		const tail = index < sections.length - 1 ? ',' : '';
		lines.push(`\t"${key}": [`, records.join(',\n'), `\t]${tail}`);
	});
	lines.push('}', '');
	return lines.join('\n');
}
