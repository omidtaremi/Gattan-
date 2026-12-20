/**
 * Sepidar POS (DbDasht_data) Explicit Read-Only Column Allowlists & Runtime Schema Inspector
 *
 * SECURITY & SAFETY RULES:
 * - ZERO `SELECT *` queries anywhere.
 * - Forbidden POS device & credential columns (PassPhrase, IPAddress, COMName, PortNumber, etc.)
 *   are strictly excluded and never queried or transmitted.
 * - Bank AccountNumber is masked before leaving the Windows machine.
 * - Monetary amounts remain strictly in Rials (no ÷10 / ×10 conversion).
 * - POS.PaymentChequeItem & POS.PaymentDraftItem columns are inspected dynamically at runtime
 *   via INFORMATION_SCHEMA.COLUMNS (filtering out any sensitive column names).
 */

import sql from 'mssql';

export const SEPIDAR_FORBIDDEN_COLUMNS = new Set([
  'passphrase',
  'ipaddress',
  'comname',
  'portnumber',
  'password',
  'passwordhash',
  'secret',
  'token',
  'pin',
  'privatekey',
]);

/**
 * Explicit allowlist per Sepidar POS table.
 * Each table's actual query intersects this allowlist with INFORMATION_SCHEMA.COLUMNS
 * so minor Sepidar version differences never break sync while strictly prohibiting SELECT *.
 */
export const TABLE_SPECS = {
  item: {
    schema: 'POS',
    table: 'Item',
    pk: 'ItemID',
    modCol: 'LastModificationDate',
    columns: [
      'ItemID',
      'Code',
      'Title',
      'ShortTitle',
      'ReceiptTitle',
      'Title_En',
      'Barcode',
      'IranCode',
      'Description',
      'Type',
      'UnitRef',
      'SecondaryUnitRef',
      'ReadFromScale',
      'CompoundBarcodeRef',
      'SalePrice',
      'PurchasePrice',
      'TaxExempt',
      'SaleTaxExempt',
      'PurchaseTaxExempt',
      'TaxPercent',
      'DutyPercent',
      'IsActive',
      'CreationDate',
      'LastModificationDate',
    ],
  },
  unit: {
    schema: 'POS',
    table: 'Unit',
    pk: 'UnitID',
    columns: ['UnitID', 'Title'],
  },
  item_sub_unit: {
    schema: 'POS',
    table: 'ItemSubUnit',
    pk: 'ItemSubUnitID',
    parentFk: 'ItemRef',
    columns: [
      'ItemSubUnitID',
      'ItemRef',
      'UnitRef',
      'UnitsRatio',
      'IsUnitRatioConstant',
      'BarCode',
    ],
  },
  item_group: {
    schema: 'POS',
    table: 'ItemGroup',
    pk: 'ItemGroupID',
    columns: [
      'ItemGroupID',
      'Title',
      'HierarchyTitle',
      'ParentGroupRef',
      'Code',
      'HierarchyCode',
    ],
  },
  item_group_item: {
    schema: 'POS',
    table: 'ItemGroupItem',
    pk: 'ItemGroupItemID',
    parentFk: 'ItemRef',
    columns: ['ItemGroupItemID', 'ItemGroupRef', 'ItemRef'],
  },
  item_sale_price: {
    schema: 'POS',
    table: 'ItemSalePrice',
    pk: 'ItemSalePriceID',
    parentFk: 'ItemRef',
    modCol: 'LastModificationDate',
    columns: [
      'ItemSalePriceID',
      'ItemRef',
      'PurchasePrice',
      'DefaultPrice',
      'Price0',
      'Price1',
      'Price2',
      'Price3',
      'Price4',
      'Price5',
      'Price6',
      'Price7',
      'Price8',
      'Price9',
      'Price10',
      'ItemSubUnitRef',
      'SalePriceMargin',
      'DiscountMargin',
      'CreationDate',
      'LastModificationDate',
      'Version',
    ],
  },
  party: {
    schema: 'POS',
    table: 'Party',
    pk: 'PartyID',
    modCol: 'LastModificationDate',
    columns: [
      'PartyID',
      'Type',
      'Code',
      'Title',
      'Name',
      'FirstName',
      'LastName',
      'NationalCode',
      'IdentificationCode',
      'EconomicCode',
      'Email',
      'IsCustomer',
      'IsVendor',
      'IsActive',
      'DLRef',
      'CustomerCredit',
      'Address',
      'CreationDate',
      'LastModificationDate',
    ],
  },
  party_phone: {
    schema: 'POS',
    table: 'PartyPhone',
    pk: 'PartyPhoneID',
    parentFk: 'PartyRef',
    columns: ['PartyPhoneID', 'PartyRef', 'Phone', 'Type', 'IsMain'],
  },
  bank: {
    schema: 'POS',
    table: 'Bank',
    pk: 'BankID',
    modCol: 'LastModificationDate',
    columns: ['BankID', 'Title', 'IsActive', 'LastModificationDate'],
  },
  bank_account: {
    schema: 'POS',
    table: 'BankAccount',
    pk: 'BankAccountID',
    modCol: 'LastModificationDate',
    columns: ['BankAccountID', 'BankRef', 'BranchTitle', 'AccountNumber', 'Title', 'IsActive', 'LastModificationDate'],
  },
  pos: {
    schema: 'POS',
    table: 'POS',
    pk: 'POSID',
    modCol: 'LastModificationDate',
    // Strictly EXCLUDES PassPhrase, IPAddress, COMName, PortNumber!
    columns: ['POSID', 'Code', 'Title', 'BankAccountRef', 'TerminalNo', 'IsActive', 'LastModificationDate'],
  },
  cash: {
    schema: 'POS',
    table: 'Cash',
    pk: 'CashID',
    modCol: 'LastModificationDate',
    columns: ['CashID', 'Code', 'Title', 'IsActive', 'LastModificationDate'],
  },
  stock: {
    schema: 'POS',
    table: 'Stock',
    pk: 'StockID',
    modCol: 'LastModificationDate',
    columns: ['StockID', 'Code', 'Title', 'IsActive', 'LastModificationDate'],
  },
  payment_type: {
    schema: 'POS',
    table: 'PaymentType',
    pk: 'PaymentTypeID',
    modCol: 'LastModificationDate',
    columns: ['PaymentTypeID', 'Title', 'Type', 'IsActive', 'LastModificationDate'],
  },
  sale_invoice: {
    schema: 'POS',
    table: 'SaleInvoice',
    pk: 'SaleInvoiceID',
    dateCol: 'Date',
    modCol: 'LastModificationDate',
    columns: [
      'SaleInvoiceID',
      'Number',
      'Date',
      'PartyRef',
      'PartyPhone',
      'PartyRealName',
      'OtherPartyName',
      'StockRef',
      'CashRef',
      'State',
      'SaleType',
      'Type',
      'IsReturn',
      'ReturnReason',
      'TotalPrice',
      'TotalDiscount',
      'TotalLoyaltyDiscount',
      'TotalTax',
      'TotalDuty',
      'TotalNetPrice',
      'RemainingPrice',
      'Description',
      'Time',
      'CreationTime',
      'InvoiceTime',
      'CreationDate',
      'LastModificationDate',
    ],
  },
  sale_invoice_item: {
    schema: 'POS',
    table: 'SaleInvoiceItem',
    pk: 'SaleInvoiceItemID',
    parentFk: 'SaleInvoiceRef',
    columns: [
      'SaleInvoiceItemID',
      'SaleInvoiceRef',
      'RowNumber',
      'ItemRef',
      'StockRef',
      'Quantity',
      'Fee',
      'Price',
      'Discount',
      'LoyaltyDiscount',
      'Tax',
      'Duty',
      'NetPrice',
      'Description',
    ],
  },
  purchase_invoice: {
    schema: 'POS',
    table: 'PurchaseInvoice',
    pk: 'PurchaseInvoiceID',
    dateCol: 'Date',
    modCol: 'LastModificationDate',
    columns: [
      'PurchaseInvoiceID',
      'Number',
      'Date',
      'PartyRef',
      'PartyPhone',
      'StockRef',
      'State',
      'Type',
      'IsReturn',
      'TotalPrice',
      'TotalDiscount',
      'TotalTax',
      'TotalDuty',
      'TotalNetPrice',
      'RemainingPrice',
      'Description',
      'CreationDate',
      'LastModificationDate',
    ],
  },
  purchase_invoice_item: {
    schema: 'POS',
    table: 'PurchaseInvoiceItem',
    pk: 'PurchaseInvoiceItemID',
    parentFk: 'PurchaseInvoiceRef',
    columns: [
      'PurchaseInvoiceItemID',
      'PurchaseInvoiceRef',
      'RowNumber',
      'ItemRef',
      'StockRef',
      'Quantity',
      'Fee',
      'Price',
      'Discount',
      'Tax',
      'Duty',
      'NetPrice',
      'Description',
    ],
  },
  receipt: {
    schema: 'POS',
    table: 'Receipt',
    pk: 'ReceiptID',
    dateCol: 'Date',
    modCol: 'LastModificationDate',
    columns: [
      'ReceiptID',
      'Number',
      'Date',
      'PartyRef',
      'DLRef',
      'SaleInvoiceRef',
      'PurchaseInvoiceRef',
      'FiscalPeriodRef',
      'CashRef',
      'CashierRef',
      'BankAccountRef',
      'PartyRealName',
      'OtherPartyName',
      'PartyPhone',
      'State',
      'Type',
      'VoucherType',
      'IsSettled',
      'Total',
      'Cash',
      'CashDiscount',
      'Amount',
      'CashAmount',
      'POSAmount',
      'BankAmount',
      'DraftAmount',
      'Description',
      'Time',
      'CreationTime',
      'CreationDate',
      'LastModificationDate',
    ],
  },
  receipt_pos_item: {
    schema: 'POS',
    table: 'ReceiptPOSItem',
    pk: 'ReceiptPOSItemID',
    parentFk: 'ReceiptRef',
    columns: [
      'ReceiptPOSItemID',
      'ReceiptRef',
      'POSRef',
      'BankAccountRef',
      'Amount',
      'TransactionNumber',
      'TrackingNumber',
      'ReferenceNumber',
      'CardNumber',
      'Date',
    ],
  },
  receipt_bank_item: {
    schema: 'POS',
    table: 'ReceiptBankReceiptItem',
    pk: 'ReceiptBankReceiptItemID',
    parentFk: 'ReceiptRef',
    columns: [
      'ReceiptBankReceiptItemID',
      'ReceiptRef',
      'BankAccountRef',
      'Amount',
      'Number',
      'TrackingNumber',
      'Date',
      'Description',
    ],
  },
  party_settlement: {
    schema: 'POS',
    table: 'PartySettlement',
    pk: 'PartySettlementID',
    columns: [
      'PartySettlementID',
      'PartyRef',
      'ReceiptRef',
      'PaymentRef',
      'SaleInvoiceRef',
      'PurchaseInvoiceRef',
      'FiscalPeriodRef',
      'Date',
      'State',
      'Amount',
      'TotalAmount',
      'RemainingSettlementAmount',
      'Description',
    ],
  },
  party_settlement_item: {
    schema: 'POS',
    table: 'PartySettlementItem',
    pk: 'PartySettlementItemID',
    columns: [
      'PartySettlementItemID',
      'PartySettlementRef',
      'PartyRef',
      'ReceiptRef',
      'PaymentRef',
      'SaleInvoiceRef',
      'PurchaseInvoiceRef',
      'VoucherType',
      'VoucherRef',
      'Amount',
      'RemainingAmount',
    ],
  },
  payment: {
    schema: 'POS',
    table: 'Payment',
    pk: 'PaymentID',
    dateCol: 'Date',
    modCol: 'LastModificationDate',
    columns: [
      'PaymentID',
      'Number',
      'Date',
      'PartyRef',
      'DLRef',
      'SaleInvoiceRef',
      'PurchaseInvoiceRef',
      'FiscalPeriodRef',
      'CashRef',
      'CashierRef',
      'BankAccountRef',
      'PartyRealName',
      'OtherPartyName',
      'PartyPhone',
      'TransmitReceiptRef',
      'State',
      'Type',
      'VoucherType',
      'IsSettled',
      'Total',
      'Cash',
      'CashDiscount',
      'Amount',
      'CashAmount',
      'DraftAmount',
      'ChequeAmount',
      'Description',
      'Time',
      'CreationTime',
      'CreationDate',
      'LastModificationDate',
    ],
  },
  offsetting: {
    schema: 'POS',
    table: 'OffSetting',
    pk: 'OffSettingID',
    dateCol: 'Date',
    modCol: 'LastModificationDate',
    columns: [
      'OffSettingID',
      'Number',
      'Date',
      'FiscalPeriodRef',
      'DebitPartyRef',
      'DebitRole',
      'CreditPartyRef',
      'CreditRole',
      'Amount',
      'Descriptoin',
      'Description',
      'VoucherRef',
      'CreationDate',
      'LastModificationDate',
    ],
  },
};

export function maskAccountNumber(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.length <= 4) return '****';
  return `${'*'.repeat(Math.max(4, s.length - 4))}${s.slice(-4)}`;
}

export function maskCardNumber(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length <= 4) return '****';
  return `${digits.slice(0, 6)}******${digits.slice(-4)}`;
}

const schemaCache = new Map();

/**
 * Inspects actual existing columns of a SQL Server table via INFORMATION_SCHEMA.COLUMNS.
 * Never guesses column names and strictly strips forbidden sensitive columns.
 */
export async function inspectTableColumns(pool, schemaName, tableName) {
  const key = `${schemaName}.${tableName}`;
  if (schemaCache.has(key)) return schemaCache.get(key);

  const req = pool.request();
  req.input('schemaName', sql.NVarChar(128), schemaName);
  req.input('tableName', sql.NVarChar(128), tableName);
  const res = await req.query(`
    SELECT COLUMN_NAME
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = @schemaName AND TABLE_NAME = @tableName
    ORDER BY ORDINAL_POSITION ASC
  `);
  const cols = (res.recordset || [])
    .map((r) => String(r.COLUMN_NAME || '').trim())
    .filter((col) => col && /^[A-Za-z0-9_]+$/.test(col) && !SEPIDAR_FORBIDDEN_COLUMNS.has(col.toLowerCase()));
  schemaCache.set(key, cols);
  return cols;
}

export async function resolveAllowedSelectColumns(pool, specKey) {
  const spec = TABLE_SPECS[specKey];
  if (!spec) throw new Error(`Unknown specKey: ${specKey}`);
  const actualCols = await inspectTableColumns(pool, spec.schema, spec.table);
  if (actualCols.length === 0) {
    return { exists: false, columns: [], hasModCol: false, hasDateCol: false, pkCol: null };
  }
  const actualLower = new Map(actualCols.map((c) => [c.toLowerCase(), c]));
  const selected = [];
  for (const col of spec.columns) {
    if (SEPIDAR_FORBIDDEN_COLUMNS.has(col.toLowerCase())) continue;
    const matched = actualLower.get(col.toLowerCase());
    if (matched) selected.push(matched);
  }
  const pkCol = actualLower.get(spec.pk.toLowerCase()) || selected[0] || null;
  const hasModCol = Boolean(spec.modCol && actualLower.has(spec.modCol.toLowerCase()));
  const hasDateCol = Boolean(spec.dateCol && actualLower.has(spec.dateCol.toLowerCase()));
  return {
    exists: true,
    schema: spec.schema,
    table: spec.table,
    columns: selected,
    pkCol,
    modCol: hasModCol ? actualLower.get(spec.modCol.toLowerCase()) : null,
    dateCol: hasDateCol ? actualLower.get(spec.dateCol.toLowerCase()) : null,
    parentFk: spec.parentFk ? actualLower.get(spec.parentFk.toLowerCase()) || null : null,
  };
}

/**
 * Runtime-inspected reader for POS.PaymentChequeItem and POS.PaymentDraftItem
 * (columns are never guessed; inspected from INFORMATION_SCHEMA.COLUMNS at runtime).
 */
export async function fetchPaymentAuxChildrenRuntime(pool, tableName, paymentIds) {
  if (!paymentIds || paymentIds.length === 0) return new Map();
  const cols = await inspectTableColumns(pool, 'POS', tableName);
  if (cols.length === 0) return new Map();
  const fkCol = cols.find((c) => c.toLowerCase() === 'paymentref') || cols.find((c) => c.toLowerCase().endsWith('paymentref'));
  if (!fkCol) return new Map();

  // Pick safe non-sensitive columns explicitly (never SELECT *)
  const safeCols = cols
    .filter((c) => !SEPIDAR_FORBIDDEN_COLUMNS.has(c.toLowerCase()))
    .slice(0, 30);
  const selectSql = safeCols.map((c) => `[${c}]`).join(', ');
  const out = new Map();

  const numericIds = paymentIds.map((id) => Number(id)).filter((n) => Number.isFinite(n));
  if (numericIds.length === 0) return out;

  // Parameterized chunks of 100 IDs
  for (let i = 0; i < numericIds.length; i += 100) {
    const slice = numericIds.slice(i, i + 100);
    const req = pool.request();
    const placeholders = slice.map((id, idx) => {
      const pname = `pid_${idx}`;
      req.input(pname, sql.BigInt, id);
      return `@${pname}`;
    });
    const res = await req.query(
      `SELECT ${selectSql} FROM [POS].[${tableName}] WHERE [${fkCol}] IN (${placeholders.join(', ')})`
    );
    for (const row of res.recordset || []) {
      const key = String(row[fkCol]);
      const sanitized = {};
      for (const c of safeCols) {
        let v = row[c];
        if (c.toLowerCase().includes('accountnumber') || c.toLowerCase().includes('accountno')) {
          v = maskAccountNumber(v);
        }
        sanitized[c] = v instanceof Date ? v.toISOString() : v;
      }
      const list = out.get(key) || [];
      list.push(sanitized);
      out.set(key, list);
    }
  }
  return out;
}

export function sanitizeRowForTransport(entityType, row) {
  const out = {};
  for (const [k, rawVal] of Object.entries(row || {})) {
    const low = k.toLowerCase();
    if (SEPIDAR_FORBIDDEN_COLUMNS.has(low)) continue;
    let v = rawVal instanceof Date ? rawVal.toISOString() : rawVal;
    if (entityType === 'bank_account' && low === 'accountnumber') {
      v = maskAccountNumber(v);
    } else if (low === 'cardnumber') {
      v = maskCardNumber(v);
    }
    out[k] = v;
  }
  return out;
}
