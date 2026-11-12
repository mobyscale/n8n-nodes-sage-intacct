import type { IDataObject, INodeExecutionData } from 'n8n-workflow';

/**
 * Output items that already have the n8n item form, for example with binary data. A record with a
 * `json` field stays a record, because only this class marks items. An item can set its own
 * `pairedItem`, for example all input rows of a document.
 */
export class ExecutionItems {
	constructor(readonly items: INodeExecutionData[]) {}
}

export function toExecutionData(
	data: IDataObject | IDataObject[] | ExecutionItems,
	itemIndex: number,
): INodeExecutionData[] {
	const items: INodeExecutionData[] =
		data instanceof ExecutionItems
			? data.items
			: (Array.isArray(data) ? data : [data]).map((json) => ({ json }));
	return items.map((item) => ({ ...item, pairedItem: item.pairedItem ?? { item: itemIndex } }));
}
