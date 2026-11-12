# Common concepts

These rules apply to all operations of the **Sage Intacct** node.

## APIs used

The node uses the REST API first. It uses the XML Web Services API for what the REST API does not cover, for example any object, queries and custom XML functions. Each operation states which API it uses.

Details follow in a later release.

## API transactions and cost

Each call to Sage Intacct counts as an API transaction for your company. Your Sage Intacct contract can set a limit or a cost for these transactions. Keep the number of calls low.

The node keeps the results of discovery calls (for example the list of fields of an object) for a short time. This reduces the number of calls.

## Concurrency and retries

Sage Intacct limits the number of requests for each company. The credential has a **Max Concurrent Requests** option. The node does not start more requests than this number.

The node counts the requests in one n8n process. Each n8n process, for example each worker in queue mode, has its own count. The REST API and the XML API have different counts. XML credentials of the same company share one count. The lowest **Max Concurrent Requests** of these credentials applies.

When Sage Intacct throttles a request, the node waits and tries again. The wait time grows with each try. After the last try, the node returns the error.

The node also tries again after a gateway error (HTTP 502, 503 or 504) or a network error, but only when a second try cannot write the data two times:

- REST API: reads, queries and deletes are safe. A POST or PATCH write goes again only after HTTP 429, a refused connection or a DNS error, because then Sage Intacct surely did not get it. After a gateway error, a connection reset or a timeout, the item fails, because Sage Intacct possibly wrote the data. Each write has an `Idempotency-Key` header with one key for all tries of the request. See [REST API](rest-api.md#retries-and-idempotency-key).
- XML API: the node does not send a write again after a network error. Writes use `uniqueid=true` and a stable control ID, so Sage Intacct rejects a second copy of the same request. See [XML Web Services API](xml-api.md).

## Custom fields and objects

Custom fields and objects are different in each company. The node finds them at run time. This package contains no custom names. Use the field and object pickers, or enter the name.

Details follow in a later release.

## Dates and numbers

n8n uses ISO dates, for example `2026-04-30`. The XML Web Services API uses the format `MM/DD/YYYY`. The node converts the dates for you where the API needs a different format.

Details follow in a later release.

## Paging

Get Many operations have the options **Return All** and **Limit**. The Limit must be a whole number of 1 or more. With **Return All**, the node reads all pages. Each page is one API transaction.

Details follow in a later release.
