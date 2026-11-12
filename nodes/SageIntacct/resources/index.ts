import { customXmlResource } from './customXml';
import { queryResource } from './query';
import { recordResource } from './record';
import { restResources } from './rest';
import type { ResourceModule } from './types';

export const resources: ResourceModule[] = [
	customXmlResource,
	queryResource,
	recordResource,
	...restResources,
];
