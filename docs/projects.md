# Projects

The **Project Setup** resource creates a project from a template project, with its tasks and project resources. It uses the **OAuth2** authentication and the REST API. See [REST API](rest-api.md) for the rules that all REST resources share, for example composite requests, retries and the `Idempotency-Key`.

Use the **Projects** module resource to read or change one project, task or project resource.

## Objects

| Object                      | Use                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| `projects/project`          | The project. A create requires `name` and `category`                                     |
| `projects/task`             | A task of a project. `project` references the project. `parent` references a parent task |
| `projects/project-resource` | An employee of a project. `project` references the project                               |

A task can also reference a predecessor task in `dependentOn`. The tasks and the resources are separate objects. The project has no list of them.

## Create From Template

| Parameter        | Use                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| Template Project | The project to copy. **From List**, **By Key** or **By ID**. By ID finds the key with one query |
| New Project ID   | The unique `id` of the new project                                                              |
| New Project Name | The `name` of the new project                                                                   |

### Options

| Option                           | Use                                                                                                                                      |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Additional Project Fields (JSON) | More fields of the new project as a JSON object. They merge over the copy. Nested objects merge, and arrays replace                      |
| Batch Size                       | The number of tasks or resources in one composite request, from 1 to 10. The default is 10                                               |
| Copy Resources                   | Copies the project resources of the template. The default is on                                                                          |
| Customer ID                      | The customer of the new project, sent as `customer.id`. The default is the customer of the template                                      |
| Start Date                       | The start date of the new project. The node moves all date fields of the project, the tasks and the resources by the same number of days |
| Task Field Overrides (JSON)      | Fields as a JSON object that merge over each task copy, for example `{"taskStatus": "notStarted"}`                                       |

**New Project ID** and **New Project Name** replace the `id` and `name` of **Additional Project Fields (JSON)**. **Customer ID** replaces its `customer`.

For example, a template starts on `2026-01-05` and a task of the template starts on `2026-01-12`. With the Start Date `2026-02-02`, all dates move by 28 days. The new project starts on `2026-02-02` and the task starts on `2026-02-09`. The date fields come from the models, for example `startDate` and `endDate` of the project and `planned.startDate` and `planned.endDate` of a task. Date and time fields do not move. When the template has no start date, the item fails before the node writes data.

### What the node copies

The copies have only the writable fields of the models. The node removes empty values and these fields:

| Object           | Removed fields                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------- |
| Project          | `key`, `id`, `href`, the audit fields, `attachment` and `status`                             |
| Task             | `key`, `href`, the audit fields, `attachment`, `project`, `parent`, `dependentOn` and `root` |
| Project resource | `key`, `id`, `href`, the audit fields and `project`                                          |

- The new project does not get the `status` of the template, because a template is often inactive. Sage Intacct uses the default status. Set `status` in **Additional Project Fields (JSON)** if you need a different one.
- The new project does not reference the attachment of the template.
- The tasks keep their `id`. The node sets `project` to the key of the new project, and `parent` and `dependentOn` to the keys of the new tasks.
- The project resources keep their employee and rates. The node sets `project` to the key of the new project.
- Task resources (`projects/task-resource`) are not copied.

### Steps

1. The node reads the template with `GET /objects/projects/project/<key>`.
2. It reads the models of the project, the task and the project resource objects. The node keeps them for 10 minutes.
3. It reads the tasks of the template with the query service and a filter on `project.key`. With **Copy Resources**, it reads the project resources in the same way.
4. It builds all copies. A step that fails up to here creates nothing.
5. It creates the project with `POST /objects/projects/project`.
6. It creates the tasks in levels. The first level has the tasks without a parent task and without a predecessor task. Each next level has the tasks whose parent and predecessor are in the levels before. The node sends each level in composite requests, so it knows the new keys of the parent tasks and the predecessor tasks. A task that references itself as its parent or predecessor gets no such reference. Tasks whose references form a loop are not sent. Their error says that their references form a loop. The tasks below them are not sent either, and their error names the parent or predecessor task in the loop or below it.
7. With **Copy Resources**, it creates the project resources in composite requests.

### Output

| Field                 | Value                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------- |
| projectKey            | The key of the new project                                                                            |
| projectId             | The ID of the new project                                                                             |
| projectHref           | The URL path of the new project, when the API returns it                                              |
| templateKey           | The key of the template                                                                               |
| taskCount             | The number of tasks that the node created                                                             |
| templateTaskCount     | The number of tasks of the template                                                                   |
| failedTasks           | The tasks that the node did not create, with `templateKey`, `id`, `name` and `error`                  |
| uncertainTasks        | The tasks that Sage Intacct possibly created, with `templateKey`, `id`, `name` and `error`            |
| resourceCount         | With Copy Resources: the number of project resources that the node created                            |
| templateResourceCount | With Copy Resources: the number of project resources of the template                                  |
| failedResources       | With Copy Resources: the resources that failed, with `templateKey` and `error`                        |
| uncertainResources    | With Copy Resources: the resources that Sage Intacct possibly created, with `templateKey` and `error` |
| complete              | `true` when the node created all tasks and resources                                                  |

### Partial failure

The project, the tasks and the resources are separate requests. Sage Intacct does not roll back the project when a task fails.

- **The project create fails**: the item fails with the message `The node could not create the project`. The node created nothing. Fix the cause and run the item again.
- **The project create fails with a gateway error or a lost connection**: the item fails with the message `Sage Intacct possibly created the project`. The node created no task or resource. Look for the project ID in Sage Intacct. If the project exists, delete it before you run the item again, or add the tasks and resources yourself. See [Possibly written data](common-concepts.md#possibly-written-data).
- **A task or a resource fails**: the item does not fail. The output has `complete: false` and lists each failed task in `failedTasks` and each failed resource in `failedResources`. The new project and all other tasks and resources exist. A task whose parent task or predecessor task failed is not sent. Its error says so. Add the missing tasks with the **Create** operation of the Projects module resource, or delete the project and run the item again. Do not run the item again before you delete the project, because the project ID already exists.
- **A task or a resource create fails with a gateway error or a lost connection**: Sage Intacct possibly created it. The output lists it in `uncertainTasks` or `uncertainResources`, not in `failedTasks` or `failedResources`, and `complete` is `false`. Look for these records in the project before you add them. The node does not create the tasks below an uncertain task, because it does not know the new key. These tasks are in `failedTasks`. A task that Sage Intacct created without a key in the response is also in `uncertainTasks`, with the error `Sage Intacct created this task, but returned no key`.
- **The node stops after the project create**, for example after an error that is not an API error: the item fails with the message `The project (key <key>, ID <ID>) exists, but the node stopped`. The project and some tasks can exist.

Use an IF node on `complete` to find the items with failures.

## API transactions

| Action                               | API transactions                                             |
| ------------------------------------ | ------------------------------------------------------------ |
| Read the template                    | 1. 1 more for By ID                                          |
| Models of project, task and resource | 1 for each of the three models every 10 minutes              |
| Read the tasks and the resources     | 1 query for each, and 1 more for each 4000 records           |
| Create the project                   | 1                                                            |
| Create the tasks                     | 1 for each level and each 10 tasks of the level (Batch Size) |
| Create the project resources         | 1 for each 10 resources (Batch Size)                         |
| Template picker (From List)          | 1 for each page and search text every 2 minutes              |

For example, a template with 12 tasks in two levels (2 parent tasks and 10 child tasks) and 3 resources needs 1 GET, 3 model reads, 2 queries, 1 project create, 2 task requests and 1 resource request. That is 10 API transactions, or 7 when the models are in memory. A composite request can count as more than one transaction. See [Bulk writes with composite requests](rest-api.md#bulk-writes-with-composite-requests).
