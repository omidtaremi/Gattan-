/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * SMS Management Panel (Tab 'sms' inside CustomerManagement)
 * Supports Kavenegar & Melipayamak (disabled by default until real keys configured),
 * strictly separates transactional order notifications from consent-gated promotional campaigns.
 */

import React, { useEffect, useState, useCallback } from 'react';
import {
  MessageSquareText,
  Settings,
  Send,
  FileText,
  History,
  Save,
  ShieldAlert,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import type { AppDatabase } from '../types';
import { toFaDigits } from '../shared/currency';
import type {
  SmsCampaignRecord,
  SmsLogRecord,
  SmsProviderType,
  SmsPublicConfig,
  SmsTemplateRecord,
} from '../shared/onlineStore';
import {
  fetchSmsOverviewAdmin,
  runSmsCampaignAdmin,
  saveSmsConfigAdmin,
  saveSmsTemplateAdmin,
  sendTestSmsAdmin,
} from '../services/onlineStoreService';
import { ErpButton } from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';

interface SmsManagementPanelProps {
  db: AppDatabase;
  activePeriodId: string;
}

type SmsSubSection = 'settings' | 'templates' | 'campaigns' | 'logs';

export default function SmsManagementPanel({ db, activePeriodId }: SmsManagementPanelProps) {
  const toast = useErpFeedback();
  const [section, setSection] = useState<SmsSubSection>('templates');
  const [loading, setLoading] = useState(false);

  const [config, setConfig] = useState<SmsPublicConfig | null>(null);
  const [templates, setTemplates] = useState<SmsTemplateRecord[]>([]);
  const [campaigns, setCampaigns] = useState<SmsCampaignRecord[]>([]);
  const [logs, setLogs] = useState<SmsLogRecord[]>([]);

  // Config form
  const [provider, setProvider] = useState<SmsProviderType>('none');
  const [enabled, setEnabled] = useState(false);
  const [transactionalEnabled, setTransactionalEnabled] = useState(true);
  const [promotionalEnabled, setPromotionalEnabled] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [senderLine, setSenderLine] = useState('');
  const [maxBatchSize, setMaxBatchSize] = useState(100);
  const [savingConfig, setSavingConfig] = useState(false);

  // Test SMS
  const [testMode, setTestMode] = useState<'standard' | 'kavenegar_lookup'>('standard');
  const [testMobile, setTestMobile] = useState('');
  const [testMessage, setTestMessage] = useState('تست اتصال پنل پیامک سامانه گاتان');
  const [testLookupTemplate, setTestLookupTemplate] = useState('');
  const [testLookupToken, setTestLookupToken] = useState('123456');
  const [testLookupToken2, setTestLookupToken2] = useState('');
  const [testLookupToken10, setTestLookupToken10] = useState('');
  const [sendingTest, setSendingTest] = useState(false);

  // Campaign form
  const [campTitle, setCampTitle] = useState('');
  const [campSegment, setCampSegment] = useState<SmsCampaignRecord['segment']>('all_opted_in');
  const [campBody, setCampBody] = useState('');
  const [runningCamp, setRunningCamp] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSmsOverviewAdmin();
      setConfig(res.config);
      setTemplates(res.templates || []);
      setCampaigns(res.campaigns || []);
      setLogs(res.logs || []);

      setProvider(res.config.provider);
      setEnabled(res.config.enabled);
      setTransactionalEnabled(res.config.transactionalEnabled);
      setPromotionalEnabled(res.config.promotionalEnabled);
      setSenderLine(res.config.senderLine || '');
      setUsername(res.config.username || '');
      setMaxBatchSize(res.config.maxBatchSize || 100);
      setApiKey('');
      setPassword('');

      const otpTpl = (res.templates || []).find((t) => t.eventKey === 'otp_login');
      const defaultLookupTpl =
        otpTpl?.providerTemplateName?.trim() || res.config.kavenegarOtpTemplateFromEnv || '';
      setTestLookupTemplate((prev) => prev || defaultLookupTpl);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در بارگذاری پنل پیامک');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      const res = await saveSmsConfigAdmin({
        provider,
        enabled,
        transactionalEnabled,
        promotionalEnabled,
        apiKey: apiKey.trim() || undefined,
        username: username.trim() || undefined,
        password: password.trim() || undefined,
        senderLine: senderLine.trim(),
        maxBatchSize,
      });
      setConfig(res.config);
      setApiKey('');
      setPassword('');
      toast.success('تنظیمات پنل پیامک ذخیره شد.');
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ذخیره تنظیمات پیامک');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSendTest = async () => {
    if (!testMobile.trim()) {
      toast.error('شماره موبایل تست را وارد کنید.');
      return;
    }
    if (testMode === 'kavenegar_lookup') {
      if (!testLookupTemplate.trim()) {
        toast.error('نام الگوی اعتبارسنجی کاوه‌نگار را وارد کنید.');
        return;
      }
      if (!testLookupToken.trim()) {
        toast.error('مقدار token تست (مثلاً 123456) را وارد کنید.');
        return;
      }
    }
    setSendingTest(true);
    try {
      const res = await sendTestSmsAdmin(
        testMobile,
        testMessage,
        testMode === 'kavenegar_lookup'
          ? {
              lookupTemplateName: testLookupTemplate.trim(),
              lookupToken: testLookupToken.trim(),
              lookupToken2: testLookupToken2.trim() || undefined,
              lookupToken10: testLookupToken10.trim() || undefined,
            }
          : undefined
      );
      if (res.ok) toast.success('پیامک تست با موفقیت ارسال شد.');
      else toast.warning(res.log.errorMessage || 'پیامک ارسال نشد (سرویس پیکربندی نشده است).');
      loadAll();
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ارسال پیامک تست');
    } finally {
      setSendingTest(false);
    }
  };

  const handleSaveTemplate = async (tpl: SmsTemplateRecord) => {
    try {
      const res = await saveSmsTemplateAdmin({
        eventKey: tpl.eventKey,
        titleFa: tpl.titleFa,
        bodyTemplate: tpl.bodyTemplate,
        providerTemplateName: tpl.providerTemplateName?.trim() || '',
        enabled: tpl.enabled,
      });
      setTemplates(res.templates);
      toast.success(`الگوی «${tpl.titleFa}» ذخیره شد.`);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ذخیره الگو');
    }
  };

  const handleRunCampaign = async () => {
    if (!campTitle.trim() || !campBody.trim()) {
      toast.error('عنوان کمپین و متن پیامک را وارد کنید.');
      return;
    }
    setRunningCamp(true);
    try {
      const fallbackErpData = {
        customers: (db.customers || []).filter((c) => !activePeriodId || c.periodId === activePeriodId),
        salesTransactions: (db.salesTransactions || []).filter((s) => !activePeriodId || s.periodId === activePeriodId),
        customerProductionOrders: (db.customerProductionOrders || []).filter(
          (o) => !activePeriodId || o.periodId === activePeriodId
        ),
      };
      const res = await runSmsCampaignAdmin({
        title: campTitle.trim(),
        segment: campSegment,
        messageBody: campBody.trim(),
        fallbackErpData,
      });
      toast.success(
        `کمپین ثبت شد — هدف واجد شرایط رضایت: ${toFaDigits(res.campaign.targetCount)} | ارسال موفق: ${toFaDigits(res.campaign.sentCount)}`
      );
      setCampTitle('');
      setCampBody('');
      loadAll();
    } catch (err: any) {
      toast.error(err?.message || 'خطا در اجرای کمپین پیامکی');
    } finally {
      setRunningCamp(false);
    }
  };

  return (
    <div className="space-y-4 text-xs">
      {/* Status Banner */}
      <div
        className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 ${
          config?.enabled && config?.hasApiKey
            ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
            : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
        }`}
      >
        <div className="flex items-center gap-2">
          {config?.enabled && config?.hasApiKey ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>
            {config?.enabled && config?.hasApiKey
              ? `سرویس پیامک (${config.provider === 'kavenegar' ? 'کاوه‌نگار' : 'ملی‌پیامک'}) فعال است.`
              : 'سرویس پیامک در حال حاضر غیرفعال یا فاقد کلید API واقعی است — پیامک‌ها بدون شبیه‌سازی جعلی در لاگ با وضعیت «پیکربندی‌نشده» ثبت می‌شوند.'}
          </span>
        </div>
        <ErpButton variant="secondary" size="sm" onClick={loadAll} disabled={loading}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>بروزرسانی</span>
        </ErpButton>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2">
        {[
          { id: 'templates', label: 'الگوهای تراکنشی سفارش', icon: FileText },
          { id: 'campaigns', label: 'کمپین تبلیغاتی (مبتنی بر رضایت)', icon: Send },
          { id: 'logs', label: 'گزارش و لاگ ارسال‌ها', icon: History },
          { id: 'settings', label: 'تنظیمات کاوه‌نگار / ملی‌پیامک', icon: Settings },
        ].map((item) => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id as SmsSubSection)}
              className={`px-3.5 py-2 rounded-lg border flex items-center gap-1.5 cursor-pointer transition-colors ${
                active
                  ? 'bg-emerald-600 text-white border-emerald-600 font-bold'
                  : 'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* SECTION 1: TRANSACTIONAL TEMPLATES */}
      {section === 'templates' && (
        <div className="space-y-3">
          <div className="p-3 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 text-[11px] text-sky-900 dark:text-sky-200 space-y-1">
            <div className="font-bold">پشتیبانی از الگوی اعتبارسنجی کاوه‌نگار (Verify Lookup) بدون نیاز به خط خدماتی</div>
            <div>
              برای عبور از بلک‌لیست مخابراتی در کاوه‌نگار، کافی است در پنل کاوه‌نگار (بخش اعتبارسنجی / الگوها) الگو بسازید و نام انگلیسی آن را در کادر «نام الگوی اعتبارسنجی کاوه‌نگار» هر رویداد وارد کنید. اگر این کادر خالی باشد، متن عادی زیر از طریق <code dir="ltr">sms/send</code> ارسال می‌شود.
            </div>
            <div className="text-sky-800/90 dark:text-sky-300/90">
              توکن‌های ارسالی به کاوه‌نگار: برای کد ورود (OTP): <code dir="ltr">%token</code> (کد ۶ رقمی) — برای رویدادهای سفارش: <code dir="ltr">%token</code> (کد سفارش)، <code dir="ltr">%token2</code> (مبلغ تومان)، <code dir="ltr">%token10</code> (نام مشتری).
            </div>
          </div>

          <div className="text-[11px] text-zinc-500">
            متغیرهای مجاز در متن ارسال عادی:{' '}
            <code dir="ltr">{'{{otpCode}}'}</code>، <code dir="ltr">{'{{customerName}}'}</code>،{' '}
            <code dir="ltr">{'{{orderCode}}'}</code>، <code dir="ltr">{'{{totalToman}}'}</code>،{' '}
            <code dir="ltr">{'{{trackingUrl}}'}</code>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {templates.map((tpl, idx) => {
              const isOtp = tpl.eventKey === 'otp_login';
              const envFallback = isOtp ? config?.kavenegarOtpTemplateFromEnv : undefined;
              const effectiveLookup = tpl.providerTemplateName?.trim() || envFallback || '';
              return (
                <div
                  key={tpl.eventKey}
                  className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold">{tpl.titleFa}</span>
                      {effectiveLookup && (
                        <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold">
                          Verify Lookup فعال
                        </span>
                      )}
                    </div>
                    <label className="flex items-center gap-1.5 cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={tpl.enabled}
                        onChange={(e) => {
                          const next = [...templates];
                          next[idx] = { ...tpl, enabled: e.target.checked };
                          setTemplates(next);
                        }}
                      />
                      <span>ارسال خودکار</span>
                    </label>
                  </div>

                  <div>
                    <label className="block mb-1 text-[11px] text-zinc-500">
                      نام الگوی اعتبارسنجی کاوه‌نگار (اختیاری — <code dir="ltr">verify/lookup</code>)
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={tpl.providerTemplateName || ''}
                      onChange={(e) => {
                        const next = [...templates];
                        next[idx] = { ...tpl, providerTemplateName: e.target.value };
                        setTemplates(next);
                      }}
                      placeholder={
                        isOtp
                          ? envFallback
                            ? `پیش‌فرض از .env: ${envFallback}`
                            : 'مثلاً gatan-otp'
                          : 'مثلاً gatan-order (خالی = ارسال عادی)'
                      }
                      className="w-full px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 font-mono text-xs"
                    />
                    <div className="text-[10px] text-zinc-500 mt-1">
                      {isOtp
                        ? 'در متن الگوی کاوه‌نگار از %token برای کد تأیید استفاده کنید.'
                        : 'در الگوی کاوه‌نگار: %token = کد سفارش، %token2 = مبلغ تومان، %token10 = نام مشتری'}
                    </div>
                  </div>

                  <div>
                    <label className="block mb-1 text-[11px] text-zinc-500">
                      متن ارسال عادی (در صورت خالی بودن نام الگوی کاوه‌نگار یا استفاده از ملی‌پیامک)
                    </label>
                    <textarea
                      rows={2}
                      value={tpl.bodyTemplate}
                      onChange={(e) => {
                        const next = [...templates];
                        next[idx] = { ...tpl, bodyTemplate: e.target.value };
                        setTemplates(next);
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                    />
                  </div>

                  <ErpButton variant="secondary" size="sm" onClick={() => handleSaveTemplate(tpl)}>
                    <Save className="w-3.5 h-3.5" />
                    <span>ذخیره الگو</span>
                  </ErpButton>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SECTION 2: CONSENT-GATED PROMOTIONAL CAMPAIGNS */}
      {section === 'campaigns' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-6 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
            <h3 className="font-bold text-sm flex items-center gap-1.5">
              <MessageSquareText className="w-4 h-4 text-emerald-600" /> ارسال کمپین پیامکی تبلیغاتی
            </h3>
            <div className="p-3 rounded-lg bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 text-[11px] text-sky-900 dark:text-sky-200 flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                پیامک تبلیغاتی صرفاً برای مشتریانی ارسال می‌شود که رضایت صریح دریافت پیامک تبلیغاتی آن‌ها در تسویه آنلاین یا پروفایل CRM ثبت شده باشد.
              </span>
            </div>

            <div>
              <label className="block mb-1 text-zinc-500">عنوان کمپین</label>
              <input
                type="text"
                value={campTitle}
                onChange={(e) => setCampTitle(e.target.value)}
                placeholder="مثلاً تخفیف آخر هفته کروسان تازه"
                className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
              />
            </div>

            <div>
              <label className="block mb-1 text-zinc-500">سگمنت مخاطبان (فقط دارای رضایت)</label>
              <select
                value={campSegment}
                onChange={(e) => setCampSegment(e.target.value as any)}
                className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
              >
                <option value="all_opted_in">همه مشتریان دارای رضایت پیامک</option>
                <option value="vip">مشتریان VIP</option>
                <option value="loyal">مشتریان وفادار و VIP</option>
                <option value="at_risk">مشتریان در خطر ریزش (بیش از ۶۰ روز)</option>
                <option value="recent_online">خریداران فروشگاه آنلاین</option>
              </select>
            </div>

            <div>
              <label className="block mb-1 text-zinc-500">متن پیامک (مجاز: {'{{customerName}}'})</label>
              <textarea
                rows={4}
                value={campBody}
                onChange={(e) => setCampBody(e.target.value)}
                placeholder="{{customerName}} عزیز، نان و شیرینی تازه امروز گاتان آماده است..."
                className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
              />
            </div>

            <ErpButton variant="primary" disabled={runningCamp} onClick={handleRunCampaign}>
              <Send className="w-4 h-4" />
              <span>{runningCamp ? 'در حال ارسال...' : 'اجرای کمپین پیامکی'}</span>
            </ErpButton>
          </div>

          <div className="lg:col-span-6 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
            <h3 className="font-bold text-sm">تاریخچه کمپین‌ها</h3>
            {campaigns.length === 0 ? (
              <div className="py-10 text-center text-zinc-400">هنوز کمپینی اجرا نشده است.</div>
            ) : (
              <div className="space-y-2.5">
                {campaigns.map((c) => (
                  <div
                    key={c.id}
                    className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 space-y-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold">{c.title}</span>
                      <span className="text-[11px] text-zinc-500">
                        {new Date(c.createdAt).toLocaleString('fa-IR')}
                      </span>
                    </div>
                    <div className="text-zinc-500 line-clamp-2">{c.messageBody}</div>
                    <div className="flex flex-wrap gap-3 text-[11px] pt-1">
                      <span>مخاطبان: {toFaDigits(c.targetCount)}</span>
                      <span className="text-emerald-600">موفق: {toFaDigits(c.sentCount)}</span>
                      <span className="text-rose-600">ناموفق: {toFaDigits(c.failedCount)}</span>
                      <span className="text-amber-600">پیکربندی‌نشده: {toFaDigits(c.skippedCount)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SECTION 3: LOGS */}
      {section === 'logs' && (
        <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-zinc-50 dark:bg-zinc-800/70">
                <tr>
                  <th className="py-2.5 px-3 text-right">زمان</th>
                  <th className="py-2.5 px-3 text-right">نوع</th>
                  <th className="py-2.5 px-3 text-right">گیرنده</th>
                  <th className="py-2.5 px-3 text-right">متن</th>
                  <th className="py-2.5 px-3 text-right">وضعیت / پیام سرویس</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-zinc-400">
                      لاگ پیامکی ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  logs.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {new Date(l.createdAt).toLocaleString('fa-IR')}
                      </td>
                      <td className="py-2.5 px-3">
                        {l.category === 'transactional'
                          ? 'تراکنشی'
                          : l.category === 'promotional'
                          ? 'تبلیغاتی'
                          : 'تست'}
                      </td>
                      <td className="py-2.5 px-3 font-mono" dir="ltr">
                        {l.recipientMobile}
                      </td>
                      <td className="py-2.5 px-3 max-w-xs truncate">{l.messageBody}</td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                            l.status === 'sent'
                              ? 'bg-emerald-100 text-emerald-800'
                              : l.status === 'skipped_unconfigured'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-rose-100 text-rose-800'
                          }`}
                        >
                          {l.status === 'sent'
                            ? 'ارسال‌شده'
                            : l.status === 'skipped_unconfigured'
                            ? 'پیکربندی‌نشده'
                            : 'ناموفق'}
                        </span>
                        {l.errorMessage && (
                          <div className="text-[10px] text-zinc-500 mt-0.5">{l.errorMessage}</div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SECTION 4: PROVIDER CONFIG & TEST */}
      {section === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
            <h3 className="font-bold text-sm">پیکربندی سرویس‌دهنده پیامک ایران</h3>
            <div>
              <label className="block mb-1 text-zinc-500">سرویس‌دهنده</label>
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value as SmsProviderType)}
                className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
              >
                <option value="none">غیرفعال / انتخاب‌نشده</option>
                <option value="kavenegar">کاوه‌نگار (Kavenegar)</option>
                <option value="melipayamak">ملی‌پیامک (Melipayamak)</option>
              </select>
            </div>

            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
                <span>سرویس پیامک فعال است</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={transactionalEnabled}
                  onChange={(e) => setTransactionalEnabled(e.target.checked)}
                />
                <span>پیامک تراکنشی سفارش</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={promotionalEnabled}
                  onChange={(e) => setPromotionalEnabled(e.target.checked)}
                />
                <span>کمپین تبلیغاتی</span>
              </label>
            </div>

            {provider === 'kavenegar' && (
              <div>
                <label className="block mb-1 text-zinc-500">
                  API Key کاوه‌نگار {config?.hasApiKey ? `(ثبت‌شده: ${config.apiKeyMasked})` : ''}
                </label>
                <input
                  type="password"
                  dir="ltr"
                  value={apiKey}
                  disabled={config?.configuredViaEnv}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={config?.configuredViaEnv ? 'تنظیم‌شده از .env' : 'کلید API کاوه‌نگار'}
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                />
              </div>
            )}

            {provider === 'melipayamak' && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block mb-1 text-zinc-500">نام کاربری ملی‌پیامک</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={username}
                    disabled={config?.configuredViaEnv}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-zinc-500">رمز عبور جدید</label>
                  <input
                    type="password"
                    dir="ltr"
                    value={password}
                    disabled={config?.configuredViaEnv}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block mb-1 text-zinc-500">
                  شماره خط ارسال‌کننده {provider === 'kavenegar' ? '(در Verify Lookup اختیاری)' : ''}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={senderLine}
                  onChange={(e) => setSenderLine(e.target.value)}
                  placeholder="مثلاً 10008663"
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                />
              </div>
              <div>
                <label className="block mb-1 text-zinc-500">سقف ارسال هر کمپین</label>
                <input
                  type="number"
                  min={10}
                  max={500}
                  value={maxBatchSize}
                  onChange={(e) => setMaxBatchSize(Number(e.target.value || 100))}
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                />
              </div>
            </div>

            {provider === 'kavenegar' && config?.kavenegarOtpTemplateFromEnv && (
              <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-[11px] text-emerald-900 dark:text-emerald-200">
                الگوی پیش‌فرض OTP کاوه‌نگار از فایل <code dir="ltr">.env</code> خوانده شده است:{' '}
                <strong dir="ltr" className="font-mono">{config.kavenegarOtpTemplateFromEnv}</strong>
              </div>
            )}

            <ErpButton variant="primary" size="sm" disabled={savingConfig} onClick={handleSaveConfig}>
              <Save className="w-3.5 h-3.5" />
              <span>ذخیره تنظیمات پیامک</span>
            </ErpButton>
          </div>

          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-5 space-y-3">
            <h3 className="font-bold text-sm">ارسال پیامک تست</h3>

            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-zinc-100 dark:bg-zinc-800">
              <button
                type="button"
                onClick={() => setTestMode('standard')}
                className={`py-1.5 px-2 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                  testMode === 'standard'
                    ? 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-white shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300'
                }`}
              >
                ارسال عادی (sms/send)
              </button>
              <button
                type="button"
                onClick={() => setTestMode('kavenegar_lookup')}
                className={`py-1.5 px-2 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                  testMode === 'kavenegar_lookup'
                    ? 'bg-white dark:bg-zinc-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300'
                }`}
              >
                تست الگوی کاوه‌نگار (Lookup)
              </button>
            </div>

            <div>
              <label className="block mb-1 text-zinc-500">شماره موبایل گیرنده تست</label>
              <input
                type="tel"
                dir="ltr"
                value={testMobile}
                onChange={(e) => setTestMobile(e.target.value)}
                placeholder="09123456789"
                className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
              />
            </div>

            {testMode === 'standard' ? (
              <div>
                <label className="block mb-1 text-zinc-500">متن تست</label>
                <textarea
                  rows={3}
                  value={testMessage}
                  onChange={(e) => setTestMessage(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                />
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block mb-1 text-zinc-500">نام الگوی کاوه‌نگار (template)</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={testLookupTemplate}
                      onChange={(e) => setTestLookupTemplate(e.target.value)}
                      placeholder="مثلاً gatan-otp"
                      className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 text-zinc-500">مقدار %token (الزامی، بدون فاصله)</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={testLookupToken}
                      onChange={(e) => setTestLookupToken(e.target.value)}
                      placeholder="123456"
                      className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 font-mono"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block mb-1 text-zinc-500">مقدار %token2 (اختیاری)</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={testLookupToken2}
                      onChange={(e) => setTestLookupToken2(e.target.value)}
                      placeholder="مثلاً 450,000"
                      className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 text-zinc-500">مقدار %token10 (اختیاری، با فاصله)</label>
                    <input
                      type="text"
                      value={testLookupToken10}
                      onChange={(e) => setTestLookupToken10(e.target.value)}
                      placeholder="مثلاً علی رضایی"
                      className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                    />
                  </div>
                </div>
              </div>
            )}

            <ErpButton variant="secondary" size="sm" disabled={sendingTest} onClick={handleSendTest}>
              <Send className="w-3.5 h-3.5" />
              <span>
                {sendingTest
                  ? 'در حال ارسال...'
                  : testMode === 'kavenegar_lookup'
                  ? 'ارسال تست الگوی اعتبارسنجی'
                  : 'ارسال پیامک تست'}
              </span>
            </ErpButton>
          </div>
        </div>
      )}
    </div>
  );
}
