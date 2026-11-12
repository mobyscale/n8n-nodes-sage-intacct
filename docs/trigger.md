# Sage Intacct Trigger

The **Sage Intacct Trigger** is a polling trigger. It starts the workflow when records of one object are created, or created or updated. It works without a public URL.

## Events

| Event                     | REST API timestamp field | XML API timestamp field |
| ------------------------- | ------------------------ | ----------------------- |
| Record Created            | `audit.createdDateTime`  | `WHENCREATED`           |
| Record Created or Updated | `audit.modifiedDateTime` | `WHENMODIFIED`          |

Each output item is one record. A record that changes two times between two polls starts the workflow one time, with its last state. The trigger does not detect deleted records.

## Authentication and object

| Authentication             | Credential                          | Object                                                                     |
| -------------------------- | ----------------------------------- | -------------------------------------------------------------------------- |
| OAuth2 (REST), the default | Sage Intacct OAuth2 API             | **Module** and **Object** from the catalog, or **Any Object (Enter Path)** |
| Web Services (XML)         | Sage Intacct API (XML Web Services) | **Object** from the list of your company, or by name                       |

### REST API

- **Module** and **Object** show the standard objects of the catalog, for example **Accounts Receivable** and **Customer** (`accounts-receivable/customer`). The list shows only the objects that have the timestamp field of the event in the public OpenAPI spec (`audit.createdDateTime` or `audit.modifiedDateTime`). Some objects, for example line and setup objects, do not have them. A module without such objects is not in the Module list.
- **Any Object (Enter Path)** is the last entry of the **Module** list. It shows **Object Path**. Enter the path of an object that is not in the catalog, for example a custom object. Custom objects have a path in the form `platform-apps/nsp::<object name>`. The `/services/core/model` service shows the path.
- The trigger uses the query service (`POST /services/core/query`). It reads the `key` field, the default fields of the catalog object and the timestamp field. Use **Additional Fields** for more fields, separated by commas. For an object path that is not in the catalog, the trigger reads only `key`, the timestamp field and the Additional Fields.
- The object must have the `audit` timestamp fields. If an object does not have them, Sage Intacct returns an error. If the spec does not show the fields of an object, but your company has them, use **Any Object (Enter Path)** with the path of the object.

### XML API

- The **Object** picker runs the `inspect` function. The list also shows custom objects. See [XML Web Services API](xml-api.md).
- The trigger uses the `query` function. The key field is `RECORDNO`. The object must have `RECORDNO`, `WHENCREATED` and `WHENMODIFIED`. Most standard and custom objects have them.
- **Fields** sets the fields to return, separated by commas. When it is empty, the trigger runs `lookup` and returns all fields. The trigger always adds `RECORDNO` and the timestamp field.
- **Document Type** sets the transaction definition (`docparid`) of a transaction object, for example `SODOCUMENT`.
- **Convert Types** (default on) converts numbers, booleans and dates with the field types from `lookup`, as in the Record resource. The trigger reads the timestamp before the conversion.

## Options

| Option               | API  | Description                                                                                        |
| -------------------- | ---- | -------------------------------------------------------------------------------------------------- |
| Additional Fields    | REST | More fields to return, separated by commas                                                         |
| Convert Types        | XML  | Convert values with the field types from `lookup`. Default on                                      |
| Document Type        | XML  | The `docparid` of a transaction object                                                             |
| Fields               | XML  | The fields to return, separated by commas. Empty returns all fields                                |
| Filter (JSON)        | Both | More conditions. A record must match them too. See [Filter (JSON)](#filter-json)                   |
| Max Records per Poll | Both | The maximum number of records for one poll (default 1000). The next poll returns the other records |

### Filter (JSON)

The trigger joins your filter and its timestamp filter with AND. Your filter also applies to the first poll and to manual mode.

REST API: an array of query service filters, or an object with `filters`, `filterExpression` and `filterParameters`:

```json
{
	"filters": [{ "$eq": { "status": "active" } }, { "$gt": { "totalDue": "1000" } }],
	"filterExpression": "1 or 2",
	"filterParameters": { "includePrivate": true }
}
```

The timestamp filter is filter number 1. The trigger moves the numbers in your `filterExpression` up by one. The example above becomes `1 and (2 or 3)`.

XML API: a filter tree, as in the Filter (JSON) option of [Record Get Many](xml-api.md#get-many) and in the [Query resource](xml-api.md#query):

```json
{ "field": "STATUS", "op": "equalto", "value": "active" }
```

## How the mark works

The trigger keeps a mark in the static data of the workflow:

- `mark`: the timestamp of the last record that the trigger returned. The trigger keeps the text exactly as Sage Intacct returned it.
- `seenKeys`: the keys of the records with that timestamp that the trigger already returned.

Each poll:

1. The trigger reads the records with a timestamp at or after the mark. Sage Intacct sorts them by timestamp, then by key, in ascending order.
2. The trigger skips the records that have the mark timestamp and a key in `seenKeys`.
3. It returns the other records, up to **Max Records per Poll**.
4. The new mark is the timestamp of the last record that it returned. `seenKeys` holds the keys of the returned records with that timestamp. When the mark does not change, the trigger adds the new keys to the old list.

When there are no new records, the poll returns no items and the mark does not change.

If you change the authentication, the object, the document type or the event, the trigger starts again as after a new activation.

### First activation

The first poll after activation returns no items. It reads the newest record and saves its timestamp as the mark. It also saves the keys of all records with that timestamp. So old records do not start the workflow. Only records that are created or changed after that poll start it. The trigger ignores records with an empty timestamp. Manual mode also ignores them.

If the object has no records, the trigger saves an empty mark. The next poll then returns all records, up to Max Records per Poll.

The mark always comes from Sage Intacct. The trigger never uses the clock of the n8n server.

### Manual mode

When you click **Fetch Test Event**, the trigger returns the newest record. It does not change the mark.

### Ties

Many records can have the same timestamp, for example after an import. The timestamp filter is "at or after the mark", so the trigger reads the records with the mark timestamp again. It uses `seenKeys` to skip the records that it already returned. So no record is lost and no record comes two times.

The trigger keeps at most 10,000 keys. If more than 10,000 records have the same timestamp, the trigger cannot keep all keys. It then reads only records after the mark ("after", not "at or after"). Records with that timestamp that the trigger did not return yet are lost. This can occur only when more than 10,000 records have the same timestamp.

The first poll reads at most 10,000 keys at the newest timestamp. If more records have the newest timestamp, the next poll can return some old records.

### Time zones

- REST API: timestamps are ISO 8601 values with an offset, for example `2026-04-30T10:00:00Z`. The trigger compares them as points in time. A value without an offset is read as UTC.
- XML API: timestamps have the form `MM/DD/YYYY HH:MM:SS` without a time zone. The trigger does not convert them. It compares them as text in the order year, month, day, hour, minute, second. It sends the mark back to Sage Intacct as the same text.

The trigger does not depend on the time zone of the n8n server or of the Sage Intacct user.

## Max Records per Poll

The trigger reads pages until it has Max Records per Poll new records, or until there are no more records. The next poll returns the other records. The REST page size is at most 4,000, and the XML page size at most 2,000.

A large first run, for example after an empty mark, can take many polls. Set a higher value to read more records in one poll. Each record becomes one workflow item, so a high value makes large executions.

## API transaction cost

Each poll sends one or more requests to Sage Intacct. Each request is one API transaction:

- One query for each page. A poll with no new records needs one query.
- XML API: `lookup` for all fields or for Convert Types. The node keeps the result for 10 minutes.

Choose a sensible poll interval. A poll each minute is 1,440 or more transactions each day for each trigger. A poll each 15 minutes or each hour is enough for most workflows. Set the interval in the **Poll Times** of the node.
