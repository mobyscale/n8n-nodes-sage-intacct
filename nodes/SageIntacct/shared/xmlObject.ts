import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import type { NodeContext } from './values';

export const XML_OBJECT_PARAMETER = 'xmlObject';

/** Standard and custom object integration names, for example CUSTOMER or SODOCUMENT. */
const OBJECT_NAME_REGEX = '^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$';
const OBJECT_NAME = new RegExp(OBJECT_NAME_REGEX);

/** The object picker of the XML Web Services resources. All of them use this one property. */
export const xmlObjectRLC: INodeProperties = {
	displayName: 'Object',
	name: XML_OBJECT_PARAMETER,
	type: 'resourceLocator',
	default: { mode: 'list', value: '' },
	required: true,
	description:
		'The Sage Intacct object. The list shows the objects of your company, also custom objects.',
	modes: [
		{
			displayName: 'From List',
			name: 'list',
			type: 'list',
			typeOptions: { searchListMethod: 'searchXmlObjects', searchable: true },
		},
		{
			displayName: 'By Name',
			name: 'name',
			type: 'string',
			placeholder: 'e.g. CUSTOMER',
			hint: 'The integration name of a standard or custom object',
			validation: [
				{
					type: 'regex',
					properties: { regex: OBJECT_NAME_REGEX, errorMessage: 'Not a valid object name' },
				},
			],
		},
	],
};

export function isValidObjectName(value: string): boolean {
	return OBJECT_NAME.test(value);
}

/** Checks the value of the object picker. Throws a NodeOperationError when it is empty or not valid. */
export function toXmlObjectName(ctx: NodeContext, raw: unknown, itemIndex?: number): string {
	const value = String(raw ?? '').trim();
	if (!isValidObjectName(value)) {
		throw new NodeOperationError(
			ctx.getNode(),
			value ? `Not a valid object name: "${value.slice(0, 60)}"` : 'Select an object',
			{ itemIndex },
		);
	}
	return value;
}

/** The object name of the item. Throws a NodeOperationError when it is empty or not valid. */
export function getXmlObject(ctx: IExecuteFunctions, itemIndex: number): string {
	const raw = ctx.getNodeParameter(XML_OBJECT_PARAMETER, itemIndex, '', { extractValue: true });
	return toXmlObjectName(ctx, raw, itemIndex);
}

/** The selected object in a picker method, or undefined when none is selected yet. */
export function getPickerObject(ctx: ILoadOptionsFunctions): string | undefined {
	const value = String(
		ctx.getNodeParameter(XML_OBJECT_PARAMETER, '', { extractValue: true }) ?? '',
	).trim();
	return isValidObjectName(value) ? value : undefined;
}

const OPTION_COLLECTIONS = ['recordOptions', 'queryOptions'];

/** The Document Type option of the current operation in a picker method. Expressions are ignored. */
export function getPickerDocparid(ctx: ILoadOptionsFunctions): string | undefined {
	const parameters = (ctx.getCurrentNodeParameters() ?? {}) as IDataObject;
	for (const name of OPTION_COLLECTIONS) {
		const options = parameters[name] as IDataObject | undefined;
		const docparid = options?.docparid;
		if (typeof docparid === 'string' && docparid.trim() && !docparid.startsWith('=')) {
			return docparid.trim();
		}
	}
	return undefined;
}
