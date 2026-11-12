# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

`@mobyscale/n8n-nodes-sage-intacct` is an n8n community node package for Sage Intacct. It is a public npm package that is
meant for n8n Cloud verification, so it follows the strict n8n community node rules (`"strict": true` in `package.json`).

There are two APIs:

- The REST API is the first choice. It uses an OpenAPI spec. Standard resources come from a generated catalog. A script
  builds the catalog from the public spec. The raw spec is not committed.
- The XML Web Services API is the second choice. It gives a generic Record resource (any object), Query, Custom XML
  Function and a polling trigger.

Do not use `@intacct/intacct-sdk`. It is unmaintained, it covers only XML, and it does not pass the strict rules without
stubs.

User documentation is in `README.md` and `docs/`. `AGENTS.md` and `.agents/*.md` hold the general n8n node guidance from the
`@n8n/node-cli` template. Read the relevant `.agents` file before you change a node or a credential.

## Commands

- Install: `npm ci --ignore-scripts`. `.npmrc` sets `ignore-scripts=true`.
- `npm run build` runs `n8n-node build`, then `scripts/bundle.mjs`. esbuild bundles each node and each credential in
  `package.json` `n8n.nodes` and `n8n.credentials` into one CJS file, with `n8n-workflow` as the only external. Then it
  deletes all other files in `dist` except the source maps, the `.node.json` files and the SVG icons.
- `npm run scan` runs `scripts/scan-local.mjs`. It packs the package and runs the n8n Cloud verification lint. Run it after
  the build. It does not check provenance or the GitHub source.
- `npm run dev` starts n8n at http://localhost:5678 with the nodes loaded.
- `npm run lint` (`n8n-node lint`), `npm test` (unit), `npm run test:integration`.
- One test file or test: `npx vitest run test/unit/<file>.test.ts -t "<name>"`.
- `n8n-node lint` also scans `.claude/worktrees` if agent worktrees exist. Use
  `npx eslint . --ignore-pattern ".claude/**"` in that case.
- Run `npm run lint`, `npm run build`, `npm run scan` and `npm test` before each commit. CI
  (`.github/workflows/ci.yml`) runs the same steps. `.github/workflows/publish.yml` runs the tests, the build and
  the scan, then publishes to npm with provenance.

## Architecture

### Nodes
- `nodes/SageIntacct/SageIntacct.node.ts`: one programmatic node with a Resource and an Operation option.
- Layout: `nodes/SageIntacct/{transport,xml,shared,resources,methods}`, `credentials/`, `scripts/`.
- If you add, remove or rename a node or a credential, update `n8n.nodes` and `n8n.credentials` in `package.json`.
  `scripts/bundle.mjs` reads both lists to find its entry points.

### Resources
- Each resource lives in `nodes/SageIntacct/resources/<resource>/` and exports a resource module. The first entry of
  `description` must be the `operation` property.
- All operation properties are merged into one node description. Two properties with the same `name` in different
  resources must have the same `type`.
- Pickers with search (`listSearch`) and field mappers are in `nodes/SageIntacct/methods/`.

### Transport and credentials
- `sageIntacctOAuth2Api` is for the REST API.
- `sageIntacctApi` is for the XML Web Services API. Its `preAuthentication` calls `getAPISession`. Its `authenticate`
  fills `<!--n8n:...-->` placeholders in the request body, so node code never sees secrets. Node code writes the
  placeholders, and user values are always escaped. Custom raw XML that contains `<!--n8n:` is rejected.
- n8n refreshes `preAuthentication` data only on HTTP 401. Intacct XML returns HTTP 200 for an invalid session. So the XML
  transport detects a stale session and falls back to the login block.
- Each transport limits concurrent requests for each company or credential. It retries throttled requests and network errors
  with `sleep` from `n8n-workflow`. Writes use `uniqueid=true` and a stable control ID, so a retry cannot create a
  duplicate.
- Do not call `fetch` directly. Send each request through the n8n helpers.

### Spec catalog
- Standard REST resources come from a generated catalog. A script builds it from the public OpenAPI spec. Commit the
  catalog, not the raw spec.
- Regenerate with `node scripts/generate-catalog.mjs` (helpers in `scripts/catalog-lib.mjs`). The output is
  `nodes/SageIntacct/catalog/catalog.json`. Use the typed accessors in `nodes/SageIntacct/catalog/index.ts`.
  Do not edit the JSON by hand. The script drops each path or example that contains `nsp::` or `platform-apps`.
- Custom data rule: everything custom is discovered at run time (REST `services/core/model`, XML `lookup` and `inspect`).
  Never put custom objects, custom fields, `nsp::` names or company data in code, tests, docs, commits, PRs or release
  notes. Static names come only from the public docs.

### Constraints from the strict n8n lint rules
- No runtime `dependencies`. Libraries are devDependencies that `scripts/bundle.mjs` bundles.
- Imports are limited to devDependencies, `n8n-workflow` and `node:crypto`. Do not use `process`, `setTimeout` or other
  Node modules. Use `sleep` from `n8n-workflow`.
- Errors must be `NodeApiError` or `NodeOperationError`.
- No `console` in `nodes/` or `credentials/`. Tests also must not use `process` or `fs`.
- Icons must be SVG.
- Fix every lint and type error. Do not disable a rule unless there is a very specific reason.
- If you change the package version, update `CHANGELOG.md`.

## Tests

- Unit tests: `test/unit/*.test.ts`. They mock the transport with synthetic data. They never call Sage Intacct.
- Integration tests: `test/integration/*.test.ts`. Run them only with explicit approval of the maintainer. Sage Intacct
  charges for each API transaction, so keep the calls few. They are read-only by default. Write tests use `RUN_WRITE_TESTS=true`
  and act only on records that the test created, with the prefix `__n8n-test-<timestamp>`.
- Setup is in `.env.example` (copy it to `.env`, which Git ignores). Without `.env`, all suites skip. The config
  `vitest.integration.config.mts` reads `.env` and passes the values with `provide`, because test files cannot use `process` or
  `fs`. `test/integration/harness.ts` has the fake n8n context. Tests check structure only. They never print data.

## Rules for public content

- Never put real company, user, customer, vendor or entity names, IDs, or credentials in code, tests, docs, commit messages
  or PR text. Use placeholders such as `My Company`, `Example Customer`, `C-0001` and `user@example.com`.
- Use only standard object and field names from the public Sage Intacct docs, for example CUSTOMER, VENDOR and RECORDNO.
- Never commit `.env`, `.forbidden-terms` or key files. `.gitignore` excludes them.
- Writing style: Simplified Technical English (ASD-STE100). Short sentences. Active voice. No em dashes. Write a comment
  only to explain a non-obvious reason.

## Versioning

Versions have the form `YYYY.R.PATCH`. The year and release match the Sage Intacct release, for example 2026.4.0 is
Sage Intacct 2026 R4. PATCH counts our fixes and features. Release tags match `*.*.*`.

## Git workflow

- One PR for each piece of work, with atomic commits. Merge with a merge commit after CI passes.
- Enable the hooks with `git config core.hooksPath .githooks`. They run the forbidden-term check. Never bypass them.
- Commit identity: `Mobyscale <packages@mobyscale.com>`.
