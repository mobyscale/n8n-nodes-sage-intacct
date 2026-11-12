# Changelog

## Unreleased

### Package

- Project scaffold with the n8n node CLI configuration.
- Credentials: Sage Intacct OAuth2 API (REST) and Sage Intacct API (XML Web Services).
- Transports: REST transport and XML transport. Both limit concurrent requests and retry throttled requests.
- XML layer: request writer, response parser and error handling.
- CI: lint, build, n8n Cloud scan and unit tests. A publish workflow with npm provenance.
- Spec catalog: a script builds a catalog of the standard REST objects, actions and services from the public OpenAPI spec.

### XML Web Services API

- Record resource for any object, also custom objects: Get, Get Many, Create, Update, Delete, Get Fields and List Objects.
- Objects and fields come from `inspect` and `lookup` at run time. The node keeps the results for 10 minutes.
- Get Many uses the `query` function with offset paging, or the legacy `readByQuery` function with `readMore`.
- Create, Update and Delete send many input items in one XML request. The Batch Size option sets the number.
- Query resource: run the `query` function with a filter tree, or `readByQuery` with a query string that you write.

### Trigger

- Sage Intacct Trigger: a polling trigger for created, or created or updated, records of one object. It uses the REST query service or the XML `query` function, and keeps a timestamp mark from Sage Intacct.
