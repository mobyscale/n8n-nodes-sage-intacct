# @mobyscale/n8n-nodes-sage-intacct

[![npm](https://img.shields.io/npm/v/@mobyscale/n8n-nodes-sage-intacct)](https://www.npmjs.com/package/@mobyscale/n8n-nodes-sage-intacct)

n8n community node for Sage Intacct. The main API is the Sage Intacct REST API with OAuth 2.0. The XML Web Services API covers any object and custom XML functions that the REST API does not cover.

This package is not affiliated with or endorsed by Sage.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/sustainable-use-license/) workflow automation platform.

<img width="1403" height="779" alt="image" src="https://github.com/user-attachments/assets/b01227e2-e3fd-40f3-9ca0-be4d23855360" />

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n community nodes documentation. The package name is `@mobyscale/n8n-nodes-sage-intacct`.

The package has no runtime dependencies. Libraries are bundled into the nodes when the package is built.

## Credentials

| Credential                          | Use                                                               |
| ----------------------------------- | ----------------------------------------------------------------- |
| Sage Intacct OAuth2 API             | REST API with OAuth 2.0. The main way to connect                  |
| Sage Intacct API (XML Web Services) | XML Web Services API. For any object and for custom XML functions |

See [Credentials](docs/credentials.md) for the setup steps.

## Docs

| Page                                                   | Content                                                         |
| ------------------------------------------------------ | --------------------------------------------------------------- |
| [Credentials](docs/credentials.md)                     | Setup of the OAuth 2.0 credential and the XML Web Services one  |
| [Common concepts](docs/common-concepts.md)             | APIs, API transactions, concurrency, custom data, dates, paging |
| [REST API](docs/rest-api.md)                           | Modules, objects, fields, filters, actions, bulk writes, cost   |
| [REST objects](docs/rest-objects.md)                   | Generated list of the standard REST objects and their defaults  |
| [Documents](docs/documents.md)                         | Documents with lines: get, get many, create from rows, correct  |
| [Payments](docs/payments.md)                           | Receive Payment and Pay Bills, applied to open documents        |
| [Attachments](docs/attachments.md)                     | Attach files to records and download the files of attachments   |
| [Projects](docs/projects.md)                           | Create a project with its tasks and resources from a template   |
| [XML Web Services API](docs/xml-api.md)                | Record, Query and Custom XML Function, discovery, bulk          |
| [Across entities](docs/multi-entity.md)                | Get Many in many entities of a multi-entity company in one run  |
| [Trigger](docs/trigger.md)                             | Polling trigger for new and changed records, the mark, ties     |
| [Development](docs/development.md)                     | Build, tests, scanner, releases and contribution rules          |
| [Manual test checklist](docs/manual-test-checklist.md) | API details that an approved integration run must confirm       |

## Versioning

The version has the form `YYYY.R.PATCH`. It matches the Sage Intacct release. For example, 2026.4.0 is built against Sage Intacct 2026 R4. PATCH counts our own fixes and features. [CHANGELOG](CHANGELOG.md) lists the breaking changes of the node.

## Development

See [Development](docs/development.md) for the build, the tests and the contribution rules.

## License

[MIT](LICENSE). Copyright Mobyscale.
