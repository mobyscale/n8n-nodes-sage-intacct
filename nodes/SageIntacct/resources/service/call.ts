import type {
	IDataObject,
	IExecuteFunctions,
	IN8nHttpFullResponse,
	INodeExecutionData,
} from 'n8n-workflow';
import { NodeOperationError, sleep } from 'n8n-workflow';

import type { CatalogService } from '../../catalog';
import { getService } from '../../catalog';
import { QUERY_PATH } from '../../shared/constants';
import {
	readAdditionalFieldsJson,
	readMappedBody,
	readMapperValues,
} from '../../shared/restValues';
import { ExecutionItems } from '../../shared/utils';
import { isPlainObject, parseJsonValue } from '../../shared/values';
import { restRequestFull } from '../../transport/rest';
import type { OperationContext, OperationResult } from '../types';
import { DEFAULT_MAX_WAIT_MINUTES, isReportService } from './description';

interface ServiceOptions {
	binaryPropertyName?: string;
	downloadReport?: boolean;
	maxWaitMinutes?: number;
	splitResults?: boolean;
	waitForCompletion?: boolean;
}

export const REPORT_STATUS_PATH = '/services/reports/status';
export const REPORT_DOWNLOAD_PATH = '/services/reports/download';
const REPORT_DONE = new Set(['completed', 'failed', 'canceled']);
const FIRST_POLL_DELAY_MS = 2_000;
const MAX_POLL_DELAY_MS = 30_000;
// The query service only reads data, so a retry after a gateway error cannot change anything.
const READ_ONLY_POST_SERVICES = new Set([QUERY_PATH.slice(1)]);

const FILE_EXTENSIONS: Record<string, string> = {
	csv: 'csv',
	excel: 'xls',
	fec: 'txt',
	html: 'html',
	pdf: 'pdf',
	text: 'txt',
	zip: 'zip',
};

function readService(ctx: IExecuteFunctions, itemIndex: number): CatalogService {
	const id = String(ctx.getNodeParameter('service', itemIndex, '') ?? '');
	const service = getService(id);
	if (!service) {
		throw new NodeOperationError(ctx.getNode(), `The service "${id}" is not in the catalog`, {
			itemIndex,
		});
	}
	return service;
}

function readBody(
	ctx: IExecuteFunctions,
	itemIndex: number,
): IDataObject | IDataObject[] | undefined {
	const raw = readAdditionalFieldsJson(ctx, itemIndex, 'serviceOptions');
	const json = parseJsonValue(ctx, raw, itemIndex, 'Additional Fields (JSON)');
	if (!Array.isArray(json))
		return readMappedBody(ctx, itemIndex, 'serviceFields', 'serviceOptions');
	if (Object.keys(readMapperValues(ctx, itemIndex, 'serviceFields')).length > 0) {
		throw new NodeOperationError(
			ctx.getNode(),
			'Additional Fields (JSON) is an array, so the service fields cannot merge into it',
			{ itemIndex, description: 'Remove the service fields, or use a JSON object.' },
		);
	}
	return json as IDataObject[];
}

function header(response: IN8nHttpFullResponse, name: string): string {
	const value = response.headers?.[name];
	return String((Array.isArray(value) ? value[0] : value) ?? '');
}

function toBuffer(body: unknown): Buffer {
	if (Buffer.isBuffer(body)) return body;
	if (body instanceof ArrayBuffer) return Buffer.from(body);
	if (typeof body === 'string') return Buffer.from(body, 'utf8');
	return Buffer.from(JSON.stringify(body ?? ''), 'utf8');
}

type ParsedResponse = { json: IDataObject } | { file: Buffer; mimeType: string; fileName?: string };

/** JSON bodies become objects. Other content types, for example a PDF, stay a file. */
export function parseServiceResponse(response: IN8nHttpFullResponse): ParsedResponse {
	const body = response.body;
	if (body !== null && typeof body === 'object' && !Buffer.isBuffer(body)) {
		if (!(body instanceof ArrayBuffer)) return { json: body as IDataObject };
	}
	const buffer = toBuffer(body);
	const contentType = header(response, 'content-type');
	const text = buffer.toString('utf8');
	const looksLikeJson = /json/i.test(contentType) || (!contentType && /^\s*[[{]/.test(text));
	if (looksLikeJson || buffer.length === 0) {
		if (text.trim() === '') return { json: {} };
		try {
			const parsed: unknown = JSON.parse(text);
			return {
				json: isPlainObject(parsed) ? (parsed as IDataObject) : { data: parsed as IDataObject[] },
			};
		} catch {
			if (/json/i.test(contentType)) return { json: { data: text } };
		}
	}
	const disposition = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(
		header(response, 'content-disposition'),
	);
	return {
		file: buffer,
		mimeType: contentType.split(';')[0].trim() || 'application/octet-stream',
		fileName: disposition ? decodeFileName(disposition[1]) : undefined,
	};
}

/** A file name with a bad percent encoding stays as the server sent it. */
function decodeFileName(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

async function toFileItem(
	ctx: IExecuteFunctions,
	file: { file: Buffer; mimeType: string; fileName?: string },
	fallbackName: string,
	json: IDataObject,
	options: ServiceOptions,
): Promise<INodeExecutionData> {
	const property = options.binaryPropertyName?.trim() || 'data';
	const fileName = file.fileName ?? fallbackName;
	const binary = await ctx.helpers.prepareBinaryData(file.file, fileName, file.mimeType);
	return { json: { ...json, fileName, mimeType: file.mimeType }, binary: { [property]: binary } };
}

/**
 * The list result becomes one item for each entry. Without the split, the item keeps `ia::meta`,
 * because it holds the counts and the paging values of the list. An object result drops `ia::meta`,
 * because there it holds only the counts of one request.
 */
export function toServiceItems(json: IDataObject, split: boolean): IDataObject[] {
	if (!('ia::result' in json)) return [Object.keys(json).length > 0 ? json : { success: true }];
	const result = json['ia::result'];
	if (Array.isArray(result)) {
		if (!split) return [json];
		return result.map((entry) =>
			isPlainObject(entry) ? (entry as IDataObject) : { value: entry },
		);
	}
	if (isPlainObject(result)) return [result as IDataObject];
	return [{ result: result as IDataObject[keyof IDataObject] }];
}

function queryValue(href: unknown, name: string): string | undefined {
	const query = String(href ?? '').split('?')[1] ?? '';
	for (const pair of query.split('&')) {
		const [key, value = ''] = pair.split('=');
		if (key === name) return decodeURIComponent(value.replace(/\+/g, ' '));
	}
	return undefined;
}

function reportParameters(report: IDataObject): IDataObject {
	const read = (name: string) => {
		const value = report[name] ?? queryValue(report.href, name);
		return value === undefined || value === null || value === '' ? undefined : String(value);
	};
	const parameters: IDataObject = {};
	for (const name of ['reportId', 'outputType', 'outputLocation']) {
		const value = read(name);
		if (value !== undefined) parameters[name] = value;
	}
	return parameters;
}

/** Checks the report status with a growing delay until the report is done or the time is over. */
export async function waitForReport(
	ctx: IExecuteFunctions,
	submitted: IDataObject,
	maxWaitMs: number,
	itemIndex: number,
): Promise<IDataObject> {
	const parameters = reportParameters(submitted);
	if (!parameters.reportId || !parameters.outputType || !parameters.outputLocation) {
		throw new NodeOperationError(
			ctx.getNode(),
			'The service did not return the report ID, output type and output location',
			{ itemIndex, description: 'Turn off Wait for Completion for this service.' },
		);
	}
	let report = submitted;
	let waited = 0;
	let delay = FIRST_POLL_DELAY_MS;
	while (!REPORT_DONE.has(String(report.status ?? ''))) {
		if (waited + delay > maxWaitMs) {
			throw new NodeOperationError(
				ctx.getNode(),
				`The report ${String(parameters.reportId)} did not complete in the max wait time`,
				{
					itemIndex,
					description: `The last status was "${String(report.status ?? '')}". Call the Reports: Status service later, or set a longer Max Wait Time.`,
				},
			);
		}
		await sleep(delay);
		waited += delay;
		delay = Math.min(delay * 2, MAX_POLL_DELAY_MS);
		const response = await restRequestFull.call(ctx, {
			method: 'GET',
			path: REPORT_STATUS_PATH,
			qs: parameters,
			itemIndex,
			binaryResponse: true,
			followRedirects: false,
		});
		const parsed = parseServiceResponse(response);
		const json = 'json' in parsed ? parsed.json : {};
		const result = json['ia::result'];
		report = isPlainObject(result) ? (result as IDataObject) : json;
	}
	return { ...parameters, ...report };
}

async function downloadReport(
	ctx: IExecuteFunctions,
	report: IDataObject,
	options: ServiceOptions,
	itemIndex: number,
): Promise<INodeExecutionData> {
	const response = await restRequestFull.call(ctx, {
		method: 'GET',
		path: REPORT_DOWNLOAD_PATH,
		qs: { reportId: report.reportId, outputType: report.outputType },
		itemIndex,
		binaryResponse: true,
	});
	const parsed = parseServiceResponse(response);
	if ('json' in parsed) return { json: { ...report, download: parsed.json } };
	const extension = FILE_EXTENSIONS[String(report.outputType)] ?? 'bin';
	return await toFileItem(
		ctx,
		parsed,
		`report-${String(report.reportId)}.${extension}`,
		report,
		options,
	);
}

/** Sends the selected service with its query parameters (GET) or its JSON body (POST). */
export async function callService(
	this: IExecuteFunctions,
	{ itemIndex }: OperationContext,
): Promise<OperationResult> {
	const service = readService(this, itemIndex);
	const options = this.getNodeParameter('serviceOptions', itemIndex, {}) as ServiceOptions;
	const qs = readMapperValues(this, itemIndex, 'serviceQueryParameters') as IDataObject;
	const body = service.method === 'POST' ? readBody(this, itemIndex) : undefined;

	const response = await restRequestFull.call(this, {
		method: service.method,
		path: `/${service.path}`,
		qs,
		body,
		itemIndex,
		binaryResponse: true,
		idempotent: READ_ONLY_POST_SERVICES.has(service.path) ? true : undefined,
	});
	const parsed = parseServiceResponse(response);
	if (!('json' in parsed)) {
		const name = service.path.split('/').pop() ?? 'file';
		return new ExecutionItems([await toFileItem(this, parsed, name, {}, options)]);
	}

	const items = toServiceItems(parsed.json, options.splitResults !== false);
	if (!options.waitForCompletion || !isReportService(service) || items.length !== 1) return items;

	const minutes = Number(options.maxWaitMinutes ?? DEFAULT_MAX_WAIT_MINUTES);
	const maxWaitMs =
		(Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_MAX_WAIT_MINUTES) * 60_000;
	const report = await waitForReport(this, items[0], maxWaitMs, itemIndex);
	const downloadable =
		report.status === 'completed' &&
		report.outputLocation === 'intacct' &&
		options.downloadReport !== false;
	if (!downloadable) return report;
	return new ExecutionItems([await downloadReport(this, report, options, itemIndex)]);
}
