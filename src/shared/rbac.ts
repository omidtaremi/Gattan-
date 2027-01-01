/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type SystemTabId =
  | 'items'
  | 'suppliers'
  | 'customers'
  | 'pos'
  | 'sales'
  | 'cogs'
  | 'production_planning'
  | 'daily_waste_surplus'
  | 'procurement'
  | 'treasury'
  | 'payroll'
  | 'expenses'
  | 'accounting'
  | 'dibal_scale'
  | 'digital_menu'
  | 'online_store'
  | 'sepidar_pos'
  | 'saman_accounting'
  | 'maintenance'
  | 'cloud_sync';

export interface SystemSubTabDefinition {
  id: string;
  label: string;
}

export interface SystemTabDefinition {
  id: SystemTabId;
  label: string;
  subTabs?: SystemSubTabDefinition[];
}

export const SYSTEM_TABS: SystemTabDefinition[] = [
  {
    id: 'items',
    label: 'مدیریت کالا و انبارگردانی',
    subTabs: [
      { id: 'items', label: 'تعریف و شناسنامه کالا' },
      { id: 'categories', label: 'دسته‌بندی مواد اولیه' },
      { id: 'units', label: 'واحدهای سنجش' },
      { id: 'purchases', label: 'فاکتور خرید کالا' },
      { id: 'kardex_ops', label: 'موجودی، کارتکس و ورود/خروج' },
      { id: 'inventory', label: 'انبارگردانی و شمارش' },
      { id: 'warehouses', label: 'مدیریت انبارها' },
    ],
  },
  {
    id: 'suppliers',
    label: 'تامین کنندگان',
  },
  {
    id: 'customers',
    label: 'مشتریان',
    subTabs: [
      { id: 'orders', label: 'سفارش اختصاصی مشتریان' },
      { id: 'list', label: 'مشتریان' },
      { id: 'categories', label: 'گروه‌های مشتریان' },
      { id: 'crm', label: 'CRM و گزارش مشتریان' },
      { id: 'cashback', label: 'کمپین کش‌بک و کیف پول' },
      { id: 'cashback_delete', label: 'حذف کش‌بک و پاداش مشتری' },
      { id: 'sms', label: 'پنل مدیریت پیامک' },
    ],
  },
  {
    id: 'sales',
    label: 'فروش و صندوق (POS)',
    subTabs: [
      { id: 'checkout', label: 'ثبت فروش سریع (صندوق POS)' },
      { id: 'invoices', label: 'فاکتورها، مرجوعی و ابطال (یکپارچه)' },
      { id: 'shifts', label: 'شیفت و بستن صندوق (صندوقدار)' },
      { id: 'reports', label: 'گزارشات فروش و بهای تمام‌شده' },
      { id: 'products', label: 'تعریف محصولات نهایی' },
      { id: 'categories', label: 'دسته‌بندی و دپارتمان‌ها' },
      { id: 'packaging', label: 'نوع بسته‌بندی' },
      { id: 'barcodes', label: 'تنظیمات بارکد' },
      { id: 'shelf_tags', label: 'تگ و برچسب قفسه' },
    ],
  },
  {
    id: 'cogs',
    label: 'بهای قیمت تمام شده (COGS)',
    subTabs: [
      { id: 'formulas', label: 'فرمولاسیون و بهای تمام‌شده' },
      { id: 'timeline', label: 'تولید و تسهیم زمان‌محور' },
      { id: 'conversions', label: 'ضریب تبدیل واحدها' },
      { id: 'pricing', label: 'شبیه‌ساز قیمت‌گذاری' },
      { id: 'wip', label: 'کالای در جریان ساخت (WIP)' },
    ],
  },
  {
    id: 'production_planning',
    label: 'برنامه‌ریزی تولید و سفارشات',
    subTabs: [
      { id: 'daily_orders', label: 'سفارش روزانه' },
      { id: 'execution', label: 'اجرای تولید کارگاه و ثبت واقعی' },
      { id: 'planning', label: 'برنامه‌ریزی و تایم‌لاین' },
      { id: 'optimization', label: 'بهینه‌سازی تولید' },
      { id: 'settings', label: 'تنظیمات ظرفیت فر، راک و سینی‌ها' },
    ],
  },
  {
    id: 'daily_waste_surplus',
    label: 'مازاد و ضایعات روزانه',
    subTabs: [
      { id: 'eod_surplus', label: 'مازاد پایان روز، برگشتی و ضایعات تولید' },
      { id: 'waste_disposition', label: 'تعیین تکلیف ۵گانه و ثبت ضایعات' },
      { id: 'conversion_standards', label: 'استاندارد ضریب تبدیل به ضایعات' },
      { id: 'waste_sales', label: 'فروش ضایعات' },
      { id: 'eod_surplus_manage_approved', label: 'برگشت از تأیید، ویرایش و حذف شمارش مازاد تأییدشده' },
    ],
  },
  {
    id: 'procurement',
    label: 'سفارش کالا',
    subTabs: [
      { id: 'report', label: 'کارتابل مسئول خرید و تحویل' },
      { id: 'backlog', label: 'اقلام جامانده از قبل' },
      { id: 'history', label: 'آرشیو سفارش‌ها' },
      { id: 'create', label: 'ثبت سفارش خرید' },
    ],
  },
  {
    id: 'treasury',
    label: 'وجوه نقد و بانک (خزانه)',
    subTabs: [
      { id: 'receipts', label: 'دریافت وجه' },
      { id: 'payments', label: 'پرداخت وجه' },
      { id: 'barter', label: 'تهاتر کالا و خدمات' },
      { id: 'settlement', label: 'تسویه طرف مقابل' },
      { id: 'closeout', label: 'تأیید و تحویل وجوه شیفت (خزانه‌دار)' },
      { id: 'bank_accounts', label: 'حساب‌های بانکی' },
      { id: 'cheque_books', label: 'دسته‌چک و برگه‌ها' },
      { id: 'cash_drawers', label: 'صندوق‌ها' },
      { id: 'pos_terminals', label: 'کارتخوان‌ها (POS)' },
      { id: 'cashiers', label: 'صندوق‌داران' },
    ],
  },
  {
    id: 'payroll',
    label: 'حقوق و دستمزد',
    subTabs: [
      { id: 'payroll', label: 'محاسبه حقوق و تسهیم دستمزد' },
      { id: 'employees', label: 'پرونده پرسنل' },
      { id: 'org_chart', label: 'چارت سازمانی و سمت‌ها' },
      { id: 'allocation_board', label: 'تخصیص گرافیکی پرسنل' },
      { id: 'contracts', label: 'قراردادهای پرسنلی' },
      { id: 'settlement', label: 'تسویه حساب' },
      { id: 'payrollConstants', label: 'قوانین و ثوابت دستمزد' },
      { id: 'attendanceSettings', label: 'تنظیمات حقوق و دستمزد' },
    ],
  },
  {
    id: 'expenses',
    label: 'هزینه‌ها و مخارج سربار',
    subTabs: [
      { id: 'real_ledger', label: 'دفتر هزینه واقعی (اسناد هزینه)' },
      { id: 'approve_expense', label: 'تأیید و ثبت دفترکل اسناد هزینه' },
      { id: 'overhead_summary', label: 'خلاصه ماهانه سربار (مدل قبلی)' },
    ],
  },
  {
    id: 'accounting',
    label: 'حسابداری و دفترکل',
    subTabs: [
      { id: 'dashboard', label: 'داشبورد حسابداری و کنترل‌ها' },
      { id: 'coa', label: 'کدینگ حساب‌ها و تفصیلی' },
      { id: 'vouchers', label: 'اسناد حسابداری (ثبت و پیش‌نویس)' },
      { id: 'approve', label: 'تأیید، قطعی‌سازی و برگشت اسناد (Checker)' },
      { id: 'reports', label: 'دفتر روزنامه، دفترکل، تراز و صورت‌های مالی' },
      { id: 'fixed_assets', label: 'دارایی‌های ثابت و استهلاک' },
      { id: 'payroll_settlement', label: 'تسویه حقوق و دستمزد' },
      { id: 'mapping', label: 'ماتریس نگاشت داده، منبع مرجع و نگاشت خارجی' },
      { id: 'inventory_waste_cogs', label: 'FIFO، ضایعات و بهای تمام‌شده' },
      { id: 'numbering', label: 'تنظیمات شماره‌گذاری اسناد' },
      { id: 'period_close', label: 'برش تاریخی، افتتاحیه و بستن دوره' },
    ],
  },
  {
    id: 'dibal_scale',
    label: 'مدیریت ترازوی دیبال (Dibal M-525)',
    subTabs: [
      { id: 'config', label: 'تنظیمات شبکه و پورت' },
      { id: 'plus', label: 'حافظه کالاها (PLU)' },
      { id: 'keypad', label: 'کلیدهای مستقیم کیپد' },
      { id: 'tickets', label: 'قبوض وزن‌کشی' },
      { id: 'reports', label: 'گزارشات ترازو' },
      { id: 'label_design', label: 'طراحی قالب لیبل' },
      { id: 'terminal', label: 'ترمینال پروتکل' },
      { id: 'manual', label: 'راهنمای Dibal' },
    ],
  },
  {
    id: 'online_store',
    label: 'فروش و منوی آنلاین',
    subTabs: [
      { id: 'catalog', label: 'کاتالوگ و دسته‌بندی مشترک' },
      { id: 'orders', label: 'سفارش‌های آنلاین و پیک' },
      { id: 'couriers', label: 'مدیریت پیک و مالی پیک‌ها' },
      { id: 'inventory', label: 'موجودی و سقف فروش روزانه' },
      { id: 'cafe_settings', label: 'منوی کافه (ظاهر و QR)' },
      { id: 'store_settings', label: 'تنظیمات فروشگاه و درگاه‌ها' },
    ],
  },
  {
    id: 'sepidar_pos',
    label: 'مدیریت سرویس صندوق سپیدار',
    subTabs: [
      { id: 'daily_dashboard', label: 'داشبورد روزانه فروش و صندوق' },
      { id: 'daily_reconcile', label: 'ثبت و تأیید مغایرت روزانه صندوق' },
      { id: 'connection', label: 'تنظیم اتصال و وضعیت سرویس' },
      { id: 'sales_docs', label: 'اسناد فروش دریافت‌شده' },
      { id: 'purchase_docs', label: 'اسناد خرید دریافت‌شده' },
      { id: 'treasury_docs', label: 'دریافت‌ها و پرداخت‌ها' },
      { id: 'account_review', label: 'مرور حساب مشتریان و طرف‌حساب‌ها' },
      { id: 'customer_statement', label: 'صورت‌حساب مشتری (بدهکار / بستانکار)' },
      { id: 'master_reconcile', label: 'تطبیق و تأیید اطلاعات پایه' },
      { id: 'product_pricing', label: 'به‌روزرسانی قیمت محصولات' },
      { id: 'document_transfer', label: 'تأیید و انتقال اسناد به ERP' },
      { id: 'operations_logs', label: 'گزارش عملیات، خطاها و مغایرت‌ها' },
      { id: 'monthly_report', label: 'گزارش ماهانه تطبیق فروش' },
      { id: 'transfer_history', label: 'سابقه تأییدها و انتقال به ERP' },
      { id: 'operation_history', label: 'تاریخچه عملیات' },
    ],
  },
  {
    id: 'saman_accounting',
    label: 'مدیریت اطلاعات حسابداری Saman',
    subTabs: [
      { id: 'overview', label: 'وضعیت اتصال و کنترل سرویس' },
      { id: 'documents', label: 'گزارش اسناد حسابداری' },
      { id: 'manage_disabled_docs', label: 'غیرفعال‌سازی و فعال‌سازی اسناد دائم' },
      { id: 'account_tree', label: 'درخت سرفصل‌های سامان' },
      { id: 'personel', label: 'گزارش پرسنل سامان' },
      { id: 'matching', label: 'صف تطبیق کالا، محصول و تأمین‌کننده' },
      { id: 'purchases', label: 'گزارش خرید مستقیم (۱۱۲ و ۱۱۴)' },
      { id: 'price_approval', label: 'پیش‌نمایش و تأیید قیمت خرید' },
      { id: 'expenses', label: 'گزارش جداگانه هزینه‌ها (گروه ۱۲)' },
      { id: 'transfer_prep', label: 'آماده‌سازی انتقال به ERP (فاز بعد)' },
      { id: 'logs', label: 'تاریخچه عملیات و خطاها' },
    ],
  },
  {
    id: 'maintenance',
    label: 'تعمیرات و نگهداری (نت / CMMS)',
    subTabs: [
      { id: 'technician', label: 'کارتابل موبایل مسئول نت' },
      { id: 'requests', label: 'درخواست‌های خرابی' },
      { id: 'work_orders', label: 'دستورات کار' },
      { id: 'pm_plans', label: 'نگهداری پیشگیرانه (PM) و چک‌لیست‌ها' },
      { id: 'spare_parts', label: 'انبار قطعات یدکی و درخواست خرید' },
      { id: 'assets', label: 'شناسنامه تجهیزات و برچسب QR' },
      { id: 'vendors', label: 'پیمانکاران و گارانتی' },
      { id: 'reports', label: 'داشبورد KPI، هزینه‌ها و گزارش‌های مدیریتی' },
      { id: 'approve_request', label: 'تأیید نهایی تعمیر توسط سرپرست بخش' },
      { id: 'manage_qr', label: 'مدیریت و چاپ برچسب QR تجهیزات' },
      { id: 'accounting_review', label: 'بررسی مالی و تسویه نت' },
    ],
  },
  {
    id: 'cloud_sync',
    label: 'دیتابیس، کاربران و سرور (PostgreSQL)',
    subTabs: [
      { id: 'server_backups', label: 'پشتیبان‌گیری و بازیابی سرور' },
      { id: 'excel_backup', label: 'پشتیبان‌گیری و بازیابی اکسل' },
      { id: 'users_roles', label: 'مدیریت کاربران و نقش‌ها' },
      { id: 'branches', label: 'مدیریت شعب' },
      { id: 'db_settings', label: 'تنظیمات پایگاه داده و همگام‌سازی' },
    ],
  },
];

export interface UserRoleDefinition {
  id: string;
  name: string;
  description?: string;
  permissions: string[];
  isSystem?: boolean;
  createdAt?: string;
}

export const DEFAULT_USER_ROLES: UserRoleDefinition[] = [
  {
    id: 'role-admin',
    name: 'مدیر ارشد',
    description: 'دسترسی کامل به تمامی بخش‌ها، تنظیمات سرور و مدیریت کاربران',
    permissions: ['*'],
    isSystem: true,
  },
  {
    id: 'role-accountant',
    name: 'حسابدار',
    description: 'مدیریت اسناد مالی، حسابداری و دفترکل، فروش، بهای تمام شده، خزانه، حقوق، هزینه‌ها و گزارش‌های سپیدار/سامان',
    permissions: [
      'items',
      'suppliers',
      'customers',
      'sales',
      'cogs',
      'daily_waste_surplus',
      'procurement',
      'treasury',
      'payroll',
      'expenses',
      'accounting',
      'sepidar_pos:daily_dashboard',
      'sepidar_pos:daily_reconcile',
      'sepidar_pos:monthly_report',
      'saman_accounting:documents',
      'saman_accounting:account_tree',
    ],
    isSystem: false,
  },
  {
    id: 'role-sepidar-treasury',
    name: 'مسئول خزانه و سپیدار',
    description: 'مدیریت خزانه، مغایرت‌گیری روزانه صندوق سپیدار، تطبیق اسناد فروش و تحویل شیفت‌ها',
    permissions: [
      'treasury',
      'sepidar_pos',
      'pos:shifts',
      'pos:reports',
      'sales:records',
      'sales:analysis',
    ],
    isSystem: false,
  },
  {
    id: 'role-cashier',
    name: 'صندوقدار / فروش سریع',
    description: 'ثبت فروش سریع (POS)، تحویل شیفت، مشتریان و ثبت مغایرت روزانه صندوق',
    permissions: [
      'pos',
      'customers:list',
      'customers:orders',
      'sepidar_pos:daily_dashboard',
      'sepidar_pos:daily_reconcile',
    ],
    isSystem: false,
  },
  {
    id: 'role-warehouse',
    name: 'کاربر انبار',
    description: 'مدیریت کالا و انبارگردانی، سفارش کالا و ترازوی فروشگاهی',
    permissions: ['items', 'procurement', 'daily_waste_surplus', 'dibal_scale'],
    isSystem: false,
  },
  {
    id: 'role-maintenance-reporter',
    name: 'سرپرست بخش — گزارش خرابی نت (maintenance_reporter)',
    description: 'ثبت درخواست خرابی، مشاهده درخواست‌های بخش و تأیید نهایی تعمیر',
    permissions: ['maintenance:requests', 'maintenance:approve_request'],
    isSystem: false,
  },
  {
    id: 'role-maintenance-technician',
    name: 'مسئول نت (maintenance_technician)',
    description: 'کارتابل روزانه نت، دستورات کار، چک‌لیست PM، مصرف قطعات یدکی، درخواست خرید قطعه و چاپ برگه کار',
    permissions: [
      'maintenance:technician',
      'maintenance:requests',
      'maintenance:work_orders',
      'maintenance:pm_plans',
      'maintenance:spare_parts',
    ],
    isSystem: false,
  },
  {
    id: 'role-maintenance-manager',
    name: 'مدیر تعمیرات و نگهداری (maintenance_manager)',
    description: 'دسترسی کامل به ماژول نت شامل شناسنامه تجهیزات، چاپ QR، پیمانکاران، هزینه‌ها، داشبورد KPI و گزارش‌ها',
    permissions: ['maintenance'],
    isSystem: false,
  },
];

export interface AuthUserLike {
  id?: string;
  username?: string;
  fullName?: string;
  name?: string;
  role?: string;
  permissions?: string[];
  allowedBranches?: string[];
  is2FA?: boolean;
  isActive?: boolean;
}

export function getModuleDefinition(tabId: string): SystemTabDefinition | undefined {
  return SYSTEM_TABS.find((t) => t.id === tabId);
}

export function getModuleSubTabs(tabId: SystemTabId): SystemSubTabDefinition[] {
  return getModuleDefinition(tabId)?.subTabs || [];
}

export function makeSubTabPermission(tabId: SystemTabId, subTabId: string): string {
  return `${tabId}:${subTabId}`;
}

export function normalizePermissions(permissions?: string[] | null): string[] {
  if (!Array.isArray(permissions)) return [];
  const mapped = new Set<string>();
  for (const raw of permissions) {
    const p = String(raw || '').trim();
    if (!p) continue;
    if (p === 'orders') {
      mapped.add('procurement');
    } else if (p.startsWith('orders:')) {
      mapped.add(`procurement:${p.slice('orders:'.length)}`);
    } else if (p === 'digital_menu') {
      mapped.add('online_store:catalog');
      mapped.add('online_store:cafe_settings');
    } else if (p.startsWith('digital_menu:')) {
      const sub = p.slice('digital_menu:'.length);
      if (sub === 'categories' || sub === 'products' || sub === 'translations') {
        mapped.add('online_store:catalog');
      } else {
        mapped.add('online_store:cafe_settings');
      }
    } else if (p === 'online_store:delivery' || p === 'online_store:payments') {
      mapped.add('online_store:store_settings');
      mapped.add(p);
    } else {
      mapped.add(p);
    }
  }
  return Array.from(mapped);
}

export function isFullAccessRole(role?: { name?: string; permissions?: string[] } | null): boolean {
  if (!role) return false;
  return role.name === 'مدیر ارشد' || normalizePermissions(role.permissions).includes('*');
}

export function isAdminUser(user?: AuthUserLike | null): boolean {
  if (!user) return false;
  const perms = normalizePermissions(user.permissions);
  return user.role === 'مدیر ارشد' || perms.includes('*');
}

/**
 * Checks whether a user has access to a top-level module.
 * Access is granted if the user has full access, the bare module permission ('procurement'),
 * OR any granular sub-menu permission under that module ('procurement:create').
 */
export function canAccessTab(user: AuthUserLike | null | undefined, tabId: SystemTabId): boolean {
  if (!user) return false;
  if (isAdminUser(user)) return true;
  const perms = normalizePermissions(user.permissions);
  if (perms.includes(tabId)) return true;
  if (tabId === 'pos' && (perms.includes('sales') || perms.some((p) => p.startsWith('sales:')))) {
    return true;
  }
  if (
    tabId === 'sales' &&
    (perms.includes('pos') ||
      perms.some((p) => p.startsWith('pos:')) ||
      perms.includes('cogs:analytics') ||
      perms.includes('cogs:comparison'))
  ) {
    return true;
  }
  if (
    tabId === 'daily_waste_surplus' &&
    (perms.includes('production_planning') ||
      perms.includes('production_planning:eod_surplus') ||
      perms.includes('production_planning:eod_surplus_manage_approved'))
  ) {
    return true;
  }
  if (
    tabId === 'digital_menu' &&
    (perms.includes('online_store') ||
      perms.includes('online_store:catalog') ||
      perms.includes('online_store:cafe_settings'))
  ) {
    return true;
  }
  const prefix = `${tabId}:`;
  return perms.some((p) => p.startsWith(prefix));
}

/**
 * Checks whether a user has access to a specific sub-menu within a module.
 * Backward compatible: bare module permission ('procurement') grants access to ALL sub-menus.
 */
const SEPIDAR_GROUP_SUBTABS: Record<string, string[]> = {
  dashboard: ['daily_dashboard', 'daily_reconcile', 'monthly_report'],
  documents: ['sales_docs', 'purchase_docs', 'treasury_docs', 'account_review', 'customer_statement'],
  reconcile: ['master_reconcile', 'product_pricing', 'document_transfer'],
  settings: ['connection', 'operations_logs', 'transfer_history'],
};

export function canAccessSubTab(
  user: AuthUserLike | null | undefined,
  tabId: SystemTabId,
  subTabId: string
): boolean {
  if (!user) return false;
  if (isAdminUser(user)) return true;
  const perms = normalizePermissions(user.permissions);
  if (perms.includes(tabId)) return true;
  if (perms.includes(`${tabId}:${subTabId}`)) return true;
  // Backward compatibility: legacy `pos` / `pos:*` / `sales:analysis` / `cogs:analytics|comparison` permissions
  if (tabId === 'sales') {
    if (
      (subTabId === 'checkout' || subTabId === 'invoices' || subTabId === 'shifts' || subTabId === 'reports') &&
      (perms.includes('pos') || perms.includes(`pos:${subTabId}`))
    ) {
      return true;
    }
    if (
      subTabId === 'reports' &&
      (perms.includes('sales:analysis') ||
        perms.includes('cogs:analytics') ||
        perms.includes('cogs:comparison') ||
        perms.includes('cogs'))
    ) {
      return true;
    }
  }
  if (tabId === 'sepidar_pos' && SEPIDAR_GROUP_SUBTABS[subTabId]) {
    return (
      SEPIDAR_GROUP_SUBTABS[subTabId].some((st) => perms.includes(`sepidar_pos:${st}`)) ||
      (subTabId === 'reconcile' && perms.includes('sepidar_pos:master_queue'))
    );
  }
  if (tabId === 'sepidar_pos' && subTabId === 'daily_dashboard' && perms.includes('sepidar_pos:daily_reconcile')) {
    return true;
  }
  if (tabId === 'sepidar_pos' && subTabId === 'master_reconcile' && perms.includes('sepidar_pos:master_queue')) {
    return true;
  }
  if (tabId === 'sepidar_pos' && subTabId === 'product_pricing' && (perms.includes('sepidar_pos:master_reconcile') || perms.includes('sepidar_pos:master_queue'))) {
    return true;
  }
  if (
    tabId === 'sepidar_pos' &&
    (subTabId === 'customer_statement' || subTabId === 'account_review') &&
    (perms.includes('sepidar_pos:sales_docs') ||
      perms.includes('sepidar_pos:treasury_docs') ||
      perms.includes('sepidar_pos:customer_statement') ||
      perms.includes('sepidar_pos:account_review'))
  ) {
    return true;
  }
  if (tabId === 'treasury' && subTabId === 'master_setup') {
    return ['bank_accounts', 'cheque_books', 'cash_drawers', 'pos_terminals', 'cashiers'].some((st) =>
      perms.includes(`treasury:${st}`)
    );
  }
  if (tabId === 'accounting') {
    if (subTabId === 'fixed_assets' && (perms.includes('accounting:vouchers') || perms.includes('accounting:approve'))) {
      return true;
    }
    if (subTabId === 'payroll_settlement' && (perms.includes('accounting:vouchers') || perms.includes('accounting:approve'))) {
      return true;
    }
    if (subTabId === 'reconciliation' && (perms.includes('accounting:reports') || perms.includes('accounting:dashboard'))) {
      return true;
    }
    if (
      subTabId === 'settings' &&
      (perms.includes('accounting:period_close') ||
        perms.includes('accounting:numbering') ||
        perms.includes('accounting:mapping') ||
        perms.includes('accounting:approve'))
    ) {
      return true;
    }
  }
  return false;
}

export function getAllowedSubTabIds(
  user: AuthUserLike | null | undefined,
  tabId: SystemTabId
): string[] {
  const subTabs = getModuleSubTabs(tabId);
  if (subTabs.length === 0) return [];
  return subTabs.filter((st) => canAccessSubTab(user, tabId, st.id)).map((st) => st.id);
}

export function getModulePermissionState(
  permissions: string[],
  tabId: SystemTabId
): { state: 'all' | 'partial' | 'none'; selectedSubTabs: string[]; totalSubTabs: number } {
  const perms = normalizePermissions(permissions);
  const subTabs = getModuleSubTabs(tabId);
  if (perms.includes('*') || perms.includes(tabId)) {
    return {
      state: 'all',
      selectedSubTabs: subTabs.map((s) => s.id),
      totalSubTabs: subTabs.length,
    };
  }
  if (subTabs.length === 0) {
    return { state: 'none', selectedSubTabs: [], totalSubTabs: 0 };
  }
  const prefix = `${tabId}:`;
  const selected = subTabs
    .map((s) => s.id)
    .filter((sid) => perms.includes(`${prefix}${sid}`));
  if (selected.length === 0) {
    return { state: 'none', selectedSubTabs: [], totalSubTabs: subTabs.length };
  }
  if (selected.length === subTabs.length) {
    return { state: 'all', selectedSubTabs: selected, totalSubTabs: subTabs.length };
  }
  return { state: 'partial', selectedSubTabs: selected, totalSubTabs: subTabs.length };
}

/**
 * Toggles an entire module (including all its sub-menus).
 * Selecting stores compact bare `tabId`; unselecting removes `tabId` and all `tabId:*` entries.
 */
export function toggleModulePermissionInList(permissions: string[], tabId: SystemTabId): string[] {
  const cleaned = normalizePermissions(permissions).filter((p) => p !== '*');
  const prefix = `${tabId}:`;
  const { state } = getModulePermissionState(cleaned, tabId);
  const withoutModule = cleaned.filter((p) => p !== tabId && !p.startsWith(prefix));
  if (state === 'all') {
    return withoutModule;
  }
  return [...withoutModule, tabId];
}

/**
 * Toggles a single sub-menu inside a module.
 * - If all sub-menus become selected, consolidates cleanly to bare `tabId`.
 * - If none are selected, removes the module completely.
 * - Otherwise stores explicit `tabId:subTabId` entries.
 */
export function toggleSubTabPermissionInList(
  permissions: string[],
  tabId: SystemTabId,
  subTabId: string
): string[] {
  const cleaned = normalizePermissions(permissions).filter((p) => p !== '*');
  const subTabs = getModuleSubTabs(tabId);
  if (subTabs.length === 0) {
    return toggleModulePermissionInList(cleaned, tabId);
  }
  const prefix = `${tabId}:`;
  const currentlySelected = new Set<string>(
    cleaned.includes(tabId)
      ? subTabs.map((s) => s.id)
      : subTabs.map((s) => s.id).filter((sid) => cleaned.includes(`${prefix}${sid}`))
  );

  if (currentlySelected.has(subTabId)) {
    currentlySelected.delete(subTabId);
  } else {
    currentlySelected.add(subTabId);
  }

  const withoutModule = cleaned.filter((p) => p !== tabId && !p.startsWith(prefix));
  if (currentlySelected.size === 0) {
    return withoutModule;
  }
  if (currentlySelected.size === subTabs.length) {
    return [...withoutModule, tabId];
  }
  const explicitEntries = subTabs
    .filter((s) => currentlySelected.has(s.id))
    .map((s) => `${prefix}${s.id}`);
  return [...withoutModule, ...explicitEntries];
}

/**
 * Counts how many distinct top-level modules a permission list grants access to.
 */
export function countAccessibleModules(permissions?: string[] | null): number {
  const perms = normalizePermissions(permissions);
  if (perms.includes('*')) return SYSTEM_TABS.length;
  const modules = new Set<string>();
  for (const p of perms) {
    const colonIdx = p.indexOf(':');
    modules.add(colonIdx > 0 ? p.slice(0, colonIdx) : p);
  }
  return modules.size;
}

/**
 * Produces a concise Persian summary of module + sub-menu permissions for tables/cards.
 */
export function summarizePermissionsFa(permissions?: string[] | null): string[] {
  const perms = normalizePermissions(permissions);
  if (perms.includes('*')) return ['دسترسی کامل به کل سامانه'];
  const items: string[] = [];
  for (const tab of SYSTEM_TABS) {
    const { state, selectedSubTabs, totalSubTabs } = getModulePermissionState(perms, tab.id);
    if (state === 'all') {
      items.push(tab.label);
    } else if (state === 'partial') {
      items.push(`${tab.label} (${selectedSubTabs.length}/${totalSubTabs} زیرمنو)`);
    }
  }
  return items;
}

export function getFirstAllowedTab(user: AuthUserLike | null | undefined): SystemTabId {
  if (!user) return 'items';
  for (const tab of SYSTEM_TABS) {
    if (canAccessTab(user, tab.id)) {
      return tab.id;
    }
  }
  return 'items';
}

/**
 * Keys in AppDatabase that belong purely to client UI state and must NOT overwrite shared server state.
 */
export const CLIENT_ONLY_DB_KEYS = new Set<string>([
  'currentUser',
  'selectedPeriodId',
  'syncStatus',
  'lastSyncTime',
]);

/**
 * Maps each AppDatabase collection key to which module tab permissions allow writing it.
 * '*' means admin only.
 */
export const COLLECTION_WRITE_PERMISSIONS: Record<string, string[]> = {
  // Admin-only collections
  periods: ['*'],
  users: ['*'],
  roles: ['*'],
  googleSheetsUrl: ['*'],
  sqlServerConfig: ['*'],

  // Inventory & Warehouse
  itemCategories: ['items', 'cogs', 'procurement'],
  items: ['items', 'cogs', 'procurement', 'production_planning'],
  warehouses: ['items'],
  stockCountAudits: ['items'],
  stockCounts: ['items'],
  purchaseInvoices: ['items', 'procurement', 'suppliers', 'treasury'],
  unitsOfMeasurement: ['items', 'cogs'],
  packagingTypes: ['items', 'cogs'],

  // Suppliers
  suppliers: ['suppliers', 'procurement', 'items', 'treasury'],

  // Customers
  customerCategories: ['customers', 'sales', 'treasury', 'online_store'],
  customers: ['customers', 'sales', 'treasury', 'online_store'],

  // Sales, POS & Barcode
  salesPeriods: ['sales', 'cogs'],
  productSales: ['sales', 'cogs', 'pos'],
  salesTransactions: ['sales', 'treasury', 'pos'],
  posInvoices: ['pos', 'sales', 'treasury'],
  posCashShifts: ['pos', 'treasury'],
  barcodeSettings: ['sales', 'items', 'dibal_scale', 'production_planning'],
  barcodeSettingsByPeriod: ['sales', 'items', 'dibal_scale', 'production_planning'],

  // Products, COGS & Formulas
  productCategories: ['cogs', 'items', 'sales', 'production_planning'],
  departments: ['cogs', 'payroll', 'production_planning'],
  products: ['cogs', 'items', 'sales', 'production_planning', 'dibal_scale'],
  unitConversions: ['cogs', 'items'],
  productFormulas: ['cogs'],
  periodOverheads: ['cogs', 'expenses'],
  personnelAllocations: ['cogs', 'payroll', 'expenses'],

  // Production Planning
  dailyProductionSegments: ['production_planning', 'cogs'],
  productionPlanningSettings: ['production_planning'],
  productionPlanningSettingsByPeriod: ['production_planning'],
  productionPlanningOrders: ['production_planning'],
  dailyDepartmentOrders: ['production_planning', 'daily_waste_surplus'],
  endOfDaySurplusRecords: ['daily_waste_surplus', 'production_planning', 'sales', 'pos'],
  wasteConversionStandards: ['daily_waste_surplus', 'production_planning', 'cogs'],
  itemConversionAudits: ['items', 'cogs'],
  customerProductionOrders: ['customers', 'production_planning', 'sales', 'online_store', 'pos'],
  customerOrderPurposes: ['customers', 'production_planning', 'sales', 'online_store', 'pos'],

  // Public Digital Menu (QR)
  digitalMenu: ['digital_menu', 'sales', 'cogs', 'online_store'],
  digitalMenuByPeriod: ['digital_menu', 'sales', 'cogs', 'online_store'],

  // Procurement
  procurementOrders: ['procurement', 'items'],

  // Treasury
  bankAccounts: ['treasury', 'payroll'],
  cashDrawers: ['treasury', 'sales', 'pos'],
  posTerminals: ['treasury', 'sales', 'online_store', 'pos'],
  cashiers: ['treasury', 'sales', 'pos'],
  chequeBooks: ['treasury'],
  chequeLeaves: ['treasury'],
  treasuryReceipts: ['treasury', 'online_store', 'pos'],
  treasuryPayments: ['treasury'],
  barterTransactions: ['treasury'],
  counterpartySettlements: ['treasury'],
  cashierShiftCloseouts: ['treasury', 'sales', 'pos'],
  customBanks: ['treasury', 'suppliers', 'customers', 'payroll'],

  // Accounting & Inventory movements
  accountingAccounts: ['accounting'],
  accountingVouchers: ['accounting', 'expenses', 'treasury'],
  expenseVouchers: ['expenses', 'accounting'],
  stockMovements: ['items', 'accounting', 'production_planning', 'daily_waste_surplus'],
  stockTransfers: ['items', 'accounting', 'daily_waste_surplus'],

  // Payroll, HR & Attendance
  personnel: ['payroll', 'expenses', 'cogs'],
  payrollPeriods: ['payroll', 'expenses'],
  payrollItems: ['payroll', 'expenses', 'cogs'],
  shiftAssignments: ['payroll', 'production_planning'],
  productionSections: ['payroll', 'production_planning'],
  shiftSchemes: ['payroll', 'production_planning'],
  salaryBaseRates: ['payroll'],
  personnelCategories: ['payroll', 'expenses'],
  personnelContracts: ['payroll'],
  orgPositions: ['payroll'],
  seniorityRateRules: ['payroll'],
  insuredSalaryItems: ['payroll'],
  leaveBuyoutSalaryItems: ['payroll'],
  eidiSalaryItems: ['payroll'],
  severanceSalaryItems: ['payroll'],
  attendanceRecords: ['payroll'],
  monthlyWorkdaySettings: ['payroll'],
  payrollSettings: ['payroll'],
  payrollCalculationRules: ['payroll'],
  payrollCalculationRulesByPeriod: ['payroll'],
  officialHolidays: ['payroll'],
  contractTemplateText: ['payroll'],
  contractIntroText: ['payroll'],
  contractEmployerText: ['payroll'],
  contractLocationText: ['payroll'],
  contractHoursText: ['payroll'],
  contractRestText: ['payroll'],
  contractHolidayText: ['payroll'],
  contractPersonnelText: ['payroll'],
  contractTemplatesByPeriod: ['payroll'],
  taxExemptions: ['payroll'],
  taxBrackets: ['payroll'],
  taxableSalaryItems: ['payroll'],
  personnelSettlements: ['payroll', 'treasury'],
  personnelCapabilities: ['payroll', 'production_planning'],
  personnelCapabilitiesByPeriod: ['payroll', 'production_planning'],
  attendanceDeviceConfig: ['payroll'],
  approvedMismatches: ['payroll'],
  approvedMismatchesByPeriod: ['payroll'],
  payrollManualOverrides: ['payroll'],

  // Dibal Scale
  dibalScales: ['dibal_scale'],
  dibalPLUs: ['dibal_scale'],
  dibalTickets: ['dibal_scale'],

  // Maintenance / CMMS (نت) — strict per-collection RBAC enforced by canWriteCollection
  maintenanceAssetCategories: ['maintenance'],
  maintenanceAssets: ['maintenance'],
  maintenanceRequests: ['maintenance', 'maintenance:requests', 'maintenance:approve_request', 'maintenance:technician'],
  maintenanceWorkOrders: ['maintenance', 'maintenance:work_orders', 'maintenance:technician', 'maintenance:approve_request'],
  maintenancePmPlans: ['maintenance', 'maintenance:pm_plans'],
  maintenanceSpareParts: ['maintenance', 'maintenance:spare_parts'],
  maintenancePartMovements: ['maintenance', 'maintenance:spare_parts', 'maintenance:work_orders', 'maintenance:technician'],
  maintenanceVendors: ['maintenance'],
  maintenancePurchaseRequests: [
    'maintenance',
    'maintenance:spare_parts',
    'maintenance:technician',
    'maintenance:accounting_review',
    'procurement',
    'accounting',
  ],
};

export function canWriteCollection(user: AuthUserLike | null | undefined, collectionKey: string): boolean {
  if (!user) return false;
  if (isAdminUser(user)) return true;
  if (CLIENT_ONLY_DB_KEYS.has(collectionKey)) return false;
  const allowedTabs = COLLECTION_WRITE_PERMISSIONS[collectionKey];
  if (!allowedTabs) {
    // Unknown/future keys default to admin-only for safety
    return false;
  }
  if (allowedTabs.includes('*')) return false;

  const perms = normalizePermissions(user.permissions);
  const isStrictMaintenanceCollection = collectionKey.startsWith('maintenance');

  return allowedTabs.some((token) => {
    if (token.includes(':')) {
      const [mod, sub] = token.split(':');
      return perms.includes(mod) || perms.includes(`${mod}:${sub}`);
    }
    // For maintenance collections, a bare 'maintenance' token means FULL maintenance module access
    // (manager role), NOT any arbitrary maintenance:* sub-permission!
    if (isStrictMaintenanceCollection && token === 'maintenance') {
      return perms.includes('maintenance');
    }
    return canAccessTab(user, token as SystemTabId);
  });
}

export function canAccessSubTabOrModule(
  user: AuthUserLike | null | undefined,
  tabId: SystemTabId,
  subTabId: string
): boolean {
  if (!user) return false;
  if (isAdminUser(user)) return true;
  const perms = normalizePermissions(user.permissions);
  if (perms.includes(tabId)) return true;
  return perms.includes(`${tabId}:${subTabId}`);
}

export function canConfirmOnlinePayment(user: AuthUserLike | null | undefined): boolean {
  return (
    canAccessSubTabOrModule(user, 'online_store', 'payments') ||
    canAccessSubTabOrModule(user, 'online_store', 'store_settings') ||
    canAccessSubTabOrModule(user, 'online_store', 'orders') ||
    canAccessTab(user, 'treasury')
  );
}

export function canManageOnlineStoreSettings(user: AuthUserLike | null | undefined): boolean {
  return (
    isAdminUser(user) ||
    canAccessSubTabOrModule(user, 'online_store', 'delivery') ||
    canAccessSubTabOrModule(user, 'online_store', 'payments') ||
    canAccessSubTabOrModule(user, 'online_store', 'store_settings')
  );
}

export function canManageDigitalMenuAndCatalog(user: AuthUserLike | null | undefined): boolean {
  return (
    isAdminUser(user) ||
    canAccessSubTabOrModule(user, 'online_store', 'catalog') ||
    canAccessSubTabOrModule(user, 'online_store', 'cafe_settings')
  );
}

export function canUploadErpImages(user: AuthUserLike | null | undefined): boolean {
  return (
    isAdminUser(user) ||
    canManageDigitalMenuAndCatalog(user) ||
    canManageOnlineStoreSettings(user) ||
    canAccessTab(user, 'cogs') ||
    canAccessTab(user, 'items')
  );
}

export function canManageSmsAndCampaigns(user: AuthUserLike | null | undefined): boolean {
  return isAdminUser(user) || canAccessSubTabOrModule(user, 'customers', 'sms');
}

export function canExportCrmData(user: AuthUserLike | null | undefined): boolean {
  return isAdminUser(user) || canAccessSubTabOrModule(user, 'customers', 'crm');
}

export function canDeleteCustomerCashback(user: AuthUserLike | null | undefined): boolean {
  return isAdminUser(user) || canAccessSubTabOrModule(user, 'customers', 'cashback_delete');
}

export function canManageApprovedSurplus(user: AuthUserLike | null | undefined): boolean {
  return (
    isAdminUser(user) ||
    canAccessSubTabOrModule(user, 'daily_waste_surplus', 'eod_surplus_manage_approved') ||
    canAccessSubTabOrModule(user, 'production_planning', 'eod_surplus_manage_approved')
  );
}

export function canAccessAccountingModule(user: AuthUserLike | null | undefined): boolean {
  return isAdminUser(user) || canAccessTab(user, 'accounting');
}

export function canApproveAccountingVouchers(user: AuthUserLike | null | undefined): boolean {
  return isAdminUser(user) || canAccessSubTabOrModule(user, 'accounting', 'approve');
}

export function canCloseAccountingPeriod(user: AuthUserLike | null | undefined): boolean {
  return isAdminUser(user) || canAccessSubTabOrModule(user, 'accounting', 'period_close');
}

export function canApproveExpenseVouchers(user: AuthUserLike | null | undefined): boolean {
  return (
    isAdminUser(user) ||
    canAccessSubTabOrModule(user, 'expenses', 'approve_expense') ||
    canAccessSubTabOrModule(user, 'accounting', 'approve')
  );
}

export function canReconcileSepidarDaily(user: AuthUserLike | null | undefined): boolean {
  return (
    isAdminUser(user) ||
    canAccessSubTabOrModule(user, 'sepidar_pos', 'daily_reconcile')
  );
}

export function canManageSamanDisabledDocs(user: AuthUserLike | null | undefined): boolean {
  return (
    isAdminUser(user) ||
    canAccessSubTabOrModule(user, 'saman_accounting', 'manage_disabled_docs')
  );
}

export type MaintenanceAccessLevel =
  | 'maintenance_manager'
  | 'maintenance_technician'
  | 'maintenance_reporter'
  | 'none';

export function getMaintenanceAccessLevel(
  user: AuthUserLike | null | undefined
): MaintenanceAccessLevel {
  if (!user) return 'none';
  if (isAdminUser(user)) return 'maintenance_manager';
  const perms = normalizePermissions(user.permissions);
  if (perms.includes('*') || perms.includes('maintenance')) {
    return 'maintenance_manager';
  }
  const hasManagerSub =
    perms.includes('maintenance:assets') ||
    perms.includes('maintenance:vendors') ||
    perms.includes('maintenance:reports') ||
    perms.includes('maintenance:manage_qr');
  if (hasManagerSub) return 'maintenance_manager';
  const hasTechSub =
    perms.includes('maintenance:technician') ||
    perms.includes('maintenance:work_orders') ||
    perms.includes('maintenance:pm_plans') ||
    perms.includes('maintenance:spare_parts');
  if (hasTechSub) return 'maintenance_technician';
  const hasReporterSub =
    perms.includes('maintenance:requests') ||
    perms.includes('maintenance:approve_request');
  if (hasReporterSub) return 'maintenance_reporter';
  return 'none';
}

export function canApproveMaintenanceWorkOrder(user: AuthUserLike | null | undefined): boolean {
  return (
    isAdminUser(user) ||
    canAccessSubTabOrModule(user, 'maintenance', 'approve_request') ||
    canAccessSubTabOrModule(user, 'maintenance', 'reports')
  );
}

export function canApproveMaintenancePurchaseManager(user: AuthUserLike | null | undefined): boolean {
  if (!user) return false;
  if (isAdminUser(user)) return true;
  const perms = normalizePermissions(user.permissions);
  return perms.includes('*') || perms.includes('maintenance') || perms.includes('maintenance:reports');
}

export function canApproveMaintenanceAccounting(user: AuthUserLike | null | undefined): boolean {
  if (!user) return false;
  if (isAdminUser(user)) return true;
  return (
    canAccessTab(user, 'accounting') ||
    canAccessSubTabOrModule(user, 'maintenance', 'accounting_review')
  );
}

export function canAccessMaintenanceAccountingQueue(user: AuthUserLike | null | undefined): boolean {
  return canApproveMaintenanceAccounting(user) || canApproveMaintenancePurchaseManager(user);
}
