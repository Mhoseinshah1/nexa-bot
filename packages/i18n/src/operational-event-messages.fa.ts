import {
  unreadableSecretKindOf,
  type SecretPurpose,
  type UnreadableSecretKind,
} from '@nexa/contracts';

/**
 * Persian sentences for the operational events whose recorded `message` is an English log line.
 * Keyed by event CODE (the code is schema; this is only how it reads). Shown in the operations
 * group's technical line and the notification centre in place of the English text; each stays
 * under the 120 characters the group prints. `tests/unit/ops-message-persian.test.ts` pins them.
 */
export const OPERATIONAL_EVENT_MESSAGES_FA: Readonly<Record<string, string>> = {
  'antispam.customer_blocked': 'ضدهرزنامه مشتری را به‌خاطر ارسال پیاپی پیام موقتاً مسدود کرد.',
  'antispam.unavailable': 'ضدهرزنامه نتوانست تعامل‌ها را بشمارد؛ فعلاً کسی مسدود نمی‌شود.',
  'antispam.recovered': 'ضدهرزنامه دوباره تعامل‌ها را می‌شمارد.',
  'telegram.appearance_decoration_ok':
    'پیام آزمایشی با ایموجی سفارشی دوباره از این ربات پذیرفته شد.',
  'bot_menu.published_readable': 'چیدمان منوی اصلی منتشرشده دوباره خوانده می‌شود.',
  'bot_menu.published_unreadable':
    'چیدمان منتشرشدهٔ منوی اصلی در این نسخه خوانده نمی‌شود؛ کیبورد از تنظیم قبلی پیروی می‌کند.',
  'support.business_connection.unusable':
    'یک اتصال تلگرام بیزنس غیرقابل استفاده است و از آن پیامی فرستاده نمی‌شود.',
  'support.business_connection.usable': 'اتصال تلگرام بیزنس دوباره می‌تواند پیام بفرستد.',
  'support.handoff_required':
    'یک گفتگوی تلگرام بیزنس به اپراتور سپرده شد؛ هوش مصنوعی تا تحویل مجدد پاسخ نمی‌دهد.',
  'support.handoff_resolved':
    'گفتگوی سپرده‌شدهٔ تلگرام بیزنس را اپراتور گرفت یا به هوش مصنوعی برگشت.',
  'support.business_update_failed': 'یک به‌روزرسانی تلگرام بیزنس پردازش نشد.',
  'panel.capacity.full': 'ظرفیت پنل پر شد و فروش تازه روی آن رد می‌شود.',
  'panel.capacity.recovered': 'وضعیت ظرفیت پنل دوباره عادی شد.',
  'panel.capacity.warning': 'ظرفیت پنل رو به پر شدن است.',
  'channels.membership_customer_unresolved':
    'تلگرام هنگام بررسی عضویت، مشتری را شناسایی نکرد. این خطا به‌تنهایی نشانهٔ قطعی کانال نیست.',
  'channels.membership_unavailable':
    'ربات نتوانست عضویت در کانال اجباری را بررسی کند؛ فعلاً اجرا نمی‌شود.',
  'channels.membership_recovered': 'ربات دوباره عضویت همهٔ کانال‌های اجباری را بررسی می‌کند.',
  'bot.command_sync_failing':
    'ثبت منوی دستورهای تلگرام بارها ناموفق بود؛ با فاصله‌ی افزایشی دوباره تلاش می‌شود.',
  'bot.command_sync_recovered': 'منوی دستورهای تلگرام پس از شکست‌های قبلی ثبت شد.',
  'customer_notices.paused': 'پیام‌های خودکار مشتری با کلید اضطراری متوقف شد.',
  'customer_notices.resumed': 'پیام‌های خودکار مشتری دوباره ارسال می‌شود.',
  'fx.fallback_in_use': 'منبع اصلی نرخ، جفت‌ارز را قیمت‌گذاری نکرد و منبع پشتیبان جای آن را گرفت.',
  'fx.quote_rejected': 'یک منبع نرخ عددی داد که این نصب نپذیرفت.',
  'fx.quote_unavailable':
    'نرخ قابل‌استفاده‌ای نیست: همهٔ منبع‌ها ناموفق‌اند و آخرین نرخ سالم هم کهنه است.',
  'fx.single_source': 'فقط یک منبع نرخ سالم است.',
  'fx.source_unavailable': 'یک منبع نرخ پاسخ قابل‌استفاده نداد.',
  'fx.stale_quote_used': 'فاکتور تازه با آخرین نرخ سالم قیمت‌گذاری شد، چون منبعی پاسخ نداده است.',
  'payments.gateway_card_change_unknown':
    'پاسخ درگاه به تغییر کارت گم شد؛ کارت قبلی دیگر نمایش داده نمی‌شود.',
  'payments.gateway_configured': 'درگاه پرداخت دوباره فاکتورهای این نصب را می‌پذیرد.',
  'payments.gateway_identity_mismatch':
    'پاسخ درگاه به فاکتور یا سفارشی اشاره کرد که به این تلاش تعلق ندارد؛ چیزی تسویه نشد.',
  'payments.gateway_inquiry_failing':
    'درگاه پرداخت به استعلام‌ها پاسخ نمی‌دهد و تأییدها خوانده نمی‌شود.',
  'payments.gateway_inquiry_ok': 'درگاه پرداخت دوباره به استعلام‌ها پاسخ می‌دهد.',
  'payments.gateway_late_completion':
    'درگاه پرداختی را گزارش کرد که دیگر قابل تسویه نیست؛ بررسی دستی لازم است.',
  'payments.tonpays_v2_late_approval_unverified':
    'برای تأیید دیرهنگام TonPays V2، اعلان امضاشده و استعلام منطبق لازم است. بررسی دستی انجام دهید.',
  'payments.gateway_misconfigured':
    'درگاه پرداخت پیکربندی این نصب را نپذیرفت و روش پرداخت برای مشتری در دسترس نیست.',
  'payments.gateway_receipt_unknown': 'پاسخ درگاه به بارگذاری رسید گم شد؛ دوباره بارگذاری نمی‌شود.',
  'payments.gateway_request_unknown':
    'پاسخ درگاه به درخواست لغو یا بازگشت وجه مشتری گم شد؛ دوباره ارسال نمی‌شود.',
  'payments.gateway_review_reconciled': 'اپراتور پرداخت درگاهی با نتیجهٔ نامعلوم را تطبیق داد.',
  'digital_refund.review_required':
    'نتیجهٔ بازپرداخت سفارش دیجیتال هنوز مشخص نیست و نیاز به بررسی دارد.',
  'digital_refund.review_resolved': 'نتیجهٔ بازپرداخت سفارش دیجیتال با شاهد معتبر مشخص شد.',
  'payments.gateway_review_unresolved':
    'بررسی درگاه به نتیجهٔ قطعی نرسید؛ چیزی تسویه نشد و بررسی دستی لازم است.',
  'payments.gateway_row_failing':
    'یک ردیف پرداخت درگاهی در کارگر بارها ناموفق است و با فاصله‌ی افزایشی دوباره تلاش می‌شود.',
  'payments.gateway_row_recovered': 'ردیف پرداخت درگاهی دوباره پردازش می‌شود.',
  'payments.gateway_settlement_decided': 'پرداخت تأییدشدهٔ درگاه تعیین تکلیف شد.',
  'payments.gateway_settlement_failed':
    'پرداخت تأییدشدهٔ درگاه تسویه نشد؛ چیزی اعتبار داده نشد و دوباره بررسی می‌شود.',
  'payments.gateway_charge_unmatched':
    'پرداخت تلگرام (ستاره) به هیچ تلاشی وصل نشد؛ چیزی تسویه نشد.',
  'payments.gateway_charge_refunded':
    'تلگرام یک پرداخت ستاره را بازپرداخت کرد؛ پرداخت علامت خورد، سرویس و کیف پول تغییر نکرد و مدیر باید تصمیم بگیرد.',
  'internal.unhandled': 'یک درخواست API با خطای داخلی ناموفق شد.',
  'secrets.read_failed':
    'یک رمز ذخیره‌شده با کلید این نصب خوانده نمی‌شود؛ آن را در پنل مدیریت دوباره وارد کنید.',
  'secrets.read_ok': 'رمز ذخیره‌شده دوباره با کلید این نصب خوانده می‌شود.',
  'settings.stored_value_invalid':
    'مقدار ذخیره‌شدهٔ یک تنظیم با تعریفش نمی‌خواند؛ مقدار پیش‌فرض اعمال است.',
  'settings.stored_value_valid': 'مقدار ذخیره‌شدهٔ تنظیم دوباره معتبر شد.',
  'job.loop_stalled': 'یک حلقهٔ پس‌زمینه پیشرفت نمی‌کند.',
  'job.loop_recovered': 'حلقهٔ پس‌زمینه دوباره پیشرفت می‌کند.',
  'process.restart_storm': 'یکی از سرویس‌های ربات پی‌درپی کرش می‌کند و دوباره بالا می‌آید.',
  'process.restart_storm_ended': 'سرویس دوباره پایدار شد و دیگر ری‌استارت نمی‌شود.',
  'order.refunded_undeliverable': 'سفارش قابل تحویل نبود و مبلغ آن به کیف پول برگشت.',
  'outbox.message_exhausted': 'یک پیام صف خروجی بارها ناموفق ماند و دیگر خودکار تکرار نمی‌شود.',
  'panel.rickpanel_restriction_lock_lost':
    'قفل پایگاه داده از دست رفت و نتیجهٔ تغییر محدودیت ریک‌پنل تأیید نشد.',
  'panel.probe.limited':
    'آزمایش اتصال پنل‌ها رد می‌شود: ظرفیت بررسی خروجی این مستأجر تمام شده است.',
  'panel.probe.ok': 'آزمایش اتصال پنل‌ها دوباره پذیرفته می‌شود.',
  'provisioning.delivered':
    'سرویس روی پنل ساخته شد یا پس از نتیجهٔ نامعلوم روی پنل پیدا و پذیرفته شد.',
  'lucky_wheel.award_needs_attention':
    'مشتری جایزه‌ای برده است که خودکار تحویل داده نشد. آن را در صفحهٔ گردونه شانس، بخش «جوایز نیازمند پیگیری» بررسی کنید.',
  'lucky_wheel.award_settled': 'جایزه تحویل شد یا یک مدیر پیگیری آن را بست.',
  'provisioning.stalled':
    'ساخت یا تغییر سرویس پرداخت‌شده روی پنل انجام نشد یا نتیجهٔ آن معلوم نیست.',
  'provisioning.usage_sync_failed':
    'مصرف سرویس از پنل دریافت نشد. علت ثبت‌شده و اتصال یا دسترسی پنل را بررسی کنید.',
  'provisioning.usage_sync_restored': 'پنل دوباره مصرف این سرویس را گزارش کرد.',
  'provisioning.legacy_usage_sync_restored':
    'مصرف تازهٔ سرویس دریافت شد و هشدار قدیمی مربوط به همین خواندن بسته شد.',
  'provisioning.authentication_deferred':
    'اجرای عملیات پیش از تغییر حساب به تعویق افتاد. دسترسی Redis، اتصال و اعتبارنامهٔ پنل و وضعیت مستأجر را بررسی کنید.',
  'payments.receipt_push_failed': 'رسید به مدیر در تلگرام فرستاده نشد؛ هنوز در صف بررسی است.',
  'payments.receipt_push_ok': 'رسیدها دوباره به این مدیر در تلگرام می‌رسد.',
  'panel.health.recovered': 'پنل دوباره به بررسی سلامت پاسخ می‌دهد.',
  'panel.health.restored': 'پنل به حالت سالم برگشت.',
  'panel.health.retired': 'پنل بایگانی شد و دیگر پایش نمی‌شود.',
  'payments.refund_request_push_failed':
    'درخواست بازگشت وجه به مدیر در تلگرام فرستاده نشد؛ هنوز باز است.',
  'payments.refund_request_push_ok': 'درخواست‌های بازگشت وجه دوباره به این مدیر در تلگرام می‌رسد.',
  'maintenance.legacy_cleanup_awaiting_backup_destination':
    'پاک‌سازی داده‌های انتقال تا تنظیم مقصد بکاپ چیزی حذف نمی‌کند؛ روزانه دوباره بررسی می‌شود.',
  'maintenance.legacy_cleanup_backup_destination_ready':
    'مقصد بکاپ تنظیم شد؛ پاک‌سازی داده‌های انتقال آغاز می‌شود.',
  'maintenance.legacy_cleanup_services_unsettled':
    'پاک‌سازی تا تعیین تکلیف سرویس‌های انتقال‌یافته متوقف است.',
  'maintenance.legacy_cleanup_reconciliation_differs':
    'تطبیق موجودی‌های انتقال ثبت نشده یا اختلاف دارد؛ داده‌های انتقال نگه داشته می‌شوند.',
  'notification.reminder_burst': 'در یک ساعت یادآور خودکار بیش از حد معمول ساخته شد.',
  'notification.reminder_burst_cleared': 'تعداد یادآورهای خودکار دوباره زیر آستانه است.',
  'telegram.rich_message_refused':
    'تلگرام صفحه‌ای را که پیام غنی فرستاده شده بود نپذیرفت؛ به روش عادی دوباره ارسال شد.',
  'panel.monitor.scheduler_capacity_exceeded':
    'تعداد پنل‌های فعال از ظرفیت زمان‌بند پایش بیشتر است.',
  'panel.monitor.scheduler_capacity_ok': 'تعداد پنل‌های فعال دوباره در ظرفیت زمان‌بند پایش است.',
  'panel.monitor.tenant_budget_exceeded':
    'تعداد پنل‌های فعال از بودجهٔ بررسی این مستأجر بیشتر است.',
  'panel.monitor.tenant_budget_ok': 'تعداد پنل‌های فعال دوباره در بودجهٔ بررسی است.',
  'service.panel_account_found': 'پنل دوباره حساب این سرویس را دارد.',
  'service.panel_account_missing':
    'پنل دوباره گفت حساب این سرویس وجود ندارد؛ سرویس بدون تغییر ماند.',
  'service.auto_delete_held':
    'حذف خودکار این سرویس پیش از ارسال به پنل متوقف شد و سرویس بدون تغییر ماند؛ تصمیم با مدیر است.',
  'support.ai_provider.available': 'یک ارائه‌دهندهٔ هوش مصنوعی پیکربندی‌شده دوباره پاسخ داد.',
  'support.ai_provider.credential_accepted':
    'یک ارائه‌دهندهٔ هوش مصنوعی کلید خود را دوباره پذیرفت.',
  'support.ai_provider.credential_changed':
    'کلید ردشده کنار گذاشته شد؛ کلید تازه هنوز آزموده نشده است. «آزمون اتصال» را بزنید.',
  'support.ai_provider.credential_rejected': 'یک ارائه‌دهندهٔ هوش مصنوعی کلید را نپذیرفت.',
  'support.ai_provider.unavailable':
    'هیچ ارائه‌دهندهٔ هوش مصنوعی پاسخ نداد؛ گفتگوهای پشتیبانی تا برگشت به اپراتور سپرده می‌شوند.',
  'support.ai_provider.config_invalid':
    'پیکربندی هوش مصنوعی نامعتبر است: ارائه‌دهنده درخواست را نپذیرفت؛ ارائه‌دهندهٔ بعدی استفاده می‌شود.',
  'support.ai_provider.config_valid': 'ارائه‌دهندهٔ هوش مصنوعی دوباره درخواست را پذیرفت.',
  'support.ai.handoff_rate_high':
    'نرخ ارجاع به پشتیبان بالا است؛ بیشتر پاسخ‌های خودکار اخیر به پشتیبان سپرده شده‌اند.',
  'support.ai.job_exception':
    'یک کار دستیار پشتیبانی با خطا متوقف شد و یک بار دوباره امتحان می‌شود.',
  'support.ai.suspicious_probing':
    'تلاش مشکوک برای گرفتن اطلاعات: گفتگو پس از چند درخواست ردشده به پشتیبان سپرده شد.',
  'support.ai.subscription_link_sent':
    'هوش مصنوعی لینک اشتراک (یا دکمهٔ فایل‌ها) را برای سرویس خود مشتری در گفتگوی حساب تجاری فرستاد.',
  'support.assistant.running': 'دستیار پشتیبانی دوباره کار می‌کند.',
  'support.assistant.stalled':
    'دستیار پشتیبانی کار نمی‌کند و پیش‌نویس‌ها و پاسخ‌های خودکار بی‌صاحب مانده‌اند.',
  'telegram.message_retention_failing':
    'پاکسازی وضعیت پیام‌های تلگرام بارها ناموفق است و دو جدول آن بزرگ می‌شوند.',
  'telegram.message_retention_recovered': 'پاکسازی وضعیت پیام‌های تلگرام دوباره کامل شد.',
  'bot.token_replacement_completed': 'توکن و وب‌هوک تلگرام ربات با تلگرام بررسی و ذخیره شد.',
  'bot.token_replacement_incomplete': 'جایگزینی توکن ربات کامل نشد؛ وضعیت وب‌هوک را بررسی کنید.',
  'ops_group.topic_recreated': 'یک موضوع گروه گزارش که حذف شده بود دوباره ساخته شد.',
  'ops_group.topic_unknown':
    'تلگرام جواب نداد که موضوع گروه گزارش ساخته شد یا نه؛ آن را در صفحهٔ گروه وصل کنید یا دوباره بسازید.',
  'telegram.ops_group_update_failed': 'یک به‌روزرسانی تلگرام برای گروه گزارش پردازش نشد.',
  'telegram.turn_failed': 'یک به‌روزرسانی تلگرام پردازش نشد.',
  'notification.sweep_withdrawn':
    'حکم «ارسال ناموفق» پس گرفته شد؛ ادعاهای شمرده‌شده هرگز به انتقال نرسیده بودند.',
  'access.permission_denied': 'درخواست بدون دسترسی رد شد.',
  'auth.login_locked_out': 'ورود به‌خاطر تلاش‌های ناموفق گذرواژه قفل شد.',
  'auth.login_new_ip': 'یک مدیر از نشانی IP‌ای وارد پنل مدیریت شد که پیش‌تر از آن وارد نشده بود.',
  'access.data_exported': 'یک مدیر از پنل مدیریت فایل خروجی داده گرفت.',
  'access.bulk_read': 'یک مدیر در پنل مدیریت بیش از آستانهٔ تعیین‌شده ردیف داده خواند.',
  'backup.offsite_failed':
    'آرشیو تأییدشدهٔ بکاپ در فضای ذخیره‌سازی بیرون از سرور بارگذاری نشد؛ نسخهٔ روی سرور نگه داشته شد.',
  'backup.offsite_ok': 'آرشیو بکاپ دوباره در فضای ذخیره‌سازی بیرون از سرور بارگذاری شد.',
  'admin.second_factor_reset': 'ورود دومرحله‌ای یک مدیر بازنشانی شد.',
  'support_ops.admin_ai_budget_warning':
    'مدل دستیار مدیر ۸۰ درصد سقف خود را مصرف کرده است. پس از پر شدن سقف، قواعد ثابت پاسخ می‌دهند.',
  'system.ping': 'پینگ سامانه دریافت شد.',
  'payments.gateway_create_unknown': 'پاسخ درگاه به ساخت فاکتور گم شد؛ دوباره ارسال نمی‌شود.',
  'payments.gateway_link_create_failed': 'ساخت لینک پرداخت در درگاه ناموفق بود.',
  'payments.gateway_webhook_unverified':
    'اعلان وب‌هوک درگاه با رمز ذخیره‌شده تأیید نشد و نادیده گرفته شد.',
  'payments.gateway_webhook_verified': 'اعلان وب‌هوک درگاه با رمز ذخیره‌شده تأیید شد.',
  'tonpays.webhook.signature_rejected': 'امضای وب‌هوک تن‌پیز رد شد؛ فقط استعلام تصمیم می‌گیرد.',
  'tonpays.webhook.signature_verified': 'امضای وب‌هوک تن‌پیز تأیید شد.',
  'telegram.appearance_decoration_failed':
    'تلگرام ایموجی سفارشی این ربات را نپذیرفت؛ پیام بدون آن فرستاده شد.',
};

/**
 * NEXA-FIX-RESTORE-SECRETS §2.6: what a `secrets.read_failed` condition says, per secret KIND
 * (its `context.kind`), with the page where the owner re-enters it. The alerts page
 * shows this in place of the code's generic sentence when the kind is known.
 */
export const UNREADABLE_SECRET_ALERTS_FA: Readonly<Record<UnreadableSecretKind, string>> = {
  BOT_TOKEN: 'توکن ربات قابل خواندن نیست؛ آن را در صفحهٔ ربات‌ها دوباره وارد کنید.',
  PANEL_CREDENTIALS:
    'نام کاربری یا رمز پنل قابل خواندن نیست؛ آن را در صفحهٔ پنل‌ها دوباره وارد کنید.',
  GATEWAY_KEYS:
    'کلید درگاه پرداخت قابل خواندن نیست؛ آن را در صفحهٔ روش‌های پرداخت دوباره وارد کنید.',
  BACKUP_PASSWORD: 'رمز بکاپ قابل خواندن نیست؛ آن را در «بکاپ و بازیابی» دوباره وارد کنید.',
  SUPPORT_AI_KEY:
    'کلید پشتیبانی هوشمند قابل خواندن نیست؛ آن را در صفحهٔ پشتیبانی هوشمند دوباره وارد کنید.',
  OTHER: 'یک رمز ذخیره‌شده قابل خواندن نیست؛ آن را در پنل مدیریت دوباره وارد کنید.',
};

/**
 * NEXA-FIX-RESTORE-SECRETS §2.3/§2.5: what each kind of secret is called, and where in the
 * Web Admin it is entered again — for `botctl secrets verify` and `botctl restore`.
 */
export const UNREADABLE_SECRET_KIND_LABELS_FA: Readonly<Record<UnreadableSecretKind, string>> = {
  BOT_TOKEN: 'توکن ربات',
  PANEL_CREDENTIALS: 'نام کاربری و رمز پنل',
  GATEWAY_KEYS: 'کلید درگاه پرداخت',
  BACKUP_PASSWORD: 'رمز بکاپ',
  SUPPORT_AI_KEY: 'کلید پشتیبانی هوشمند',
  OTHER: 'سایر رمزها',
};

const REENTRY_PLACES_FA: Readonly<Record<UnreadableSecretKind, string>> = {
  BOT_TOKEN: 'ربات‌ها',
  PANEL_CREDENTIALS: 'پنل‌ها',
  GATEWAY_KEYS: 'روش‌های پرداخت',
  BACKUP_PASSWORD: 'بکاپ و بازیابی',
  SUPPORT_AI_KEY: 'پشتیبانی هوشمند',
  OTHER: 'پنل مدیریت',
};

/** The purposes of kind `OTHER`, each with its own place. */
const REENTRY_PLACE_BY_PURPOSE_FA: Readonly<Partial<Record<SecretPurpose, string>>> = {
  'payment_gateway.refund_card': 'بازپرداخت‌ها (فقط با کیت بازیابی سرور قبلی)',
  'admin.totp_secret': 'حساب کاربری (ورود دومرحله‌ای را دوباره فعال کنید)',
  'hosting.totp_secret': 'میزبانی ربات‌ها (ورود دومرحله‌ای را دوباره فعال کنید)',
  'reseller_web.totp_secret': 'پنل وب نماینده (نماینده ورود دومرحله‌ای را دوباره فعال کند)',
  'legacy_migration.package_key': 'انتقال از ربات قبلی (بسته را دوباره بارگذاری کنید)',
  'gift_card.batch_export': 'کارت‌های هدیه (خروجی را دوباره بسازید)',
};

/** Where a secret of `purpose` is entered again, in Persian. */
export function secretReentryPlaceFa(purpose: SecretPurpose): string {
  return REENTRY_PLACE_BY_PURPOSE_FA[purpose] ?? REENTRY_PLACES_FA[unreadableSecretKindOf(purpose)];
}

const KIND_LABEL_BY_PURPOSE_FA: Readonly<Partial<Record<SecretPurpose, string>>> = {
  'payment_gateway.refund_card': 'کارت مقصد بازپرداخت',
  'admin.totp_secret': 'کلید ورود دومرحله‌ای',
  'hosting.totp_secret': 'کلید ورود دومرحله‌ای میزبانی',
  'reseller_web.totp_secret': 'کلید ورود دومرحله‌ای پنل نماینده',
  'legacy_migration.package_key': 'کلید بستهٔ ربات قبلی',
  'gift_card.batch_export': 'خروجی کارت‌های هدیه',
  'digital_inventory.code': 'کد موجودی محصول دیجیتال',
  'digital_order.input': 'اطلاعات خصوصی سفارش دیجیتال',
};

/** What a secret of `purpose` is called, in Persian. */
export function secretKindLabelFa(purpose: SecretPurpose): string {
  return (
    KIND_LABEL_BY_PURPOSE_FA[purpose] ??
    UNREADABLE_SECRET_KIND_LABELS_FA[unreadableSecretKindOf(purpose)]
  );
}

/** The per-kind sentence for a `secrets.read_failed` row's context, or null for any other. */
export function unreadableSecretAlertFa(secretKind: unknown): string | null {
  return typeof secretKind === 'string' && Object.hasOwn(UNREADABLE_SECRET_ALERTS_FA, secretKind)
    ? UNREADABLE_SECRET_ALERTS_FA[secretKind as UnreadableSecretKind]
    : null;
}

export function operationalEventMessageFa(code: string): string | null {
  return OPERATIONAL_EVENT_MESSAGES_FA[code] ?? null;
}
