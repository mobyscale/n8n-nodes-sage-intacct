# Changelog

## Unreleased

### Package

- Project scaffold with the n8n node CLI configuration.
- Credentials: Sage Intacct OAuth2 API (REST) and Sage Intacct API (XML Web Services).
- Transports: REST transport and XML transport. Both limit concurrent requests and retry throttled requests.
- XML layer: request writer, response parser and error handling.
- CI: lint, build, n8n Cloud scan and unit tests. A publish workflow with npm provenance.
- Spec catalog: a script builds a catalog of the standard REST objects, actions and services from the public OpenAPI spec.
