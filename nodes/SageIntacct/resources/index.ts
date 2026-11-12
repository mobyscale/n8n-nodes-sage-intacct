import { customXmlResource } from './customXml';
import { recordResource } from './record';
import type { ResourceModule } from './types';

export const resources: ResourceModule[] = [customXmlResource, recordResource];
