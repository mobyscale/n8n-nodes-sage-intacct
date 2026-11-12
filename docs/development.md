# Development

```bash
npm ci --ignore-scripts
npm run dev                # starts n8n with the nodes, for manual tests
npm run build
npm run lint
npm test
npm run scan               # n8n Cloud lint on the packed package, after the build
npm run test:integration   # not run in CI
```

## Build

`npm run build` runs `n8n-node build` and then `scripts/bundle.mjs`. The script uses esbuild to bundle each node and each credential entry point into one CommonJS file. The credentials are entry points too, because they import the shared XML code. `n8n-workflow` is the only external module. The script then deletes all other files in `dist`. The package keeps only the bundles, their source maps (without the source code), the `.node.json` codex files and the SVG icons.

## n8n Cloud rules

The package is meant for n8n Cloud verification (`"strict": true` in `package.json`).

- No runtime `dependencies`. Libraries are devDependencies that esbuild bundles.
- Source files import only from devDependencies, `n8n-workflow` and `node:crypto`.
- No `process`, `setTimeout` or other Node modules. Use `sleep` from `n8n-workflow` to wait.
- Errors thrown from node code are `NodeApiError` or `NodeOperationError`.

## Local scanner

`npm run scan` packs the package, extracts it and runs the n8n Cloud verification lint on it. Run `npm run build` first. The real scanner also checks npm provenance and the GitHub source. The local script does not.

## Unit tests

`npm test` runs `test/unit`. The tests mock the transport and use synthetic data. They never call Sage Intacct.

## Integration tests

`npm run test:integration` runs tests against a real Sage Intacct company. CI does not run them. Sage Intacct counts each call as an API transaction, so run them only with explicit approval of the maintainer.

Setup:

1. Copy `.env.example` to `.env`. Git ignores `.env`. Never commit it.
2. Fill in the five required XML values (`INTACCT_SENDER_ID`, `INTACCT_SENDER_PASSWORD`, `INTACCT_COMPANY_ID`, `INTACCT_USER_ID`, `INTACCT_USER_PASSWORD`). For the REST tests, fill in `INTACCT_OAUTH_ACCESS_TOKEN`. You get this REST access token by hand with the OAuth 2.0 flow. The harness sends it as a bearer token and does not renew it.
3. Run `npm run test:integration`.

A group of tests runs only when its values are present. Without a `.env` file, all suites are skipped.

- The tests are read-only by default. A read-only run makes about 8 to 10 API calls: one session call, one call for each read test, and one shared `lookup` call.
- Write tests run only with `RUN_WRITE_TESTS=true`. They create, change, read and delete one `CLASS` record. The ID and the name of the record start with `__n8n-test-<timestamp>`. The timestamp is in base 36, because a `CLASS` ID has at most 20 characters. `afterAll` deletes the record, also when a test fails. The write tests add about 5 calls.
- Never read, change or delete other records.
- The tests check the structure of the results (types, keys, arrays). They never check or print values.
- The harness (`test/integration/harness.ts`) builds a fake n8n context and sends each request with `fetch`. It uses the real credential class for the XML session and the XML placeholders. The harness counts the HTTP calls. It refuses a call above `INTACCT_MAX_CALLS` (default 20), so a fault cannot make many billed calls.
- The lint rules do not allow `process` or `fs` in test files. So `vitest.integration.config.mts` reads `.env` and passes the values to the tests with `provide`.

The [Manual test checklist](manual-test-checklist.md) lists the API details that the public docs do not confirm. Use it for a run that the maintainer approves. It gives the operation, the expected result, the call budget and the file to change for each item.

## Forbidden-term guard

The repository has git hooks that block commits with forbidden terms, for example company names.

```bash
git config core.hooksPath .githooks
```

The list of terms is in the private file `.forbidden-terms`. Git ignores this file. To check the text of a pull request:

```bash
node scripts/check-forbidden-terms.mjs text <file>
```

## Versioning and releases

Versions have the form `YYYY.R.PATCH`, for example 2026.4.0 for Sage Intacct 2026 R4. PATCH counts our fixes and features.

To update the package to a new Sage Intacct release, follow `.claude/skills/intacct-release-upgrade/SKILL.md`. Claude Code loads it as the skill `intacct-release-upgrade`, and other readers can follow it as a checklist.

To release, run `npm run release`. It runs `n8n-node release`: lint, build, version bump, changelog, commit, tag and push. The tag push starts `.github/workflows/publish.yml`. The workflow runs the unit tests, the build and the n8n Cloud scan. Then it publishes to npm with provenance. Tags match `*.*.*`.

## Contributing

Read `CLAUDE.md` before you change code. The main rules:

- Make one pull request for each piece of work, with atomic commits.
- Run `npm run lint`, `npm run build`, `npm run scan` and `npm test` before each commit.
- This is a public package. Never write company data, custom objects or custom field names in code, tests, docs, commits or pull requests. Use placeholders such as `My Company` and `C-0001`.
- Write in Simplified Technical English. Do not use em dashes.

## Spec catalog

`nodes/SageIntacct/catalog/catalog.json` lists the standard REST objects. The node uses it for the Module, Object and Operation pickers. A script builds it from two public sources: the Sage Intacct REST OpenAPI spec and the XML-to-REST object map. The raw spec is not committed.

```bash
node scripts/generate-catalog.mjs                                  # downloads both sources
node scripts/generate-catalog.mjs --spec <path-or-url> --map <path-or-url>
```

The script prints the object counts and the SHA-256 of each source. The output has no timestamp and is sorted. A new run on the same sources gives no diff.

After each catalog update, also regenerate the object reference page `docs/rest-objects.md`:

```bash
node scripts/generate-docs.mjs           # writes docs/rest-objects.md from the catalog
node scripts/generate-docs.mjs --check   # fails when the page is not up to date
```

Do not edit `docs/rest-objects.md` by hand.

The catalog has these parts:

- `modules`: the module key (first path segment) and the display name from the spec tag groups.
- `objects`: path, name, description, XML object name, operations, key and ID fields, default fields, audit timestamp fields, required create fields, lines and workflow actions with their request fields.
- `services`: each `/services/...` path and method with the summary, the first sentence of the description, the query parameters and the top-level fields of the JSON request body. A field has its name, type, required flag, description and list of values. The script resolves `$ref`, `allOf`, `oneOf` and `anyOf`.

`nodes/SageIntacct/catalog/index.ts` has the typed accessors.

Default fields for Get and Get Many come from the response schema of the GET-by-key operation. The order is `key`, `id`, the first of `name`, `description` or `title`, `status`, up to six more top-level scalar fields (names with `total`, `amount`, `currency` or `state`, then names that end in `Date`, then names that end in `Number`), `audit.modifiedDateTime` and `href`. Only fields in the schema are used.

Audit timestamp fields (`timestampFields`) are `audit.createdDateTime` and `audit.modifiedDateTime` when the response schema of the GET-by-key operation has them. The trigger lists only the objects with the timestamp field of its event.

Required create fields come from the `required` lists of the create request schema. The model service always returns `required: false`, so the node uses this list to mark required fields in the Create field mapper.

Lines (`lines`) come from the GET-by-key response schema and the create request schema of a header object. The script looks for a writable array field whose items are another catalog object, and the line object must have a reference back to the header:

- `field` is the array field, for example `lines`. A field with the name `lines` ranks first. Otherwise exactly one array field must have a name that ends in `Lines` or `Line`, or a line object with the path `<header>-line`. Other objects get no `lines`.
- `object` is the path of the line object, for example `accounts-receivable/invoice-line`.
- `headerField` is the key field of the reference from the line back to the header, for example `invoice.key` or `documentHeader.key`. A reference name that ends in `Header` ranks first, then the camel-case name of the header object, then a reference with an `href` example of the header path.
- `balance` is set when the line has a writable field with the values `debit` and `credit` and a writable amount field, for example `txnType` and `txnAmount` of a journal entry line. `balance.accountField` is the ID of the general ledger account of the line, for example `glAccount.id`.

The catalog never has custom objects. The script excludes each path, object, field and example that contains `nsp::` or `platform-apps`. The node reads custom objects and fields at run time from `/services/core/model`.
