# Manual test checklist

This checklist is for one integration run against a real Sage Intacct company. Some behavior of the node relies on API details that the public Sage Intacct docs do not confirm. The unit tests use synthetic responses with the shape that the code expects. Only a real company can show that this shape is correct.

Run the checklist only with the approval of the maintainer. Run it again after a Sage Intacct release that changes the API.

## Safety rules

- **Approval.** The maintainer must approve each run. Sage Intacct counts each call as a billed API transaction.
- **Read-only by default.** Pass 1 and pass 2 only read data. Items with the label **Write test** change data. Run them only in pass 3, only with `RUN_WRITE_TESTS=true` and only in a sandbox company.
- **Only test records.** A write test acts only on records that the test creates. The ID, the name or the reference of each test record starts with `__n8n-test-<timestamp>`. Never change, delete, pay, reverse, submit or attach to a record that the test did not create. Delete, void or reverse each test record at the end of the run.
- **Call budget.** Set `INTACCT_MAX_CALLS` before each pass. The harness refuses a call above this number. Each item shows its planned calls. Pass 1 plans about 24 calls: about 18 through the harness and about 6 in the editor. Keep the default `INTACCT_MAX_CALLS=20` for the harness part. Stop the pass when the budget is used.
- **Never print data.** Examine only the structure: field names, types, attribute names, status codes, error codes and formats. Do not print, log, copy or screenshot values. Do not put response bodies in issues, pull requests, commits or chat. When an item needs a value of a record, for example a key, keep it in memory only.
- **No company data in the repository.** Write the results with placeholders, for example `C-0001` and `My Company`.

## How to run an item

- **Harness**: a test in `test/integration/` that uses `runNode` or the transport of `test/integration/harness.ts`. See [Development](development.md#integration-tests).
- **Editor**: the n8n editor with `npm run dev`. Use it for credentials and pickers. Each list page of a picker is one call.

For each item:

- **Run** is the operation and its settings.
- **Expect** is the result that the code relies on.
- **If different** is the file to change. Also change the unit test with the synthetic response and the docs page of the feature. Then mark the item and write a short note on the structure, without values.

## Pass 1: core read-only items (about 24 calls)

### Credentials

- [ ] **C1. OAuth 2.0 client authentication** (0 API transactions, token requests only)
  - Run: Editor. Connect the OAuth 2.0 credential with the default **Authentication** value **Send as Basic Auth Header**.
  - Expect: n8n gets an access token and a refresh token. A refresh after the token expires works.
  - If different: try **Send in Body**. If only that works, change the default in `credentials/SageIntacctOAuth2Api.credentials.ts` and the setup steps in `docs/credentials.md`.
- [ ] **C2. OAuth 2.0 credential test** (1 call)
  - Run: Editor. Click **Test** on the OAuth 2.0 credential. It sends `GET /services/core/model?name=company-config/department`.
  - Expect: HTTP 200 with a valid token. HTTP 401 after you remove the token.
  - If different: change the `test` request in `credentials/SageIntacctOAuth2Api.credentials.ts`.
- [ ] **C3. XML credential test and preAuthentication** (1 or 2 calls)
  - Run: Editor. Click **Test** on the XML credential. Count the requests.
  - Expect: the test sends one `getAPISession` request with the login block. Record if n8n also runs `preAuthentication` before the test (2 calls). A wrong user password gives an error with the Sage Intacct error number.
  - If different: change `test` and `preAuthentication` in `credentials/SageIntacctApi.credentials.ts`, and the cost in `docs/credentials.md`.
- [ ] **C4. Session failure and the login fallback** (2 calls)
  - Run: Harness. Give the XML credential a session token that is not valid, then run Record Get Fields for `CUSTOMER`.
  - Expect: the first response has HTTP 200, control status `success` and authentication status `failure`. The node sends the request again with the login block. The second response has authentication status `success`.
  - If different: change the session check in `nodes/SageIntacct/transport/xml.ts` (`xmlRequest`) and the parser in `nodes/SageIntacct/xml/response.ts`.
- [ ] **C5. Endpoint URL of the session** (0 more calls, use the session call of the run)
  - Run: Harness. Examine the `endpoint` of the `getAPISession` result.
  - Expect: an `https` URL with a host on `intacct.com`. A company with its own Endpoint URL also gets a host on `intacct.com`.
  - If different: change `isIntacctUrl` and `getSessionEndpoint` in `credentials/SageIntacctApi.credentials.ts`, and `docs/credentials.md`.

### XML Web Services API

- [ ] **X1. inspect response shape** (1 call)
  - Run: Record > List Objects.
  - Expect: items with `name` and `label`. Record which shape `inspect` with `*` returns: `<type typename="...">label</type>`, or child elements such as `<Name>` and `<Label>`.
  - If different: change `parseInspectRecords` in `nodes/SageIntacct/discovery/xml.ts`.
- [ ] **X2. lookup response shape, DATATYPE values and dotted IDs** (1 call)
  - Run: Record > Get Fields, Object `CUSTOMER`, with **Include Relationships**.
  - Expect: the result has `Type` with `Fields` and `Field` elements, and `Relationships`. Record the set of `DATATYPE` values. The node knows `TEXT`, `INTEGER`, `DECIMAL`, `CURRENCY`, `PERCENT`, `NUMBER`, `BOOLEAN`, `DATE` and `TIMESTAMP`. Record if field IDs contain dots, for example `DISPLAYCONTACT.EMAIL1`.
  - If different: change `parseLookupRecords` and `toFieldType` in `nodes/SageIntacct/discovery/xml.ts`. For dotted IDs, change `withoutPaths` in `nodes/SageIntacct/shared/upsert.ts` and `nodes/SageIntacct/methods/xmlResourceMapping.ts`.
- [ ] **X3. query with all lookup fields, paging attributes and WHENMODIFIED format** (2 calls)
  - Run: Record > Get Many, Object `CUSTOMER`, Limit 2, Page Size 1, no field list, Convert Types on. The node selects all fields of `lookup` (cached from X2).
  - Expect: Sage Intacct accepts all fields in `select`. The `data` element has `count`, `totalcount`, `numremaining` and `offset`. The second page uses `offset` 1. `WHENMODIFIED` has the format `MM/DD/YYYY HH:MM:SS`. Dotted fields come back as nested elements.
  - If different: change the select list in `nodes/SageIntacct/resources/record/index.ts` (`getAll`), the paging in `nodes/SageIntacct/shared/xmlRead.ts` (`queryRecords`), or `toSortableXmlTimestamp` in `nodes/SageIntacctTrigger/state.ts`.
- [ ] **X4. readByQuery syntax for not equal, between and is null** (1 call)
  - Run: Record > Get Many, Object `CUSTOMER`, Limit 1, **API Function** Read By Query. Filters: `STATUS` Not Equal `inactive`, `RECORDNO` Between `1,999999999`, and a text field with Is Empty. The node writes `NOT (STATUS = 'inactive')`, a pair of `>=` and `<=` conditions, and `FIELD IS NULL`.
  - Expect: Sage Intacct accepts the query string. The `data` element has `resultId` when more records remain.
  - If different: change `toReadByQueryString` in `nodes/SageIntacct/xml/filterString.ts`, or `readByQueryRecords` in `nodes/SageIntacct/shared/xmlRead.ts`.
- [ ] **X5. read of a key that does not exist** (1 call)
  - Run: Record > Get, Object `CUSTOMER`, By Record Number `999999999`.
  - Expect: the result status is `success` with an empty `data` element. The node then fails the item with `No CUSTOMER record was found`. Record if Sage Intacct returns an error instead.
  - If different: change `get` in `nodes/SageIntacct/resources/record/index.ts`.
- [ ] **X6. query text comparison and case** (1 call)
  - Run: Record > Get Many, Object `CUSTOMER`, filter `CUSTOMERID` equal to the lower-case form of an ID from X3 (in memory only). Use an ID with upper-case letters.
  - Expect: no record. The `query` function compares text with case when `caseinsensitive` is not set. Create or Update relies on this.
  - If different: send the `caseinsensitive` option in the match query of `nodes/SageIntacct/resources/record/upsert.ts`, or compare without case in `sameValue` of `nodes/SageIntacct/shared/upsert.ts`. Change `docs/xml-api.md`.

### REST API

- [ ] **R1. query result keys, string filter values and the REST timestamp format** (1 call)
  - Run: Accounts Receivable > Get Many, Object `accounts-receivable/customer`, Limit 2. Fields `key`, `id`, `name`, `term.id` and `audit.modifiedDateTime`. Filter (JSON): `{"filters": [{"$gte": {"audit.modifiedDateTime": "2000-01-01T00:00:00Z"}}, {"$ne": {"totalDue": "-1"}}]}`.
  - Expect: Sage Intacct accepts a number value and a date-time value as text. Each record has flat dotted keys, for example `"term.id"`, and not nested objects. `audit.modifiedDateTime` has the format `YYYY-MM-DDTHH:MM:SSZ`. Record the precision (seconds or milliseconds) and the offset.
  - If different: change `readField` in `nodes/SageIntacct/shared/upsert.ts`, `buildConditionFilters` in `nodes/SageIntacct/shared/restQuery.ts`, and `restTimestampValue` in `nodes/SageIntacctTrigger/state.ts`.
- [ ] **R2. default case of text comparison** (1 call)
  - Run: Accounts Receivable > Get Many, Object `accounts-receivable/customer`, filter `id` equal to the lower-case form of an ID from R1, with the **Case Sensitive** option at its default.
  - Expect: no record. The default of `caseSensitiveComparison` is true.
  - If different: send `caseSensitiveComparison: true` when the **Case Sensitive** option is on, in `nodes/SageIntacct/resources/rest/operations.ts`. Change the table in `docs/rest-api.md`. Create or Update sends `caseSensitiveComparison: true` in `nodes/SageIntacct/resources/rest/upsert.ts`, so it does not change.
- [ ] **R3. `$in` with 500 values and filterExpression groups** (1 call)
  - Run: Harness. Send one query on `accounts-receivable/customer` with fields `key` and `id`. Filters: `$in` on `id` with 500 values `__n8n-test-0001` to `__n8n-test-0500`, `$eq` on `name` with `__n8n-test-name`, and `$eq` on `status` with `active`. Filter expression: `1 or (2 and 3)`.
  - Expect: HTTP 200 and no records. Create or Update sends up to 500 match values in one query.
  - If different: lower `MATCH_QUERY_SIZE` in `nodes/SageIntacct/shared/upsert.ts`, or change `buildMatchFilter` in `nodes/SageIntacct/resources/rest/upsert.ts`. Change `docs/rest-api.md`.
- [ ] **R4. composite request, skipped sub-requests and the transaction count** (1 call)
  - Run: Harness. Send `POST /services/core/composite` with three GET sub-requests: a customer key from the query of R1, the key `999999999`, and the first key again.
  - Expect: three results in order. The first has `ia::status` 200. The second has 404. The third has 422 with an error `code` of `unprocessed`. Then look at the API usage of the company: record if the request counts as 1 transaction or 3.
  - If different: change `isUnprocessed` and `runComposite` in `nodes/SageIntacct/resources/rest/bulk.ts`. Change the cost notes in `docs/rest-api.md`.
- [ ] **R5. model service list of objects** (1 call)
  - Run: Editor. Custom Object > Get Many > Object > From List. It sends `GET /services/core/model?type=object`.
  - Expect: a list of objects with their paths. Custom objects have paths that start with `platform-apps/`. Do not record the names.
  - If different: change `listCustomObjects` in `nodes/SageIntacct/discovery/rest.ts`.

### Documents, payments and projects

- [ ] **P1. open amount fields of invoices** (1 call)
  - Run: Harness. Query `accounts-receivable/invoice`, Limit 1, fields `key`, `state`, `totalTxnAmountDue` and `paymentInformation.totalTxnAmountSelectedForPayment`. Filters: `state` in `posted` and `partiallyPaid`, and `$gt` on `totalTxnAmountDue` with `"0"`.
  - Expect: Sage Intacct accepts all fields and filters. The amounts are text with two decimals. Record the `state` values that occur.
  - If different: change `OPEN_STATES` and the open document query in `nodes/SageIntacct/resources/payment/execute.ts`. Change `docs/payments.md`.
- [ ] **D1. GET of a document returns its lines** (1 call)
  - Run: Document > Get, Object `accounts-receivable/invoice`, By Key with the invoice key from P1 (in memory only).
  - Expect: the response has the `lines` array with the line records. Then the node does not read the line model and the lines again.
  - If different: change `nodes/SageIntacct/resources/document/read.ts`. The fallback costs 2 more calls. Change the cost table in `docs/documents.md`.
- [ ] **J1. task query fields** (1 call)
  - Run: Harness. Query `projects/task`, Limit 5, fields `key`, `id`, `name`, `project.key`, `parent.key`, `dependentOn.key`, `planned.startDate` and `planned.endDate`.
  - Expect: Sage Intacct accepts all fields. `parent.key` and `dependentOn.key` are flat keys. The dates have the format `YYYY-MM-DD`.
  - If different: change the task fields in `nodes/SageIntacct/resources/projectSetup/create.ts` and `nodes/SageIntacct/resources/projectSetup/template.ts`. Change `docs/projects.md`.

### Pickers

- [ ] **K1. record search with `$contains` and without case** (1 call)
  - Run: Editor. Accounts Receivable > Get > Record > From List, Object `accounts-receivable/customer`. Type the first letters of a customer name in lower case.
  - Expect: the list shows the customers whose name or ID contains the text, also with a different case. A number as search text also finds the record with that key.
  - If different: change `buildRecordSearchBody` in `nodes/SageIntacct/methods/restRecordSearch.ts`.
- [ ] **K2. resource locator in a fixedCollection in a collection** (1 call)
  - Run: Editor. Accounts Receivable > Get Many > Options > Sort > Field > From List.
  - Expect: the list shows the fields of the model. The Selected Entities picker in a fixedCollection also opens.
  - If different: change `nodes/SageIntacct/shared/locators.ts` and `nodes/SageIntacct/resources/rest/description.ts`.
- [ ] **K3. relative reference `&field` in a real n8n instance** (0 more calls, uses the model of K2)
  - Run: Editor. Accounts Receivable > Get Many > Filters. Add a condition with the field `status`. Open the value list (**From List**).
  - Expect: the list shows `active` and `inactive`. A second condition with another field shows the values of its own field.
  - If different: change `getRowField` in `nodes/SageIntacct/shared/locators.ts`.

### Trigger

- [ ] **T1. `$gte` with the exact timestamp of a record** (1 call)
  - Run: Harness. Query `accounts-receivable/customer`, Limit 1, with `$gte` on `audit.modifiedDateTime` and the exact value of a record from R1 (in memory only).
  - Expect: the result includes that record. The trigger relies on this to find records with the same timestamp as the mark.
  - If different: change the timestamp filter in `nodes/SageIntacctTrigger/rest.ts` and `selectNewRows` in `nodes/SageIntacctTrigger/state.ts`. Change `docs/trigger.md`.

## Pass 2: optional read-only items (about 22 calls)

Run these items when pass 1 is complete and the maintainer approves more calls. Some items need a multi-entity company or data that not all companies have. Skip an item when the company does not have what it needs.

### Across entities (multi-entity company only)

- [ ] **E1. LOCATIONENTITY and company-config/entity status values** (2 calls)
  - Run: Editor. Open the Selected Entities picker (From List) once with the XML credential and once with the OAuth 2.0 credential.
  - Expect: the XML `STATUS` values are `active` and `inactive`. The REST `status` values are `active` and `inactive`.
  - If different: change `isActive` in `nodes/SageIntacct/discovery/entities.ts`.
- [ ] **E2. XML login with `locationid` for a top-level user** (1 call)
  - Run: Record > Get Many, Object `CUSTOMER`, Limit 1, Entities Selected Entities with one entity ID.
  - Expect: the login block with `<locationid>` works for a user of the top level. The authentication status is `success`.
  - If different: change the entity login in `nodes/SageIntacct/xml/envelope.ts` and `nodes/SageIntacct/transport/xml.ts`. Change `docs/multi-entity.md`.
- [ ] **E3. readMore across logins** (2 calls)
  - Run: Harness. In one entity, run `readByQuery` on `CUSTOMER` with `pagesize` 1. Then send `readMore` with the `resultId` in a second request with a new entity login.
  - Expect: record if the second request returns the next page or an error.
  - If different: when `readMore` works, remove the check `readByQueryAcrossEntitiesError` from `nodes/SageIntacct/shared/acrossEntities.ts`, `nodes/SageIntacct/resources/record/index.ts` and `nodes/SageIntacct/resources/query/index.ts`. Change `docs/multi-entity.md` and `docs/xml-api.md`.
- [ ] **E4. REST entity header** (1 call)
  - Run: Accounts Receivable > Get Many, Object `accounts-receivable/customer`, Limit 1, Entities Selected Entities with one entity ID.
  - Expect: the request has `X-IA-API-Param-Entity` and Sage Intacct reads in that entity.
  - If different: change `ENTITY_HEADER` and `withEntity` in `nodes/SageIntacct/shared/entity.ts`.

### REST API

- [ ] **R6. composite request with 1 and with 11 sub-requests** (2 calls)
  - Run: Harness. Send the composite service one GET sub-request, then 11 GET sub-requests.
  - Expect: both fail with HTTP 400. The node never sends a composite request with 1 sub-request or more than 10.
  - If different: change `MAX_BATCH_SIZE` and the single-request rule of `runComposite` in `nodes/SageIntacct/resources/rest/bulk.ts`. Change `docs/rest-api.md`.
- [ ] **R7. Idempotency-Key on GET** (1 call)
  - Run: Harness. Send `GET /objects/accounts-receivable/customer/<key>` with an `Idempotency-Key` header.
  - Expect: Sage Intacct rejects the header, as the docs say. The node never sends it on GET.
  - If different: no code change. Update the header rules in `docs/rest-api.md`.
- [ ] **R8. model of a custom object** (1 call, only when the company has a custom object)
  - Run: Custom Object > Get Many, Object From List, Limit 1.
  - Expect: the model has `fields`, `groups` and `refs` with the same shape as a standard object.
  - If different: change `flattenModel` in `nodes/SageIntacct/discovery/rest.ts`.
- [ ] **R9. report job, status redirect and download** (about 5 calls)
  - Run: Service > Call, **Reports: General Ledger Trial Balance** (`POST /services/reports/general-ledger/trial-balance`), with **Wait for Completion** and **Download Report** on, output type `csv`, output location `intacct`.
  - Expect: the submit returns `reportId`, `outputType`, `outputLocation` and status `submitted`. Record if `GET /services/reports/status` answers with HTTP 200 or with HTTP 303 and a `Location` header. The download returns a file with a `content-type` and a file name. Do not open the file.
  - If different: change `waitForReport` and `downloadReport` in `nodes/SageIntacct/resources/service/call.ts`. Change `docs/rest-api.md`.
- [ ] **R10. export file response** (1 call)
  - Run: Service > Call, **Common Resources: Export** (`POST /services/core/export`), file type `csv`, query `{"object": "company-config/department", "fields": ["id"], "size": 1}`.
  - Expect: a file response with `content-type` and `content-disposition`. The node gives one item with binary data. Do not open the file.
  - If different: change `parseServiceResponse` in `nodes/SageIntacct/resources/service/call.ts`.

### XML Web Services API

- [ ] **X7. orderby on WHENMODIFIED with docparid** (1 call)
  - Run: Trigger, XML, Object `SODOCUMENT` with a document type, event Created or Updated, manual mode.
  - Expect: Sage Intacct accepts `orderby` on `WHENMODIFIED` and `RECORDNO` with `docparid`.
  - If different: change the query in `nodes/SageIntacctTrigger/xml.ts`.
- [ ] **X8. orderby on WHENMODIFIED of a custom object** (1 call, only when the company has a custom object)
  - Run: Trigger, XML, the custom object, manual mode.
  - Expect: the same as X7.
  - If different: change `nodes/SageIntacctTrigger/xml.ts` and `docs/trigger.md`.
- [ ] **X9. WHENMODIFIED time zone and comparison precision** (2 calls)
  - Run: Harness. Read one customer with the XML `query` (fields `RECORDNO`, `WHENMODIFIED`) and with the REST query (fields `key`, `audit.modifiedDateTime`). Then run the XML `query` with `greaterthanorequalto` and the exact `WHENMODIFIED` value.
  - Expect: record the difference between the two timestamps in hours (the time zone of the XML value). The second query includes the record, so the comparison uses whole seconds.
  - If different: change `toSortableXmlTimestamp` and `compareXmlTimestamps` in `nodes/SageIntacctTrigger/state.ts`. Change `docs/trigger.md`.

### Documents and payments

- [ ] **D2. object path with a transaction definition** (1 call)
  - Run: Order Entry > Get Many, Object By Path `order-entry/document::<transaction definition>`, Limit 1. Use a transaction definition of the company, but do not write its name in the results.
  - Expect: record if the query service accepts the `::` path, or only the create request does.
  - If different: change `docs/documents.md`. The create path is in `nodes/SageIntacct/resources/document/create.ts`.
- [ ] **P2. open amount fields of bills** (1 call)
  - Run: the same as P1 on `accounts-payable/bill`.
  - Expect: the same as P1.
  - If different: change `nodes/SageIntacct/resources/payment/execute.ts`.
- [ ] **D3. format of line amounts in the models** (2 calls)
  - Run: Harness. Read the models of `accounts-receivable/invoice-line` and `general-ledger/journal-entry-line` with `GET /services/core/model`.
  - Expect: `txnAmount` has the format `decimal-precision-2`. Create From Rows sends each field with this format as text with two decimals.
  - If different: change `MONEY_FORMAT` and `formatAmounts` in `nodes/SageIntacct/resources/document/create.ts`, and `docs/documents.md`.

## Pass 3: write tests (sandbox company only)

Run these items only with `RUN_WRITE_TESTS=true`, in a sandbox company, and with the approval of the maintainer for each group. Plan the calls for each group and set `INTACCT_MAX_CALLS` to that number. Each test creates its own records with the prefix `__n8n-test-<timestamp>` and removes them at the end. The existing tests in `test/integration/xml-write.test.ts` already create, update, read and delete one `CLASS` record.

### XML writes

- [ ] **W1. Write test. Create, update and delete result shapes** (about 5 calls, `xml-write.test.ts`)
  - Run: the existing write tests.
  - Expect: create and update return `RECORDNO` in `data`. Delete returns a result with status `success`.
  - If different: change `writeOutput` in `nodes/SageIntacct/resources/record/write.ts`.
- [ ] **W2. Write test. Per-function results with `transaction="false"` and the control ID** (2 calls)
  - Run: Record > Create with two items in one batch: a test `CLASS` record, and a test `CLASS` record without the required ID. Then delete the first record.
  - Expect: the response has two results. Each result has the `controlid` of its function (`item-0`, `item-1`). The first is `success`, the second is `failure`. The first record exists.
  - If different: change `sendFunctions` in `nodes/SageIntacct/resources/record/write.ts`.
- [ ] **W3. Write test. Maximum functions in one request** (optional, about 200 transactions)
  - Run: Record > Create with 100 test `CLASS` records and Batch Size 100. Then delete them in one batch.
  - Expect: Sage Intacct accepts 100 functions in one request.
  - If different: lower `MAX_BATCH_SIZE` in `nodes/SageIntacct/resources/record/write.ts`.

### REST writes and Idempotency-Key

- [ ] **W4. Write test. Required create fields** (2 calls)
  - Run: Company Configuration > Create, Object `company-config/class`, with only the fields that the catalog marks as required, and `id` and `name` with the prefix. Then one Create without `id`.
  - Expect: the first create works. The second fails with HTTP 400 and an error that names the missing field.
  - If different: change the required fields in `scripts/catalog-lib.mjs` and generate the catalog again.
- [ ] **W5. Write test. Idempotency-Key of one request** (3 calls)
  - Run: Harness. Send the create of W4 again with the same `Idempotency-Key` and the same body. Then send it with the same key and a different body.
  - Expect: the second request returns the first response with the header `x-ia-idempotency-cached-date`, and Sage Intacct creates no second record. The third request fails with HTTP 409. If possible, send the same request again after 24 hours and record if the key is still kept.
  - If different: change the retry rules in `nodes/SageIntacct/transport/rest.ts` and `docs/rest-api.md`.
- [ ] **W6. Write test. Idempotency-Key during a running request** (2 calls)
  - Run: Harness. Send two identical create requests of a new test record with the same key at the same time.
  - Expect: record if the second request waits for the first, fails, or creates a second record.
  - If different: change the note in `nodes/SageIntacct/transport/rest.ts` (`isIdempotent`) and `docs/rest-api.md`.
- [ ] **W7. Write test. Idempotency-Key of composite sub-requests** (2 calls)
  - Run: Harness. Send a composite request with two POST sub-requests of test records, each with its own key in `headers`. Send the same composite request again.
  - Expect: the second request creates no records and returns the first results.
  - If different: change `withIdempotencyKey` and `runComposite` in `nodes/SageIntacct/resources/rest/bulk.ts`.
- [ ] **W8. Write test. Run Action response shape** (1 call, with P4)
  - Run: the `submit` action of P4.
  - Expect: the result has `key` and `state`.
  - If different: change `nodes/SageIntacct/resources/rest/runAction.ts` and the Pay Bills output in `nodes/SageIntacct/resources/payment/operations.ts`.
- [ ] **W9. Write test. Bulk job without a file** (1 call)
  - Run: Service > Call, **Bulk: Job Create** (`POST /services/bulk/job/create`) with `objectName` `company-config/class`, operation `create`, a test `jobFile` name and `fileContentType` `json`, without a file.
  - Expect: Sage Intacct rejects the request because the file is missing. No job runs.
  - If different: record the shape of the multipart request in an issue. The node sends JSON only (`nodes/SageIntacct/resources/service/call.ts`).
- [ ] **W10. Write test. Delete with an Idempotency-Key** (1 call)
  - Run: Harness. Delete the test record of W4 with an `Idempotency-Key` header.
  - Expect: Sage Intacct rejects the header, as the docs say. Then delete the record without the header.
  - If different: no code change. Update `docs/rest-api.md`.

### Documents

Create a test invoice with Create From Rows first. Use a reference field such as the document number with the prefix. These items need about 8 calls.

- [ ] **W11. Write test. Decimal values as numbers**
  - Run: Document > Create From Rows, `accounts-receivable/invoice`, one line with `txnAmount` as a JSON number, for example `10.5`.
  - Expect: the node sends `"10.50"` and Sage Intacct accepts it. A GET of the invoice shows the amount `10.50`.
  - If different: change the amount conversion in `nodes/SageIntacct/resources/document/create.ts` and `nodes/SageIntacct/shared/restValues.ts`.
- [ ] **W12. Write test. Correct: reverse date field, copy and state of the copy**
  - Run: Document > Correct on the test invoice, with a Reversal Date. If the sandbox allows it, also on a test bill.
  - Expect: the `reverse` action accepts the date in `reversedDate` (invoice) and `reverseDate` (bill). The node takes the first action field with a name that ends in `Date`. The create accepts the copy with only the writable fields of the model. The new invoice has the default state, not the state of the original.
  - If different: change the date field rule and the copy in `nodes/SageIntacct/resources/document/correct.ts`. Change `docs/documents.md`.
- [ ] **W13. Write test. Create with a transaction definition path**
  - Run: Document > Create From Rows, Object `order-entry/document`, Transaction Definition of the sandbox, one test line.
  - Expect: `POST /objects/order-entry/document::<definition>` creates the document.
  - If different: change the path in `nodes/SageIntacct/resources/document/create.ts`.

### Payments

Create a test customer, a test vendor, two test invoices and one test bill first. Void or reverse each payment and document at the end. These items need about 16 calls.

- [ ] **P3. Write test. AR payment state and bank account reference**
  - Run: Payment > Receive Payment for the test customer, Bank Account By ID, Oldest Open Invoices First, an amount that pays one invoice and a part of the second.
  - Expect: the create accepts `financialEntity.id`. A GET of the payment shows the state `complete`. The header total is the sum of the detail lines.
  - If different: change `nodes/SageIntacct/resources/payment/operations.ts` and `docs/payments.md`.
- [ ] **P4. Write test. AP payment method, bank account reference and submit**
  - Run: Payment > Pay Bills for the test vendor, Payment Method `eft`, Bank Account By ID, Submit After Create on.
  - Expect: the create accepts `financialEntity.entityId` and the payment method. The `submit` response has the new `state`.
  - If different: change the payment methods in `nodes/SageIntacct/resources/payment/description.ts` and the AP body in `nodes/SageIntacct/resources/payment/operations.ts`.
- [ ] **P5. Write test. Overpayment**
  - Run: Payment > Receive Payment with an amount above the open amount of the test invoices, Leftover Amount Keep as Unapplied.
  - Expect: the create accepts `overPaymentAmount`. A GET shows the overpayment amount.
  - If different: change `nodes/SageIntacct/resources/payment/operations.ts` and `docs/payments.md`.
- [ ] **P6. Write test. Two payments for one invoice in one run**
  - Run: Payment > Receive Payment with two input items for the test customer, Oldest Open Invoices First. The first amount pays a part of the oldest test invoice, and the second amount is more than the rest of that invoice.
  - Expect: record if the query of the second item already shows the lower `totalTxnAmountDue` of the invoice. In both cases, the second payment applies only the rest of the invoice, and the sum of the payments on the invoice is not more than its total.
  - If different: change `amountsLeft` and `holdAmounts` in `nodes/SageIntacct/resources/payment/execute.ts`, and `docs/payments.md`.

### Attachments

Create a test folder and a test vendor first (the vendor has an `attachment` field). Use small synthetic files, for example a text file with the content `test`. These items need about 13 calls.

- [ ] **A1. Write test. Base64 data and download**
  - Run: Attachment > Attach File to Record for the test vendor, Folder By ID with the test folder. Then Attachment > Download Attachment Files.
  - Expect: the create accepts the folder ID. The vendor references the attachment by `attachment.id`. The GET of the attachment has the Base64 data of each file, not zipped data. Record if a file has no `data`, so that the node reads it with `GET /objects/company-config/file/<key>`. The downloaded bytes are equal to the uploaded bytes (compare in memory).
  - If different: change `nodes/SageIntacct/resources/attachment/attach.ts` or `nodes/SageIntacct/resources/attachment/download.ts`.
- [ ] **A2. Write test. PATCH of files adds or replaces**
  - Run: Attach File to Record again with **Add to Existing Attachment** on, then download.
  - Expect: the attachment has two files. Record if the PATCH replaces the first file instead.
  - If different: change the PATCH body in `nodes/SageIntacct/resources/attachment/attach.ts` and `docs/attachments.md`.
- [ ] **A3. Write test. File size limits** (optional)
  - Run: attach a synthetic file of 19 MB, then one of 21 MB.
  - Expect: the 19 MB file works. Record the HTTP status and the error code of the 21 MB file.
  - If different: change the size note in `docs/attachments.md`. Add a size check in `nodes/SageIntacct/resources/attachment/attach.ts` if Sage Intacct gives no clear error.
- [ ] **A4. Write test. Link to a record key that does not exist** (3 calls)
  - Run: Attachment > Attach File to Record for the test vendor object, Record By Key with a key that does not exist, Folder By ID with the test folder, Attachment ID with the prefix.
  - Expect: the record update fails with HTTP 4xx, for example 404. The node deletes the new attachment, and a query for the attachment ID finds nothing. Record the status and the error code.
  - If different: change `isRejected` and `deleteAttachment` in `nodes/SageIntacct/resources/attachment/attach.ts`, and `docs/attachments.md`.

### Projects

Create a test template project with two tasks (one parent task and one child task with a predecessor) first. These items need about 12 calls.

- [ ] **J2. Write test. Create From Template**
  - Run: Project Setup > Create From Template, the test template, a new project ID with the prefix, Start Date.
  - Expect: the create accepts `parent.key` and `dependentOn.key` of the new tasks. The new project has the default status. The moved dates keep the format `YYYY-MM-DD`.
  - If different: change `nodes/SageIntacct/resources/projectSetup/create.ts` and `nodes/SageIntacct/resources/projectSetup/template.ts`.
- [ ] **J3. Write test. Task ID scope**
  - Run: Examine the tasks of the new project of J2. They keep the `id` of the template tasks.
  - Expect: Sage Intacct accepts the same task ID in two projects. Record the error if it does not.
  - If different: change the copy of the task `id` in `nodes/SageIntacct/resources/projectSetup/template.ts` and `docs/projects.md`.

## Passive observations

Record these when they occur in any pass. Do not cause them on purpose.

- [ ] **O1. REST HTTP 429**: record if the response has `Retry-After`, and if its value is seconds or a date. Code: `getRetryDelayMs` in `nodes/SageIntacct/transport/common.ts`.
- [ ] **O2. XML throttle**: record the `errorno` and the description of a throttled request. The node looks for `GW-0010` and the text `too many operations`. Code: `isThrottled` in `nodes/SageIntacct/xml/response.ts`.
- [ ] **O3. XML session timeout**: record the authentication error of a session that timed out. Code: `xmlRequest` in `nodes/SageIntacct/transport/xml.ts`.
- [ ] **O4. Write with a gateway error or a lost connection**: when a write fails with HTTP 502, 503 or 504, a connection reset or a timeout, check (without values) if the record exists after the failure. Record the status, the error code and if the write went through. Also record if a sub-request of a composite request ever has `ia::status` 502, 503 or 504. The node marks these errors with `possiblyWritten`. Code: `nodes/SageIntacct/transport/possiblyWritten.ts` and `runComposite` in `nodes/SageIntacct/resources/rest/bulk.ts`. Docs: [Possibly written data](common-concepts.md#possibly-written-data).
