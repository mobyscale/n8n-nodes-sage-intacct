import type { Icon, ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow';

export class SageIntacctOAuth2Api implements ICredentialType {
	name = 'sageIntacctOAuth2Api';

	extends = ['oAuth2Api'];

	displayName = 'Sage Intacct OAuth2 API';

	icon: Icon = { light: 'file:icons/sage-intacct.svg', dark: 'file:icons/sage-intacct.svg' };

	documentationUrl =
		'https://github.com/mobyscale/n8n-nodes-sage-intacct/blob/main/docs/credentials.md#oauth-20';

	properties: INodeProperties[] = [
		{
			displayName: 'Grant Type',
			name: 'grantType',
			type: 'hidden',
			default: 'authorizationCode',
		},
		{
			displayName: 'Authorization URL',
			name: 'authUrl',
			type: 'hidden',
			default: 'https://api.intacct.com/ia/api/v1/oauth2/authorize',
		},
		{
			displayName: 'Access Token URL',
			name: 'accessTokenUrl',
			type: 'hidden',
			default: 'https://api.intacct.com/ia/api/v1/oauth2/token',
		},
		{
			displayName: 'Scope',
			name: 'scope',
			type: 'hidden',
			default: '',
		},
		{
			displayName: 'Auth URI Query Parameters',
			name: 'authQueryParameters',
			type: 'hidden',
			default: '',
		},
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'options',
			options: [
				{
					name: 'Send as Basic Auth Header',
					value: 'header',
				},
				{
					name: 'Send in Body',
					value: 'body',
				},
			],
			default: 'header',
			description:
				'How n8n sends the client ID and the client secret to the token endpoint. Change this only if the token request fails.',
		},
		{
			displayName: 'Max Concurrent Requests',
			name: 'maxConcurrentRequests',
			type: 'number',
			typeOptions: { minValue: 1 },
			default: 2,
			description:
				'The most requests that n8n sends at the same time with this credential. Sage Intacct limits concurrent requests for each company and each performance tier. A lower value is safer.',
		},
	];

	// The model endpoint returns static metadata only. It reads no company records and needs a valid token.
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.intacct.com/ia/api/v1',
			url: '/services/core/model?name=company-config/department',
			method: 'GET',
		},
	};
}
