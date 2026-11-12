import { customXmlResource } from './customXml';
import { queryResource } from './query';
import { recordResource } from './record';
import type { ResourceModule } from './types';

export const resources: ResourceModule[] = [customXmlResource, queryResource, recordResource];
