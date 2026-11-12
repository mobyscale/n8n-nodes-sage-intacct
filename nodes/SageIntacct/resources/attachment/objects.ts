import type { CatalogObject } from '../../catalog';
import { getObject } from '../../catalog';

export const ATTACHMENT_RESOURCE = 'attachment';
export const ATTACHMENT_PATH = 'company-config/attachment';
export const FOLDER_PATH = 'company-config/folder';
export const FILE_PATH = 'company-config/file';

/**
 * The standard objects with a writable `attachment` reference and an update request in the public
 * OpenAPI spec. The catalog does not list the reference, so the list is here.
 */
export const ATTACHMENT_OBJECTS: readonly string[] = [
	'accounts-payable/adjustment',
	'accounts-payable/advance',
	'accounts-payable/bill',
	'accounts-payable/recurring-bill',
	'accounts-payable/vendor',
	'accounts-receivable/adjustment',
	'accounts-receivable/advance',
	'accounts-receivable/customer',
	'accounts-receivable/customer-refund',
	'accounts-receivable/invoice',
	'accounts-receivable/recurring-invoice',
	'cash-management/bank-fee',
	'cash-management/credit-card-fee',
	'cash-management/credit-card-txn',
	'construction/change-request',
	'construction/compliance-record',
	'construction/project-billable-expense',
	'construction/project-change-order',
	'construction/project-contract',
	'construction/project-contract-line',
	'construction/project-estimate',
	'contracts/contract',
	'expenses/electronic-receipt',
	'expenses/employee-expense',
	'expenses/employee-expense-adjustment',
	'fixed-assets/asset',
	'general-ledger/account-allocation',
	'general-ledger/journal-entry',
	'general-ledger/recurring-journal-entry',
	'general-ledger/statistical-journal-entry',
	'general-ledger/txn-allocation-template',
	'inventory-control/document',
	'inventory-control/item',
	'inventory-control/stockable-kit-document',
	'order-entry/document',
	'projects/project',
	'projects/task',
	'purchasing/document',
	'time/timesheet',
];

/**
 * These objects have the update request only with the transaction definition in the path, for example
 * `order-entry/document::Sales%20Invoice/<key>`.
 */
export const TRANSACTION_DEFINITION_OBJECTS: readonly string[] = [
	'inventory-control/document',
	'order-entry/document',
	'purchasing/document',
];

export function getAttachmentObjects(): CatalogObject[] {
	return ATTACHMENT_OBJECTS.map((path) => getObject(path)).filter(
		(object): object is CatalogObject => object !== undefined,
	);
}
