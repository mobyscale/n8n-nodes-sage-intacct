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

## API transactions

| Action                                    | API transactions                                                                 |
| ----------------------------------------- | -------------------------------------------------------------------------------- |
| Get by key                                | 1                                                                                |
| Get by ID                                 | 2: one query for the key, then the GET                                           |
| Get when the response has no lines        | 2 more: the line model (kept for 10 minutes) and one line query                  |
| Get Many                                  | 1 for each page of headers, and 1 line query for each page of up to 4000 headers |
| Line query with more than 4000 lines      | 1 more for each 4000 lines                                                       |
| Return All Fields, Return All Line Fields | 1 for the model of the header or the line object every 10 minutes                |
| Object picker                             | 0. It uses the catalog                                                           |
