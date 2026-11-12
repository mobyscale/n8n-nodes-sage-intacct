# Payments

The **Payment** resource creates a payment and applies it to open documents. It uses the REST API with the **OAuth2** authentication. See [REST API](rest-api.md).

| Operation       | Object of the payment         | Open documents                | Party                          |
| --------------- | ----------------------------- | ----------------------------- | ------------------------------ |
| Receive Payment | `accounts-receivable/payment` | `accounts-receivable/invoice` | `accounts-receivable/customer` |
| Pay Bills       | `accounts-payable/payment`    | `accounts-payable/bill`       | `accounts-payable/vendor`      |

For each input item, the node creates one payment with one detail line for each document that it pays.

## Steps

1. The node reads the open documents of the customer or vendor with one query of the query service.
2. The node applies the amount to the documents. See [Apply To](#apply-to).
3. The node creates the payment with one POST request. The request has an `Idempotency-Key` header. See [Retries and Idempotency-Key](rest-api.md#retries-and-idempotency-key).
4. Pay Bills only: with **Submit After Create**, the node runs the `submit` action on the new payment.

The node makes no write request when the amount does not fit. For example, if the amount is more than the open amount and the leftover option is **Fail the Item**, the item fails after the query.

## Parameters

| Parameter                                   | Receive Payment                                 | Pay Bills                                 |
| ------------------------------------------- | ----------------------------------------------- | ----------------------------------------- |
| Customer or Vendor                          | `customer.key` or `customer.id`                 | `vendor.key` or `vendor.id`               |
| Amount                                      | The sum of the detail lines and the overpayment | The sum of the detail lines               |
| Payment Date                                | `paymentSummary.receiptDate`                    | `paymentDate`                             |
| Payment Method                              | `paymentMethod`                                 | `paymentMethod`                           |
| Bank Account                                | `financialEntity.id`                            | `financialEntity.entityId`                |
| Undeposited Funds Account (with Deposit To) | `undepositedGLAccount.id`                       | Not available                             |
| Apply To                                    | Oldest Open Invoices First or Specific Invoices | Oldest Open Bills First or Specific Bills |

The Customer and Vendor pickers have the modes **From List**, **By Key** and **By ID**. The account pickers give the ID of the account: **From List** shows the checking accounts (Bank Account) or the GL accounts (Undeposited Funds Account). Use **By ID** for a savings account. Each page of a list is one API transaction.

### Payment methods

- Receive Payment: the values of `paymentMethod` of `accounts-receivable/payment` in the public OpenAPI spec: `printedCheck`, `creditCard`, `eft`, `cash`, `onlineChargeCard`, `onlineAchDebit` and `paymentAcceptanceService`.
- Pay Bills: the spec has no list of values for `paymentMethod` of `accounts-payable/payment`. The node shows the values of `accounts-payable/advance`: `printedCheck`, `creditCard`, `eft`, `cash` and `ach`. The create example of the AP payment in the spec uses `creditCard`. To send a different value, use an expression.

### Options

| Option                   | Receive Payment                                      | Pay Bills                                         |
| ------------------------ | ---------------------------------------------------- | ------------------------------------------------- |
| Additional Fields (JSON) | Merges over the request body                         | Merges over the request body                      |
| Currency                 | `txnCurrency.currency`                               | `txnCurrency.currency`                            |
| Document Number          | `documentNumber`, for example a check number         | Not available                                     |
| Leftover Amount          | Fail the Item or Keep as Unapplied                   | Not available. A leftover always fails the item   |
| Memo                     | `description`                                        | `description`                                     |
| Reference Number         | `referenceNumber`                                    | `documentNumber`                                  |
| Sort Oldest By           | Due Date (`dueDate`) or Invoice Date (`invoiceDate`) | Due Date (`dueDate`) or Bill Date (`createdDate`) |
| Submit After Create      | Not available                                        | Runs the `submit` action                          |

**Additional Fields (JSON)** merges nested objects. A list replaces the list of the node. Use it for fields that the node does not set, for example `overPaymentDimensions` or `baseCurrency`. The JSON cannot set the detail lines (`paymentDetails` of Receive Payment, `details` of Pay Bills) or `overPaymentAmount`, because the node sets them from the applied amounts and shows these amounts in the output. A JSON with one of these keys fails the item before the query. To set the amount of each document, use **Specific Invoices** or **Specific Bills** with row amounts.

## Open documents

The query reads the documents of the customer or vendor that match all of these conditions:

- `state` is `posted` or `partiallyPaid`.
- `totalTxnAmountDue` is more than 0.
- Pay Bills only: `isOnHold` is false.

The open amount of a document is `totalTxnAmountDue` minus `paymentInformation.totalTxnAmountSelectedForPayment`. A draft payment can select an amount of a document before it is paid. The node does not apply that amount a second time.

### More items for one customer or vendor

Each item reads the open documents with its own query. The query of a later item can return the open amount from before the payment of an earlier item. So the node keeps, for each document, the open amount that is left after each payment of the run. It uses the lower of this amount and the amount of the query. So two items of one run do not apply the same open amount.

- When the create of a payment surely failed, for example with HTTP 400, the node gives the amount back to the next items.
- When Sage Intacct possibly created the payment, for example after HTTP 502, the node keeps the amount. See [Possibly written data](common-concepts.md#possibly-written-data).
- The amounts apply to one run of the node. The next run starts with the amounts of the query.

The query also reads `key`, `invoiceNumber` or `billNumber`, `invoiceDate` or `createdDate`, `dueDate` and `currency.txnCurrency`. The query service returns up to 4000 documents in one page. More open documents need more pages, and each page is one API transaction.

## Apply To

### Oldest open documents first

The node sorts the open documents by the **Sort Oldest By** date, from the oldest to the newest. A document without a date comes last. Documents with the same date are sorted by key. The node applies the amount to each document, up to its open amount, until no amount is left.

### Specific documents

Add one row for each invoice or bill. Pick the document from the list (the open documents of the selected customer or vendor), by key, or by its invoice or bill number. Each row has an optional **Amount**:

- A row with an amount gets that amount. The amount must not be more than the open amount of the document.
- A row with 0 gets the rest of the payment amount, in the row order, up to the open amount of the document.

The item fails when a document is not open, is not a document of the customer or vendor, is in the list two times, or when the row amounts are more than the payment amount. When a number matches more than one open document, select the document by key.

### Leftover amount

When the amount is more than the amount that the node can apply, a part of the amount is left over.

- **Fail the Item** (default): the item fails, and the node does not create a payment. The error says the leftover amount.
- **Keep as Unapplied** (Receive Payment only): the node sends the leftover as `overPaymentAmount`. The spec says that Sage Intacct keeps the excess of a payment as an overpayment for later invoices. Use `overPaymentDimensions` in **Additional Fields (JSON)** to set the dimensions of the overpayment.

Pay Bills has no leftover option. The AP payment object of the spec has no field for an amount that is not applied. An amount for a vendor without a bill is an AP advance (`accounts-payable/advance`), which is a different transaction.

## Money and rounding

The REST API sends amounts as text with two decimals (format `decimal-precision-2`). This applies to all amounts that the node uses: the payment amounts of the detail lines, `overPaymentAmount` and `totalTxnAmountDue`. The currency fields do not set a different number of decimals.

- The node rounds the **Amount** and the row amounts to two decimals, half away from zero. For example, 10.005 becomes 10.01.
- The node reads a number from its text form, so a float error does not change the amount. For example, the result of `0.1 + 0.2` in an expression (0.30000000000000004) becomes 0.30.
- The node does all sums in whole cents. It sends each amount as text with two decimals, for example `"100.50"`.

## Currency

The payment has one transaction currency.

- With the **Currency** option, the node uses only the documents in that currency, and sends it as `txnCurrency.currency`.
- Without the option, the node sends the currency of the documents that it pays. When these documents have more than one currency, the item fails. Set the Currency option in that case.
- When the documents have no currency, the node does not send `txnCurrency`. Add it with **Additional Fields (JSON)** if your company needs it.

## Workflow actions

- Receive Payment: the default state of an AR payment in the spec is `complete`. Sage Intacct posts the payment when it creates it, so the node runs no action. The `submit` action of `accounts-receivable/payment` is for a payment that you create with the state `draft`.
- Pay Bills: the default state of an AP payment in the spec is `draft`. **Submit After Create** runs `POST /workflows/accounts-payable/payment/submit` with the key of the new payment. The state then is `submitted` or `confirmed`, as your approval setup sets. The node does not run `approve`, `confirm` or `print`. Use the **Run Action** operation of the Accounts Payable resource for them.

When the create works and the submit fails, the item fails with a message that says the key of the new payment. Do not run the item again, because that creates a second payment. Run the `submit` action on that payment instead. When the submit fails with a gateway error or a lost connection, the message says that the action possibly ran. Check the state of the payment before you run the action.

## Output

One item for each input item:

```json
{
	"key": "500",
	"id": "500",
	"href": "/objects/accounts-receivable/payment/500",
	"amount": "250.00",
	"appliedAmount": "250.00",
	"unappliedAmount": "0.00",
	"applied": [
		{ "invoiceKey": "12", "invoiceNumber": "INV-0012", "amount": "100.00" },
		{ "invoiceKey": "11", "invoiceNumber": "INV-0011", "amount": "150.00" }
	],
	"currency": "USD"
}
```

Pay Bills uses `billKey` and `billNumber` in `applied`. With **Submit After Create**, the output also has the `state` from the submit action.

## API transactions

| Operation                              | Calls for each item                  |
| -------------------------------------- | ------------------------------------ |
| Receive Payment                        | One query and one create             |
| Pay Bills                              | One query and one create             |
| Pay Bills with **Submit After Create** | One query, one create and one action |

A query with more than 4000 open documents needs more pages. The pickers add one API transaction for each page of a list.

## Errors and Continue On Fail

With **Continue On Fail**, a failed item gives an output item with `error` and `description`, and the next item runs. The `pairedItem` of each output item points to its input item. Do not use the n8n **Retry On Fail** setting with these operations. See [Retry On Fail](common-concepts.md#retry-on-fail).

When the create fails with a gateway error or a lost connection, Sage Intacct possibly created the payment. The item fails with the message `Sage Intacct possibly created the payment`, and the error item has `possiblyWritten: true`. Look for the payment in Sage Intacct before you run the item again, because a second run can create a second payment. See [Possibly written data](common-concepts.md#possibly-written-data).
