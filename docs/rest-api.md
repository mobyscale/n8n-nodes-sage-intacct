# REST API

These resources use the **OAuth2** authentication and the **Sage Intacct OAuth2 API** credential. See [Credentials](credentials.md). OAuth2 is the default authentication of the node.

## Resources and objects

| Resource      | Use                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------- |
| A module      | One resource for each module of the REST API, for example Accounts Receivable            |
| Custom Object | A custom object of the Platform Services. You type its path                              |
| Any Object    | An object that the module lists do not show, for example a new object. You type its path |

Each module resource has an **Object** picker. The picker lists the standard objects of the module with their descriptions. [REST objects](rest-objects.md) lists all objects with their operations, actions and default fields.

The objects come from a catalog in the package. A script builds the catalog from the public Sage Intacct OpenAPI spec. A new package version updates the catalog for each Sage Intacct release. See [Development](development.md#spec-catalog).

For **Custom Object**, type the path in the form `platform-apps/nsp::<name>`. If you type only the name, the node adds `platform-apps/`. For **Any Object**, type the path in the form `<module>/<object>`, for example `accounts-receivable/customer`.

The node checks that the selected catalog object supports the operation. For example, some objects are read-only. If the object does not support the operation, the item fails with a list of the supported operations. Custom Object and Any Object allow all operations, because the catalog does not know them.

## Fields and custom fields

The catalog does not contain fields, except the default fields and the required create fields. The node reads the fields of an object at run time from the model service, `GET /services/core/model?name=<path>`. The model includes custom fields and the fields of custom objects.

The node writes the fields as dotted paths:

- Fields of the object: `name`, `status`.
- Fields of a group: `audit.createdDateTime`.
- Fields of a reference to another object: `customer.id`, `customer.key`.

Lists of owned objects, for example the lines of an invoice, are not in the field pickers. Use **Additional Fields (JSON)** for them.

### API transaction cost of the model

Each model request is an API transaction. The node keeps the model in memory for 10 minutes for each credential and object. A change to the fields of an object in Sage Intacct can take up to 10 minutes to show in n8n. A restart of n8n clears the memory.

These features read the model: the field pickers, the Create and Update field mapper, **Return All Fields** of Get Many, and the default fields of Custom Object and Any Object.

## Default fields

Get and Get Many return a small default set of fields for each object. The set comes from the catalog. It starts with `key`, `id` and the name or description field, then `status`, up to six important fields such as dates and totals, `audit.modifiedDateTime` and `href`. [REST objects](rest-objects.md) shows the set for each object.

For Custom Object and Any Object, the default set is `key`, `id`, `name`, `description` and `status`, if the model has them.

Use the options to change the fields:

- **Additional Field Names or IDs** adds fields to the default set. You can also use an expression with a comma-separated list, for example `creditLimit, customer.id`.
- **Return All Fields** returns all fields. Get reads the full record by key. Get Many reads the model and asks for all its fields.

The query service returns the fields of groups and references with dotted names, for example `"audit.modifiedDateTime": "..."`. A full record from Get by key has nested objects, for example `"audit": { "modifiedDateTime": "..." }`.

## Get

Reads one record:

- **Key**: the key that Sage Intacct assigns to the record. Without **Return All Fields**, the node uses the query service with a filter on `key`. With **Return All Fields**, it sends `GET /objects/<path>/<key>`.
- **ID**: the value of the ID field of the object, for example a customer ID. The node uses the query service with a filter on `id`. With **Return All Fields**, it first finds the key and then reads the full record. This is two API transactions.

If no record matches, the item fails.

## Get Many

Reads records with the query service, `POST /services/core/query`. Use **Return All** or **Limit** (default 50). The node pages with `start` and `size` and follows `ia::meta.next`. With **Return All**, each page has 4000 records, the maximum of the service. Each page is one API transaction.

### Filters

**Filters** holds a list of conditions. **Match** sets whether a record must match all conditions (`and`) or any condition (`or`). The **Filter Expression** option replaces Match. It combines the conditions by their position, from 1, for example `(1 and 2) or 3`.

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

Write dates as `YYYY-MM-DD`. Date filters also accept the relative values of the spec, for example `today`, `currentMonth` or `priorYear`. The **As Of Date** option sets the date for these values.

The **Filter (JSON)** option replaces the Filters. Use the format of the query service:

```json
{
	"filters": [{ "$eq": { "status": "active" } }, { "$gt": { "totalDue": "1000" } }],
	"filterExpression": "1 and 2"
}
```

An array of filter conditions without `filterExpression` is also valid. The service then uses `and`.

### Sort and options

**Sort** sets the order with a field and a direction. More rules give a second and third order.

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
- Date fields show a date picker. The node sends them as `YYYY-MM-DD`. Date and time fields are text fields.
- Dotted field names become nested objects. `customer.id` with the value `C-0001` becomes `{ "customer": { "id": "C-0001" } }`.
- Empty values are not sent.

**Additional Fields (JSON)** holds more fields as a JSON object. The values merge over the mapper values. Nested objects merge, and arrays and other values replace. Use it for lines and other lists:

```json
{ "lines": [{ "glAccount": { "id": "10.100" }, "txnAmount": "10.00" }] }
```

Update needs the **Key** of the record. It sends `PATCH /objects/<path>/<key>`. Create sends `POST /objects/<path>`.

The output is the reference that the API returns: `key`, `id` and `href`. The **Return Full Record** option reads the full record after the write. This is one more API transaction for each record.

## Delete

Deletes the record with the **Key**. It sends `DELETE /objects/<path>/<key>`. The output is `{ "deleted": true, "key": "<key>" }`.

## Run Action

Runs a workflow action of an object, for example `submit`, `approve` or `reverse`. It sends `POST /workflows/<module>/<object>/<action>`.

- The **Action** picker lists the actions of the object from the catalog. It does not call the API. For Custom Object and Any Object, type the action name with an expression.
- **Action Fields** is a field mapper with the request fields of the action from the catalog. Most actions need the `key` of the record. Fields with a name that ends in `Date` show a date picker, and the node sends them as `YYYY-MM-DD`.
- **Additional Fields (JSON)** merges more request fields over the action fields.

The output is the result that the API returns.

## Bulk writes with composite requests

Create, Update and Delete send the input items in composite requests, `POST /services/core/composite`. The **Batch Size** option sets the number of items in one composite request. The default and the maximum is 10, because the composite service takes from 2 to 10 sub-requests. A batch of one item goes as a normal request. Set Batch Size to 1 to send one request for each item.

The composite service runs the sub-requests in order. It stops at the first failed sub-request and skips the others. It does not roll back the sub-requests that were done before. The node gives the error to the failed item and sends the skipped items again in the next composite request. Each item has its own output with `pairedItem`. With **Continue On Fail**, a failed item gives an error item and the other items continue. Without Continue On Fail, the node stops with the first error in input order, but the other items in the same run can already be written.

With **Return Full Record**, the node reads the written records in more composite requests.

The Sage Intacct docs do not say whether a composite request counts as one API transaction or as one for each sub-request. Look at the API usage of your company to find out.

## API transactions

| Action                          | API transactions                                  |
| ------------------------------- | ------------------------------------------------- |
| Get                             | 1. Get by ID with Return All Fields: 2            |
| Get Many                        | 1 for each page                                   |
| Create, Update, Delete          | 1 for each composite request or single request    |
| Return Full Record              | 1 more for each composite request or record       |
| Run Action                      | 1                                                 |
| Model of an object              | 1 for each credential and object every 10 minutes |
| Action picker and action fields | 0. They use the catalog                           |
