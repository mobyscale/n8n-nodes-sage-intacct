# XML Web Services API

These resources use the **Web Services (XML)** authentication and the **Sage Intacct API (XML Web Services)** credential. See [Credentials](credentials.md).

| Resource            | Use                                                                        |
| ------------------- | -------------------------------------------------------------------------- |
| Record              | Get, create, update and delete records of any object. Read object metadata |
| Query               | Run a query with a filter tree or a legacy query string that you write     |
| Custom XML Function | Send one XML function that you write yourself                              |

## Objects, fields and custom data

The node does not contain a list of objects or fields for the XML API. It reads them from your company at run time:

- The **Object** picker runs the `inspect` function for all objects (`*`). The list shows standard objects and custom objects. You can also enter an object name in **By Name** mode, for example `CUSTOMER` or `SODOCUMENT`.
- Field pickers, filter fields, sort fields, the value lists of the filters and the Create and Update field mapper run the `lookup` function for the selected object. The result includes custom fields.
- The **Field** of a filter condition and of a sort rule has two modes: **From List** (the fields from `lookup`, searchable) and **By Name** (any field name). **Field Names or IDs** is a list, and **Field Names (Comma-Separated)** takes more field names as text. The node uses the fields of both options.
- Field IDs with a dot, for example `DISPLAYCONTACT.EMAIL1`, are nested fields. The node writes them as nested XML elements, for example `<DISPLAYCONTACT><EMAIL1>...</EMAIL1></DISPLAYCONTACT>`.

### API transaction cost

Each `inspect` and `lookup` call is an API transaction. The node keeps the results in memory for 10 minutes for each credential, company, entity, object and document type. A change of the company or the entity in the credential uses a new memory entry. A change to the fields of an object in Sage Intacct can take up to 10 minutes to show in n8n. A restart of n8n clears the memory.

Operations that use the field types (**Convert Types**) or all fields of an object also run `lookup`. The same 10 minute memory applies.

## Record

### Object and Document Type

All Record operations except **List Objects** use the **Object** parameter.

Transaction objects such as `SODOCUMENT` and `PODOCUMENT` have a transaction definition. Enter it in the **Document Type** option (`docparid`). The fields of a transaction object can be different for each document type.

### Get

Reads one record. The **Record** parameter has three modes:

- **From List**: search the records of the object. See [Record picker](#record-picker). The list gives the `RECORDNO`, and the node uses the `read` function.
- **By Record Number**: the `read` function with the `RECORDNO` of the record.
- **By Name or ID**: the `readByName` function with the value of the name or ID field of the object, for example the `CUSTOMERID` of a customer.

The node returns all fields (`*`). Use the **Field Names or IDs** option to return only some fields. If no record is found, the item fails.

### Record picker

The **From List** mode of **Record** (Get) and **Records** (Delete) searches the records of the object with the `query` function:

- The node finds the ID field and the name field of the object in the `lookup` result. The ID field is `<OBJECT>ID`, for example `CUSTOMERID`. The name field is the first of `NAME`, `TITLE` and `DESCRIPTION` that the object has. Each record shows as `Example Customer (C-0001)`.
- The search text matches these fields with `like` and without regard to case. A number also matches `RECORDNO`. When the object has neither field, only a number can match.
- Each page has 50 records. **Each page of the list is one API transaction.** The node keeps each page in memory for 2 minutes for each credential, company, entity, object, document type and search text. The `lookup` call uses the 10 minute memory.

### Get Many

Reads many records. Use **Return All** or **Limit** (default 50). Each page is one API transaction. The **Page Size** option sets the number of records in one page (default 1000, maximum 2000).

The **Entities** parameter reads in many entities of a multi-entity company. See [Across entities](multi-entity.md).

**Filters** holds a list of conditions. The **Match** option sets whether a record must match all conditions or any condition. The default is all conditions.

| Operator                            | Value                           |
| ----------------------------------- | ------------------------------- |
| Equal, Not Equal                    | One value                       |
| Less Than, Less Than or Equal       | One value                       |
| Greater Than, Greater Than or Equal | One value                       |
| Like, Not Like                      | One value. `%` matches any text |
| In, Not In                          | Values separated by commas      |
| Between                             | **Value** and **To Value**      |
| Is Empty, Is Not Empty              | No value                        |

The **Value** of a condition has two modes. **Value** takes the text that you type. **From List** shows the valid values of the field of the same condition from `lookup`, for example the values of `STATUS`, or `true` and `false` for a boolean field. For other fields the list is empty.

Write dates as `YYYY-MM-DD` or `MM/DD/YYYY`. The node converts ISO dates to the Sage Intacct format `MM/DD/YYYY` (and `MM/DD/YYYY HH:MM:SS` for date and time fields). There is no time zone conversion.

The **Filter (JSON)** option takes a filter tree for complex conditions. A record must match the Filters and the Filter (JSON). The tree has these nodes:

```json
{
	"and": [
		{ "field": "STATUS", "op": "equalto", "value": "active" },
		{
			"or": [
				{ "field": "NAME", "op": "like", "value": "Example%" },
				{ "field": "CUSTOMERID", "op": "in", "values": ["C-0001", "C-0002"] }
			]
		},
		{ "field": "WHENMODIFIED", "op": "between", "values": ["01/01/2026", "01/31/2026"] },
		{ "field": "DISPLAYCONTACT.EMAIL1", "op": "isnotnull" }
	]
}
```

Operators: `equalto`, `notequalto`, `lessthan`, `lessthanorequalto`, `greaterthan`, `greaterthanorequalto`, `like`, `notlike` (with `value`), `in`, `notin`, `between` (with `values`), `isnull`, `isnotnull` (no value). An `and` or `or` node needs at least two children.

The **Sort** option sets the order of the records. You can add more than one rule. Match and Sort are in the **Options** of Get Many.

#### API Function

| Function               | Paging                                            | Notes                                                                            |
| ---------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------- |
| Query (default)        | `offset` paging                                   | Supports Sort, Case Insensitive and Show Private. Needs a field list (see below) |
| Read By Query (legacy) | `readByQuery`, then `readMore` with the result ID | No Sort. Returns all fields (`*`) if you do not set fields                       |

The `query` function needs a list of fields. If you do not set the **Field Names or IDs** option, the node runs `lookup` and selects all fields of the object.

Some objects do not support the `query` function, or do not support all of their fields in it. If Sage Intacct rejects a query, set **API Function** to **Read By Query**. The node then converts the filter to the legacy query string, for example `(STATUS = 'active' AND CUSTOMERID IN ('C-0001','C-0002'))`. It escapes backslashes and single quotes in values. The legacy syntax has no "not equal" operator, so the node writes `NOT (FIELD = 'value')`.

Read By Query does not work with **All Entities** or **Selected Entities**. The node stops with an error before it sends a request. The node signs in again for each entity, and the Sage Intacct docs do not confirm that `readMore` works with a result ID of a different sign-in. Use the Query function, or set **Entities** to **Current Entity**.

### Create and Update

**Fields** is a field mapper. It loads the writable fields of the object from `lookup`:

- Required fields of the object are required in Create.
- Update adds `RECORDNO`. The node identifies the record to update by `RECORDNO`, so this field is required.
- Fields with valid values from `lookup` show a dropdown. Reference fields, for example `DEPARTMENTID`, are text fields. The node does not load the records of related objects for the XML API.
- Empty mapper values are not sent. To clear a field, set it to an empty string in **Additional Fields (JSON)**.
- Dates from the date picker are written as `MM/DD/YYYY`, without a time zone conversion. Date and time (`TIMESTAMP`) fields are text fields in the mapper. Write them in the Sage Intacct format.

The **Additional Fields (JSON)** option is an object with more fields. Its values replace mapper values with the same name. Nested objects become nested XML elements. An array becomes repeated elements, for example for transaction lines.

The output of each item is the record that Sage Intacct returns, usually with the `RECORDNO` of the record.

### Create or Update

Creates a record, or updates the record that has the same values in the match fields (upsert).

**Fields** is a field mapper with the fields of Create from `lookup`. Select one or more **Fields to Match On** in the mapper. The default is the ID field of the object, for example `CUSTOMERID`. Set a value for each match field in each item. **Additional Fields (JSON)** and **Document Type** work as in Create.

The node reads the input items in windows of up to 500 match values, for example 500 items with one match field or 250 items with two match fields. For each window, the node:

1. Runs one `query` function that finds the records of all items of the window. With one match field, the filter is one `in` condition with the values of all items. With more match fields, the filter is an `or` of one `and` group for each item. The query selects `RECORDNO` and the match fields. A page has up to 2000 records. Only a query that finds more records needs more pages.
2. Compares the found records with the values of each item. Text values must be the same, also in case. A number value compares as a number, so `100` matches `100.00`. The `query` function does not set `caseinsensitive`, so Sage Intacct compares text with case. The XML docs do not confirm this default for all objects. If the query ignores case, a record with a different case is found but does not match, and the node creates a record.
3. Sends the `create` and `update` functions of the window in XML requests of up to **Batch Size** functions (default 50, maximum 100). See [Bulk and Batch Size](#bulk-and-batch-size). The request has no transaction and `uniqueid=true`. The node maps each result to its item by the control ID.

| Records that match | Function                                                             |
| ------------------ | -------------------------------------------------------------------- |
| None               | `create` with all fields                                             |
| One                | `update` with the `RECORDNO` of the record, without the match fields |
| More than one      | See **If Several Records Match**                                     |

When an item has only match fields, the node does not send an update. The output of the item is the found record with `operation` set to `unchanged`.

The **If Several Records Match** option sets what to do when more than one record matches:

- **Fail the Item** (default): the item fails. The node does not write a record for it.
- **Update All**: the node sends one `update` for each record that matches. The control IDs are `item-<n>-1`, `item-<n>-2` and so on. The item gives one output item for each record. If some updates fail, the item fails, and the error tells how many records the node updated.

The output is the record that Sage Intacct returns, usually with the `RECORDNO`, and the field `operation`: `created` or `updated`.

When two items in the same window have the same match values, the second item goes to the next window. Its query then finds the record that the first item created, and the second item updates it.

A window needs one request with the `query` function, and one request with the write functions for each batch. Sage Intacct counts one API transaction for each function in a request. More than 100 functions, for example with **Update All**, need more requests.

The node does not lock the records. Another process can create a record with the same match values after the query and before the create. Then two records exist, or the create fails when Sage Intacct does not allow a second record with this value. Use match fields that have unique values in Sage Intacct, for example the ID field of the object.

### Delete

**Records** sets the records to delete. Pick one record from the list, or enter the `RECORDNO` of each record in **By Record Numbers** mode. Separate more than one with commas (maximum 100 for each item).

### Bulk and Batch Size

Create, Update, Create or Update and Delete send many input items in one XML request. The **Batch Size** option sets the number of items in one request (default 50, maximum 100). Each request is one API transaction for each function in it.

- The request has no transaction (`transaction="false"`). Each function has its own result. A failed item does not stop the other items of the batch.
- The node sends `uniqueid=true` and keeps the control ID on each try, so Sage Intacct rejects a second copy of the same request. The node sends a write again only after HTTP 429, a refused connection or a DNS error. After a gateway error, a connection reset or a timeout, the items of the request fail, because Sage Intacct possibly wrote the data.
- When the response shows that no function ran, the node sends the request again with a new control ID. This occurs when Sage Intacct throttles the request or all its functions, and when the session fails. A new control ID is safe then, and Sage Intacct does not reject the second request as a copy.
- The node maps each function result to its input item by the control ID. Each output item keeps its paired item.
- With **Continue On Fail**, a failed item returns `error` and `description`. The description holds the Sage Intacct error number and text. Without it, the node stops at the first failed item after it sent all batches.
- The object can be different for each item.

### Get Fields

Returns the field definitions from `lookup`, one item for each field: `id`, `label`, `description`, `required`, `readOnly`, `dataType`, `validValues` and `isCustom` (if Sage Intacct sends it). The **Include Relationships** option adds one item for each relationship with `kind` set to `relationship`.

### List Objects

Returns the objects of the company from `inspect`, one item for each object with `name` and `label`.

### Convert Types

Sage Intacct sends all values as text. With **Convert Types** (default on), the node uses the field types from `lookup`:

| Intacct type                                | n8n value                           |
| ------------------------------------------- | ----------------------------------- |
| INTEGER, DECIMAL, CURRENCY, PERCENT, NUMBER | Number                              |
| BOOLEAN                                     | `true` or `false`                   |
| DATE                                        | `YYYY-MM-DD`                        |
| TIMESTAMP                                   | `YYYY-MM-DDTHH:MM:SS`, no time zone |
| Other                                       | Text                                |

Numbers with more than 15 digits stay text, because they can lose precision. Numbers with a leading zero, for example `0042`, also stay text, because the zero is part of the value. Turn the option off to keep all values as Sage Intacct sends them. This also saves the `lookup` call.

## Query

The **Run** operation is for advanced users. It sends the filter as you write it. The node checks the filter tree, but it does not convert dates or values.

| Parameter | Query function                                                                          | Read By Query function                                                               |
| --------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Filter    | **Filter (JSON)**: a filter tree (see [Get Many](#get-many)). Empty returns all records | **Query**: the query string exactly as Intacct expects it. Empty returns all records |
| Fields    | Separated by commas. `*` runs `lookup` and selects all fields of the object             | Separated by commas, or `*` for all fields                                           |
| Sort      | The **Sort** option                                                                     | Not supported                                                                        |
| Paging    | `offset`                                                                                | `readMore` with the result ID                                                        |

Both functions use **Return All** or **Limit**, and the **Page Size** option (maximum 2000). Each page is one API transaction. Use the **Document Type** option for transaction objects. The **Entities** parameter runs the query in many entities. Only the Query function supports All Entities and Selected Entities. See [Across entities](multi-entity.md).

In a Read By Query string, write dates as `MM/DD/YYYY`, quote text with single quotes and escape a single quote in a value with a backslash, for example `NAME = 'Example\'s Customer'`.

## Custom XML Function

Sends one XML function that you write, for example a `readByQuery` element. n8n adds the function element, the control block and the authentication. Turn on **Write Operation** for functions that change data. A write request has `uniqueid=true`, and it follows the write retry rule of [Bulk and Batch Size](#bulk-and-batch-size).

### Run as One Transaction

Turn on the **Run as One Transaction** option to send more than one function in one request with `transaction="true"`. Write the content of each function one after the other in **Function XML**, for example a `delete` element and then a `create` element:

```xml
<delete><object>GLBATCH</object><keys>1001</keys></delete>
<create><GLBATCH><JOURNAL>GJ</JOURNAL><BATCH_DATE>01/31/2026</BATCH_DATE><BATCH_TITLE>Example</BATCH_TITLE><ENTRIES>...</ENTRIES></GLBATCH></create>
```

- Each root element becomes one function with its own control ID. The functions run in the same order. The maximum is 100 functions.
- If one function fails, Sage Intacct rolls back all functions of the request. The item fails, and the error has the errors of all functions that did not succeed.
- The request is always a write request. It has `uniqueid=true` and follows the write retry rule of [Bulk and Batch Size](#bulk-and-batch-size), also when **Write Operation** is off.
- The node returns one item with `status`, `transaction` and `results`. `results` has one entry for each function, in the same order, with `status`, `function`, and `key` or `data` and `records` when Sage Intacct sends them. **Split Records Into Items** is not used.
- Comments between the functions are dropped. Text between the functions is an error.

The node rejects custom XML that:

- Has more or fewer than one root element (without **Run as One Transaction**), an XML declaration or a DOCTYPE.
- Is a `<function>` or a `<request>` element. Write only the content of the function.
- Contains `<!--n8n:`. The credential uses these placeholders.
- Calls `getAPISession`. The session ID is a credential. The credential gets and keeps the session, so the node does not show it in the output.
