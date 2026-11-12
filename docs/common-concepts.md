# Common concepts

These rules apply to all operations of the **Sage Intacct** node.

## APIs used

The node uses the REST API first. It uses the XML Web Services API for what the REST API does not cover, for example any object, queries and custom XML functions. Each operation states which API it uses.

The **Authentication** parameter selects the API. **OAuth2** shows the REST resources. See [REST API](rest-api.md). **Web Services (XML)** shows the Record, Query and Custom XML Function resources. See [XML Web Services API](xml-api.md). The trigger supports both APIs. See [Trigger](trigger.md).

## Parameters and pickers

The node shows the required parameters of an operation at the top level, and the Filters, Return All and Limit of Get Many. Optional parameters, for example Sort, Match and **Additional Fields (JSON)**, are in the **Options** of the operation.

You can pick each value from a list or type it. Objects, records, actions and the fields of filter and sort rules have a **From List** mode and a mode for the name, path, key or ID. Lists that call Sage Intacct say so in their hint, because each call is an API transaction.

## API transactions and cost

Each call to Sage Intacct counts as an API transaction for your company. Your Sage Intacct contract can set a limit or a cost for these transactions. Keep the number of calls low.

The node keeps the results of discovery calls (for example the list of fields of an object) for a short time. This reduces the number of calls.

## Concurrency and retries

Sage Intacct limits the number of requests for each company. The credential has a **Max Concurrent Requests** option. The node does not start more requests than this number.

The node counts the requests in one n8n process. Each n8n process, for example each worker in queue mode, has its own count. The REST API and the XML API have different counts. XML credentials of the same company share one count. The lowest **Max Concurrent Requests** of these credentials applies.

The count and the cached discovery data use the ID of the credential as their key. When n8n gives no credential ID, the key is for the node, the credential type and the credential name. Two credentials without an ID then never share cached data. XML credentials of the same company still share one count.

When Sage Intacct throttles a request (HTTP 429), the node waits and tries again. The wait time grows with each try. The node uses the `Retry-After` header when Sage Intacct sends it. After 5 retries, the node returns the error.

The node also tries again after a gateway error (HTTP 502, 503 or 504) or a network error, but only when a second try cannot write the data two times:

| Request                                                                                  | HTTP 429, refused connection, DNS error | HTTP 502, 503, 504 | Connection reset, timeout, broken connection |
| ---------------------------------------------------------------------------------------- | --------------------------------------- | ------------------ | -------------------------------------------- |
| REST read, query service, DELETE                                                         | Retry                                   | Retry              | Retry                                        |
| REST POST or PATCH write, or a composite request with a write                            | Retry                                   | No retry           | No retry                                     |
| XML read, for example Get, Get Many, Query                                               | Retry                                   | Retry              | Retry                                        |
| XML write: Create, Update, Create or Update, Delete, Custom XML with **Write Operation** | Retry                                   | No retry           | No retry                                     |

After HTTP 429, a refused connection or a DNS error, Sage Intacct surely did not get the request. After a gateway error, a connection reset or a timeout, Sage Intacct possibly wrote the data, so a write fails at once. Before you run the item again, make sure that the record does not exist yet.

### Possibly written data

When a write fails in a way that Sage Intacct possibly did it, the error description starts with `Sage Intacct may have done this write. Check before you run the item again.` This applies to a write that fails with HTTP 502, 503 or 504, a connection reset, a timeout or a broken connection. It also applies to all items of a composite request that fails in this way, and to a write sub-request of a composite request that fails with HTTP 502, 503 or 504. With **Continue On Fail**, the error item also has `possiblyWritten: true`. Use an IF node on this field to send these items to a manual check.

Operations with more than one write say which step possibly ran, for example Correct, Receive Payment, Pay Bills, Attach File to Record and Create From Template. See the pages of these resources.

- REST API: each POST or PATCH write has an `Idempotency-Key` header with one key for all tries of the request. Each write sub-request of a composite request has its own key. See [REST API](rest-api.md#retries-and-idempotency-key).
- XML API: a write request has `uniqueid=true` and keeps its control ID on each try, so Sage Intacct rejects a second copy of the same request. When the response shows that no function ran (Sage Intacct throttled the request, or the session failed), the next try has a new control ID. See [XML Web Services API](xml-api.md#bulk-and-batch-size).

### Retry On Fail

The n8n node setting **Retry On Fail** runs the full node again for all input items. Do not use it with Create, Update, Create or Update, Delete, Run Action, write services or Custom XML with **Write Operation**. The items that the first run wrote go to Sage Intacct again, and the second run can create duplicates. The node already tries throttled requests again by itself. Use **Continue On Fail** and handle the failed items in the workflow instead.

## Custom fields and objects

Custom fields and objects are different in each company. The node finds them at run time. This package contains no custom names. Use the field and object pickers, or enter the name.

- REST API: the **Custom Object** resource lists the custom objects of your company, or takes the path of a custom object. The field pickers and the field mappers read the object model from `services/core/model`. The model includes custom fields. See [REST API](rest-api.md#fields-and-custom-fields).
- XML API: the object picker runs `inspect`, and the field pickers and the field mapper run `lookup`. Both include custom objects and custom fields. See [XML Web Services API](xml-api.md#objects-fields-and-custom-data).

## Dates and numbers

n8n uses ISO dates, for example `2026-04-30`. The XML Web Services API uses the format `MM/DD/YYYY`. The node converts the dates for you where the API needs a different format.

- REST API: date fields of the field mappers and the **As Of Date** option send `YYYY-MM-DD`. Date and time fields are text.
- XML API: date fields of the field mapper send `MM/DD/YYYY`. In the Filters of Record Get Many, values in `YYYY-MM-DD` become `MM/DD/YYYY`. The Query resource sends its filter as you write it. With **Convert Types**, the node returns numbers, booleans and ISO dates. See [Convert Types](xml-api.md#convert-types).
- A date from a date picker or a JS Date gives the date that n8n shows. The node does not move it to UTC.

## Paging

Get Many operations have the options **Return All** and **Limit**. The Limit must be a whole number of 1 or more. With **Return All**, the node reads all pages. Each page is one API transaction.

- REST API: the query service returns up to 4000 records in one page. See [Get Many](rest-api.md#get-many).
- XML API: the **Page Size** option sets the records in one page, up to 2000. See [Get Many](xml-api.md#get-many).

## Across entities

In a multi-entity company, the **Entities** parameter of Get Many and Query runs the same read in all entities or in the entities that you select. The node adds `entityId` to each item. **Return All** and **Limit** apply to each entity. **All Entities** costs 1 call to list the entities, then 1 or more calls for each entity. The credential must sign in at the top level. See [Across entities](multi-entity.md).
