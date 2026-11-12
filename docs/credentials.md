# Credentials

The package has two credentials. Use the OAuth 2.0 credential for the REST API. Use the XML Web Services credential for the XML API.

## OAuth 2.0

The **Sage Intacct OAuth2 API** credential connects to the Sage Intacct REST API with the OAuth 2.0 authorization code flow.

What you need:

- A Sage Intacct application that is registered in the Sage developer portal. The application has a client ID and a client secret.
- The OAuth redirect URL of n8n added to the application. n8n shows this URL in the credential.
- The application authorized for the company that you want to use. See the Sage Intacct help for the steps.

Steps:

1. Register the application in the Sage developer portal. Save the client ID and the client secret.
2. Add the n8n OAuth redirect URL to the application.
3. In n8n, create the credential. Enter the client ID and the client secret.
4. Select **Connect** and sign in to Sage Intacct.

Fields:

| Field                   | Use                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| Client ID               | The client ID of your application                                                        |
| Client Secret           | The client secret of your application                                                    |
| Authentication          | How n8n sends the client ID and secret to the token endpoint. Use the option that your application needs |
| Max Concurrent Requests | The maximum number of requests that run at the same time for this credential             |

Sage Intacct limits the number of requests for each company. Keep **Max Concurrent Requests** low. The node retries requests that are throttled, with a delay between the tries.

## XML Web Services

The **Sage Intacct API (XML Web Services)** credential connects to the XML Web Services API.

What you need:

- A sender ID and a sender password. Sage gives these to a company that has a Web Services developer license.
- Authorization of the sender ID in the Sage Intacct company. A company administrator must add the sender ID to the list of authorized Web Services senders. See the Sage Intacct help for the current steps.
- A Web Services user in the company. The user needs the rights for the objects that the workflow uses.

Fields:

| Field                   | Use                                                                                           |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| Sender ID               | The Web Services sender ID                                                                    |
| Sender Password         | The password of the sender ID                                                                 |
| Company ID              | The company ID that you use to sign in                                                        |
| User ID                 | The ID of the Web Services user                                                               |
| User Password           | The password of the Web Services user                                                         |
| Entity Type             | Where the requests run. See below                                                             |
| Endpoint URL            | Optional. Replaces the default XML gateway URL. See below                                     |
| Max Concurrent Requests | The maximum number of requests that run at the same time for this credential                  |

Entity Type:

| Option      | Use                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------- |
| Top Level   | The top level of the company. No entity is set                                            |
| Location ID | A shared multi-entity company. Enter the **Location ID** of the entity                    |
| Client ID   | A distributed or console child company. Enter the **Client ID** of the child company      |

Use a Location ID or a Client ID, never both.

Endpoint URL: the credential sends the passwords to this URL. So the URL must use `https` and its host must be `intacct.com` or end with `.intacct.com`. The URL must not contain a user name or a password. The credential stops with an error for a different URL. Leave the field empty to use `https://api.intacct.com/ia/xml/xmlgw.phtml`.

Sessions: the credential calls `getAPISession` with the sender and user data. Sage Intacct returns a session ID and an endpoint URL. The node reuses this session for later requests and sends them to the endpoint URL. If the endpoint URL is not an `https` URL on `intacct.com`, the node uses the default gateway. If Sage Intacct rejects the authentication of a request with the session, the node sends the request one more time with the login block. If that request succeeds, the node uses the login block for this credential for 30 minutes. Then it tries the session again, because n8n can have a new session at that time.

The node never shows the sender password or the user password in its own code. The credential adds them to each request.
