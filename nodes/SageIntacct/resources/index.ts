import { customXmlResource } from './customXml';
import { documentResource } from './document';
import { queryResource } from './query';
import { recordResource } from './record';
import { restResources } from './rest';
import { serviceResource } from './service';
import type { ResourceModule } from './types';

export const resources: ResourceModule[] = [
	customXmlResource,
	queryResource,
	recordResource,
	...[...restResources, documentResource, serviceResource].sort((a, b) => a.option.name.localeCompare(b.option.name)),
];
