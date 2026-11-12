import type { ResourceModule } from '../types';
import { callService } from './call';
import { SERVICE_RESOURCE, serviceDescription } from './description';

export const serviceResource: ResourceModule = {
	option: {
		name: 'Service',
		value: SERVICE_RESOURCE,
		description: 'Call a service of the REST API, for example a report or the query service',
	},
	authentications: ['oAuth2'],
	description: serviceDescription(),
	operations: { call: callService },
};
