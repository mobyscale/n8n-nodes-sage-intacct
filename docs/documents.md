# Documents

The **Document** resource reads and writes header objects together with their lines, for example an invoice and its invoice lines. It uses the **OAuth2** authentication and the REST API. See [REST API](rest-api.md) for the rules that all REST resources share, for example fields, filters, retries and the `Idempotency-Key`.

## Objects with lines

The **Object** picker has two modes:

- **From List**: the standard objects with lines from the catalog, for example **Accounts Receivable: Invoice**, **Accounts Payable: Bill** and **General Ledger: Journal entry**. The list does not call the API.
- **By Path**: the path of the header object, for example `accounts-receivable/invoice`. The object must be a catalog object with lines. Custom objects are not supported.

The catalog knows three facts about the lines of each object. [REST objects](rest-objects.md) shows the line field and the line object in the **Lines** column.

| Fact         | Example for an invoice             | Use                                                           |
| ------------ | ---------------------------------- | ------------------------------------------------------------- |
| Line field   | `lines`                            | The array field of the header that holds the lines            |
| Line object  | `accounts-receivable/invoice-line` | The object of the lines, for the line queries and line fields |
| Header field | `invoice.key`                      | The field of a line with the key of its header                |

Some examples:

| Object                         | Line field | Line object                         | Header field          |
| ------------------------------ | ---------- | ----------------------------------- | --------------------- |
| `accounts-receivable/invoice`  | `lines`    | `accounts-receivable/invoice-line`  | `invoice.key`         |
| `accounts-payable/bill`        | `lines`    | `accounts-payable/bill-line`        | `bill.key`            |
| `general-ledger/journal-entry` | `lines`    | `general-ledger/journal-entry-line` | `journalEntry.key`    |
| `order-entry/document`         | `lines`    | `order-entry/document-line`         | `documentHeader.key`  |
| `purchasing/document`          | `lines`    | `purchasing/document-line`          | `documentHeader.key`  |
| `time/timesheet`               | `lines`    | `time/timesheet-line`               | `timesheet.key`       |
| `expenses/employee-expense`    | `lines`    | `expenses/employee-expense-line`    | `employeeExpense.key` |
| `accounts-receivable/advance`  | `items`    | `accounts-receivable/advance-line`  | `arAdvance.key`       |

## Get

Reads one document with its lines. The **Record** parameter has three modes: **From List**, **By Key** and **By ID**. They work as in [REST Get](rest-api.md#get).

The node sends `GET /objects/<path>/<key>`. The response has the full header and its lines. If the response has no line list, the node reads the lines with a query of the line object with a filter on the header field, for example `invoice.key`. This query returns all fields of the line model.

## Get Many

Reads documents with the query service. The headers use the same **Filters**, **Return All**, **Limit** and **Options** as [REST Get Many](rest-api.md#get-many). Then the node reads the lines of the headers with one query of the line object for each page of headers. The query has an `$in` filter on the header field with the keys of the headers. The node puts the lines of each header under the line field, for example `lines`. A header without lines gets an empty list.

The lines have the default fields of the line object and the header field. These options change the line fields:

- **Line Field Names (Comma-Separated)** adds fields to the lines.
- **Return All Line Fields** returns all fields of the line model. The node reads the model of the line object, which is one API transaction every 10 minutes.

The query service returns the fields of groups and references with dotted names, for example `"invoice.key": "6"`.

The **Entities** parameter reads the documents and their lines in many entities. See [Across entities](multi-entity.md).

## Create From Rows

Creates documents from input rows. Each input item is one line. Rows with the same **Group By** value become one document. The node sends each document with one POST request, with the lines in the line field.

| Parameter     | Use                                                                                                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Object        | The header object, for example `accounts-receivable/invoice`                                                                                   |
| Group By      | An expression that gives the document of each row, for example `{{ $json.invoiceNumber }}`. The documents have the order of their first rows   |
| Header Fields | A field mapper with the fields of the header object, without the line field. The node takes the values from the **first** row of each document |
| Line Fields   | A field mapper with the fields of the line object, without the reference to the header. The node takes the values from each row                |

The field mappers work as the Create field mapper of the module resources. See [Create and Update](rest-api.md#create-and-update). The required fields come from the catalog. For example, an invoice line requires `glAccount.id` and `txnAmount`. Each mapper reads the model of its object (one API transaction every 10 minutes).

For example, these three rows give two invoices. The first invoice has two lines:

| invoiceNumber | customerId | glAccount | amount |
| ------------- | ---------- | --------- | ------ |
| INV-1         | C-0001     | 10.100    | 10.00  |
| INV-1         | C-0001     | 10.200    | 20.00  |
| INV-2         | C-0002     | 10.100    | 5.00   |

With **Group By** `{{ $json.invoiceNumber }}`, the header field `customer.id` set to `{{ $json.customerId }}`, and the line fields `glAccount.id` and `txnAmount` set to `{{ $json.glAccount }}` and `{{ $json.amount }}`, the body of the first invoice is:

```json
{
	"customer": { "id": "C-0001" },
	"lines": [
		{ "glAccount": { "id": "10.100" }, "txnAmount": "10.00" },
		{ "glAccount": { "id": "10.200" }, "txnAmount": "20.00" }
	]
}
```

### Options

| Option                          | Use                                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Additional Header Fields (JSON) | More header fields as a JSON object. The value of the first row of each document merges over the Header Fields      |
| Additional Line Fields (JSON)   | More line fields as a JSON object. The value of each row merges over the Line Fields                                |
| Batch Size                      | The number of documents in one composite request, from 1 to 10. The default is 10                                   |
| Check Accounts Exist            | Checks that the accounts of the lines exist. Only for objects with debit and credit lines                           |
| Load Reference Values           | The field mappers show the values of dimension references. See [Reference values](rest-api.md#reference-values)     |
| Output                          | **One Item per Document** (default) or **One Item per Row**                                                         |
| Transaction Definition          | The transaction definition of an order entry, purchasing or inventory control document, for example `Sales Invoice` |
| Validate Journal Entry          | Checks that the debits and the credits of each document are equal. Only for objects with debit and credit lines     |

Nested objects of the JSON options merge with the mapper values. Arrays and other values replace them. The node always sets the line field to the lines of the rows, also when **Additional Header Fields (JSON)** has a line field.

### Amounts

The node reads the models of the header object and the line object (one API transaction for each model every 10 minutes). The REST API sends amounts as text with two decimals (format `decimal-precision-2`). For each field with this format, the node sends a number or a number text as text with two decimals, rounded half away from zero. For example, `10` becomes `"10.00"`, `10.005` becomes `"10.01"`, and the result of `0.1 + 0.2` in an expression becomes `"0.30"`. This applies to the mapper values and to the JSON options. A value that is not a number does not change, and Sage Intacct gives its error for it.

### Transaction definitions

Order entry, purchasing and inventory control documents, for example `order-entry/document`, have no create request of their own. The REST API creates them with the transaction definition in the path, for example `POST /objects/order-entry/document::Sales%20Invoice`. Set the **Transaction Definition** option for these objects. Without it, the documents fail.

### Journal entry checks

The checks run before the node creates the first document. A document that fails a check is not created. All other documents continue.

The checks are for objects with debit and credit lines: `general-ledger/journal-entry` and `general-ledger/recurring-journal-entry`. For other objects, the checks give an error.

- **Validate Journal Entry**: each line must have `txnType` with the value `debit` or `credit` and a number in `txnAmount`. The sum of the debit amounts must be equal to the sum of the credit amounts. The node rounds each amount to two decimals, as it sends it, and adds the amounts in whole cents, so the sums are exact.
- **Check Accounts Exist**: the node reads the general ledger accounts of all lines with one query of `general-ledger/account` with an `$in` filter on `id`, for each 4000 accounts. A document with an account in `glAccount.id` that the query does not return fails. Lines that set the account by key are not checked.

### Output and errors

- **One Item per Document**: one item for each document with the result of the create request, for example `key` and `href`. Its `pairedItem` lists all rows of the document.
- **One Item per Row**: one item for each row with the result of its document.

**Continue On Fail** applies to each document. When a check or the create request of a document fails, each row of the document gives an error item with its own `pairedItem`. The other documents continue. Without Continue On Fail, the node stops with the first error in the order of the rows, but other documents of the same run can already be created. When Sage Intacct possibly created a document, each of its rows gives `possiblyWritten: true`. See [Possibly written data](common-concepts.md#possibly-written-data).

The node sends the documents in composite requests, as Create of the module resources does. A failed document does not stop the others, and the node sends the skipped documents again. See [Bulk writes with composite requests](rest-api.md#bulk-writes-with-composite-requests).

## Correct

Corrects a posted document: the node reverses the original and creates a new document from a copy of it with your changes. Use it for objects with lines, a `reverse` action and Create, for example `accounts-receivable/invoice`, `accounts-payable/bill`, `accounts-payable/adjustment`, `cash-management/deposit` and `expenses/employee-expense`. [REST objects](rest-objects.md) lists the actions of each object.

| Parameter                | Use                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Record                   | The posted document. **From List**, **By Key** or **By ID**                                                                                                               |
| Reversal Date            | The date of the reversal. The node sends it in the date field of the action, for example `reversedDate` of an invoice or `reverseDate` of a bill. Most objects require it |
| Additional Fields (JSON) | An option. Changes for the new document as a JSON object, for example `{"invoiceDate": "2026-02-15"}`                                                                     |

The node does these steps:

1. It reads the original with `GET /objects/<path>/<key>`, with its lines.
2. It reads the models of the header object and the line object. The node keeps them for 10 minutes.
3. It builds the copy. The copy has only the writable fields of the model. The node removes the read-only fields, `key`, `id`, `href`, `state`, the audit fields and empty values. Each line keeps its writable fields, without its `key`, `id` and the reference to the header, for example `invoice`. Lists in the lines, for example tax entries, are not in the copy.
4. It merges **Additional Fields (JSON)** over the copy. Nested objects merge. Arrays replace, so a `lines` array replaces all lines.
5. It runs the `reverse` action with `POST /workflows/<path>/reverse` and the key of the original.
6. It creates the new document with `POST /objects/<path>`.

The output is `{ "reversedKey": "6", "newKey": "9", "newHref": "/objects/accounts-receivable/invoice/9" }`, and `newId` when the API returns it.

The new document does not get the `state` of the original, because a state such as `paid` is not valid for a new document. Sage Intacct uses the default state of the object. Set the state in **Additional Fields (JSON)** if you need a different one. Fields such as a document number are copied. Change them in **Additional Fields (JSON)** when Sage Intacct requires a unique value.

### Partial failure

The node does steps 1 to 4 before the reverse. If one of them fails, the original does not change.

If the create fails after the reverse, the original is already reversed. The item fails with the message `The original document (key <key>) is already reversed, but the node could not create the new document`, and the error description gives the key of the original. Do not run the item again, because the original is already reversed. Fix the cause, then create the new document with the **Create** operation of the module resource or with **Create From Rows**.

If the create fails with a gateway error or a lost connection, Sage Intacct possibly created the new document. The message then is `The original document (key <key>) is already reversed, and Sage Intacct possibly created the new document`. Look for the new document in Sage Intacct before you create it. When the reverse request fails in this way, the original is possibly reversed. Check the original before you run the item again. See [Possibly written data](common-concepts.md#possibly-written-data).

## API transactions

| Action                                    | API transactions                                                                                                                             |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Get by key                                | 1                                                                                                                                            |
| Get by ID                                 | 2: one query for the key, then the GET                                                                                                       |
| Get when the response has no lines        | 2 more: the line model (kept for 10 minutes) and one line query                                                                              |
| Get Many                                  | 1 for each page of headers, and 1 line query for each page of up to 4000 headers                                                             |
| Line query with more than 4000 lines      | 1 more for each 4000 lines                                                                                                                   |
| Return All Fields, Return All Line Fields | 1 for the model of the header or the line object every 10 minutes                                                                            |
| Create From Rows                          | 1 for each composite request of up to 10 documents. A batch of one document is 1 request. 1 more for each of the two models every 10 minutes |
| Check Accounts Exist                      | 1 more for each 4000 accounts                                                                                                                |
| Header Fields and Line Fields mappers     | 1 for the model of each object every 10 minutes                                                                                              |
| Correct                                   | 3: GET, reverse and create. 1 more for each of the two models every 10 minutes, and 1 more for By ID                                         |
| Object picker                             | 0. It uses the catalog                                                                                                                       |
