/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared Sepidar POS (Sepidar01) Integration Domain Contract,
 * Strict Field Allowlists, Sensitive-Field Masking, Status Code Mapping,
 * and Jalali Calendar Utilities (Zero Rial/Toman Conversion — All Amounts in Rials).
 */

export const SEPIDAR_SOURCE_SYSTEM = 'sepidar' as const;
export const SEPIDAR_DEFAULT_DB_NAME = 'Sepidar01' as const;
export const SEPIDAR_DEFAULT_SQL_HOST = 'PC-5' as const;
export const SEPIDAR_DEFAULT_SQL_INSTANCE = 'SEPIDAR' as const;
export const SEPIDAR_MAX_BATCH_SIZE = 500;

export type SepidarMasterEntityType =
  | 'item'
  | 'party'
  | 'bank'
  | 'bank_account'
  | 'pos'
  | 'cash'
  | 'stock'
  | 'payment_type';

export type SepidarDocumentEntityType =
  | 'sale_invoice'
  | 'purchase_invoice'
  | 'receipt'
  | 'payment'
  | 'offsetting';

export type SepidarEntityType = SepidarMasterEntityType | SepidarDocumentEntityType;

export type SepidarEntityGroup = 'master' | 'document';

export type SepidarMatchStatus =
  | 'new'
  | 'matched'
  | 'conflict'
  | 'needs_review'
  | 'rejected'
  | 'approved'
  | 'transferred'
  | 'updated_after_transfer';

export type SepidarSuggestedAction =
  | 'create_new'
  | 'link_existing'
  | 'update_existing'
  | 'manual_review'
  | 'reject';

export type SepidarStatusCodeGroup =
  | 'sale_state'
  | 'sale_type'
  | 'purchase_state'
  | 'purchase_type'
  | 'receipt_state'
  | 'receipt_type'
  | 'payment_state'
  | 'payment_type'
  | 'offsetting_state'
  | 'voucher_type';

export type SepidarMappedStatusMeaning =
  | 'unmapped'
  | 'draft'
  | 'confirmed'
  | 'cancelled'
  | 'returned'
  | 'ignored';

export const SEPIDAR_DEPRECATED_MASTER_ENTITY_TYPES: SepidarMasterEntityType[] = [
  'bank',
  'stock',
  'payment_type',
];

export const SEPIDAR_MASTER_ENTITY_TYPES: SepidarMasterEntityType[] = [
  'item',
  'party',
  'bank_account',
  'pos',
  'cash',
];

export const SEPIDAR_DOCUMENT_ENTITY_TYPES: SepidarDocumentEntityType[] = [
  'sale_invoice',
  'purchase_invoice',
  'receipt',
  'payment',
  'offsetting',
];

export const SEPIDAR_ALL_ENTITY_TYPES: SepidarEntityType[] = [
  ...SEPIDAR_MASTER_ENTITY_TYPES,
  ...SEPIDAR_DOCUMENT_ENTITY_TYPES,
];

export const SEPIDAR_ENTITY_LABELS_FA: Record<SepidarEntityType, string> = {
  item: 'کالاها (POS.Item)',
  party: 'مشتریان و تأمین‌کنندگان (POS.Party)',
  bank: 'بانک‌ها (POS.Bank)',
  bank_account: 'حساب‌های بانکی (POS.BankAccount)',
  pos: 'کارت‌خوان‌ها (POS.POS)',
  cash: 'صندوق‌های نقدی (POS.Cash)',
  stock: 'انبارها / Stock (POS.Stock)',
  payment_type: 'انواع پرداخت سپیدار (POS.PaymentType)',
  sale_invoice: 'اسناد فروش (POS.SaleInvoice)',
  purchase_invoice: 'اسناد خرید (POS.PurchaseInvoice)',
  receipt: 'اسناد دریافت و تسویه (POS.Receipt)',
  payment: 'اسناد پرداخت (POS.Payment)',
  offsetting: 'اسناد تهاتر حساب (POS.OffSetting)',
};

export const SEPIDAR_MATCH_STATUS_LABELS_FA: Record<SepidarMatchStatus, string> = {
  new: 'جدید',
  matched: 'تطبیق‌شده',
  conflict: 'متعارض',
  needs_review: 'نیازمند بررسی',
  rejected: 'ردشده',
  approved: 'تأییدشده',
  transferred: 'منتقل‌شده به ERP',
  updated_after_transfer: 'ویرایش جدید پس از انتقال',
};

export const SEPIDAR_STATUS_GROUP_LABELS_FA: Record<SepidarStatusCodeGroup, string> = {
  sale_state: 'وضعیت فاکتور فروش (SaleInvoice.State)',
  sale_type: 'نوع فروش (SaleInvoice.SaleType)',
  purchase_state: 'وضعیت فاکتور خرید (PurchaseInvoice.State)',
  purchase_type: 'نوع خرید (PurchaseInvoice.Type)',
  receipt_state: 'وضعیت سند دریافت (Receipt.State)',
  receipt_type: 'نوع سند دریافت (Receipt.Type)',
  payment_state: 'وضعیت سند پرداخت (Payment.State)',
  payment_type: 'نوع سند پرداخت (Payment.Type)',
  offsetting_state: 'وضعیت سند تهاتر (OffSetting.State)',
  voucher_type: 'نوع سند تسویه (PartySettlementItem.VoucherType)',
};

export const SEPIDAR_MAPPED_MEANING_LABELS_FA: Record<SepidarMappedStatusMeaning, string> = {
  unmapped: 'نگاشت‌نشده (نیازمند بررسی)',
  draft: 'پیش‌نویس',
  confirmed: 'قطعی / معتبر',
  cancelled: 'ابطال‌شده',
  returned: 'مرجوعی',
  ignored: 'نادیده گرفته‌شده',
};

/**
 * Explicit allowlist of permitted fields per Sepidar entity type.
 * Any field NOT listed here is strictly stripped before staging persistence.
 * Sensitive device fields (PassPhrase, IPAddress, COMName, PortNumber) are strictly forbidden.
 */
export const SEPIDAR_FORBIDDEN_FIELDS = new Set<string>([
  'PassPhrase',
  'passPhrase',
  'pass_phrase',
  'IPAddress',
  'ipAddress',
  'ip_address',
  'COMName',
  'comName',
  'com_name',
  'PortNumber',
  'portNumber',
  'port_number',
  'Password',
  'password',
  'Secret',
  'secret',
  'Creator',
  'LastModifier',
  'Version',
  'RowVersion',
]);

export const SEPIDAR_ALLOWED_FIELDS: Record<SepidarEntityType, readonly string[]> = {
  item: [
    'ItemID',
    'Code',
    'Title',
    'ShortTitle',
    'ReceiptTitle',
    'Title_En',
    'BarCode',
    'Barcode',
    'IranCode',
    'Type',
    'UnitRef',
    'UnitTitle',
    'SecondaryUnitRef',
    'ReadFromScale',
    'CompoundBarcodeRef',
    'ItemGroupRef',
    'ItemGroupTitle',
    'ItemGroupHierarchyTitle',
    'SalePrice',
    'DefaultPrice',
    'Price0',
    'Price1',
    'PurchasePrice',
    'TaxExempt',
    'SaleTaxExempt',
    'PurchaseTaxExempt',
    'IsActive',
    'TaxPercent',
    'DutyPercent',
    'Description',
    'LastModificationDate',
    'PriceLastModificationDate',
    'SalePrices', // sanitized array of POS.ItemSalePrice allowlisted fields
    'SubUnits', // sanitized array of POS.ItemSubUnit allowlisted fields
    'ItemGroups', // sanitized array of POS.ItemGroup allowlisted fields
  ],
  party: [
    'PartyId',
    'PartyID',
    'Type',
    'Code',
    'Title',
    'Name',
    'FirstName',
    'LastName',
    'NationalCode',
    'EconomicCode',
    'IdentificationCode',
    'Email',
    'IsActive',
    'IsVendor',
    'IsCustomer',
    'DLRef',
    'CustomerCredit',
    'Address',
    'CreationDate',
    'LastModificationDate',
    'Phones', // sanitized array of POS.PartyPhone allowlisted fields
  ],
  bank: ['BankId', 'Code', 'Title', 'LastModificationDate'],
  bank_account: [
    'BankAccountID',
    'BankRef',
    'BankBranchCode',
    'BankBranchTitle',
    'AccountNumberMasked',
    'AccountNumberHash',
    'Owner',
    'Active',
    'LastModificationDate',
  ],
  pos: [
    'POSId',
    'BankAccountRef',
    'TerminalNumber',
    'SerialNumber',
    'AcceptorNumber',
    'Active',
    'IsDefault',
    'LastModificationDate',
  ],
  cash: ['CashId', 'Title', 'IsActive', 'LastModificationDate'],
  stock: ['StockID', 'Code', 'Title', 'IsMain', 'LastModificationDate'],
  payment_type: ['PaymentTypeId', 'Title', 'Code', 'PaymentTypeCategoryRef', 'AccountSLRef'],
  sale_invoice: [
    'SaleInvoiceID',
    'Date',
    'Number',
    'PartyRef',
    'StockRef',
    'CashRef',
    'SaleType',
    'TotalPrice',
    'TotalDiscount',
    'TotalLoyaltyDiscount',
    'TotalTax',
    'TotalDuty',
    'TotalNetPrice',
    'ChangeReduction',
    'RemainingPrice',
    'State',
    'IsReturn',
    'FiscalPeriodRef',
    'SellerPartyRef',
    'SettlementValue',
    'IsEdited',
    'OriginalSaleInvoiceRef',
    'IsSettled',
    'Description',
    'PartyRealName',
    'PartyPhone',
    'Time',
    'CreationTime',
    'InvoiceTime',
    'CreationDate',
    'LastModificationDate',
    'Guid',
    'Items',
  ],
  purchase_invoice: [
    'PurchaseInvoiceID',
    'Date',
    'Number',
    'PartyRef',
    'StockRef',
    'Type',
    'TotalPrice',
    'TotalDiscount',
    'TotalTax',
    'TotalDuty',
    'TotalNetPrice',
    'RemainingPrice',
    'State',
    'IsReturn',
    'FiscalPeriodRef',
    'InvoiceNumber',
    'IsEdited',
    'OriginalPurchaseInvoiceRef',
    'IsSettled',
    'Description',
    'PartyRealName',
    'PartyPhone',
    'CreationDate',
    'LastModificationDate',
    'Items',
  ],
  receipt: [
    'ReceiptID',
    'Number',
    'Type',
    'State',
    'VoucherType',
    'PartyRef',
    'DLRef',
    'SaleInvoiceRef',
    'PurchaseInvoiceRef',
    'FiscalPeriodRef',
    'Date',
    'Amount',
    'Cash',
    'CashAmount',
    'POSAmount',
    'BankAmount',
    'DraftAmount',
    'CashDiscount',
    'Total',
    'CashRef',
    'PartyRealName',
    'OtherPartyName',
    'IsSettled',
    'BankAccountRef',
    'Description',
    'Time',
    'CreationTime',
    'CreationDate',
    'LastModificationDate',
    'PosItems',
    'BankReceiptItems',
    'Settlements',
  ],
  payment: [
    'PaymentID',
    'Number',
    'Type',
    'State',
    'VoucherType',
    'FiscalPeriodRef',
    'PartyRef',
    'DLRef',
    'SaleInvoiceRef',
    'PurchaseInvoiceRef',
    'Date',
    'Amount',
    'Cash',
    'CashAmount',
    'DraftAmount',
    'ChequeAmount',
    'CashDiscount',
    'Total',
    'CashRef',
    'PartyRealName',
    'OtherPartyName',
    'BankAccountRef',
    'IsSettled',
    'TransmitReceiptRef',
    'CashierRef',
    'Description',
    'Time',
    'CreationTime',
    'CreationDate',
    'LastModificationDate',
    'ChequeItems',
    'DraftItems',
    'Settlements',
    'HasUnverifiedAuxItems',
  ],
  offsetting: [
    'OffSettingID',
    'Number',
    'Date',
    'FiscalPeriodRef',
    'DebitPartyRef',
    'DebitRole',
    'CreditPartyRef',
    'CreditRole',
    'Amount',
    'Description',
    'Descriptoin',
    'VoucherRef',
    'CreationDate',
    'LastModificationDate',
  ],
};

export const SEPIDAR_CHILD_ALLOWED_FIELDS = {
  item_sale_price: [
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
  ] as const,
  item_sub_unit: [
    'ItemSubUnitID',
    'ItemRef',
    'UnitRef',
    'UnitTitle',
    'UnitsRatio',
    'IsUnitRatioConstant',
    'BarCode',
  ] as const,
  item_group: [
    'ItemGroupID',
    'Title',
    'HierarchyTitle',
    'Code',
    'HierarchyCode',
  ] as const,
  party_phone: ['PartyPhoneId', 'PartyRef', 'Phone', 'Type', 'IsMain'] as const,
  sale_invoice_item: [
    'SaleInvoiceItemID',
    'SaleInvoiceRef',
    'IsReturn',
    'RowNumber',
    'ItemRef',
    'Quantity',
    'ScaleQuantity',
    'Fee',
    'Price',
    'Discount',
    'LoyaltyDiscount',
    'Tax',
    'Duty',
    'NetPrice',
    'PurchasePrice',
    'Description',
    'StockRef',
    'ItemSubUnitRef',
    'VoucherItemQuantity',
    'ScaleInvoiceBarcode',
    'PercentageDiscount',
  ] as const,
  purchase_invoice_item: [
    'PurchaseInvoiceItemID',
    'PurchaseInvoiceRef',
    'IsReturn',
    'RowNumber',
    'ItemRef',
    'Quantity',
    'Fee',
    'Price',
    'Discount',
    'Tax',
    'Duty',
    'Description',
    'TransportPrice',
    'TransportTax',
    'TransportDuty',
    'StockRef',
    'ItemSubUnitRef',
    'VoucherItemQuantity',
    'MainUnitFee',
    'NetPrice',
    'TotalPrice',
  ] as const,
  receipt_pos_item: [
    'ReceiptPOSItemID',
    'ReceiptRef',
    'POSRef',
    'Amount',
    'TransactionNumber',
  ] as const,
  receipt_bank_item: [
    'ReceiptBankReceiptItemID',
    'ReceiptRef',
    'BankAccountRef',
    'Number',
    'Date',
    'Amount',
  ] as const,
  party_settlement: [
    'PartySettlementID',
    'PartySettlementItemID',
    'PartySettlementRef',
    'PartyRef',
    'ReceiptRef',
    'PaymentRef',
    'SaleInvoiceRef',
    'PurchaseInvoiceRef',
    'VoucherRef',
    'VoucherType',
    'Amount',
    'RemainingAmount',
    'TotalAmount',
    'RemainingSettlementAmount',
    'State',
    'FiscalPeriodRef',
    'Date',
    'Items',
  ] as const,
  party_settlement_item: [
    'PartySettlementItemID',
    'PartySettlementRef',
    'PartyRef',
    'ReceiptRef',
    'PaymentRef',
    'SaleInvoiceRef',
    'PurchaseInvoiceRef',
    'VoucherRef',
    'VoucherType',
    'Amount',
    'RemainingAmount',
  ] as const,
};

export interface SepidarAgentStockMapping {
  stockId: string;
  code?: string;
  title?: string;
  isMain?: boolean;
  erpWarehouseId?: string;
}

export interface SepidarAgentCashMapping {
  cashId: string;
  title?: string;
  erpCashDrawerId?: string;
}

export interface SepidarBackfillRequest {
  fromDate: string; // YYYY-MM-DD (Gregorian)
  toDate: string;   // YYYY-MM-DD (Gregorian)
  entityTypes: SepidarDocumentEntityType[];
  requestedBy: string;
  requestedAt: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  completedAt?: string;
  message?: string;
}

export interface SepidarAgentReleaseFileMeta {
  name: string;
  sha256: string;
  sizeBytes: number;
}

export interface SepidarAgentReleaseInfo {
  version: string;
  buildHash: string;
  generatedAt: string;
  files: SepidarAgentReleaseFileMeta[];
}

export type SepidarAgentUpdateStatus =
  | 'idle'
  | 'downloading'
  | 'restarting'
  | 'updated'
  | 'rolled_back'
  | 'failed';

export interface SepidarAgentSummary {
  agentId: string;
  agentName: string;
  branchId: string;
  branchName?: string;
  branchConfirmed: boolean;
  sourceSystem: 'sepidar';
  sourceDbName: string;
  apiKeyPrefix: string;
  keyRotatedAt: string;
  status: 'active' | 'paused' | 'revoked' | 'pending_branch';
  mappedStocks: SepidarAgentStockMapping[];
  mappedCashes: SepidarAgentCashMapping[];
  sqlServerStatus: 'connected' | 'error' | 'unknown';
  sqlServerMessage?: string;
  erpConnectionStatus: 'connected' | 'error' | 'unknown';
  agentVersion?: string;
  agentBuildHash?: string | null;
  autoUpdateEnabled: boolean;
  forceUpdateRequestedAt?: string | null;
  lastUpdateStatus?: SepidarAgentUpdateStatus | null;
  lastUpdateMessage?: string | null;
  lastUpdatedAt?: string | null;
  hostname?: string;
  syncIntervalSec: number;
  syncStartDate?: string | null; // YYYY-MM-DD (Gregorian SQL Date) — documents before this date are skipped
  syncEndDate?: string | null;   // YYYY-MM-DD (Gregorian SQL Date) — documents after this date are skipped
  online: boolean;
  lastSeenAt?: string | null;
  lastSuccessfulSyncAt?: string | null;
  lastError?: string | null;
  forceSyncRequestedAt?: string | null;
  backfillRequest?: SepidarBackfillRequest | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface SepidarCheckpointSummary {
  agentId: string;
  branchId: string;
  entityType: SepidarEntityType;
  lastModDate?: string | null;
  lastSourceId?: string | null;
  lastDocDate?: string | null;
  lastBatchId?: string | null;
  totalReceived: number;
  lastSyncedAt?: string | null;
}

export interface SepidarSyncRunSummary {
  runId: string;
  batchId: string;
  agentId: string;
  branchId: string;
  sourceDbName: string;
  entityType: SepidarEntityType;
  mode: 'incremental' | 'backfill' | 'manual';
  status: 'running' | 'completed' | 'partial' | 'failed';
  receivedCount: number;
  insertedCount: number;
  updatedCount: number;
  duplicateCount: number;
  conflictCount: number;
  errorCount: number;
  errorSummary?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

export interface SepidarFieldDiffItem {
  field: string;
  labelFa: string;
  sourceValue: string;
  erpValue: string;
}

export interface SepidarDuplicateCandidate {
  erpRecordId: string;
  invoiceNumber?: string;
  dateStr?: string;
  amountRial?: number;
  reason: string;
  confidence: 'high' | 'medium';
}

export interface SepidarStagingRecord {
  id: string;
  sourceSystem: 'sepidar';
  sourceDbName: string;
  agentId: string;
  branchId: string;
  entityGroup: SepidarEntityGroup;
  entityType: SepidarEntityType;
  sourceId: string;
  sourceParentId?: string | null;
  sourceModDate?: string | null;
  docDate?: string | null;
  jalaliDate?: string | null;
  jalaliYearMonth?: string | null;
  docNumber?: string | null;
  rawStateCode?: string | null;
  rawTypeCode?: string | null;
  rawSaleTypeCode?: string | null;
  rawVoucherTypeCode?: string | null;
  isReturn: boolean;
  isActiveInSource?: boolean | null;
  totalAmountRial: number;
  netAmountRial: number;
  payload: Record<string, any>;
  payloadHash: string;
  versionNo: number;
  changeHistory: Array<{
    versionNo: number;
    receivedAt: string;
    payloadHash: string;
    note?: string;
  }>;
  matchStatus: SepidarMatchStatus;
  matchReason?: string | null;
  suggestedAction?: SepidarSuggestedAction | null;
  suggestedErpId?: string | null;
  suggestedErpLabel?: string | null;
  erpEntityType?: string | null;
  erpRecordId?: string | null;
  diffSummary: SepidarFieldDiffItem[];
  validationErrors: string[];
  duplicateCandidates: SepidarDuplicateCandidate[];
  receivedAt: string;
  updatedAt: string;
  approvedAt?: string | null;
  approvedBy?: string | null;
  transferredAt?: string | null;
  transferredBy?: string | null;
  transferResult?: string | null;
  rejectedReason?: string | null;
  displayTitle?: string;
  sourceCode?: string | null;
  sourceBarcode?: string | null;
  titleIsBarcode?: boolean;
  titleBarcodeWarning?: string | null;
  resolvedPartySourceId?: string | null;
  resolvedPartyName?: string | null;
  resolvedPartyPhone?: string | null;
}

export interface SepidarStatusMappingRecord {
  branchId: string;
  codeGroup: SepidarStatusCodeGroup;
  rawCode: string;
  mappedMeaning: SepidarMappedStatusMeaning;
  labelFa: string;
  isConfirmed: boolean;
  updatedBy?: string | null;
  updatedAt?: string | null;
  observedCount?: number;
}

export interface SepidarDocumentTransferPreview {
  branchId: string;
  totalSelected: number;
  eligibleCount: number;
  blockedCount: number;
  grossAmountRial: number;
  discountAmountRial: number;
  taxDutyAmountRial: number;
  netAmountRial: number;
  returnAmountRial: number;
  returnCount: number;
  duplicateWarningCount: number;
  affectsInventory: false;
  affectsTreasury: false;
  safetyNoticeFa: string;
  eligibleIds: string[];
  blockedItems: Array<{
    id: string;
    entityType: SepidarDocumentEntityType;
    sourceId: string;
    docNumber?: string | null;
    reasons: string[];
  }>;
  duplicateWarnings: Array<{
    id: string;
    sourceId: string;
    docNumber?: string | null;
    candidates: SepidarDuplicateCandidate[];
  }>;
  missingItems?: SepidarMissingDocumentItem[];
}

export interface SepidarMissingDocumentItem {
  sourceId: string;
  stagingId: string | null;
  code: string;
  title: string;
  unitTitle: string | null;
  itemGroupTitle: string | null;
  salePriceRial: number;
  matchStatus: SepidarMatchStatus | null;
  suggestedErpId: string | null;
  suggestedErpLabel: string | null;
  referencedDocCount: number;
}

export interface SepidarMasterOverrideFields {
  title?: string;
  accountingCode?: string;
  barcode?: string;
  categoryId?: string;
  createCategoryName?: string;
  unit?: 'عدد' | 'کیلو';
  productSupplyType?: 'produced' | 'resale' | 'repackaged';
}

export interface SepidarBatchCreateProductPreviewItem {
  stagingId: string;
  sourceId: string;
  code: string;
  title: string;
  barcode: string;
  salePriceRial: number;
  isActiveInSource: boolean | null;
  soldInInvoices: boolean;
  sepidarUnitTitle: string | null;
  readFromScale: boolean;
  resolvedUnit: 'عدد' | 'کیلو';
  unitDetectedBy: 'unit_title' | 'scale_flag' | 'fallback';
  sepidarGroupTitle: string | null;
  sepidarGroupHierarchyTitle: string | null;
  resolvedCategoryId: string | null;
  resolvedCategoryName: string;
  willCreateCategory: boolean;
  resolvedSupplyType: 'produced' | 'resale' | 'repackaged';
}

export interface SepidarBatchCreateProductSkippedItem {
  stagingId: string;
  sourceId: string;
  code: string;
  title: string;
  reason: string;
}

export interface SepidarBatchCreateProductsResponse {
  dryRun: boolean;
  mode: 'selected' | 'all_unmatched';
  totalScanned: number;
  eligibleCount: number;
  createdCount: number;
  createdCategoryCount: number;
  skippedCount: number;
  plannedNewCategories: string[];
  createdCategories: Array<{ id: string; name: string }>;
  eligibleItems: SepidarBatchCreateProductPreviewItem[];
  skippedItems: SepidarBatchCreateProductSkippedItem[];
  transferBatchId?: string;
  message: string;
}

export interface SepidarMonthlyControlFigures {
  branchId: string;
  jalaliYearMonth: string;
  posInvoiceCount?: number | null;
  posGrossSalesRial?: number | null;
  posDiscountRial?: number | null;
  posTaxDutyRial?: number | null;
  posNetSalesRial?: number | null;
  posReturnsRial?: number | null;
  posCashReceiptsRial?: number | null;
  posCardReceiptsRial?: number | null;
  posBankReceiptsRial?: number | null;
  notes?: string;
  updatedBy?: string | null;
  updatedAt?: string | null;
}

export interface SepidarMonthlyReconciliationReport {
  branchId: string;
  branchName: string;
  jalaliYearMonth: string;
  availableMonths: string[];
  computed: {
    confirmedInvoiceCount: number;
    grossSalesRial: number;
    discountRial: number;
    taxAndDutyRial: number;
    netSalesRial: number;
    returnsCount: number;
    returnsRial: number;
    cashReceiptsRial: number;
    posCardReceiptsRial: number;
    bankReceiptsRial: number;
    remainingUnsettledRial: number;
    needsReviewCount: number;
    needsReviewAmountRial: number;
    transferredCount: number;
  };
  controlFigures: SepidarMonthlyControlFigures | null;
  variances: {
    invoiceCountDiff: number | null;
    grossSalesDiffRial: number | null;
    discountDiffRial: number | null;
    taxDutyDiffRial: number | null;
    netSalesDiffRial: number | null;
    returnsDiffRial: number | null;
    cashReceiptsDiffRial: number | null;
    cardReceiptsDiffRial: number | null;
    bankReceiptsDiffRial: number | null;
  };
}

export interface SepidarTransferHistoryItem {
  id: string;
  branchId: string;
  transferBatchId: string;
  transferScope: 'master' | 'document';
  entityType: string;
  recordCount: number;
  totalAmountRial: number;
  summary: Record<string, any>;
  approvedBy: string;
  approvedAt: string;
  notes: string;
}

export interface SepidarImportedDocumentRecord {
  id: string;
  stagingRecordId: string;
  branchId: string;
  agentId: string;
  sourceSystem: 'sepidar';
  sourceDbName: string;
  docType: SepidarDocumentEntityType;
  sourceId: string;
  docNumber?: string | null;
  docDate?: string | null;
  jalaliDate?: string | null;
  jalaliYearMonth?: string | null;
  isReturn: boolean;
  mappedStatus: string;
  rawStateCode?: string | null;
  totalAmountRial: number;
  netAmountRial: number;
  resolvedRefs: Record<string, any>;
  documentSnapshot: Record<string, any>;
  affectsInventory: boolean;
  affectsTreasury: boolean;
  approvedBy: string;
  approvedAt: string;
  transferBatchId: string;
}

export interface SepidarErrorLogItem {
  id: number;
  branchId: string;
  agentId?: string | null;
  runId?: string | null;
  entityType?: string | null;
  sourceId?: string | null;
  severity: 'info' | 'warning' | 'error';
  errorCode: string;
  errorMessage: string;
  details: Record<string, any>;
  resolved: boolean;
  createdAt: string;
}

export interface SepidarAuditLogItem {
  id: number;
  branchId: string;
  agentId?: string | null;
  actorUserId?: string | null;
  actorUsername: string;
  action: string;
  entityType?: string | null;
  targetId?: string | null;
  details: Record<string, any>;
  ipAddress?: string | null;
  createdAt: string;
}

export function isSepidarEntityType(val: string): val is SepidarEntityType {
  return (SEPIDAR_ALL_ENTITY_TYPES as string[]).includes(val);
}

export function isSepidarDeprecatedMasterEntityType(val: string): val is SepidarMasterEntityType {
  return (SEPIDAR_DEPRECATED_MASTER_ENTITY_TYPES as string[]).includes(val);
}

export function getSepidarEntityGroup(entityType: SepidarEntityType): SepidarEntityGroup {
  return (SEPIDAR_MASTER_ENTITY_TYPES as string[]).includes(entityType) ||
    (SEPIDAR_DEPRECATED_MASTER_ENTITY_TYPES as string[]).includes(entityType)
    ? 'master'
    : 'document';
}

/**
 * Masks bank account or card numbers so full numbers are never displayed in staging tables, reports, or logs.
 */
export function maskSensitiveAccountNumber(raw: unknown): string {
  const digits = String(raw ?? '').replace(/\s+/g, '').trim();
  if (!digits) return '';
  if (digits.length <= 4) return '****';
  if (digits.length <= 8) {
    return `${digits.slice(0, 2)}${'*'.repeat(digits.length - 4)}${digits.slice(-2)}`;
  }
  return `${digits.slice(0, 4)}${'*'.repeat(Math.max(4, digits.length - 8))}${digits.slice(-4)}`;
}

/**
 * Normalizes a monetary value strictly as Rial integer (NO division or multiplication by 10).
 */
export function toRialInteger(val: unknown): number {
  if (val === null || val === undefined || val === '') return 0;
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num);
}

export function toFiniteNumber(val: unknown, fallback = 0): number {
  if (val === null || val === undefined || val === '') return fallback;
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

export function cleanOptionalString(val: unknown, maxLen = 500): string | null {
  if (val === null || val === undefined) return null;
  const str = String(val).trim();
  if (!str) return null;
  return str.slice(0, maxLen);
}

/**
 * Converts a Gregorian ISO date string (e.g. "2026-04-12T10:20:00") to Jalali YYYY/MM/DD & YYYY-MM
 * using standard Jalali calendar conversion (zero external dependency, works identically on server & browser).
 */
export function gregorianToJalali(gy: number, gm: number, gd: number): { jy: number; jm: number; jd: number } {
  const g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  let jy = gy <= 1600 ? 0 : 979;
  let gy2 = gy <= 1600 ? gy - 621 : gy - 1600;
  const gy3 = gm > 2 ? gy2 + 1 : gy2;
  let days =
    365 * gy2 +
    Math.floor((gy3 + 3) / 4) -
    Math.floor((gy3 + 99) / 100) +
    Math.floor((gy3 + 399) / 400) -
    80 +
    gd +
    g_d_m[gm - 1];
  jy += 33 * Math.floor(days / 12053);
  days %= 12053;
  jy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    jy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  const jm = days < 186 ? 1 + Math.floor(days / 31) : 7 + Math.floor((days - 186) / 30);
  const jd = 1 + (days < 186 ? days % 31 : (days - 186) % 30);
  return { jy, jm, jd };
}

/**
 * Converts a Jalali date (e.g. 1405, 1, 1) to Gregorian (2026, 3, 21).
 */
export function jalaliToGregorian(jy: number, jm: number, jd: number): { gy: number; gm: number; gd: number } {
  let gy = jy <= 979 ? 621 : 1600;
  let jy2 = jy <= 979 ? jy : jy - 979;
  let days =
    365 * jy2 +
    Math.floor(jy2 / 33) * 8 +
    Math.floor(((jy2 % 33) + 3) / 4) +
    78 +
    jd +
    (jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186);
  gy += 400 * Math.floor(days / 146097);
  days %= 146097;
  if (days > 36524) {
    gy += 100 * Math.floor(--days / 36524);
    days %= 36524;
    if (days >= 365) days++;
  }
  gy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    gy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  let gd = days + 1;
  const isLeap = (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0;
  const salA = [0, 31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 1;
  while (gm <= 12 && gd > salA[gm]) {
    gd -= salA[gm];
    gm++;
  }
  return { gy, gm, gd };
}

function toAsciiDigits(raw: string): string {
  return raw
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

/**
 * Parses either a Jalali date (1405/01/01 or 1405-01-01) or Gregorian date (2026-03-21)
 * into a canonical Gregorian ISO YYYY-MM-DD string suitable for SQL Server Date filtering.
 * Returns null if input is empty; throws if malformed.
 */
export function normalizeSyncStartDate(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = toAsciiDigits(String(raw)).trim();
  if (!s) return null;

  const jalaliMatch = s.match(/^(1[34]\d{2})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (jalaliMatch) {
    const jy = Number(jalaliMatch[1]);
    const jm = Number(jalaliMatch[2]);
    const jd = Number(jalaliMatch[3]);
    if (jm < 1 || jm > 12 || jd < 1 || jd > 31 || (jm > 6 && jd > 30)) {
      throw new Error('تاریخ شمسی واردشده نامعتبر است (مثال معتبر: 1405/01/01).');
    }
    const { gy, gm, gd } = jalaliToGregorian(jy, jm, jd);
    return `${String(gy).padStart(4, '0')}-${String(gm).padStart(2, '0')}-${String(gd).padStart(2, '0')}`;
  }

  const gregMatch = s.match(/^(20\d{2}|19\d{2})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (gregMatch) {
    const gy = Number(gregMatch[1]);
    const gm = Number(gregMatch[2]);
    const gd = Number(gregMatch[3]);
    const dt = new Date(Date.UTC(gy, gm - 1, gd));
    if (dt.getUTCFullYear() !== gy || dt.getUTCMonth() !== gm - 1 || dt.getUTCDate() !== gd) {
      throw new Error('تاریخ میلادی واردشده نامعتبر است (مثال معتبر: 2026-03-21).');
    }
    return `${String(gy).padStart(4, '0')}-${String(gm).padStart(2, '0')}-${String(gd).padStart(2, '0')}`;
  }

  throw new Error('فرمت تاریخ شروع معتبر نیست (مثال شمسی: 1405/01/01 یا میلادی: 2026-03-21).');
}

export function formatSyncStartDateDualFa(isoDate?: string | null): {
  jalali: string;
  gregorian: string;
} | null {
  if (!isoDate) return null;
  const m = String(isoDate).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const { jy, jm, jd } = gregorianToJalali(Number(m[1]), Number(m[2]), Number(m[3]));
  return {
    jalali: `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`,
    gregorian: `${m[1]}-${m[2]}-${m[3]}`,
  };
}

export function extractJalaliDateInfo(rawDate: unknown): {
  jalaliDate: string | null;
  jalaliYearMonth: string | null;
} {
  const s = String(rawDate ?? '').trim();
  if (!s) return { jalaliDate: null, jalaliYearMonth: null };
  // Already Jalali YYYY/MM/DD or YYYY-MM-DD (13xx or 14xx)
  const jMatch = s.match(/^(1[34]\d{2})[/-](\d{1,2})[/-](\d{1,2})/);
  if (jMatch) {
    const jy = jMatch[1];
    const jm = jMatch[2].padStart(2, '0');
    const jd = jMatch[3].padStart(2, '0');
    return {
      jalaliDate: `${jy}/${jm}/${jd}`,
      jalaliYearMonth: `${jy}-${jm}`,
    };
  }
  // Gregorian YYYY-MM-DD...
  const gMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (gMatch) {
    const gy = Number(gMatch[1]);
    const gm = Number(gMatch[2]);
    const gd = Number(gMatch[3]);
    if (gy >= 1900 && gm >= 1 && gm <= 12 && gd >= 1 && gd <= 31) {
      const { jy, jm, jd } = gregorianToJalali(gy, gm, gd);
      const jmStr = String(jm).padStart(2, '0');
      const jdStr = String(jd).padStart(2, '0');
      return {
        jalaliDate: `${jy}/${jmStr}/${jdStr}`,
        jalaliYearMonth: `${jy}-${jmStr}`,
      };
    }
  }
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    const { jy, jm, jd } = gregorianToJalali(
      parsed.getUTCFullYear(),
      parsed.getUTCMonth() + 1,
      parsed.getUTCDate()
    );
    const jmStr = String(jm).padStart(2, '0');
    const jdStr = String(jd).padStart(2, '0');
    return {
      jalaliDate: `${jy}/${jmStr}/${jdStr}`,
      jalaliYearMonth: `${jy}-${jmStr}`,
    };
  }
  return { jalaliDate: null, jalaliYearMonth: null };
}

function pickAllowed(
  raw: Record<string, unknown>,
  allowedFields: readonly string[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of allowedFields) {
    if (SEPIDAR_FORBIDDEN_FIELDS.has(key)) continue;
    if (Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined) {
      out[key] = raw[key];
    }
  }
  return out;
}

/**
 * Strictly sanitizes and allowlists a single Sepidar payload record before staging persistence.
 * Strips all forbidden/technical fields, masks bank account numbers, and keeps all amounts in raw Rials.
 */
export function sanitizeSepidarPayload(
  entityType: SepidarEntityType,
  rawInput: unknown
): {
  sourceId: string;
  sourceModDate: string | null;
  docDate: string | null;
  docNumber: string | null;
  rawStateCode: string | null;
  rawTypeCode: string | null;
  rawSaleTypeCode: string | null;
  rawVoucherTypeCode: string | null;
  isReturn: boolean;
  isActiveInSource: boolean | null;
  totalAmountRial: number;
  netAmountRial: number;
  payload: Record<string, any>;
} | null {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return null;
  }
  const raw = rawInput as Record<string, unknown>;
  const allowed = SEPIDAR_ALLOWED_FIELDS[entityType];
  const clean = pickAllowed(raw, allowed) as Record<string, any>;

  // Entity-specific child sanitization and metadata extraction
  let sourceId = '';
  let sourceModDate: string | null = cleanOptionalString(clean.LastModificationDate, 64);
  let docDate: string | null = null;
  let docNumber: string | null = null;
  let rawStateCode: string | null = null;
  let rawTypeCode: string | null = null;
  let rawSaleTypeCode: string | null = null;
  let rawVoucherTypeCode: string | null = null;
  let isReturn = false;
  let isActiveInSource: boolean | null = null;
  let totalAmountRial = 0;
  let netAmountRial = 0;

  switch (entityType) {
    case 'item': {
      sourceId = String(clean.ItemID ?? '').trim();
      isActiveInSource = clean.IsActive === undefined ? null : Boolean(clean.IsActive);
      const normalizedBarcode = cleanOptionalString(
        raw.BarCode ?? raw.Barcode ?? clean.BarCode ?? clean.Barcode,
        120
      );
      if (normalizedBarcode) {
        clean.BarCode = normalizedBarcode;
      }
      delete clean.Barcode;
      if (clean.TaxPercent !== undefined) clean.TaxPercent = toFiniteNumber(clean.TaxPercent, 0);
      if (clean.DutyPercent !== undefined) clean.DutyPercent = toFiniteNumber(clean.DutyPercent, 0);
      if (clean.SalePrice !== undefined && clean.SalePrice !== null) {
        clean.SalePrice = toRialInteger(clean.SalePrice);
      }
      if (clean.DefaultPrice !== undefined && clean.DefaultPrice !== null) {
        clean.DefaultPrice = toRialInteger(clean.DefaultPrice);
      }
      if (clean.Price0 !== undefined && clean.Price0 !== null) {
        clean.Price0 = toRialInteger(clean.Price0);
      }
      if (clean.Price1 !== undefined && clean.Price1 !== null) {
        clean.Price1 = toRialInteger(clean.Price1);
      }
      if (clean.PurchasePrice !== undefined && clean.PurchasePrice !== null) {
        clean.PurchasePrice = toRialInteger(clean.PurchasePrice);
      }
      if (Array.isArray(raw.SalePrices)) {
        clean.SalePrices = raw.SalePrices.filter((sp) => sp && typeof sp === 'object')
          .slice(0, 20)
          .map((sp) => {
            const picked = pickAllowed(
              sp as Record<string, unknown>,
              SEPIDAR_CHILD_ALLOWED_FIELDS.item_sale_price
            );
            for (const priceKey of [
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
            ]) {
              if (picked[priceKey] !== undefined && picked[priceKey] !== null) {
                picked[priceKey] = toRialInteger(picked[priceKey]);
              }
            }
            return picked;
          });
      }
      if (Array.isArray(raw.SubUnits)) {
        clean.SubUnits = raw.SubUnits.filter((su) => su && typeof su === 'object')
          .slice(0, 20)
          .map((su) => {
            const picked = pickAllowed(
              su as Record<string, unknown>,
              SEPIDAR_CHILD_ALLOWED_FIELDS.item_sub_unit
            ) as Record<string, any>;
            if (picked.UnitsRatio !== undefined && picked.UnitsRatio !== null) {
              picked.UnitsRatio = toFiniteNumber(picked.UnitsRatio, 1);
            }
            if (picked.IsUnitRatioConstant !== undefined) {
              picked.IsUnitRatioConstant = Boolean(picked.IsUnitRatioConstant);
            }
            return picked;
          });
      }
      if (Array.isArray(raw.ItemGroups)) {
        clean.ItemGroups = raw.ItemGroups.filter((g) => g && typeof g === 'object')
          .slice(0, 20)
          .map((g) =>
            pickAllowed(g as Record<string, unknown>, SEPIDAR_CHILD_ALLOWED_FIELDS.item_group)
          );
      }
      if (clean.ReadFromScale !== undefined && clean.ReadFromScale !== null) {
        clean.ReadFromScale = Boolean(clean.ReadFromScale);
      }
      const resolvedSalePrice = extractSepidarItemSalePriceRial(clean);
      if (resolvedSalePrice > 0) {
        clean.SalePrice = resolvedSalePrice;
      }
      break;
    }
    case 'party': {
      sourceId = String(clean.PartyId ?? '').trim();
      isActiveInSource = clean.IsActive === undefined ? null : Boolean(clean.IsActive);
      rawTypeCode = cleanOptionalString(clean.Type, 32);
      if (clean.CustomerCredit !== undefined) {
        clean.CustomerCredit = toRialInteger(clean.CustomerCredit);
      }
      if (Array.isArray(raw.Phones)) {
        clean.Phones = raw.Phones.filter((p) => p && typeof p === 'object')
          .slice(0, 20)
          .map((p) => pickAllowed(p as Record<string, unknown>, SEPIDAR_CHILD_ALLOWED_FIELDS.party_phone));
      } else {
        clean.Phones = [];
      }
      break;
    }
    case 'bank': {
      sourceId = String(clean.BankId ?? '').trim();
      break;
    }
    case 'bank_account': {
      sourceId = String(clean.BankAccountID ?? '').trim();
      isActiveInSource = clean.Active === undefined ? null : Boolean(clean.Active);
      // Mask raw AccountNumber if supplied; never persist plaintext full account number in staging/logs
      const rawAccNo = raw.AccountNumber ?? clean.AccountNumberMasked ?? '';
      clean.AccountNumberMasked = maskSensitiveAccountNumber(rawAccNo);
      delete clean.AccountNumber;
      break;
    }
    case 'pos': {
      sourceId = String(clean.POSId ?? '').trim();
      isActiveInSource = clean.Active === undefined ? null : Boolean(clean.Active);
      // Explicitly ensure sensitive device fields are absent
      delete clean.PassPhrase;
      delete clean.IPAddress;
      delete clean.COMName;
      delete clean.PortNumber;
      break;
    }
    case 'cash': {
      sourceId = String(clean.CashId ?? '').trim();
      isActiveInSource = clean.IsActive === undefined ? null : Boolean(clean.IsActive);
      break;
    }
    case 'stock': {
      sourceId = String(clean.StockID ?? '').trim();
      break;
    }
    case 'payment_type': {
      sourceId = String(clean.PaymentTypeId ?? '').trim();
      break;
    }
    case 'sale_invoice': {
      sourceId = String(clean.SaleInvoiceID ?? '').trim();
      docDate = cleanOptionalString(clean.Date, 64);
      docNumber = cleanOptionalString(clean.Number, 64);
      rawStateCode = cleanOptionalString(clean.State, 32);
      rawSaleTypeCode = cleanOptionalString(clean.SaleType, 32);
      isReturn = Boolean(clean.IsReturn);
      clean.TotalPrice = toRialInteger(clean.TotalPrice);
      clean.TotalDiscount = toRialInteger(clean.TotalDiscount);
      clean.TotalLoyaltyDiscount = toRialInteger(clean.TotalLoyaltyDiscount);
      clean.TotalTax = toRialInteger(clean.TotalTax);
      clean.TotalDuty = toRialInteger(clean.TotalDuty);
      clean.TotalNetPrice = toRialInteger(clean.TotalNetPrice);
      clean.ChangeReduction = toRialInteger(clean.ChangeReduction);
      clean.RemainingPrice = toRialInteger(clean.RemainingPrice);
      clean.SettlementValue = toRialInteger(clean.SettlementValue);
      totalAmountRial = clean.TotalPrice;
      netAmountRial = clean.TotalNetPrice;
      clean.Items = Array.isArray(raw.Items)
        ? raw.Items.filter((it) => it && typeof it === 'object')
            .slice(0, 500)
            .map((it) => {
              const c = pickAllowed(
                it as Record<string, unknown>,
                SEPIDAR_CHILD_ALLOWED_FIELDS.sale_invoice_item
              ) as Record<string, any>;
              c.Quantity = toFiniteNumber(c.Quantity, 0);
              if (c.ScaleQuantity !== undefined) c.ScaleQuantity = toFiniteNumber(c.ScaleQuantity, 0);
              c.Fee = toRialInteger(c.Fee);
              c.Price = toRialInteger(c.Price);
              c.Discount = toRialInteger(c.Discount);
              c.LoyaltyDiscount = toRialInteger(c.LoyaltyDiscount);
              c.Tax = toRialInteger(c.Tax);
              c.Duty = toRialInteger(c.Duty);
              c.NetPrice = toRialInteger(c.NetPrice);
              if (c.PurchasePrice !== undefined) c.PurchasePrice = toRialInteger(c.PurchasePrice);
              c.IsReturn = Boolean(c.IsReturn);
              return c;
            })
        : [];
      break;
    }
    case 'purchase_invoice': {
      sourceId = String(clean.PurchaseInvoiceID ?? '').trim();
      docDate = cleanOptionalString(clean.Date, 64);
      docNumber = cleanOptionalString(clean.Number ?? clean.InvoiceNumber, 64);
      rawStateCode = cleanOptionalString(clean.State, 32);
      rawTypeCode = cleanOptionalString(clean.Type, 32);
      isReturn = Boolean(clean.IsReturn);
      clean.TotalPrice = toRialInteger(clean.TotalPrice);
      clean.TotalDiscount = toRialInteger(clean.TotalDiscount);
      clean.TotalTax = toRialInteger(clean.TotalTax);
      clean.TotalDuty = toRialInteger(clean.TotalDuty);
      clean.TotalNetPrice = toRialInteger(clean.TotalNetPrice);
      clean.RemainingPrice = toRialInteger(clean.RemainingPrice);
      totalAmountRial = clean.TotalPrice;
      netAmountRial = clean.TotalNetPrice;
      clean.Items = Array.isArray(raw.Items)
        ? raw.Items.filter((it) => it && typeof it === 'object')
            .slice(0, 500)
            .map((it) => {
              const c = pickAllowed(
                it as Record<string, unknown>,
                SEPIDAR_CHILD_ALLOWED_FIELDS.purchase_invoice_item
              ) as Record<string, any>;
              c.Quantity = toFiniteNumber(c.Quantity, 0);
              c.Fee = toRialInteger(c.Fee);
              c.Price = toRialInteger(c.Price);
              c.Discount = toRialInteger(c.Discount);
              c.Tax = toRialInteger(c.Tax);
              c.Duty = toRialInteger(c.Duty);
              c.TransportPrice = toRialInteger(c.TransportPrice);
              c.TransportTax = toRialInteger(c.TransportTax);
              c.TransportDuty = toRialInteger(c.TransportDuty);
              c.MainUnitFee = toRialInteger(c.MainUnitFee);
              c.NetPrice = toRialInteger(c.NetPrice);
              c.TotalPrice = toRialInteger(c.TotalPrice);
              c.IsReturn = Boolean(c.IsReturn);
              return c;
            })
        : [];
      break;
    }
    case 'receipt': {
      sourceId = String(clean.ReceiptID ?? '').trim();
      docDate = cleanOptionalString(clean.Date, 64);
      docNumber = cleanOptionalString(clean.Number, 64);
      rawStateCode = cleanOptionalString(clean.State, 32);
      rawTypeCode = cleanOptionalString(clean.Type, 32);
      rawVoucherTypeCode = cleanOptionalString(clean.VoucherType, 32);
      const hasCashCol = raw.Cash !== undefined || raw.CashAmount !== undefined;
      const hasTotalCol = raw.Total !== undefined || raw.Amount !== undefined;
      if (hasCashCol) {
        clean.Cash = toRialInteger(clean.Cash ?? clean.CashAmount);
      } else {
        delete clean.Cash;
      }
      if (clean.CashAmount !== undefined) clean.CashAmount = toRialInteger(clean.CashAmount);
      if (clean.POSAmount !== undefined) clean.POSAmount = toRialInteger(clean.POSAmount);
      if (clean.BankAmount !== undefined) clean.BankAmount = toRialInteger(clean.BankAmount);
      if (clean.DraftAmount !== undefined) clean.DraftAmount = toRialInteger(clean.DraftAmount);
      clean.CashDiscount = toRialInteger(clean.CashDiscount);
      if (hasTotalCol) {
        clean.Total = toRialInteger(clean.Total ?? clean.Amount);
      } else {
        delete clean.Total;
      }
      if (clean.Amount !== undefined) clean.Amount = toRialInteger(clean.Amount);
      clean.PosItems = Array.isArray(raw.PosItems)
        ? raw.PosItems.filter((x) => x && typeof x === 'object')
            .slice(0, 100)
            .map((x) => {
              const c = pickAllowed(
                x as Record<string, unknown>,
                SEPIDAR_CHILD_ALLOWED_FIELDS.receipt_pos_item
              ) as Record<string, any>;
              c.Amount = toRialInteger(c.Amount);
              return c;
            })
        : [];
      const rawBankItems = Array.isArray(raw.BankReceiptItems)
        ? raw.BankReceiptItems
        : Array.isArray(raw.BankItems)
        ? raw.BankItems
        : [];
      clean.BankReceiptItems = rawBankItems
        .filter((x) => x && typeof x === 'object')
        .slice(0, 100)
        .map((x) => {
          const c = pickAllowed(
            x as Record<string, unknown>,
            SEPIDAR_CHILD_ALLOWED_FIELDS.receipt_bank_item
          ) as Record<string, any>;
          c.Amount = toRialInteger(c.Amount);
          return c;
        });
      const posSum = clean.PosItems.reduce((acc: number, it: any) => acc + toRialInteger(it?.Amount), 0);
      const bankSum = clean.BankReceiptItems.reduce((acc: number, it: any) => acc + toRialInteger(it?.Amount), 0);
      const derivedPartsSum =
        toRialInteger(clean.Cash ?? clean.CashAmount) +
        (clean.PosItems.length > 0 ? posSum : toRialInteger(clean.POSAmount)) +
        (clean.BankReceiptItems.length > 0 ? bankSum : toRialInteger(clean.BankAmount)) +
        toRialInteger(clean.DraftAmount);
      const effectiveTotal = hasTotalCol ? toRialInteger(clean.Total ?? clean.Amount) : derivedPartsSum;
      totalAmountRial = effectiveTotal;
      netAmountRial = effectiveTotal;
      const sanitizeSettlementsForDoc = (rawSettlements: unknown): Record<string, any>[] =>
        Array.isArray(rawSettlements)
          ? rawSettlements
              .filter((s) => s && typeof s === 'object')
              .slice(0, 100)
              .map((s) => {
                const sObj = s as Record<string, unknown>;
                const sc = pickAllowed(sObj, SEPIDAR_CHILD_ALLOWED_FIELDS.party_settlement) as Record<string, any>;
                if (sc.Amount !== undefined) sc.Amount = toRialInteger(sc.Amount);
                if (sc.RemainingAmount !== undefined) sc.RemainingAmount = toRialInteger(sc.RemainingAmount);
                sc.TotalAmount = toRialInteger(sc.TotalAmount);
                sc.RemainingSettlementAmount = toRialInteger(sc.RemainingSettlementAmount);
                if (!rawVoucherTypeCode && sc.VoucherType !== undefined && sc.VoucherType !== null) {
                  rawVoucherTypeCode = cleanOptionalString(sc.VoucherType, 32);
                }
                sc.Items = Array.isArray(sObj.Items)
                  ? sObj.Items.filter((si) => si && typeof si === 'object')
                      .slice(0, 100)
                      .map((si) => {
                        const sic = pickAllowed(
                          si as Record<string, unknown>,
                          SEPIDAR_CHILD_ALLOWED_FIELDS.party_settlement_item
                        ) as Record<string, any>;
                        sic.Amount = toRialInteger(sic.Amount);
                        sic.RemainingAmount = toRialInteger(sic.RemainingAmount);
                        if (!rawVoucherTypeCode && sic.VoucherType !== undefined && sic.VoucherType !== null) {
                          rawVoucherTypeCode = cleanOptionalString(sic.VoucherType, 32);
                        }
                        return sic;
                      })
                  : [];
                return sc;
              })
          : [];

      clean.Settlements = sanitizeSettlementsForDoc(raw.Settlements);
      break;
    }
    case 'payment': {
      sourceId = String(clean.PaymentID ?? '').trim();
      docDate = cleanOptionalString(clean.Date, 64);
      docNumber = cleanOptionalString(clean.Number, 64);
      rawStateCode = cleanOptionalString(clean.State, 32);
      rawTypeCode = cleanOptionalString(clean.Type, 32);
      rawVoucherTypeCode = cleanOptionalString(clean.VoucherType, 32);
      const hasCashCol = raw.Cash !== undefined || raw.CashAmount !== undefined;
      const hasTotalCol = raw.Total !== undefined || raw.Amount !== undefined;
      if (hasCashCol) {
        clean.Cash = toRialInteger(clean.Cash ?? clean.CashAmount);
      } else {
        delete clean.Cash;
      }
      if (clean.CashAmount !== undefined) clean.CashAmount = toRialInteger(clean.CashAmount);
      if (clean.DraftAmount !== undefined) clean.DraftAmount = toRialInteger(clean.DraftAmount);
      if (clean.ChequeAmount !== undefined) clean.ChequeAmount = toRialInteger(clean.ChequeAmount);
      clean.CashDiscount = toRialInteger(clean.CashDiscount);
      if (hasTotalCol) {
        clean.Total = toRialInteger(clean.Total ?? clean.Amount);
      } else {
        delete clean.Total;
      }
      if (clean.Amount !== undefined) clean.Amount = toRialInteger(clean.Amount);
      const derivedPayTotal = hasTotalCol
        ? toRialInteger(clean.Total ?? clean.Amount)
        : toRialInteger(clean.Cash ?? clean.CashAmount) +
          toRialInteger(clean.DraftAmount) +
          toRialInteger(clean.ChequeAmount);
      totalAmountRial = derivedPayTotal;
      netAmountRial = derivedPayTotal;
      // Aux ChequeItems / DraftItems discovered dynamically at SQL Server runtime — strip any forbidden keys
      const sanitizeAux = (arr: unknown): Record<string, unknown>[] => {
        if (!Array.isArray(arr)) return [];
        return arr
          .filter((x) => x && typeof x === 'object' && !Array.isArray(x))
          .slice(0, 50)
          .map((x) => {
            const safe: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
              if (SEPIDAR_FORBIDDEN_FIELDS.has(k)) continue;
              if (/account|card|shaba|iban/i.test(k) && typeof v === 'string') {
                safe[k] = maskSensitiveAccountNumber(v);
              } else {
                safe[k] = v;
              }
            }
            return safe;
          });
      };
      clean.ChequeItems = sanitizeAux(raw.ChequeItems);
      clean.DraftItems = sanitizeAux(raw.DraftItems);
      clean.Settlements = Array.isArray(raw.Settlements)
        ? raw.Settlements
            .filter((s) => s && typeof s === 'object')
            .slice(0, 100)
            .map((s) => {
              const sObj = s as Record<string, unknown>;
              const sc = pickAllowed(sObj, SEPIDAR_CHILD_ALLOWED_FIELDS.party_settlement) as Record<string, any>;
              if (sc.Amount !== undefined) sc.Amount = toRialInteger(sc.Amount);
              if (sc.RemainingAmount !== undefined) sc.RemainingAmount = toRialInteger(sc.RemainingAmount);
              sc.TotalAmount = toRialInteger(sc.TotalAmount);
              sc.RemainingSettlementAmount = toRialInteger(sc.RemainingSettlementAmount);
              if (!rawVoucherTypeCode && sc.VoucherType !== undefined && sc.VoucherType !== null) {
                rawVoucherTypeCode = cleanOptionalString(sc.VoucherType, 32);
              }
              sc.Items = Array.isArray(sObj.Items)
                ? sObj.Items.filter((si) => si && typeof si === 'object')
                    .slice(0, 100)
                    .map((si) => {
                      const sic = pickAllowed(
                        si as Record<string, unknown>,
                        SEPIDAR_CHILD_ALLOWED_FIELDS.party_settlement_item
                      ) as Record<string, any>;
                      sic.Amount = toRialInteger(sic.Amount);
                      sic.RemainingAmount = toRialInteger(sic.RemainingAmount);
                      if (!rawVoucherTypeCode && sic.VoucherType !== undefined && sic.VoucherType !== null) {
                        rawVoucherTypeCode = cleanOptionalString(sic.VoucherType, 32);
                      }
                      return sic;
                    })
                : [];
              return sc;
            })
        : [];
      clean.HasUnverifiedAuxItems = Boolean(
        clean.HasUnverifiedAuxItems ||
          clean.ChequeItems.length > 0 ||
          clean.DraftItems.length > 0
      );
      break;
    }
    case 'offsetting': {
      sourceId = String(clean.OffSettingID ?? '').trim();
      docDate = cleanOptionalString(clean.Date, 64);
      docNumber = cleanOptionalString(clean.Number, 64);
      const desc = cleanOptionalString(
        raw.Description ?? raw.Descriptoin ?? clean.Description ?? clean.Descriptoin,
        1000
      );
      if (desc) {
        clean.Description = desc;
      } else {
        delete clean.Description;
      }
      delete clean.Descriptoin;
      clean.Amount = toRialInteger(clean.Amount);
      totalAmountRial = clean.Amount;
      netAmountRial = clean.Amount;
      break;
    }
  }

  if (!sourceId) return null;

  return {
    sourceId,
    sourceModDate,
    docDate,
    docNumber,
    rawStateCode,
    rawTypeCode,
    rawSaleTypeCode,
    rawVoucherTypeCode,
    isReturn,
    isActiveInSource,
    totalAmountRial,
    netAmountRial,
    payload: clean,
  };
}

/**
 * Normalizes Persian/Arabic digits and Arabic letters (ي/ك) to canonical search form.
 */
export function normalizeSepidarSearchText(input: unknown): string {
  return String(input ?? '')
    .replace(/[۰-۹]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .trim()
    .toLowerCase();
}

/**
 * Extracts a pure digit sequence from a user search query if it looks like an amount
 * (tolerates Persian/Arabic digits, commas, spaces, +/- signs, and optional "ریال"/"rial").
 */
export function extractSearchAmountDigits(query: string): string | null {
  const normalized = normalizeSepidarSearchText(query)
    .replace(/ریال|rial/gi, '')
    .replace(/[,٬،_\s+\-]/g, '');
  if (!normalized || !/^\d+$/.test(normalized)) return null;
  return normalized;
}

/**
 * Matches a search query against text fields AND Rial numeric amounts (with comma & Persian-digit support).
 */
export function matchesSepidarSearchQuery(
  query: string,
  texts: Array<string | number | null | undefined>,
  amountsRial?: Array<number | null | undefined>
): boolean {
  const normQ = normalizeSepidarSearchText(query);
  if (!normQ) return true;

  for (const t of texts) {
    if (t === null || t === undefined) continue;
    const normT = normalizeSepidarSearchText(t);
    if (normT && normT.includes(normQ)) return true;
  }

  const amountDigits = extractSearchAmountDigits(query);
  if (amountDigits) {
    if (Array.isArray(amountsRial)) {
      for (const amt of amountsRial) {
        if (amt === null || amt === undefined || !Number.isFinite(amt)) continue;
        const absStr = String(Math.abs(Math.round(amt)));
        if (absStr.includes(amountDigits)) return true;
      }
    }
    // Also match numeric substrings inside text values (e.g. formatted amounts in descriptions or doc numbers)
    for (const t of texts) {
      if (t === null || t === undefined) continue;
      const textDigits = normalizeSepidarSearchText(t).replace(/[,٬،_\s]/g, '');
      if (textDigits.includes(amountDigits)) return true;
    }
  }

  return false;
}

/**
 * Extracts actual payment channel components from a Sepidar Receipt payload
 * based on real detail lines (Cash + ReceiptPOSItem + ReceiptBankReceiptItem), never guessing from Type.
 */
export function extractReceiptChannelBreakdown(payload: Record<string, any>): {
  cashRial: number;
  posCardRial: number;
  bankTransferRial: number;
  otherIdentifiedRial: number;
  channels: string[];
} {
  const cashRial = toRialInteger(payload?.Cash ?? payload?.CashAmount);
  const posItems: Array<{ Amount?: number }> = Array.isArray(payload?.PosItems)
    ? payload.PosItems
    : [];
  const bankItems: Array<{ Amount?: number }> = Array.isArray(payload?.BankReceiptItems)
    ? payload.BankReceiptItems
    : Array.isArray(payload?.BankItems)
    ? payload.BankItems
    : [];
  const posItemsSum = posItems.reduce((acc, it) => acc + toRialInteger(it?.Amount), 0);
  const bankItemsSum = bankItems.reduce((acc, it) => acc + toRialInteger(it?.Amount), 0);
  const posCardRial = posItems.length > 0 ? posItemsSum : toRialInteger(payload?.POSAmount);
  const bankTransferRial = bankItems.length > 0 ? bankItemsSum : toRialInteger(payload?.BankAmount);
  const otherIdentifiedRial = toRialInteger(payload?.CashDiscount) + toRialInteger(payload?.DraftAmount);

  const channels: string[] = [];
  if (cashRial > 0) channels.push('نقدی');
  if (posCardRial > 0) channels.push('کارت‌خوان');
  if (bankTransferRial > 0) channels.push('واریز بانکی');
  if (otherIdentifiedRial > 0) channels.push('سایر روش‌ها');
  if (channels.length === 0) channels.push('نامشخص / نیازمند بررسی');
  return { cashRial, posCardRial, bankTransferRial, otherIdentifiedRial, channels };
}

/**
 * Returns true if a string looks like a pure numeric/symbolic barcode (no Persian/Latin words,
 * at least 6 digits) — commonly observed when POS operators accidentally scan a barcode into `Title`.
 */
export function isLikelyBarcodeString(val: unknown): boolean {
  const s = toAsciiDigits(String(val ?? '')).trim();
  if (!s) return false;
  if (/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFFa-zA-Z]/.test(s)) {
    return false;
  }
  const digitsOnly = s.replace(/[\s\-_./]/g, '');
  return /^\d{6,24}$/.test(digitsOnly);
}

/**
 * Analyzes a Sepidar POS.Item payload to separate Title vs. BarCode cleanly,
 * normalizing `BarCode`/`Barcode` and detecting cases where a barcode was entered in `Title`.
 */
export function analyzeSepidarItemPayload(payload: Record<string, any> | null | undefined): {
  code: string;
  rawTitle: string;
  cleanTitle: string;
  rawBarcode: string;
  effectiveBarcode: string;
  altTitle: string;
  titleIsBarcode: boolean;
  warningFa: string | null;
} {
  const p = payload && typeof payload === 'object' ? payload : {};
  const code = String(p.Code ?? '').trim();
  const rawTitle = String(p.Title ?? '').trim();
  const rawBarcode = String(p.BarCode ?? p.Barcode ?? '').trim();
  const altTitleCandidates = [p.ReceiptTitle, p.ShortTitle, p.Description, p.Title_En]
    .map((v) => String(v ?? '').trim())
    .filter((v) => v && !isLikelyBarcodeString(v));
  const altTitle = altTitleCandidates[0] || '';

  const titleIsBarcode = Boolean(
    rawTitle &&
      (isLikelyBarcodeString(rawTitle) ||
        (rawBarcode &&
          toAsciiDigits(rawTitle).replace(/\s+/g, '') === toAsciiDigits(rawBarcode).replace(/\s+/g, '') &&
          isLikelyBarcodeString(rawBarcode)))
  );

  const effectiveBarcode = rawBarcode || (titleIsBarcode ? rawTitle : '');
  const cleanTitle = titleIsBarcode ? altTitle : rawTitle;
  const warningFa = titleIsBarcode
    ? altTitle
      ? `در دیتابیس سپیدار مقدار بارکد (${rawTitle}) در فیلد Title ثبت شده است؛ عنوان جایگزین «${altTitle}» شناسایی شد.`
      : `در دیتابیس سپیدار مقدار بارکد (${rawTitle}) در فیلد Title ثبت شده و عنوان متنی برای این کالا ثبت نشده است.`
    : null;

  return {
    code,
    rawTitle,
    cleanTitle,
    rawBarcode,
    effectiveBarcode,
    altTitle,
    titleIsBarcode,
    warningFa,
  };
}

/**
 * Extracts the authoritative primary sale price (in Rials) for a Sepidar POS.Item payload.
 * Priority:
 *  1) Explicit positive `SalePrice` / `DefaultPrice` / `Price0` on the item payload
 *  2) Primary row from attached `POS.ItemSalePrice` (`SalePrices[]`), preferring main unit
 *     (`ItemSubUnitRef == null`), most recent `LastModificationDate`, and highest `ItemSalePriceID`,
 *     reading `DefaultPrice` -> `Price0` -> `Price1`.
 */
export function extractSepidarItemSalePriceRial(payload: Record<string, any> | null | undefined): number {
  if (!payload || typeof payload !== 'object') return 0;

  const directCandidates = [payload.SalePrice, payload.DefaultPrice, payload.Price0];
  for (const cand of directCandidates) {
    if (cand !== undefined && cand !== null && cand !== '') {
      const val = toRialInteger(cand);
      if (val > 0) return val;
    }
  }

  const salePrices = Array.isArray(payload.SalePrices) ? payload.SalePrices : [];
  if (salePrices.length === 0) return 0;

  const validRows = salePrices.filter((r) => r && typeof r === 'object');
  if (validRows.length === 0) return 0;

  const mainUnitRows = validRows.filter(
    (r) => r.ItemSubUnitRef === null || r.ItemSubUnitRef === undefined || r.ItemSubUnitRef === ''
  );
  const pool = mainUnitRows.length > 0 ? mainUnitRows : validRows;
  const sorted = [...pool].sort((a, b) => {
    const ma = a.LastModificationDate ? new Date(a.LastModificationDate).getTime() : 0;
    const mb = b.LastModificationDate ? new Date(b.LastModificationDate).getTime() : 0;
    if (Number.isFinite(mb) && Number.isFinite(ma) && mb !== ma) return mb - ma;
    return Number(b.ItemSalePriceID || 0) - Number(a.ItemSalePriceID || 0);
  });

  for (const row of sorted) {
    for (const key of ['DefaultPrice', 'Price0', 'Price1'] as const) {
      if (row[key] !== undefined && row[key] !== null && row[key] !== '') {
        const val = toRialInteger(row[key]);
        if (val > 0) return val;
      }
    }
  }
  return 0;
}

/**
 * Resolves the ERP Sales product unit (`کیلو` or `عدد`) from a Sepidar `POS.Item` payload
 * enriched with `POS.Unit` (`UnitTitle`) and `ReadFromScale`.
 */
export function resolveSepidarItemUnit(
  payload: Record<string, any> | null | undefined,
  fallback: 'عدد' | 'کیلو' = 'عدد'
): {
  unit: 'عدد' | 'کیلو';
  sourceUnitTitle: string | null;
  readFromScale: boolean;
  detectedBy: 'unit_title' | 'scale_flag' | 'fallback';
} {
  const p = payload && typeof payload === 'object' ? payload : {};
  const rawTitle = String(p.UnitTitle ?? '').trim();
  const sourceUnitTitle = rawTitle || null;
  const readFromScale = Boolean(p.ReadFromScale);

  if (sourceUnitTitle) {
    const norm = sourceUnitTitle
      .toLowerCase()
      .replace(/ي/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/\s+/g, ' ');
    if (
      norm.includes('کیلو') ||
      norm.includes('گرم') ||
      norm.includes('وزن') ||
      /\bkg\b/.test(norm) ||
      /\bkilo/.test(norm) ||
      /\bgr\b/.test(norm)
    ) {
      return { unit: 'کیلو', sourceUnitTitle, readFromScale, detectedBy: 'unit_title' };
    }
    if (
      norm.includes('عدد') ||
      norm.includes('دانه') ||
      norm.includes('بسته') ||
      norm.includes('جعبه') ||
      norm.includes('کارتن') ||
      norm.includes('بطری') ||
      norm.includes('قوطی') ||
      norm.includes('جفت') ||
      norm.includes('پرس') ||
      norm.includes('تکه') ||
      norm.includes('شاخه') ||
      norm.includes('رول') ||
      norm.includes('پک') ||
      /\bpcs?\b/.test(norm) ||
      /\bunit\b/.test(norm)
    ) {
      return { unit: 'عدد', sourceUnitTitle, readFromScale, detectedBy: 'unit_title' };
    }
  }

  if (readFromScale) {
    return { unit: 'کیلو', sourceUnitTitle, readFromScale, detectedBy: 'scale_flag' };
  }

  return { unit: fallback, sourceUnitTitle, readFromScale, detectedBy: 'fallback' };
}

/**
 * Extracts primary Sepidar `POS.ItemGroup` metadata attached to a `POS.Item` payload.
 */
export function extractSepidarItemGroupInfo(
  payload: Record<string, any> | null | undefined
): {
  groupId: string | null;
  groupTitle: string | null;
  hierarchyTitle: string | null;
} {
  const p = payload && typeof payload === 'object' ? payload : {};
  const groups = Array.isArray(p.ItemGroups) ? p.ItemGroups.filter((g) => g && typeof g === 'object') : [];
  const first = groups[0] || null;
  const rawId = p.ItemGroupRef ?? first?.ItemGroupID;
  const groupId = rawId !== undefined && rawId !== null && String(rawId).trim() !== '' ? String(rawId).trim() : null;
  const groupTitle = String(p.ItemGroupTitle ?? first?.Title ?? '').trim() || null;
  const hierarchyTitle = String(p.ItemGroupHierarchyTitle ?? first?.HierarchyTitle ?? '').trim() || null;
  return { groupId, groupTitle, hierarchyTitle };
}

/* ============================================================================
 * DAILY SALES & CASH DASHBOARD TYPES (PHASE 1 — STRICTLY READ-ONLY ON ERP)
 * ============================================================================ */

export type SepidarDailyHealthStatus = 'reconciled' | 'has_discrepancy' | 'needs_review';
export type SepidarCheckStatus = 'ok' | 'discrepancy' | 'not_checkable';

export interface SepidarDailyDrilldownDoc {
  stagingId: string;
  entityType: SepidarEntityType;
  sourceId: string;
  docNumber: string | null;
  docDate: string | null;
  jalaliDate: string | null;
  partySourceId: string | null;
  partyName: string;
  partyPhone?: string | null;
  cashSourceId: string | null;
  cashTitle: string | null;
  amountRial: number;
  grossRial?: number;
  discountRial?: number;
  taxDutyRial?: number;
  remainingRial?: number;
  rawStateCode: string | null;
  mappedMeaning: SepidarMappedStatusMeaning | null;
  detailsText?: string;
}

export interface SepidarDailyCreditDebtor {
  partySourceId: string;
  partyName: string;
  partyPhone: string | null;
  invoiceCount: number;
  totalNetRial: number;
  creditRemainingRial: number;
  invoices: SepidarDailyDrilldownDoc[];
}

export interface SepidarDailyPosDeviceBreakdown {
  posSourceId: string;
  title: string;
  terminalNumber: string | null;
  receiptCount: number;
  amountRial: number;
  records: SepidarDailyDrilldownDoc[];
}

export interface SepidarCashBoxSettingRecord {
  branchId: string;
  cashSourceId: string;
  cashTitle: string;
  openingBalanceRial: number;
  openingBalanceDate: string;
  notes: string;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface SepidarDailyCashEntryHistoryItem {
  handedOverRial: number;
  actualCountRial: number | null;
  notes: string;
  updatedBy: string;
  updatedByName: string;
  updatedAt: string;
}

export interface SepidarDailyCashBoxLedger {
  cashSourceId: string;
  cashTitle: string;
  hasOpeningSetting: boolean;
  openingBalanceDate: string | null;
  openingBalanceRial: number;
  openingSourceNote: string;
  cashReceiptsRial: number;
  cashReceiptsCount: number;
  cashPaymentsRial: number;
  cashPaymentsCount: number;
  bankDepositIncludedInPaymentsNote: string;
  handedOverRial: number;
  computedClosingRial: number;
  actualCountRial: number | null;
  countVarianceRial: number | null;
  notes: string;
  updatedBy: string | null;
  updatedByName: string | null;
  updatedAt: string | null;
  history: SepidarDailyCashEntryHistoryItem[];
  cashReceiptDocs: SepidarDailyDrilldownDoc[];
  cashPaymentDocs: SepidarDailyDrilldownDoc[];
}

export interface SepidarDailyControlCheckRecord {
  stagingId?: string;
  entityType?: SepidarEntityType;
  sourceId: string;
  docNumber?: string | null;
  label: string;
  expectedRial?: number | null;
  actualRial?: number | null;
  diffRial?: number | null;
  reason: string;
}

export interface SepidarDailyPosActualEntry {
  posSourceId: string;
  posTitle: string;
  terminalNumber: string | null;
  systemAmountRial: number;
  actualAmountRial: number | null;
  varianceRial: number | null;
  notes: string;
}

export interface SepidarDailyReconciliationHistoryItem {
  posActuals: Record<string, number | null>;
  bankTransferActualRial: number | null;
  notes: string;
  updatedBy: string;
  updatedByName: string;
  updatedAt: string;
}

export interface SepidarDailyReconciliationSummary {
  entryDate: string;
  isLocked: boolean;
  lockedBy: string | null;
  lockedByName: string | null;
  lockedAt: string | null;
  lockNotes: string;
  posEntries: SepidarDailyPosActualEntry[];
  bankTransferSystemRial: number;
  bankTransferActualRial: number | null;
  bankTransferVarianceRial: number | null;
  posSystemTotalRial: number;
  posActualTotalRial: number | null;
  posVarianceTotalRial: number | null;
  cashExpectedTotalRial: number;
  cashActualTotalRial: number | null;
  cashVarianceTotalRial: number | null;
  totalExpectedRial: number;
  totalActualRial: number | null;
  totalVarianceRial: number | null;
  enteredPosCount: number;
  totalPosCount: number;
  enteredCashCount: number;
  totalCashCount: number;
  notes: string;
  updatedBy: string | null;
  updatedByName: string | null;
  updatedAt: string | null;
  history: SepidarDailyReconciliationHistoryItem[];
}

export interface SepidarDailyControlCheck {
  id:
    | 'invoice_items_vs_header'
    | 'receipt_total_vs_parts'
    | 'pos_item_vs_receipt_pos'
    | 'bank_item_vs_receipt_bank'
    | 'cash_computed_vs_actual'
    | 'pos_actual_vs_system'
    | 'invalid_duplicate_or_unmapped';
  title: string;
  status: SepidarCheckStatus;
  discrepancyCount: number;
  discrepancyAmountRial: number | null;
  summary: string;
  probableCause: string;
  records: SepidarDailyControlCheckRecord[];
}

export interface SepidarDailyDashboardReport {
  branchId: string;
  branchName: string;
  date: string; // YYYY-MM-DD
  jalaliDate: string; // YYYY/MM/DD
  selectedCashId: string; // 'all' or specific cashSourceId
  selectedCashTitle: string;
  availableCashes: Array<{
    cashSourceId: string;
    title: string;
    hasOpeningSetting: boolean;
    openingBalanceRial: number;
    openingBalanceDate: string | null;
  }>;
  syncStatus: {
    lastSuccessfulSyncAt: string | null;
    lastSeenAt: string | null;
    onlineAgentsCount: number;
    totalAgentsCount: number;
    isDataFresh: boolean;
    freshnessReason: string | null;
    unresolvedSyncErrorsCount: number;
    agents?: Array<{
      agentId: string;
      agentName: string;
      online: boolean;
      lastSeenAt: string | null;
      lastSuccessfulSyncAt: string | null;
    }>;
  };
  overallStatus: SepidarDailyHealthStatus;
  overallStatusReasons: string[];
  salesSummary: {
    confirmedInvoiceCount: number;
    grossSalesRial: number;
    discountRial: number;
    taxAndDutyRial: number;
    netSalesRial: number;
    cashSalesCount: number;
    cashSalesRial: number;
    returnsCount: number;
    returnsRial: number;
    cancelledCount: number;
    cancelledRial: number;
    suspendedCount: number;
    suspendedRial: number;
    creditSalesCount: number;
    creditSalesRial: number;
    creditDebtors: SepidarDailyCreditDebtor[];
    unsettledInvoiceCount: number;
    unsettledRemainingRial: number;
    unmappedOrNeedsReviewCount: number;
    unmappedOrNeedsReviewRial: number;
    confirmedInvoices: SepidarDailyDrilldownDoc[];
    cashSalesInvoices: SepidarDailyDrilldownDoc[];
    returnInvoices: SepidarDailyDrilldownDoc[];
    cancelledInvoices: SepidarDailyDrilldownDoc[];
    suspendedInvoices: SepidarDailyDrilldownDoc[];
    creditInvoices: SepidarDailyDrilldownDoc[];
    unsettledInvoices: SepidarDailyDrilldownDoc[];
    unmappedInvoices: SepidarDailyDrilldownDoc[];
  };
  receiptsSummary: {
    totalConfirmedReceiptsRial: number;
    totalConfirmedReceiptsCount: number;
    cashRial: number;
    cashCount: number;
    cashDocs: SepidarDailyDrilldownDoc[];
    posTotalRial: number;
    posTotalCount: number;
    posByDevice: SepidarDailyPosDeviceBreakdown[];
    posDocs: SepidarDailyDrilldownDoc[];
    bankTransferRial: number;
    bankTransferCount: number;
    bankDocs: SepidarDailyDrilldownDoc[];
    otherIdentifiedRial: number;
    otherIdentifiedCount: number;
    otherDocs: SepidarDailyDrilldownDoc[];
    unlinkedOrNeedsReviewRial: number;
    unlinkedOrNeedsReviewCount: number;
    unlinkedOrNeedsReviewDocs: SepidarDailyDrilldownDoc[];
  };
  cashBoxes: SepidarDailyCashBoxLedger[];
  reconciliation: SepidarDailyReconciliationSummary;
  controlChecks: SepidarDailyControlCheck[];
}

export interface SepidarCustomerOption {
  key: string; // "id:<partySourceId>" or "name:<normalizedName>"
  partySourceId: string | null;
  partyCode: string | null;
  name: string;
  phone: string | null;
  docCount: number;
  salesCount: number;
  purchaseCount: number;
  receiptCount: number;
  paymentCount: number;
  offsettingCount?: number;
  lastDocDate: string | null;
  lastJalaliDate: string | null;
}

export interface SepidarCustomerStatementRow {
  id: string;
  entityType: 'sale_invoice' | 'purchase_invoice' | 'receipt' | 'payment' | 'offsetting';
  entityLabelFa: string;
  sourceId: string;
  docNumber: string;
  docDate: string | null;
  jalaliDate: string | null;
  isReturn: boolean;
  isCancelled: boolean;
  mappedStatusMeaning: SepidarMappedStatusMeaning;
  rawStateCode: string | null;
  description: string;
  debitRial: number;
  creditRial: number;
  runningBalanceRial: number; // positive => بدهکار (customer owes us), negative => بستانکار (we owe customer)
  balanceSide: 'debit' | 'credit' | 'settled';
  paymentBreakdown?: {
    cashRial: number;
    posCardRial: number;
    bankTransferRial: number;
    otherRial: number;
  } | null;
  record: SepidarStagingRecord;
}

export interface SepidarCustomerStatementReport {
  branchId: string;
  branchName: string;
  customer: {
    partySourceId: string | null;
    partyCode: string | null;
    name: string;
    phone: string | null;
  };
  filters: {
    dateFrom: string | null;
    dateTo: string | null;
    jalaliDate: string | null;
    includeCancelled: boolean;
  };
  summary: {
    totalDebitRial: number;
    totalCreditRial: number;
    closingBalanceRial: number;
    balanceSide: 'debit' | 'credit' | 'settled';
    totalRowsCount: number;
    invoiceCount: number;
    returnCount: number;
    purchaseCount: number;
    purchaseReturnCount: number;
    receiptCount: number;
    paymentCount: number;
    offsettingCount?: number;
    cancelledCount: number;
  };
  rows: SepidarCustomerStatementRow[];
}

export interface SepidarAccountReviewRow {
  key: string; // "id:<partySourceId>" or "name:<normalizedName>"
  partySourceId: string | null;
  partyCode: string | null;
  name: string;
  phone: string | null;
  totalDebitRial: number;
  totalCreditRial: number;
  closingBalanceRial: number; // positive => بدهکار (customer owes us), negative => بستانکار (we owe customer)
  balanceSide: 'debit' | 'credit' | 'settled';
  docCount: number;
  invoiceCount: number;
  returnCount: number;
  purchaseCount: number;
  purchaseReturnCount: number;
  receiptCount: number;
  paymentCount: number;
  offsettingCount?: number;
  cancelledCount: number;
  lastDocDate: string | null;
  lastJalaliDate: string | null;
}

export interface SepidarAccountReviewReport {
  branchId: string;
  branchName: string;
  filters: {
    dateFrom: string | null;
    dateTo: string | null;
    jalaliDate: string | null;
  };
  summary: {
    totalAccountsCount: number;
    activeAccountsCount: number;
    debitAccountsCount: number;
    creditAccountsCount: number;
    settledAccountsCount: number;
    totalDebitRial: number;
    totalCreditRial: number;
    netBalanceRial: number;
    netBalanceSide: 'debit' | 'credit' | 'settled';
    totalDebitBalancesSumRial: number;
    totalCreditBalancesSumRial: number;
    totalDocsCount: number;
    unassignedReceiptsCount?: number;
    unassignedReceiptsRial?: number;
    unassignedPaymentsCount?: number;
    unassignedPaymentsRial?: number;
  };
  rows: SepidarAccountReviewRow[];
}

export type SepidarProductPriceLinkStatus = 'confirmed' | 'suggested' | 'unmatched';

export interface SepidarProductPricingProposal {
  stagingId: string;
  sourceItemId: string;
  sourceItemCode: string | null;
  sourceItemTitle: string;
  sourceBarcode: string | null;
  sourceIsActive: boolean | null;
  sepidarSalePriceRial: number;
  linkStatus: SepidarProductPriceLinkStatus;
  matchReason: string | null;
  erpProductId: string | null;
  erpProductName: string | null;
  erpAccountId: string | null;
  erpSalePriceRial: number | null;
  diffRial: number | null;
  diffPercent: number | null;
  hasPriceChange: boolean;
  canApprove: boolean;
  lastUpdatedAt: string | null;
  lastPriceApprovedAt: string | null;
}

export interface SepidarPriceHistoryRecord {
  id: string;
  branchId: string;
  periodId: string;
  stagingRecordId: string;
  sourceItemId: string;
  sourceItemCode: string | null;
  sourceItemTitle: string;
  erpProductId: string;
  erpProductName: string;
  erpAccountId: string | null;
  previousSalePrice: number;
  newSalePrice: number;
  priceDiff: number;
  priceDiffPercent: number | null;
  approvedBy: string;
  approvedAt: string;
  batchId: string;
  notes: string | null;
}

export interface SepidarProductPricingWorkspaceResponse {
  branchId: string;
  activePeriodId: string;
  activePeriodName: string;
  summary: {
    totalItems: number;
    confirmedLinkedCount: number;
    suggestedLinkedCount: number;
    unmatchedCount: number;
    pendingPriceUpdateCount: number;
    samePriceCount: number;
    zeroSepidarPriceCount: number;
  };
  proposals: SepidarProductPricingProposal[];
  history: SepidarPriceHistoryRecord[];
}

export interface SepidarProductTitleSyncItem {
  stagingId: string;
  sourceItemId: string;
  sourceCode: string | null;
  erpProductId: string;
  erpAccountId: string | null;
  currentErpTitle: string;
  newSepidarTitle: string;
}

export interface SepidarProductTitleSyncSkippedItem {
  stagingId: string;
  sourceItemId: string;
  sourceCode: string | null;
  currentErpTitle: string | null;
  reason: string;
}

export interface SepidarProductTitleSyncPreview {
  mode: 'selected' | 'all_mismatched';
  activePeriodId: string;
  activePeriodName: string;
  eligibleCount: number;
  skippedCount: number;
  items: SepidarProductTitleSyncItem[];
  skipped: SepidarProductTitleSyncSkippedItem[];
}

export interface SepidarAutoSyncConfig {
  enabled: boolean;
  syncProducts: boolean;
  updateExistingProductPrices: boolean;
  updateExistingProductTitles: boolean;
  syncCustomers: boolean;
  onlyActiveOrNonZeroBalanceCustomers: boolean;
  syncTreasuryMasters: boolean;
  syncSaleInvoices: boolean;
  syncReceipts: boolean;
  syncPayments: boolean;
  syncPurchaseInvoices: boolean;
  syncOffsettings: boolean;
  autoSyncStartDate: string | null; // YYYY-MM-DD Gregorian (normalized from Jalali or Gregorian)
  skipMonthsWithExistingNonSepidarSales: boolean;
  updatedBy?: string | null;
  updatedAt?: string | null;
}

export const DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG: SepidarAutoSyncConfig = {
  enabled: false,
  syncProducts: true,
  updateExistingProductPrices: true,
  updateExistingProductTitles: false,
  syncCustomers: true,
  onlyActiveOrNonZeroBalanceCustomers: true,
  syncTreasuryMasters: true,
  syncSaleInvoices: true,
  syncReceipts: true,
  syncPayments: true,
  syncPurchaseInvoices: true,
  syncOffsettings: true,
  autoSyncStartDate: null,
  skipMonthsWithExistingNonSepidarSales: true,
  updatedBy: null,
  updatedAt: null,
};

export interface SepidarAutoSyncEntityStats {
  created: number;
  linked: number;
  updated: number;
  skipped: number;
  needsReview: number;
  cancelled: number;
}

export interface SepidarAutoSyncRunResult {
  branchId: string;
  activePeriodId: string;
  activePeriodName: string;
  mode: 'ingest_hook' | 'manual_incremental' | 'manual_full';
  affectsInventory: false;
  affectsAccounting: false;
  startedAt: string;
  finishedAt: string;
  stats: Record<
    | 'item'
    | 'party'
    | 'bank_account'
    | 'pos'
    | 'cash'
    | 'sale_invoice'
    | 'receipt'
    | 'payment'
    | 'purchase_invoice'
    | 'offsetting',
    SepidarAutoSyncEntityStats
  >;
  skippedInactivePartiesCount: number;
  skippedExcelOverlapMonths: string[];
  touchedCollections: string[];
  warnings: string[];
  message: string;
}

export interface SepidarPeriodPurgeOptions {
  periodId: string;
  purgeSalesInvoices: boolean;
  purgePurchaseInvoices: boolean;
  purgeTreasuryReceipts: boolean;
  purgeTreasuryPayments: boolean;
  purgeSettlements: boolean;
  purgeImportedArchive: boolean;
  purgeMasterData: boolean;
  purgeAccountingDrafts: boolean;
  purgeStagingAndCheckpoints: boolean;
  resetDocSequences?: boolean;
}

export const DEFAULT_SEPIDAR_PERIOD_PURGE_OPTIONS: Omit<SepidarPeriodPurgeOptions, 'periodId'> = {
  purgeSalesInvoices: true,
  purgePurchaseInvoices: true,
  purgeTreasuryReceipts: true,
  purgeTreasuryPayments: true,
  purgeSettlements: true,
  purgeImportedArchive: true,
  purgeMasterData: false,
  purgeAccountingDrafts: false,
  purgeStagingAndCheckpoints: false,
  resetDocSequences: false,
};

export interface SepidarPeriodPurgeCounts {
  posInvoices: number;
  salesTransactions: number;
  productSales: number;
  purchaseInvoices: number;
  treasuryReceipts: number;
  treasuryPayments: number;
  counterpartySettlements: number;
  importedDocuments: number;
  transferHistory: number;
  stagingResetToPending: number;
  productsDeleted: number;
  productsUnlinked: number;
  protectedProductsSkipped: number;
  customersDeleted: number;
  customersUnlinked: number;
  suppliersDeleted: number;
  suppliersUnlinked: number;
  bankAccountsDeleted: number;
  bankAccountsUnlinked: number;
  cashDrawersDeleted: number;
  cashDrawersUnlinked: number;
  posTerminalsDeleted: number;
  posTerminalsUnlinked: number;
  accountingDraftVouchers: number;
  accountingPostLinks: number;
  accountingLockedVouchersSkipped: number;
  stagingRecordsDeleted: number;
  syncCheckpointsDeleted: number;
  docSequencesReset?: number;
  totalOperationalDeleted: number;
  totalMastersDeleted: number;
  totalMastersUnlinked: number;
}

export interface SepidarPeriodPurgePreview {
  branchId: string;
  periodId: string;
  periodName: string;
  options: SepidarPeriodPurgeOptions;
  counts: SepidarPeriodPurgeCounts;
  warnings: string[];
  hasAnyTarget: boolean;
}

export interface SepidarPeriodPurgeResult extends SepidarPeriodPurgePreview {
  executedAt: string;
  touchedCollections: string[];
  message: string;
}
