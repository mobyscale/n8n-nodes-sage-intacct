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

`npm run build` runs `n8n-node build` and then `scripts/bundle.mjs`. The script uses esbuild to bundle each node and each credential entry point into one CommonJS file. The credentials are entry points too, because they import the shared XML code. `n8n-workflow` is the only external module.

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

- The tests are read-only by default and make few calls.
- Write tests run only with `RUN_WRITE_TESTS=true`.
- A write test acts only on records that the test created. The records have the prefix `__n8n-test-<timestamp>`. The test removes them at the end.
- Never read, change or delete other records.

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

To release, run `npm run release`. It runs `n8n-node release`: lint, build, version bump, changelog, commit, tag and push. The tag push starts `.github/workflows/publish.yml`. The workflow publishes to npm with provenance. Tags match `*.*.*`.

## Contributing

Read `CLAUDE.md` before you change code. The main rules:

- Make one pull request for each piece of work, with atomic commits.
- Run `npm run lint`, `npm run build`, `npm run scan` and `npm test` before each commit.
- This is a public package. Never write company data, custom objects or custom field names in code, tests, docs, commits or pull requests. Use placeholders such as `My Company` and `C-0001`.
- Write in Simplified Technical English. Do not use em dashes.
