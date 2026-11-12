# REST API

These resources use the **OAuth2** authentication and the **Sage Intacct OAuth2 API** credential. See [Credentials](credentials.md). OAuth2 is the default authentication of the node.

## Resources and objects

| Resource      | Use                                                                           |
| ------------- | ----------------------------------------------------------------------------- |
| A module      | One resource for each module of the REST API, for example Accounts Receivable |
| Attachment    | Attach files to records and download them. See [Attachments](attachments.md)  |
| Custom Object | A custom object of the Platform Services                                      |
| Document      | A standard object with lines. See [Documents](documents.md)                   |
| Payment       | Receive a customer payment or pay vendor bills. See [Payments](payments.md)   |
| Project Setup | Copy a project with its tasks and resources. See [Projects](projects.md)      |
| Service       | A service of the REST API, for example a report. See [Services](#services)    |

Each resource has an **Object** picker with two modes:

- **From List**: for a module, the list shows the standard objects of the module from the catalog. The list does not call the API. For **Custom Object**, the list shows the custom objects of your company. See [Custom objects](#custom-objects). You can search the list by name and by path.
- **By Path**: type the path of any object in the form `<module>/<object>`, for example `accounts-receivable/customer`. Use it for an object that the list does not show, for example a new object or an object of another module. A custom object has a path in the form `platform-apps/nsp::<name>`.

The objects of the list come from a catalog in the package. A script builds the catalog from the public Sage Intacct OpenAPI spec. A new package version updates the catalog for each Sage Intacct release. See [Development](development.md#spec-catalog). [REST objects](rest-objects.md) lists all objects of the catalog with their operations, actions and default fields.

The node checks that a catalog object supports the operation. For example, some objects are read-only. If the object does not support the operation, the item fails with a list of the supported operations. Custom objects and other objects that are not in the catalog allow all operations, because the catalog does not know them.

### Custom objects

The **From List** mode of **Custom Object** reads the list of all objects from the model service, `GET /services/core/model?type=object`, and shows the objects of the `platform-apps` module. This is one API transaction. The node keeps the list in memory for 10 minutes for each credential. In **By Path** mode, type the path in the form `platform-apps/nsp::<name>`. If you type only the name, the node adds `platform-apps/`.

## Fields and custom fields

The catalog does not contain fields, except the default fields and the required create fields. The node reads the fields of an object at run time from the model service, `GET /services/core/model?name=<path>`. The model includes custom fields and the fields of custom objects.

The node writes the fields as dotted paths:

- Fields of the object: `name`, `status`.
- Fields of a group: `audit.createdDateTime`.
- Fields of a reference to another object: `customer.id`, `customer.key`.

Lists of owned objects, for example the lines of an invoice, are not in the field pickers. Use **Additional Fields (JSON)** for them, or the **Document** resource. See [Documents](documents.md).

Each field picker lets you pick a field from the list or type a field name:

- The **Field** of a filter condition and of a sort rule has two modes: **From List** (the fields of the model, searchable) and **By Name** (any field name, for example a field that the model does not show).
- **Additional Field Names or IDs** is a list. **Additional Field Names (Comma-Separated)** takes more field names as text. The node uses the fields of both options.

### API transaction cost of the model

Each model request is an API transaction. The node keeps the model in memory for 10 minutes for each credential and object. A change to the fields of an object in Sage Intacct can take up to 10 minutes to show in n8n. A restart of n8n clears the memory.

These features read the model: the field pickers, the value lists of the filters, the field mapper of Create, Update and Create or Update, **Return All Fields** of Get Many, the record picker and the default fields of objects that are not in the catalog.

## Default fields

Get and Get Many return a small default set of fields for each object. The set comes from the catalog. It starts with `key`, `id` and the name or description field, then `status`, up to six important fields such as dates and totals, `audit.modifiedDateTime` and `href`. [REST objects](rest-objects.md) shows the set for each object.

For an object that is not in the catalog, the default set is `key`, `id`, `name`, `description` and `status`, if the model has them.

Use the options to change the fields:

- **Additional Field Names or IDs** adds fields to the default set. **Additional Field Names (Comma-Separated)** adds more fields as text, for example `creditLimit, customer.id`.
- **Return All Fields** returns all fields. Get reads the full record by key. Get Many reads the model and asks for all its fields.

The query service returns the fields of groups and references with dotted names, for example `"audit.modifiedDateTime": "..."`. A full record from Get by key has nested objects, for example `"audit": { "modifiedDateTime": "..." }`.

## Get

Reads one record. The **Record** parameter has three modes:

- **From List**: search the records of the object. See [Record picker](#record-picker). The list gives the key of the record.
- **By Key**: the key that Sage Intacct assigns to the record. Without **Return All Fields**, the node uses the query service with a filter on `key`. With **Return All Fields**, it sends `GET /objects/<path>/<key>`.
- **By ID**: the value of the ID field of the object, for example a customer ID. The node uses the query service with a filter on `id`. With **Return All Fields**, it first finds the key and then reads the full record. This is two API transactions.

If no record matches, the item fails.

### Record picker

The **From List** mode of **Record** (Get, Update, Delete and Run Action) searches the records of the object with the query service. It shows the name or description of each record with its ID, for example `Example Customer (C-0001)`, and sorts by that field.

- The search text matches the first of the fields `name`, `description` and `title` that the object has, and the `id` field, with `$contains` and without regard to case. A number also matches the `key`.
- For a catalog object, the node knows the fields from the catalog. For another object, it reads the model (see [API transaction cost of the model](#api-transaction-cost-of-the-model)).
- Each page has 50 records. **Each page of the list is one API transaction.** The node keeps each page in memory for 2 minutes for each credential, object and search text.

In a workflow that reads the record from the input items, use **By Key** or **By ID** with an expression.

## Get Many

Reads records with the query service, `POST /services/core/query`. Use **Return All** or **Limit** (default 50). The node pages with `start` and `size` and follows `ia::meta.next`. With **Return All**, each page has 4000 records, the maximum of the service. Each page is one API transaction.

The **Entities** parameter reads in many entities of a multi-entity company. See [Across entities](multi-entity.md).

### Filters

**Filters** holds a list of conditions. The **Match** option sets whether a record must match all conditions (`and`) or any condition (`or`). The default is all conditions. The **Filter Expression** option replaces Match. It combines the conditions by their position, from 1, for example `(1 and 2) or 3`.

| Operator                            | Spec operator                   | Value                                       |
| ----------------------------------- | ------------------------------- | ------------------------------------------- |
| Equal, Not Equal                    | `$eq`, `$ne`                    | One value. `true` and `false` are booleans  |
| Less Than, Less Than or Equal       | `$lt`, `$lte`                   | One value                                   |
| Greater Than, Greater Than or Equal | `$gt`, `$gte`                   | One value                                   |
| In, Not In                          | `$in`, `$notIn`                 | Values separated by commas, or a JSON array |
| Between, Not Between                | `$between`, `$notBetween`       | Two values separated by a comma             |
| Contains, Does Not Contain          | `$contains`, `$notContains`     | One value. Not for date fields              |
| Starts With, Does Not Start With    | `$startsWith`, `$notStartsWith` | One value. Not for date fields              |
| Ends With, Does Not End With        | `$endsWith`, `$notEndsWith`     | One value. Not for date fields              |
| Has                                 | `$has`                          | One value of an array field                 |

The **Value** of a condition has two modes. **Value** takes the text that you type. **From List** shows the valid values of the field of the same condition: the values of a field with a list of values in the model, for example `status`, or `true` and `false` for a boolean field. For other fields the list is empty. The list uses the model that the node keeps in memory.

Write dates as `YYYY-MM-DD`. Date filters also accept the relative values of the spec, for example `today`, `currentMonth` or `priorYear`. The **As Of Date** option sets the date for these values.

The **Filter (JSON)** option replaces the Filters. Use the format of the query service:

```json
{
	"filters": [{ "$eq": { "status": "active" } }, { "$gt": { "totalDue": "1000" } }],
	"filterExpression": "1 and 2"
}
```

An array of filter conditions without `filterExpression` is also valid. The service then uses `and`. The object can also have `filterParameters`. The options in the next table replace the same parameters of the JSON.

### Sort and options

The **Sort** option sets the order with a field and a direction. More rules give a second and third order. Match, Sort and the options in the next table are in the **Options** of Get Many.

| Option                   | Spec parameter                             | Default |
| ------------------------ | ------------------------------------------ | ------- |
| As Of Date               | `filterParameters.asOfDate`                | Today   |
| Case Sensitive           | `filterParameters.caseSensitiveComparison` | On      |
| Include Hierarchy Fields | `filterParameters.includeHierarchyFields`  | Off     |
| Include Private          | `filterParameters.includePrivate`          | Off     |

**Include Private** reads records of private entities when you query from the top level of a multi-entity company.

## Create and Update

**Fields** is a field mapper. The node reads the fields from the model:

- Read-only fields are not in the list. For Update, fields that cannot change after create are also not in the list, for example `id`.
- Required fields come from the catalog, because the model service does not tell them. A required reference, for example `customer`, marks its `id` field.
- Fields with a list of values show a dropdown.
- With the **Load Reference Values** option (default on), the ID field of a dimension reference shows a dropdown with the values of the dimension, for example `department.id`. See [Reference values](#reference-values).
- Date fields show a date picker. The node sends them as `YYYY-MM-DD`. Date and time fields are text fields.
- Dotted field names become nested objects. `customer.id` with the value `C-0001` becomes `{ "customer": { "id": "C-0001" } }`.
- Empty values are not sent.

The **Additional Fields (JSON)** option holds more fields as a JSON object. The values merge over the mapper values. Nested objects merge, and arrays and other values replace. Use it for lines and other lists:

```json
{ "lines": [{ "glAccount": { "id": "10.100" }, "txnAmount": "10.00" }] }
```

Update needs the **Record**: pick it from the list or enter its key (**By Key**). It sends `PATCH /objects/<path>/<key>`. Create sends `POST /objects/<path>`.

The output is the reference that the API returns: `key`, `id` and `href`. The **Return Full Record** option reads the full record after the write. This is one more API transaction for each record.

### Reference values

With the **Load Reference Values** option, the field mapper shows a dropdown for the ID field of a reference to a dimension, for example `department.id` or `dimensions.location.id`:

- The dimensions are department, location and class, and the dimensions that `GET /services/company-config/dimensions/list` returns, also user-defined dimensions. The node reads this list only when the object has a reference that is not a department, location or class.
- The node reads up to 200 records of each dimension object with one query. A dimension with more records stays a text field. The dropdown shows the name and the ID of each record.
- Each query and the dimension list are one API transaction. The node keeps the results in memory for 10 minutes for each credential and object.
- Turn off **Load Reference Values** to save these transactions. The option changes only the field mapper. The node sends the same request.

## Create or Update

Creates a record, or updates the record that has the same values in the match fields (upsert).

**Fields** is a field mapper with the fields of Create. Select one or more **Fields to Match On** in the mapper. The default is `id`. You can match on each field with one value, for example `id`, `name` or a reference field such as `customer.id`. Set a value for each match field in each item. The other features of the Create mapper also apply, for example **Additional Fields (JSON)** and **Load Reference Values**.

The node reads the input items in windows of up to 500 match values, for example 500 items with one match field or 250 items with two match fields. For each window, the node:

1. Sends one query to the query service, `POST /services/core/query`, that finds the records of all items of the window. With one match field, the filter is one `$in` condition with the values of all items. With more match fields, the filter has one group of `$eq` conditions for each item, for example `(1 and 2) or (3 and 4)`. A query page has up to 4000 records. Only a query that finds more records needs more pages.
2. Compares the found records with the values of each item. Text values must be the same, also in case. Numbers compare as numbers. The query sends `filterParameters.caseSensitiveComparison` set to true, so it uses the same rule as the node.
3. Sends the creates and the updates of the window in composite requests of up to **Batch Size** sub-requests (default and maximum 10). See [Bulk writes with composite requests](#bulk-writes-with-composite-requests). Each write has its own `Idempotency-Key`.

| Records that match | Request                                                                     |
| ------------------ | --------------------------------------------------------------------------- |
| None               | `POST /objects/<path>` with all fields                                      |
| One                | `PATCH /objects/<path>/<key>` with the fields, but without the match fields |
| More than one      | See **If Several Records Match**                                            |

The update does not send the match fields, because the record already has these values. Some match fields, for example `id`, cannot change after create. When an item has only match fields, the node does not send an update. The output of the item is the found record with `operation` set to `unchanged`.

The **If Several Records Match** option sets what to do when more than one record matches:

- **Fail the Item** (default): the item fails. The node does not write a record for it.
- **Update All**: the node updates each record that matches. The item gives one output item for each record. If some updates fail, the item fails, and the error tells how many records the node updated. With **Return Full Record**, an update that succeeded counts as updated also when the read of its full record fails. The error then also tells how many updated records the node could not read.

The output is the reference that the API returns (`key`, `id` and `href`) with the field `operation`: `created` or `updated`. With **Return Full Record**, the node reads the full record after the write and adds `operation`.

When two items in the same window have the same match values, the second item goes to the next window. Its query then finds the record that the first item created, and the second item updates it.

### API calls and conditions

A window of 500 items with one match field needs 1 query and 50 composite requests of 10 items. **Update All**, a failed sub-request and **Return Full Record** can add composite requests.

The node does not lock the records. Another process can create a record with the same match values after the query and before the create. Then two records exist, or the create fails when Sage Intacct does not allow a second record with this value. Use match fields that have unique values in Sage Intacct, for example the ID field of the object.

## Delete

Deletes the **Record**: pick it from the list or enter its key (**By Key**). It sends `DELETE /objects/<path>/<key>`. The output is `{ "deleted": true, "key": "<key>" }`.

## Run Action

Runs a workflow action of an object, for example `submit`, `approve` or `reverse`. It sends `POST /workflows/<module>/<object>/<action>`.

- The **Action** picker lists the actions of the object from the catalog. It does not call the API. For an object that is not in the catalog, use **By Name** and type the action name, for example `submit`.
- **Record** is the record to run the action on. Pick it from the list or enter its key. The node sends it as the `key` field of the request. All actions of the catalog have this field. A `key` in **Additional Fields (JSON)** replaces it.
- **Action Fields** is a field mapper with the request fields of the action from the catalog. At first it shows only the required fields. Add other fields from the list. The mapper does not show the `key` field. Fields with a name that ends in `Date` show a date picker, and the node sends them as `YYYY-MM-DD`.
- The **Additional Fields (JSON)** option merges more request fields over the action fields.

The output is the result that the API returns.

## Bulk writes with composite requests

Create, Update, Create or Update and Delete send the input items in composite requests, `POST /services/core/composite`. The **Batch Size** option sets the number of items in one composite request. The default and the maximum is 10, because the composite service takes from 2 to 10 sub-requests. A batch of one item goes as a normal request. Set Batch Size to 1 to send one request for each item.

The composite service runs the sub-requests in order. It stops at the first failed sub-request and skips the others. It does not roll back the sub-requests that were done before. The node gives the error to the failed item and sends the skipped items again in the next composite request. Each item has its own output with `pairedItem`. With **Continue On Fail**, a failed item gives an error item and the other items continue. Without Continue On Fail, the node stops with the first error in input order, but the other items in the same run can already be written. When a composite request with a write fails with a gateway error or a lost connection, Sage Intacct possibly wrote its items. The error of each item then says so. See [Possibly written data](common-concepts.md#possibly-written-data).

With **Return Full Record**, the node reads the written records in more composite requests.

The Sage Intacct docs do not say whether a composite request counts as one API transaction or as one for each sub-request. Look at the API usage of your company to find out.

## Services

The **Service** resource has one operation, **Call**. It calls a service of the REST API, for example a report, the query service or the composite service. [REST objects](rest-objects.md#services) lists all services with their query parameters and body fields.

- The **Service** picker lists the services of the catalog. The name comes from the path, for example **Reports: General Ledger Trial Balance** for `POST /services/reports/general-ledger/trial-balance`. The picker does not call the API. The catalog does not have the session service `GET /services/core/session/id`, because its result is a credential.
- **Query Parameters** is a field mapper with the query parameters of the service from the catalog. It shows only for services that have query parameters. At first it shows only the required parameters. Add other parameters from the list. A GET service sends them in the URL.
- **Service Fields** is a field mapper with the top-level fields of the request body from the catalog. It shows only for POST services. At first it shows only the required fields. Add other fields from the list. Fields with a list of values show a dropdown. Fields with a name that ends in `Date` show a date picker, and the node sends them as `YYYY-MM-DD`. Object fields, for example `parameters` of a report, take a JSON object.
- The **Additional Fields (JSON)** option merges more body fields over the service fields. Nested objects merge, and arrays and other values replace. For a service that takes a list, for example the composite service, enter a JSON array. A JSON array cannot merge with service fields.

### Output

| Response                           | Output                                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `ia::result` is a list             | One item for each entry. With **Split Results Into Items** off, one item with `ia::result` and `ia::meta` |
| `ia::result` is an object          | One item with the object                                                                                  |
| An empty response, for example 204 | One item `{ "success": true }`                                                                            |
| A file, for example an export      | One item with the file in the binary field of **Put Output File in Field** (default `data`)               |

The node drops `ia::meta` when it splits a list, and for an object result. For an object result, `ia::meta` holds only the counts of the one request. For a list, `ia::meta` holds the total count and the paging values, for example `next`. Turn off **Split Results Into Items** when you need them.

A POST service request has an `Idempotency-Key`. The node sends it again only after HTTP 429, a refused connection or a DNS error. The query service only reads data, so it does not need a key, and the node also sends it again after a gateway or network error. See [Retries and Idempotency-Key](#retries-and-idempotency-key).

### Reports and Wait for Completion

A report service, for example **Reports: General Ledger Trial Balance**, starts a report job. The response has the `reportId` and the status `submitted`. The report runs later. The **Reports: Status** service returns the status, and **Reports: Download** returns the file of a report that Sage Intacct stores.

The **Wait for Completion** option shows for the report services and for **Reports: Stored Reports**. When it is on, the node:

1. Calls `GET /services/reports/status` with the `reportId`, `outputType` and `outputLocation` of the response. The first check is after 2 seconds. The delay doubles after each check, up to 30 seconds.
2. Stops when the status is `completed`, `failed` or `canceled`.
3. Downloads a completed report with `outputLocation` `intacct` from `GET /services/reports/download`. The output item has the final status in the JSON and the file in the binary field. Turn off **Download Report** to get only the final status.

A report with the status `failed` or `canceled`, and a report in cloud storage, give the final status. When the **Max Wait Time (Minutes)** (default 5) is over, the item fails. The error message has the report ID, so you can check the status later with the **Reports: Status** service.

Each status check is one API transaction. A report that runs for 5 minutes needs about 13 checks. The download is one more transaction.

The bulk service (`POST /services/bulk/job/create`) has no Wait for Completion option. Its request needs a job file upload, and the node sends only JSON. Use **Bulk: Job Status** to check a bulk job.

## Retries and Idempotency-Key

The wait time before a retry grows with each try. The node uses the `Retry-After` header when Sage Intacct sends it. After 5 retries, the item fails.

The node sends a request again only when a second try cannot write the data two times:

| Request                                                                                                   | HTTP 429 | Connection refused or DNS error | Gateway error (502, 503, 504) or other network error |
| --------------------------------------------------------------------------------------------------------- | -------- | ------------------------------- | ---------------------------------------------------- |
| GET, for example Get, the model service and the report status                                             | Retry    | Retry                           | Retry                                                |
| DELETE                                                                                                    | Retry    | Retry                           | Retry                                                |
| POST of the query service, and a composite request with only GET and DELETE                               | Retry    | Retry                           | Retry                                                |
| POST and PATCH writes: Create, Update, Create or Update, Run Action, composite requests and POST services | Retry    | Retry                           | No retry, the item fails                             |

A write fails at once after a gateway error, a connection reset or a timeout. In these cases Sage Intacct possibly got the request and wrote the data. Before you run the item again, make sure that the record does not exist yet. After HTTP 429, a refused connection or a DNS error, Sage Intacct surely did not get the request, so the node sends it again.

For each POST and PATCH write, the node makes one random `Idempotency-Key` (a UUID). It sends the same key on each try of that request. Sage Intacct keeps the response of a key for a period of time. When a request arrives with a key that it knows, Sage Intacct returns the first response again and does not write the data again.

In a composite request, each POST and PATCH sub-request has its own key in its `headers`. The composite request also has a key. When the node sends skipped items again in the next composite request, each item keeps its key, because its body does not change. When you call the composite service with the **Service** resource, add the `Idempotency-Key` to the `headers` of each write sub-request yourself.

Rules of the Sage Intacct REST API for the header:

- Use it only for POST and PATCH. Sage Intacct rejects it on GET and DELETE. The node does not send it there.
- A key must have fewer than 256 characters. The node uses a UUID.
- A key goes with one request body. A second request with the same key and a different body fails with HTTP 409.
- A cached response has the header `x-ia-idempotency-cached-date`.

## API transactions

| Action                          | API transactions                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------------- |
| Get                             | 1. Get by ID with Return All Fields: 2                                              |
| Get Many                        | 1 for each page                                                                     |
| Create, Update, Delete          | 1 for each composite request or single request                                      |
| Create or Update                | 1 query for each window of 500 match values, and 1 composite request for each batch |
| Return Full Record              | 1 more for each composite request or record                                         |
| Run Action                      | 1                                                                                   |
| Model of an object              | 1 for each credential and object every 10 minutes                                   |
| Object picker of a module       | 0. It uses the catalog                                                              |
| Custom object list              | 1 for each credential every 10 minutes                                              |
| Record picker (From List)       | 1 for each page and search text every 2 minutes                                     |
| Field and value lists           | 0 more. They use the model                                                          |
| Reference values of the mapper  | 1 for each dimension object every 10 minutes                                        |
| Dimension list of the mapper    | 1 for each credential every 10 minutes                                              |
| Action picker and action fields | 0. They use the catalog                                                             |
| Service call                    | 1                                                                                   |
| Wait for Completion             | 1 for each status check, 1 for the download                                         |
| Service picker and mappers      | 0. They use the catalog                                                             |
