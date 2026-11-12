import catalogData from './catalog.json';

export type CatalogModule = { key: string; name: string };

export type CatalogActionField = {
	name: string;
	type: string;
	required: boolean;
	description?: string;
};

export type CatalogAction = {
	name: string;
	path: string;
	summary: string;
	fields: CatalogActionField[];
};

/** The debit and credit fields of a line, for example of a journal entry line. */
export type CatalogLineBalance = {
	/** The field with the values `debit` and `credit`, for example `txnType`. */
	typeField: string;
	/** The amount field of the line, for example `txnAmount`. */
	amountField: string;
	/** The ID field of the general ledger account of the line, for example `glAccount.id`. */
	accountField?: string;
};

/** The line list of a header object, for example the lines of an invoice. */
export type CatalogLines = {
	/** The array field of the header, for example `lines`. */
	field: string;
	/** The path of the line object, for example `accounts-receivable/invoice-line`. */
	object: string;
	/** The field of the line object with the key of its header, for example `invoice.key`. */
	headerField: string;
	balance?: CatalogLineBalance;
};

export type CatalogOperation = 'get' | 'getMany' | 'create' | 'update' | 'delete';

export type CatalogObject = {
	path: string;
	module: string;
	name: string;
	description: string;
	xmlObject?: string;
	operations: CatalogOperation[];
	keyField: string;
	idField?: string;
	defaultFields: string[];
	/** The audit timestamp fields of the object, for example `audit.modifiedDateTime`. */
	timestampFields?: string[];
	/** Top-level fields that the create request requires. A name can be a reference, for example `customer`. */
	requiredFields?: string[];
	lines?: CatalogLines;
	actions: CatalogAction[];
};

export type CatalogServiceField = CatalogActionField & { enum?: string[] };

export type CatalogService = {
	path: string;
	method: 'GET' | 'POST';
	summary: string;
	description: string;
	queryParameters: CatalogServiceField[];
	/** Top-level fields of the JSON request body. */
	fields: CatalogServiceField[];
};

type CatalogFile = {
	source: {
		specVersion: string;
		specSha256: string;
		mapSha256: string;
		generatedFrom: { spec: string; map: string };
	};
	modules: CatalogModule[];
	objects: CatalogObject[];
	services: CatalogService[];
};

const catalog = catalogData as CatalogFile;

const objectsByPath = new Map(catalog.objects.map((object) => [object.path, object]));
const objectsByXmlName = new Map<string, CatalogObject>();
for (const object of catalog.objects) {
	if (object.xmlObject) objectsByXmlName.set(object.xmlObject.toUpperCase(), object);
}

export function getModules(): CatalogModule[] {
	return catalog.modules;
}

export function getObjects(moduleKey?: string): CatalogObject[] {
	return moduleKey
		? catalog.objects.filter((object) => object.module === moduleKey)
		: catalog.objects;
}

export function getObject(path: string): CatalogObject | undefined {
	return objectsByPath.get(path);
}

/** The catalog objects that have lines, for example invoices, bills and journal entries. */
export function getObjectsWithLines(): CatalogObject[] {
	return catalog.objects.filter((object) => object.lines);
}

/** The name fields of an object in the order of the catalog script. */
export const LABEL_FIELDS = ['name', 'description', 'title'];

/** The name field of a catalog object. The catalog script puts it in the default fields. */
export function getLabelField(object: CatalogObject): string | undefined {
	return LABEL_FIELDS.find((field) => object.defaultFields.includes(field));
}

export function isStandardXmlObject(name: string): boolean {
	return objectsByXmlName.has(name.toUpperCase());
}

export function getServices(): CatalogService[] {
	return catalog.services;
}

const servicesById = new Map(catalog.services.map((service) => [serviceId(service), service]));

/** The ID of a service in the Service picker, for example `POST services/core/query`. */
export function serviceId(service: Pick<CatalogService, 'method' | 'path'>): string {
	return `${service.method} ${service.path}`;
}

export function getService(id: string): CatalogService | undefined {
	return servicesById.get(id);
}
