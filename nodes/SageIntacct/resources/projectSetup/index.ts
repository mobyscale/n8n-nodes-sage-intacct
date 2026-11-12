import type { ResourceModule } from '../types';
import { createFromTemplate } from './create';
import { PROJECT_SETUP_RESOURCE, projectSetupDescription } from './description';

/** Multi-step project setup, for example a copy of a template project. REST API only. */
export const projectSetupResource: ResourceModule = {
	option: {
		name: 'Project Setup',
		value: PROJECT_SETUP_RESOURCE,
		description: 'Create a project with its tasks and resources from a template project',
	},
	authentications: ['oAuth2'],
	description: projectSetupDescription(),
	operations: { createFromTemplate },
};
