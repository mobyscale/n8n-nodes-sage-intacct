# Across entities

A multi-entity shared company has a top level and one or more entities. Some records are in one entity only. Get Many can run the same read in many entities in one node run.

## Where you find it

The **Entities** parameter is on these operations:

| API  | Resource and operation                             |
| ---- | -------------------------------------------------- |
| REST | Get Many of each module resource and Custom Object |
| REST | Document, Get Many                                 |
| XML  | Record, Get Many                                   |
| XML  | Query, Run                                         |

| Option            | What the node does                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| Current Entity    | The default. The node reads once, in the entity of the credential. This is the behavior without the option |
| All Entities      | The node lists the entities of the company first. Then it reads in each active entity                      |
| Selected Entities | The node reads in each entity of **Selected Entities** and of **Entity IDs (Comma-Separated)**             |

**Selected Entities** has a picker for each entity. **From List** shows the entities of the company, also inactive entities. **By ID** takes an entity ID, for example `E100`. **Entity IDs (Comma-Separated)** takes more IDs, for example `E100, E200`, also from an expression. The node reads each entity one time, in the order of the parameters. The node compares the IDs without regard to case, so `e100` and `E100` are one entity. The node uses the first spelling.

On the XML Record and Query resources, All Entities and Selected Entities work only with the Query function. With Read By Query, the node stops with an error before it sends a request, because the Sage Intacct docs do not confirm that `readMore` paging works after a new sign-in to an entity.

## Output

Each output item gets the field `entityId`. With **All Entities**, the item also gets `entityName`. With **Selected Entities**, the node does not read the names, because that is one more API transaction.

**Return All** and **Limit** apply to each entity. With a Limit of 50 and three entities, the node returns up to 150 items.

The node reads one entity after the other. It does not read two entities at the same time. **Max Concurrent Requests** of the credential still applies to each request.

## Errors

When the read fails in one entity, the item fails. The error message starts with the entity ID, for example `Entity "E200": ...`. The n8n setting **Continue On Fail** then gives one error item for the input item, as for other errors.

Set **Skip Entities With Errors** to continue with the next entity. The node then returns the records of the other entities and adds one last item with a summary:

```json
{
	"entities": 3,
	"failed": 1,
	"errors": [{ "entityId": "E200", "error": "The error message", "description": "The details" }]
}
```

The node adds the summary item only when at least one entity failed.

## API transactions

| Option            | API transactions                                                  |
| ----------------- | ----------------------------------------------------------------- |
| Current Entity    | The same as before                                                |
| All Entities      | 1 call to list the entities, then 1 or more calls for each entity |
| Selected Entities | 1 or more calls for each entity                                   |

The list of entities is one call for up to 4000 entities (REST) or 2000 entities (XML). The node keeps the list for 10 minutes for each credential. The **From List** picker uses the same list.

Each entity needs at least one call for each page. Discovery calls also run in each entity: for example the model of a custom object (REST), or `lookup` for **Convert Types** or for the `*` fields of Query (XML). The node keeps these results for each entity, so the next run in the same entity does not call again for 10 minutes.

## How the node selects an entity

### REST API

The node sends the header `X-IA-API-Param-Entity` with the entity ID on each request of the entity. The OAuth 2.0 credential gets a top-level access token, because the credential does not send an `entity_id` when it connects. The node lists the entities with the query service on `company-config/entity`.

### XML Web Services API

The node signs in to the entity with the login block of the credential and the entity ID as `<locationid>`. It does not use the session of the credential for these requests, because that session is at the top level. The node lists the entities with the `query` function on `LOCATIONENTITY`.

The credential adds the passwords and the entity ID to the request. The node writes the entity ID only in a placeholder that user XML cannot contain.

## Credential requirements

The credential must sign in at the top level.

- REST API: the OAuth 2.0 credential always does. The user must have access to the top level and to the entities.
- XML API: set the **Entity Type** of the credential to **Top Level**. With **Location ID** or **Client ID**, All Entities and Selected Entities stop with an error before the node sends a request.

A user with access to some entities only gets an error for the other entities. Use **Selected Entities**, or **Skip Entities With Errors**.
