# Changelog

## 2026.4.0

The first release. It is built against Sage Intacct 2026 R4.

### Package

- Layout: the top level shows only the required parameters, and Filters, Return All and Limit of Get Many. Sort and Match are options of Get Many. Additional Fields (JSON) is an option of Create, Update, Run Action and Service. The same applies to the XML Record and Query resources.

- Project scaffold with the n8n node CLI configuration.
- Credentials: Sage Intacct OAuth2 API (REST) and Sage Intacct API (XML Web Services).
- The XML credential sends requests only to `https` URLs on `intacct.com`. It rejects a different Endpoint URL and ignores a different session endpoint from `getAPISession`.
- Transports: REST transport and XML transport. Both limit concurrent requests and retry throttled requests.
- A network error keeps only its message, error code and HTTP status. It does not keep the request, so the error cannot show the passwords of an XML request. A node error keeps its item index.
- XML layer: request writer, response parser and error handling.
- CI: lint, build, n8n Cloud scan and unit tests. A publish workflow with npm provenance. The publish workflow runs the unit tests, the build and the n8n Cloud scan before it publishes.
- The package contains only the bundled nodes and credentials, their source maps, the codex files and the icons. The source maps do not contain the source code.
- Spec catalog: a script builds a catalog of the standard REST objects, actions and services from the public OpenAPI spec.
- The catalog lists the query parameters and body fields of each service. The REST object reference page lists the services.
- The catalog also lists the required create fields of each object.
- Docs: a script builds the REST object reference page from the catalog.
- Docs: Common concepts has a retry table for both APIs that matches the code, and a warning about the n8n **Retry On Fail** setting with write operations. The open "later release" notes are replaced with the details and links. Other fixes: the Entity Type names Location ID and Client ID, the escape example of Read By Query, the **Field Names or IDs** option name of Record Get and Get Many, and the link to the Query resource in the trigger page.
- Get Many of the REST API and the XML API: the Limit must be a whole number of 1 or more. Other values give an error before the node sends a request.
- A JS Date value in a date field (field mappers and As Of Date) gives its local date. Before, the node used the UTC date, so a date could move one day.
- A record with a field named `json` stays a record in the output. Before, the node read it as an n8n item.
- The node and the trigger share one set of helpers for values, Filter (JSON), caches, concurrency limits, batch sizes and constants. The behavior does not change.
- Unused code is removed: the REST Create, Update and Delete handlers for one item (these operations always use the bulk path), and helpers that only tests used.
- Across entities: the **Entities** parameter of REST Get Many, Document Get Many, XML Record Get Many and Query Run reads in the current entity (default), in all active entities, or in selected entities, one entity after the other. Each item gets `entityId`, and `entityName` with All Entities. Return All and Limit apply to each entity. **Skip Entities With Errors** adds a summary item with an `errors` array. REST requests send the `X-IA-API-Param-Entity` header. XML requests sign in to the entity with the login block and `locationid`, so the credential must sign in at the top level. The list of entities is one API transaction, kept for 10 minutes. Discovery and record picker caches are kept for each entity. See [Across entities](docs/multi-entity.md).
- Across entities: Selected Entities compares the entity IDs without regard to case. `e100` and `E100` are one entity, and the node reads it one time with the first spelling.
- When n8n gives no credential ID, the concurrency limits and the caches use a key for the node, the credential type and the credential name. Before, all such credentials shared the key `default`, so two REST credentials could share cached data.
- Docs: a manual test checklist lists the API details that the public docs do not confirm. For each item it gives the operation, the expected result, the call budget and the file to change. It is for a later integration run that the maintainer approves. See [Manual test checklist](docs/manual-test-checklist.md).
- A write that fails with HTTP 502, 503 or 504, a connection reset or a timeout has an error description that starts with `Sage Intacct may have done this write. Check before you run the item again.` With Continue On Fail, the error item has `possiblyWritten: true`. This applies to both APIs, to all items of a composite request that fails in this way, and to a write sub-request with HTTP 502, 503 or 504. Correct, Receive Payment, Pay Bills, Attach File to Record and Create From Template say which step possibly ran. A partial Create or Update error with Update All keeps the marker. Create From Template lists such tasks and resources in `uncertainTasks` and `uncertainResources`, not in `failedTasks` and `failedResources`. See [Possibly written data](docs/common-concepts.md#possibly-written-data).

### REST API

- OAuth2 is the first and default authentication of the node.
- One resource for each REST module, plus Custom Object.
- The Object picker is a resource locator. **From List** searches the catalog objects of the module by name and path, without an API call. **By Path** takes any object path. Custom Object lists the custom objects of the company from the model service (one API transaction every 10 minutes). Any Object is removed, because By Path covers it. The node description is much smaller, because it no longer holds one object list for each module.
- The Action picker of Run Action is a resource locator: the catalog actions of the object, or an action name that you type.
- The record of Get, Update, Delete and Run Action is a resource locator. **From List** searches the records of the object by name and ID with the query service, 50 for each page. Each page is one API transaction, and the node keeps it for 2 minutes. Get also has **By ID** and replaces the Get By parameter. Run Action sends the record as the `key` field, so the action field mapper no longer shows `key`.
- The field of a filter condition and of a sort rule is a resource locator: the fields of the model, or a field name that you type. The value of a filter condition can come from a list of the valid values of the field (enum values, or true and false). The list reads the field of the same condition. Typed values stay possible.
- Get and Get Many have an **Additional Field Names (Comma-Separated)** option next to the field list.
- Create and Update have a **Load Reference Values** option (default on). The field mapper shows the values of department, location, class and other dimensions with up to 200 records. Each dimension object is one API transaction every 10 minutes.
- Operations: Create, Delete, Get, Get Many, Run Action and Update. The node checks the operation against the catalog.
- Fields come from the model service at run time, also custom fields. The node keeps each model for 10 minutes.
- Get and Get Many return a default field set for each object. Additional fields and Return All Fields change the set.
- Get Many uses the query service with paging, filters with all documented operators, a filter expression, Filter (JSON), sort and filter parameters.
- The options of Get Many are in alphabetical order, as in all other option collections.
- Get Many and the trigger read Filter (JSON) with the same rules. It can have `filters`, `filterExpression` and `filterParameters`. Other keys give an error. In Get Many, the options replace the same `filterParameters` of the JSON.
- Create and Update use a field mapper. Dotted names become nested objects, and Additional Fields (JSON) merges over the values.
- Run Action runs the workflow actions of the catalog with a field mapper for the action fields.
- The field mappers of Run Action and Service show only the required fields at first, as in Create and Update. Add the other fields from the list.
- Create, Update and Delete send up to 10 items in one composite request. Skipped items go again in the next request.
- Service resource: Call runs a service of the catalog with field mappers for the query parameters and the body. Report services can wait for completion and download the report.
- A file name in Content-Disposition with a bad percent encoding stays as the server sent it. Before, the item failed.
- REST writes (POST and PATCH) send an `Idempotency-Key` header with one key for all tries. Each write sub-request of a composite request has its own key, and a skipped item keeps its key when the node sends it again.
- REST writes go again only after HTTP 429, a refused connection or a DNS error. After a gateway error, a connection reset or a timeout, the item fails, because Sage Intacct possibly wrote the data.
- Create or Update (upsert): the field mapper uses the upsert mode, and you select the fields to match on (default `id`). For each batch, one query finds the records that match. Then the node sends the creates and the updates in composite requests. The **If Several Records Match** option fails the item or updates all records. The output has `operation` set to `created`, `updated` or `unchanged`.
- Create or Update sends `caseSensitiveComparison: true` in its match query. The query then uses the same text comparison as the node, which compares text with case.
- Create or Update with Update All and Return Full Record: an update that succeeded counts as updated when only the read of its full record fails. The error tells how many records the node updated and how many of them it could not read.
- Create or Update (REST and XML) finds the matching records with one query for up to 500 match values, not one query for each batch. The writes still go in batches of the Batch Size. This saves query calls for large inputs.
- The catalog lists the lines of header objects: the line field, the line object and the field of a line with the key of its header, for example `lines`, `accounts-receivable/invoice-line` and `invoice.key`. Journal entry lines also have their debit and credit fields. The REST object page has a **Lines** column.
- Document resource: Get reads a document with its lines by key or by ID. Get Many reads the headers with the filters of REST Get Many and the lines of each page of headers with one query. See [Documents](docs/documents.md).
- Document resource: Create From Rows creates one document for each group of input rows, with one line for each row. The header comes from the first row of each document. The options can check the debits, the credits and the accounts of journal entries before any create. Continue On Fail applies to each document.
- Document resource: Correct reverses a posted document with its `reverse` action and creates a corrected copy with the changes of Additional Fields (JSON). When the create fails after the reverse, the error gives the key of the reversed original.
- Payment resource: **Receive Payment** creates an AR payment for a customer, and **Pay Bills** creates an AP payment to a vendor. One query reads the open invoices or bills. The node applies the amount to the oldest open documents first, or to the documents and amounts that you select. Then one POST creates the payment with one detail line for each document. Pay Bills can run the `submit` action after the create. The node does all money sums in whole cents and rounds amounts to two decimals. A leftover amount fails the item, or Receive Payment keeps it as an overpayment. See [Payments](docs/payments.md).
- Attachment resource: Attach File to Record uploads the binary file of an item in a new attachment and links it to a record with `attachment.id`, or adds it to the attachment that the record has. Create Folder If Missing creates the attachment folder. When the record update fails, the error gives the key of the attachment. Download Attachment Files gives one item with binary data for each file of an attachment. See [Attachments](docs/attachments.md).
- Project Setup resource: Create From Template copies a project with its tasks and project resources. It creates parent tasks and predecessor tasks before the tasks that reference them, and it can move all dates to a new start date. The output lists the tasks and resources that failed, and the project and the other records stay. See [Projects](docs/projects.md).
- Payment resource: two items of one run for the same customer or vendor do not apply the same open amount. The node keeps the open amount that each document has left after each payment of the run and uses the lower of this amount and the amount of the query. A create that surely failed gives the amount back.
- Payment resource: Additional Fields (JSON) cannot set `paymentDetails`, `details` or `overPaymentAmount`. These fields come from the applied amounts. The item fails before the query.
- Document resource: Create From Rows reads the models of the header object and the line object, and sends each `decimal-precision-2` field as text with two decimals, rounded half away from zero. Validate Journal Entry adds the rounded amounts in whole cents.
- Attachment resource: when Sage Intacct rejects the link of a new attachment to the record with HTTP 4xx, for example for a wrong record key, the node deletes the new attachment and says so. When the delete fails, the error gives the attachment key.
- Project Setup resource: a task that references itself as its parent or predecessor gets no such reference. A task that Sage Intacct created without a key is in `uncertainTasks`. A task below a reference loop names the task in the loop or below it in its error.

### XML Web Services API

- Record resource for any object, also custom objects: Get, Get Many, Create, Update, Delete, Get Fields and List Objects.
- Objects and fields come from `inspect` and `lookup` at run time. The node keeps the results for 10 minutes for each credential, company and entity.
- Convert Types keeps a number field value with a leading zero, for example `0042`, as text. Only `0` and `0.x` values become numbers.
- Get Many uses the `query` function with offset paging, or the legacy `readByQuery` function with `readMore`.
- The record of Record Get is a resource locator with **From List**, **By Record Number** and **By Name or ID**. It replaces the Get By parameter. The records of Delete are a resource locator with **From List** and **By Record Numbers**, which still takes more than one number. The list searches the ID and name fields from `lookup` with the `query` function. Each page is one API transaction, and the node keeps it for 2 minutes.
- The field of a filter condition and of a sort rule is a resource locator: the fields from `lookup`, or a field name that you type. The value of a filter condition can come from the valid values of the field. Get and Get Many have a **Field Names (Comma-Separated)** option next to the field list.
- Create, Update and Delete send many input items in one XML request. The Batch Size option sets the number.
- Record Create or Update (upsert): the field mapper uses the upsert mode with the fields from `lookup`, and the ID field of the object is the default match field. For each batch, one `query` function finds the records that match. Then the node sends the `create` and `update` functions in one XML request. The options and the output are the same as in the REST API.
- Query resource: run the `query` function with a filter tree, or `readByQuery` with a query string that you write.
- Any authentication failure of a request with the session gets one more try with the login block. The node then uses the login block for that credential for 30 minutes, not until a restart.
- When the response shows that no function ran (throttled, or a failed session), the next try has a new control ID, so `uniqueid=true` does not reject it.
- XML credentials of the same company share one concurrency limit. The lowest Max Concurrent Requests of these credentials applies.
- Custom XML Function: the **Run as One Transaction** option sends one or more functions in one request with `transaction="true"`. If one function fails, Sage Intacct rolls back all functions, and the item fails with the errors of all failed functions. The request always uses the write retry rule. The node returns one item with the result of each function. See [Run as One Transaction](docs/xml-api.md#run-as-one-transaction).
- Custom XML Function rejects `getAPISession`. The catalog does not list the REST session service `services/core/session/id`. A session ID is a credential and must not go to the node output.
- Record Get Many and Query Run stop with an error when Read By Query runs with All Entities or Selected Entities. The node signs in again for each entity, and the docs do not confirm that `readMore` works after a new sign-in. The Query function and Current Entity do not change.

### Trigger

- Sage Intacct Trigger: a polling trigger for created, or created or updated, records of one object. It uses the REST query service or the XML `query` function, and keeps a timestamp mark from Sage Intacct.
- The REST object list of the trigger shows only objects with the audit timestamp field of the event. The catalog lists these fields for each object.
- The REST object of the trigger is one resource locator without a Module parameter. **From List** searches the catalog objects of all modules. **By Path** takes the path of any other object, for example a custom object.
- The trigger skips records with an empty timestamp in the first poll and in manual mode. The object path uses the same check as the REST resources.
