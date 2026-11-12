import type { ResourceModule } from '../types';
import { attachFile } from './attach';
import { attachmentDescription } from './description';
import { downloadFiles } from './download';
import { ATTACHMENT_RESOURCE } from './objects';

/** Files in attachments, and the link of an attachment to a record. REST API only. */
export const attachmentResource: ResourceModule = {
	option: {
		name: 'Attachment',
		value: ATTACHMENT_RESOURCE,
		description: 'Attach files to records and download the files of an attachment',
	},
	authentications: ['oAuth2'],
	description: attachmentDescription(),
	operations: { attachFile, downloadFiles },
};
