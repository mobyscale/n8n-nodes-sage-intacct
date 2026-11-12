import type { IDataObject, INodeExecutionData } from 'n8n-workflow';

export function toExecutionData(
	data: IDataObject | IDataObject[] | INodeExecutionData[],
	itemIndex: number,
): INodeExecutionData[] {
	const entries = Array.isArray(data) ? data : [data];
	return entries.map((entry) => {
		const isExecutionData =
			typeof entry === 'object' &&
			entry !== null &&
			'json' in entry &&
			typeof entry.json === 'object';
		const executionData = (isExecutionData ? entry : { json: entry }) as INodeExecutionData;
		return { ...executionData, pairedItem: { item: itemIndex } };
	});
}
