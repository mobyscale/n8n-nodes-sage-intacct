# Attachments

The **Attachment** resource uploads files to Sage Intacct and links them to records, for example a scanned bill. It also downloads the files of an attachment. It uses the **OAuth2** authentication and the REST API. See [REST API](rest-api.md) for the rules that all REST resources share, for example retries and the `Idempotency-Key`.

## Attachments, files and folders

| Object                      | Use                                                                         |
| --------------------------- | --------------------------------------------------------------------------- |
| `company-config/attachment` | A container with one or more files. Each attachment is in a folder          |
| `company-config/file`       | One file of an attachment. The API creates files only through an attachment |
| `company-config/folder`     | A folder of attachments. The folder must exist before the attachment        |

A record has one attachment at most. It references the attachment in its `attachment` field, for example `{ "attachment": { "id": "ATT-0001" } }`. The node sets `attachment.id`, as the examples of the public API docs do.

The API sends the file content as Base64 text in the `data` field of a file. The `name` field has the file name with the extension.

### File size

The Sage Intacct Help Center gives a limit of 20 MB for each file. The REST API docs give no limit. The node reads the full file into memory and sends it in one JSON request. The Base64 text is about one third larger than the file.

## Attach File to Record

Uploads the file of the input item and links it to a record.

| Parameter          | Use                                                                                                                                       |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Object             | The object of the record. **From List** shows the standard objects with an `attachment` field. **By Path** takes the path of an object    |
| Record             | The record. **From List**, **By Key** or **By ID**. By ID finds the key with one query                                                    |
| Input Binary Field | The binary field of the input item with the file. The default is `data`                                                                   |
| Folder             | The folder of a new attachment. **From List** and **By Key** send the key of the folder. **By ID** sends the folder ID, which is its name |

The **Object** list shows the objects of the public OpenAPI spec that have a writable `attachment` reference and an update request, for example `accounts-payable/bill`, `accounts-receivable/invoice`, `general-ledger/journal-entry`, `accounts-receivable/customer`, `accounts-payable/vendor`, `projects/project` and `time/timesheet`. A standard object that is not in the list fails. An object that the catalog does not know, for example a custom object, is allowed.

### Options

| Option                     | Use                                                                                                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add to Existing Attachment | When the record has an attachment, the node adds the file to it and does not create an attachment. The node reads the record first. When the record has none, it creates one |
| Attachment Description     | The `description` of a new attachment                                                                                                                                        |
| Attachment ID              | The unique `id` of a new attachment. The default is the file name                                                                                                            |
| Attachment Name            | The `name` of a new attachment. The default is the file name                                                                                                                 |
| Create Folder If Missing   | Only for **Folder** in the **By ID** mode. The node finds the folder by ID and creates it when no folder has this ID                                                         |
| File Name                  | The name of the file in Sage Intacct, with the extension. The default is the file name of the binary data, or the name of the binary field with the file extension           |
| Transaction Definition     | Required for `order-entry/document`, `purchasing/document` and `inventory-control/document`. See [Transaction definitions](documents.md#transaction-definitions)             |

The attachment ID must be unique. When many input files can have the same name, for example `invoice.pdf`, set **Attachment ID** with an expression, for example `{{ $json.billNumber }}`.

### Steps

1. The node reads the binary data of the item and encodes it as Base64.
2. With **By ID** or **Add to Existing Attachment**, it finds the record with one query. With Add to Existing Attachment, the query also returns `attachment.key` and `attachment.id`.
3. When the record has an attachment and **Add to Existing Attachment** is on, the node sends `PATCH /objects/company-config/attachment/<key>` with the file in `files`. The step ends here.
4. With **Create Folder If Missing**, the node finds the folder with one query and creates it with `POST /objects/company-config/folder` when it does not exist.
5. It creates the attachment with the file: `POST /objects/company-config/attachment`.
6. It links the attachment to the record: `PATCH /objects/<path>/<key>` with `{ "attachment": { "id": "<attachment ID>" } }`.

For example, the body of step 5 for a file `invoice.pdf` is:

```json
{
	"id": "invoice.pdf",
	"name": "invoice.pdf",
	"folder": { "key": "4" },
	"files": [{ "name": "invoice.pdf", "data": "<Base64 data>" }]
}
```

A record that has an attachment gets the new attachment when **Add to Existing Attachment** is off. The old attachment stays in its folder, but the record no longer references it.

### Output

| Field           | Value                                                    |
| --------------- | -------------------------------------------------------- |
| attachmentKey   | The key of the attachment                                |
| attachmentId    | The ID of the attachment                                 |
| recordKey       | The key of the record                                    |
| fileName        | The name of the file in Sage Intacct                     |
| addedToExisting | `true` when the node added the file to an old attachment |

### Partial failure

If Sage Intacct rejects the record update of step 6 with HTTP 4xx, for example HTTP 404 for a record key that does not exist, the node deletes the new attachment with `DELETE /objects/company-config/attachment/<key>` (one more API transaction). The item fails with the message `The node could not link the attachment to the record (key <key>), so it deleted the new attachment`. Sage Intacct has no change, so fix the cause and run the item again.

If the delete also fails, or the record update fails in a different way, for example with HTTP 500, the attachment still exists. The item fails with the message `The attachment (key <key>, ID <ID>) exists, but the node could not link it to the record (key <key>)`, and the description gives the error of the delete when there is one. Do not run the item again, because the next run creates a second attachment or fails on the same ID. Fix the cause, then set `attachment.id` of the record with the **Update** operation of its module resource, or delete the attachment.

When a step before step 6 fails, the node does not change the record. A folder that step 4 created stays.

When step 5 fails with a gateway error or a lost connection, Sage Intacct possibly created the attachment. The message then is `Sage Intacct possibly created the attachment with ID <ID>`. Look for the attachment before you run the item again. When step 6 fails in this way, the message says that the node possibly linked the attachment. Check `attachment.id` of the record. See [Possibly written data](common-concepts.md#possibly-written-data).

## Download Attachment Files

Reads an attachment and gives one output item for each file, with the file in a binary field.

| Parameter                | Use                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| Attachment               | The attachment. **From List**, **By Key** or **By ID**. By ID finds the key with one query |
| Put Output File in Field | The binary field of the output items. The default is `data`                                |

The node sends `GET /objects/company-config/attachment/<key>`. The response has the Base64 data of all files. A file without data in the response is read with `GET /objects/company-config/file/<key>`.

Each item has `attachmentKey`, `attachmentId`, `attachmentName`, `fileKey`, `fileName` and `size`. An attachment without files gives one item with `fileCount: 0` and no binary data.

The output items have the binary field that **Attach File to Record** reads. To copy the files of one record to another record, connect Download Attachment Files to Attach File to Record.

## API transactions

| Action                                      | API transactions                                                                                                           |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Attach File to Record                       | 2: create the attachment and update the record. 1 more to delete the attachment when the record update fails with HTTP 4xx |
| Record By ID or Add to Existing Attachment  | 1 more query. Both options together need one query                                                                         |
| Add to existing attachment                  | 2: the query and the attachment update                                                                                     |
| Create Folder If Missing                    | 1 more query, and 1 more when the node creates it                                                                          |
| Add to Existing with only the attachment ID | 1 more query for the attachment key                                                                                        |
| Download Attachment Files                   | 1. 1 more for By ID and for each file without data                                                                         |
| Object picker                               | 0. It uses the list in the package                                                                                         |
| Record, Folder and Attachment pickers       | 1 for each page and search text every 2 minutes                                                                            |
