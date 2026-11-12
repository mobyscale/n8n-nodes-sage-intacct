// Builds nodes/SageIntacct/catalog/catalog.json from the public Sage Intacct REST OpenAPI spec
// and the public XML-to-REST object map. It is a dev script and is not published.
//
// Usage: node scripts/generate-catalog.mjs [--spec <path-or-url>] [--map <path-or-url>]
//
// Rules:
// - Custom objects are runtime only. Everything that contains "nsp::" or "platform-apps" is excluded.
// - Output is deterministic: no timestamp, sorted records, one record per line.
// - Default fields for Get and Get Many come from the GET-by-key response schema, in this order:
//   key, id, the first of name/description/title, status, up to 6 more top-level scalar fields
//   whose name looks important, in this order: total*, amount, currency and state first, then
//   names that end in "Date", then names that end in "Number". Then audit.modifiedDateTime when
//   audit has it, and href.
//   Only fields that exist in the schema are used.
// - Each service has its query parameters and the top-level fields of its JSON request body.
// - timestampFields lists audit.createdDateTime and audit.modifiedDateTime when the GET-by-key
//   response schema has them. The trigger needs them.
// - lines describes the line list of a header object, for example the lines of an invoice. See
//   findLines in catalog-lib.mjs.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog, containsForbidden, extractSpec, serializeCatalog } from './catalog-lib.mjs';

const DEFAULT_SPEC = 'https://developer.sage.com/intacct/apis/intacct/1/intacct-openapi.md';
const DEFAULT_MAP =
	'https://developer.sage.com/intacct/docs/1/sage-intacct-rest-api/get-started/xml-rest-object-map.md';
const OUTPUT = resolve(
	dirname(fileURLToPath(import.meta.url)),
	'../nodes/SageIntacct/catalog/catalog.json',
);

function argValue(name, fallback) {
	const index = process.argv.indexOf(name);
	return index === -1 ? fallback : process.argv[index + 1];
}

async function load(location) {
	if (/^https?:\/\//.test(location)) {
		const response = await fetch(location);
		if (!response.ok) throw new Error(`Download failed (${response.status}): ${location}`);
		return Buffer.from(await response.arrayBuffer());
	}
	return readFileSync(location);
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

const specLocation = argValue('--spec', DEFAULT_SPEC);
const mapLocation = argValue('--map', DEFAULT_MAP);
const [specBuffer, mapBuffer] = await Promise.all([load(specLocation), load(mapLocation)]);

const catalog = buildCatalog(extractSpec(specBuffer.toString('utf8')), mapBuffer.toString('utf8'), {
	specSha256: sha256(specBuffer),
	mapSha256: sha256(mapBuffer),
	generatedFrom: {
		spec: /^https?:\/\//.test(specLocation) ? specLocation : DEFAULT_SPEC,
		map: /^https?:\/\//.test(mapLocation) ? mapLocation : DEFAULT_MAP,
	},
});

if (containsForbidden(catalog)) throw new Error('The catalog contains a custom object marker');

const output = serializeCatalog(catalog);
mkdirSync(dirname(OUTPUT), { recursive: true });
writeFileSync(OUTPUT, output);

const withActions = catalog.objects.filter((object) => object.actions.length > 0);
const actionCount = withActions.reduce((sum, object) => sum + object.actions.length, 0);
const withXml = catalog.objects.filter((object) => object.xmlObject).length;
const withTimestamps = catalog.objects.filter((object) => object.timestampFields).length;
const withLines = catalog.objects.filter((object) => object.lines).length;
console.log(`Spec version:     ${catalog.source.specVersion}`);
console.log(`Spec sha256:      ${catalog.source.specSha256}`);
console.log(`Map sha256:       ${catalog.source.mapSha256}`);
console.log(`Modules:          ${catalog.modules.length}`);
console.log(`Objects:          ${catalog.objects.length} (${withXml} with an XML name)`);
console.log(`Objects/actions:  ${withActions.length} objects, ${actionCount} actions`);
console.log(`Audit timestamps: ${withTimestamps} objects`);
console.log(`Objects/lines:    ${withLines}`);
console.log(`Services:         ${catalog.services.length}`);
console.log(`Size:             ${(Buffer.byteLength(output) / 1024).toFixed(1)} KB`);
