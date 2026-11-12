import { acrossEntities } from '../../shared/acrossEntities';
import type { ResourceModule } from '../types';
import { correct } from './correct';
import { createFromRows } from './create';
import { documentDescription } from './description';
import { DOCUMENT_RESOURCE } from './lines';
import { get, getMany } from './read';

/** Header objects with lines, for example invoices, bills and journal entries. REST API only. */
export const documentResource: ResourceModule = {
	option: {
		name: 'Document',
		value: DOCUMENT_RESOURCE,
		description: 'A standard object with lines, for example an invoice or a journal entry',
	},
	authentications: ['oAuth2'],
	description: documentDescription(),
	operations: { correct, get, getMany: acrossEntities(getMany) },
	bulkOperations: { createFromRows },
};
