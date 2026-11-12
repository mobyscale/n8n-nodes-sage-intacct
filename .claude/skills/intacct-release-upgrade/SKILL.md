---
name: intacct-release-upgrade
description: Upgrade @mobyscale/n8n-nodes-sage-intacct to a new Sage Intacct release (for example 2027 R1). Use when Sage ships a new quarterly release, when the public REST OpenAPI spec or the XML-to-REST object map changes, or when the maintainer asks to update the package to the newest Intacct API.
---

# Upgrade the package to a new Sage Intacct release

Sage ships a release each quarter (R1 to R4). The REST API stays at `v1`, but objects, fields, actions and services change with each release. This package follows the release in its version: `YYYY.R.PATCH`, for example `2027.1.0` for Sage Intacct 2027 R1.

Most of the REST surface comes from a generated catalog, so an upgrade is mostly: get the new public sources, regenerate, review the diff, fix what the diff breaks, test, release.

Read `CLAUDE.md` first. All its rules apply, especially the rules for public content.

## Rules that never change

- **No Intacct API calls without approval.** Every call is a billed API transaction, and a sandbox has real company data. Unit tests mock the transport. The integration run needs an explicit go-ahead from the maintainer.
- **Public sources only.** Every static object, field, action and service name must come from the public docs or the public spec. Never copy a name from a sandbox response. Custom objects (`nsp::`, `platform-apps/...`) and custom fields stay runtime only. The generator fails if one reaches the catalog.
- **No company data** in code, tests, fixtures, docs, commits, PR text or release notes. The git hooks check the private `.forbidden-terms` list. Run `node scripts/check-forbidden-terms.mjs text <file>` on each PR body and on the release notes.
- **Strict n8n rules.** Do not add runtime `dependencies`. Do not disable lint rules. The local scan must pass.
- **One PR for each meaningful step**, atomic commits, merge after CI passes. Run at most two agents or worktrees at the same time, and remove each worktree after its merge (each worktree has its own `node_modules`).
- **Writing style:** Simplified Technical English (ASD-STE100), no em dashes, comments only for a non-obvious reason.

## 1. Find the release and plan the version

1. Find the current Sage Intacct release and its release notes on the public Sage pages. Note the year and the release number.
2. The new version is `YYYY.R.0`. Fixes and features inside the same release raise only PATCH.
3. Read the release notes for:
   - new or removed REST objects, actions and services;
   - XML API deprecations (the XML gateway is older, but it still gets notes);
   - changes to authentication, OAuth, rate limits, concurrency or the `Idempotency-Key`;
   - changes to multi-entity access (the `X-IA-API-Param-Entity` header).
4. Write down every item that can affect a hand-written part (see step 4).

## 2. Get the public sources

The generator reads two public files:

| Source | URL |
|---|---|
| REST OpenAPI spec | `https://developer.sage.com/intacct/apis/intacct/1/intacct-openapi.md` |
| XML-to-REST object map | `https://developer.sage.com/intacct/docs/1/sage-intacct-rest-api/get-started/xml-rest-object-map.md` |

- The spec is about 28 MB. It is a Markdown file with one JSON document inside a ```json fence. Parse it with a script. Do not read it whole.
- Download both files into the session scratchpad, never into the repo. Do not commit the raw spec.
- Some `developer.sage.com` guide pages answer 403 to scripts. The two files above download with `curl`. If a guide page is blocked, use search results or the Sage developer forum, and say in the PR which facts you could not read directly.

## 3. Regenerate and review the diff

```sh
node scripts/generate-catalog.mjs --spec <scratchpad>/spec.md --map <scratchpad>/objmap.md
node scripts/generate-docs.mjs
git diff --stat
```

- The output is deterministic (no timestamp, sorted, one record per line), so the diff shows only real changes.
- `catalog.json` `source` has the SHA-256 of both sources. If both are unchanged, there is nothing to upgrade in the catalog.
- Review the diff by kind:
  - **Modules and objects** added or removed. A removed object breaks saved workflows that use it. List it in CHANGELOG as a breaking change.
  - **`operations`** changes (for example an object that loses Delete).
  - **`defaultFields`** changes. They come from rules in `scripts/catalog-lib.mjs` (`IMPORTANT_TIERS`). A changed default field set changes the output of Get and Get Many. Mention it in CHANGELOG.
  - **`requiredFields`**, **`timestampFields`** and **`lines`** (header objects with line lists, the back-reference field and the journal entry balance fields).
  - **`actions`** and their fields, and **`services`** with their query parameters and fields.
  - **`xmlObject`** mapping changes from the object map.
- Check the guard: `services/core/session/id` must stay excluded (`EXCLUDED_SERVICES` in `scripts/catalog-lib.mjs`), because it would put a session ID into the node output. Apply the same rule to any new service that returns a secret.
- Commit the regenerated catalog and `docs/rest-objects.md` in one commit.

## 4. Check the hand-written parts

The catalog does not cover everything. Check each of these against the new spec and the release notes:

| Area | File | What to check |
|---|---|---|
| Attachment objects | `nodes/SageIntacct/resources/attachment/objects.ts` | The static list of objects with a writable `attachment` reference. Add new ones, remove gone ones. A unit test checks that each one is in the catalog and supports Update. |
| Attachment fields | `resources/attachment/*.ts` | `files[].name`, `files[].data` (Base64), `folder`, the link field `attachment.id`. |
| Payments | `resources/payment/*.ts`, `shared/money.ts` | AR `paymentDetails[].arInvoice.key`, AP `details[].bill.key`, `txnCurrency.paymentAmount`, `paymentSummary.receiptDate`, `financialEntity.id` (AR) or `.entityId` (AP), `paymentMethod` values, `overPaymentAmount`, the open amount fields and open states of invoices and bills. |
| Documents | `resources/document/*.ts` | `::<transaction definition>` paths for order entry, purchasing and inventory documents; reverse date field names (the catalog holds them); fields that the Correct copy drops. |
| Project Setup | `resources/projectSetup/*.ts` | Task `parent` and `dependentOn`, project resource fields, date fields that Start Date moves. |
| Trigger | `nodes/SageIntacctTrigger/*` | `audit.createdDateTime` and `audit.modifiedDateTime`; the not-null floor `1970-01-01T00:00:00Z`. |
| Entities | `shared/entity.ts`, `transport/rest.ts`, `xml/envelope.ts`, the XML credential | The `X-IA-API-Param-Entity` header; `company-config/entity` and `LOCATIONENTITY` status values. |
| OAuth credential | `credentials/SageIntacctOAuth2Api.credentials.ts` | Authorize and token URLs, scopes, client authentication. |
| XML credential | `credentials/SageIntacctApi.credentials.ts` | Gateway URL, the `https` and `intacct.com` endpoint rule, `getAPISession`. |
| Transports | `transport/*.ts` | Retry rules (writes retry only when Intacct surely did not get them), throttle signals (HTTP 429, `GW-0010`, "too many operations"), the composite limit (2 to 10 sub-requests). |
| Query | `shared/restQuery.ts` | The operator list and the `size` maximum of `/services/core/query`. |

If a field name changed, fix the code and its unit tests in the same PR, and add or update the item in `docs/manual-test-checklist.md`.

## 5. Update the tooling (optional, separate PR)

- `@n8n/node-cli`, `n8n-workflow`, `@n8n/scan-community-package`, `esbuild`, `fast-xml-parser`, `vitest`, `typescript`.
- Install with `npm ci --ignore-scripts` (or `npm install --ignore-scripts`). `.npmrc` sets `ignore-scripts=true`.
- The node CLI builds with its own TypeScript. `tsconfig.json` uses `module` and `moduleResolution` `node16`, because TypeScript 6 rejects `node10`. Keep `eslint.config.mjs` exactly as the template (strict mode checks it).
- After an upgrade, run all checks and `npm run scan`. A new scanner version can add rules.

## 6. Run the checks

```sh
npm run lint
npm run build
npx vitest run
npm run scan
node scripts/check-forbidden-terms.mjs all
node scripts/generate-docs.mjs --check
```

Tests that often need a change after a catalog update:

- `test/unit/catalog.test.ts`: object counts, known standard objects and actions.
- `test/unit/node-rest.test.ts`: the resource count (`getModules().length + 6`) changes when a module is added or removed.
- `test/unit/node-rest-service.test.ts`: the service count.
- The description tests check that collections stay sorted and that optional parameters stay out of the top level.

Fix the code or the test. Never weaken a test only to make it pass.

## 7. Integration run (only with approval)

1. Ask the maintainer for a go-ahead and for current credentials. Never use old keys from earlier sessions.
2. The maintainer puts the values into an uncommitted `.env` (see `.env.example`).
3. Follow `docs/manual-test-checklist.md`. Pass 1 is read-only and small. The harness refuses calls above `INTACCT_MAX_CALLS` (default 20).
4. Run write tests only with `RUN_WRITE_TESTS=true`, only in a sandbox, and only on records that the test creates with the prefix `__n8n-test-<timestamp>`.
5. Tests check structure only. Never print or save response data. Never commit a real response as a fixture.
6. For each checklist item that differs from the expected result, fix the file that the checklist names, in its own PR.

## 8. Release

1. Update `CHANGELOG.md`: a `## YYYY.R.0` section with the Sage Intacct release, added and removed objects, changed default fields, breaking changes and fixes.
2. Update the README compatibility notes if they changed.
3. Set the version with `npm run release` (it runs `n8n-node release`). The tag `YYYY.R.0` starts `.github/workflows/publish.yml`, which runs the tests, the build and the scan, then publishes to npm with provenance.
4. Check the release notes and the PR text with `node scripts/check-forbidden-terms.mjs text <file>` before you publish them.

## Findings from earlier runs

Add short, generic findings here after each integration run and each upgrade (API behavior that the public docs do not state, field names that moved, limits). Never add company data or values from a sandbox.

- None yet. The first integration run has not happened.
