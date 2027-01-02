import type { TemplateKey } from '@nexa/contracts';
import { OPS_LOG_BODIES_FA } from './ops-log.fa.js';

/**
 * The Persian catalogue.
 *
 * Text is stored RAW, with `{token}` placeholders left un-substituted. It is
 * never stored in rendered form: the legacy template editor echoes the
 * RENDERED string — `{first_name}` demonstrably resolves in the viewing
 * admin's own context — so the raw template is not recoverable from that
 * screen, and saving it back would bake the editor's own name into the
 * template for every customer.
 *
 * The rendering is observed (TBR-TXT-004, VERIFIED_BY_UI and VERIFIED_BY_OWNER).
 * The consequence is a HAZARD, not a recorded event: the investigation never
 * sent a single character to that bot, and says so
 * (`docs/research/mirzabotbottextmanagementinvestigationcomplete/`
 * `bot-text-management-knowledge/incidents.md`). The text corruption that DID
 * happen is INCIDENT-FIN-001, where a typed menu label was swallowed by a
 * value-capture prompt and overwrote a production tutorial text.
 *
 * Keys are the identifier. The Persian text is data and may change freely
 * without breaking a single call site — unlike the legacy system, where the
 * Persian caption WAS the key.
 *
 * The product is Persian-only for now. `Locale` exists so that adding a second
 * language is a new catalogue file rather than a refactor.
 */
export const CATALOGUE_FA: Readonly<Record<TemplateKey, string>> = {
  // Round 4 PR-D: every operations log type's body, in `ops-log.fa.ts`.
  ...OPS_LOG_BODIES_FA,
  'bot.ping.reply': 'سلام. ربات فعال است. شناسه پیگیری: {correlationId}',
  'bot.unknown_command': '{icon:error} پیام شما شناسایی نشد. لطفاً از دکمه‌های منو استفاده کنید.',
  'bot.callback.stale': '{icon:info} این دکمه دیگر فعال نیست. برای ادامه، دکمهٔ زیر را بزنید.',
  'bot.wheel.menu':
    '{icon:account} گردونه شانس\nهر ۲۴ ساعت یک چرخش رایگان. جایزه‌های حجم و زمان به سرویس سازگار نیاز دارند.\n{status}\n{points}\n{preview}',
  'bot.wheel.odds': 'احتمال واقعی جوایز هر چرخش\n{rows}\n{note}\n{page}',
  'bot.wheel.ready': 'اکنون می‌توانید بچرخانید.',
  'bot.wheel.wait': 'تا نوبت بعدی {hours} ساعت و {minutes} دقیقه مانده است.',
  'bot.wheel.disabled': 'چرخش در حال حاضر غیرفعال است.',
  'bot.wheel.paused':
    'گردونه موقتاً در دسترس نیست، چون یکی از جایزه‌ها فعلاً قابل تحویل نیست. نوبت چرخش شما محفوظ است؛ کمی بعد دوباره سر بزنید.',
  'bot.wheel.unpublished': 'هنوز جدول معتبر جوایز منتشر نشده است.',
  'bot.wheel.table_changed':
    'جدول جوایز عوض شد. گردونه را دوباره باز کنید و احتمال‌های جدید را ببینید.',
  'bot.wheel.points': 'امتیاز باشگاه: {points}',
  'bot.wheel.spin_button': '🎡 بچرخان',
  'bot.wheel.test_button': '🧪 تست ادمین',
  'bot.wheel.odds_button': 'جوایز و احتمال‌های واقعی',
  'bot.wheel.back_button': 'بازگشت به گردونه',
  'bot.wheel.next_button': 'صفحهٔ بعد',
  'bot.wheel.previous_button': 'صفحهٔ قبل',
  'bot.wheel.result': 'نتیجهٔ گردونه: {title}\n{details}\n{status}\n{at}',
  'bot.wheel.no_prize': 'این چرخش جایزه‌ای نداشت.',
  'bot.wheel.delivered': 'تحویل شد. {target}',
  'bot.wheel.delivering': '{progress}\nبرای دیدن آخرین وضعیت، «نمایش نتیجه» را بزنید.',
  'bot.wheel.claim':
    'برای دریافت {reward}، اشتراک خود را انتخاب کنید.\nاگر پیش از دریافت به گردونه برگردید، این جایزه از دست می‌رود.',
  'bot.wheel.choose_button': '📦 انتخاب اشتراک',
  'bot.wheel.leave_warning':
    '{icon:warning} با بازگشت به گردونه، {reward} را از دست می‌دهید و دیگر قابل دریافت نیست.\nبرای دریافت جایزه، اشتراک خود را انتخاب کنید.',
  'bot.wheel.forfeit_button': 'صرف‌نظر از جایزه و بازگشت به گردونه',
  'bot.wheel.forfeited': 'از این جایزه صرف‌نظر شده است و دیگر قابل دریافت نیست.',
  'bot.wheel.test_mode':
    '{icon:trial} حالت آزمایشی گردونه برای شما باز شد.\nصفحه‌ها همان‌هایی است که مشتری می‌بیند، ولی نتیجه‌ها فقط به‌صورت آزمایشی ثبت می‌شوند و هیچ مبلغ، حجم، زمان یا سرویسی واقعاً اضافه نمی‌شود.\nبرای گردونهٔ واقعی /wheel را بفرستید.',
  'bot.wheel.choose_service': 'یکی از سرویس‌های خود را انتخاب کنید تا {reward} به آن اضافه شود.',
  'bot.wheel.no_service':
    'فعلاً سرویس سازگاری برای این جایزه ندارید. تا وقتی به گردونه برنگشته‌اید جایزه محفوظ است؛ پس از تهیهٔ سرویس، گردونه را دوباره باز کنید و اشتراک خود را انتخاب کنید.',
  'bot.wheel.needs_attention':
    'جایزهٔ شما ثبت شده و محفوظ است. پشتیبانی تحویل آن را پیگیری می‌کند.',
  'bot.wheel.ineligible': 'این مقصد در حال حاضر برای این جایزه قابل انتخاب نیست.',
  'bot.wheel.plan_details': '{volume} · {days}',
  'bot.wheel.spinning':
    '🎡 گردونه در حال چرخش است…\nنتیجه همین حالا ثبت شد و تا چند لحظهٔ دیگر همین‌جا نمایش داده می‌شود.',
  'bot.wheel.show_result_button': '🎁 نمایش نتیجه',
  'bot.wheel.other_service_button': 'انتخاب سرویس دیگر',
  'bot.wheel.confirm_button': '✅ تأیید و دریافت جایزه',
  'bot.wheel.confirm_service':
    '{reward} به این سرویس اضافه شود؟\n{service}\nپس از تأیید، سرویس این جایزه عوض نمی‌شود.',
  'bot.wheel.target_service': 'جایزه به سرویس «{service}» اضافه شد.',
  'bot.wheel.target_wallet': 'مبلغ جایزه به کیف پول شما اضافه شد.',
  'bot.wheel.target_points': 'امتیاز جایزه به امتیاز باشگاه شما اضافه شد.',
  'bot.wheel.target_plan': 'سرویس جایزه ساخته شد و در «سرویس‌های من» است.',
  'bot.wheel.progress_queued': 'جایزه در صف فعال‌سازی است.',
  'bot.wheel.progress_working': 'جایزه در حال فعال‌سازی است.',
  'bot.wheel.progress_uncertain':
    'سرور هنوز فعال‌شدن جایزه را تأیید نکرده است. دوباره بررسی می‌شود و جایزهٔ شما محفوظ است.',
  'bot.wheel.closed':
    'پیگیری این جایزه توسط پشتیبانی بسته شد. اگر پرسشی دارید به پشتیبانی پیام دهید.',
  'bot.wheel.odds_quota':
    'اگر سهمیهٔ جایزه‌ای پر شود، احتمال‌ها تغییر نمی‌کنند. گردونه تا آماده‌شدن همهٔ جایزه‌ها موقتاً می‌ایستد و نوبت شما محفوظ می‌ماند.',
  'bot.wheel.page': 'صفحهٔ {page} از {pages}',
  'bot.wheel.points_won': '{points} امتیاز',
  'bot.wheel.left': '{amount} مانده',
  'error.internal': 'خطایی رخ داد. لطفاً بعداً دوباره تلاش کنید.',
  'error.permission_denied': 'شما به این بخش دسترسی ندارید.',

  // Operations. Persian like everything else: the people running this
  // installation read Persian too, and a mixed-language operations channel is
  // how a message stops being read at all.
  // WP-A4 — the operations log group Nexa manages.
  'ops.group.topic_name.system': '⚙️ سیستم',
  'ops.group.topic_name.payments': '💳 پرداخت‌ها',
  'ops.group.topic_name.errors': '🚨 خطاها',
  'ops.group.topic_name.services': '🧩 سفارش‌ها و سرویس‌ها',
  'ops.group.topic_name.panels': '🖥 پنل‌ها',
  'ops.group.topic_name.bot': '🤖 ربات و پیام‌رسانی',
  'ops.group.topic_name.security': '🛡 امنیت و دسترسی',
  'ops.group.topic_name.backups': '💾 بکاپ‌ها',
  'ops.group.connected':
    '✅ این گروه به‌عنوان «گروه گزارش‌های مدیریتی» Nexa متصل شد.\nNexa اکنون دسترسی‌های ربات را بررسی می‌کند و تاپیک‌های خود را می‌سازد. نتیجه را در پنل مدیریت، بخش «گروه گزارش‌های مدیریتی» ببینید.',
  'ops.group.connect_refused':
    'این کد اتصال پذیرفته نشد: نامعتبر است، منقضی شده یا قبلاً استفاده شده است. از پنل مدیریت، بخش «گروه گزارش‌های مدیریتی»، یک کد تازه بگیرید.',
  'ops.group.connect_not_forum':
    'این گروه هنوز تاپیک‌دار نیست. در تنظیمات گروه گزینهٔ «Topics» را روشن کنید و سپس همین دستور را دوباره بفرستید؛ کد اتصال هنوز معتبر است.',
  'ops.group.test':
    '🧪 پیام آزمایشی گروه گزارش‌های مدیریتی\nتاپیک: {topic}\nدرخواست‌کننده: {requestedBy}\nزمان: {at}',
  'bot.service.refund_request_button': 'درخواست بازگشت وجه',
  'bot.service.refund_request_ask':
    'درخواست بازگشت وجه برای سرویس {service} ({product})\n\nپس از ثبت درخواست، مدیریت آن را بررسی می‌کند و مبلغ قابل بازگشت را تعیین می‌کند. در صورت تأیید، این سرویس حذف می‌شود و مبلغ تعیین‌شده به کیف پول شما در ربات واریز می‌شود. کارمزد درگاه پرداخت قابل بازگشت نیست.\n\nآیا درخواست بازگشت وجه را تأیید می‌کنید؟',
  'bot.service.refund_request_confirm_button': '✅ تأیید درخواست بازگشت وجه',
  'bot.service.refund_request_reason_prompt': 'دلیل درخواست بازگشت وجه خود را ارسال کنید.',
  'bot.service.refund_request_reason_invalid':
    'دلیل باید بین {min} تا {max} نویسه باشد. لطفاً دوباره ارسال کنید.',
  'bot.service.refund_request_registered':
    'درخواست بازگشت وجه شما ثبت شد و پس از بررسی مدیریت، نتیجه به شما اطلاع داده می‌شود. تا آن زمان سرویس شما تغییری نمی‌کند.',
  'bot.service.refund_request_approved':
    'درخواست بازگشت وجه شما تأیید شد.\nسرویس {service} حذف شد و مبلغ {amount} به کیف پول شما واریز شد.',
  'bot.service.refund_request_rejected':
    'درخواست بازگشت وجه شما برای سرویس {service} رد شد.\nدلیل: {reason}\nسرویس شما بدون تغییر باقی می‌ماند.',
  'bot.service.refund_request_unavailable':
    'در حال حاضر امکان ثبت درخواست بازگشت وجه برای این سرویس وجود ندارد.',
  'bot.service.refund_request_pending':
    'برای این سرویس یک درخواست بازگشت وجه در حال بررسی است. نتیجه به شما اطلاع داده می‌شود.',
  /*
   * Package F. The button, the prompt, the confirmation button, the sender's success
   * sentence, the recipient's heading and its button are the brief's words, verbatim.
   */
  // Round 10, D1: «تمدید خودکار» on the service screen.
  'bot.service.auto_renew_enable_button': '🔁 فعال‌سازی تمدید خودکار',
  'bot.service.auto_renew_disable_button': '⏹ لغو تمدید خودکار',
  'bot.service.auto_renew_ask':
    '🔁 تمدید خودکار سرویس «{service}»\n\n' +
    'با فعال‌سازی، {leadHours} ساعت پیش از پایان اعتبار، سرویس با همین پلن و با مبلغ {price} از موجودی کیف پول شما تمدید می‌شود.\n' +
    '{icon:wallet} اگر موجودی کافی نباشد، فقط یک بار به شما اطلاع می‌دهیم و مبلغی کسر نمی‌شود.\n' +
    '{icon:warning} اگر مبلغ تمدید از {price} بیشتر شود، تمدید خودکار انجام نمی‌شود.\n' +
    'هر زمان بخواهید می‌توانید تمدید خودکار را لغو کنید.\n\n' +
    'تمدید خودکار فعال شود؟',
  'bot.service.auto_renew_confirm_button': '✅ فعال‌سازی تمدید خودکار',
  'bot.service.auto_renew_enabled': '{icon:success} تمدید خودکار این سرویس فعال شد.',
  'bot.service.auto_renew_disabled': '⏹ تمدید خودکار این سرویس لغو شد.',
  'bot.service.auto_renew_unavailable': 'در حال حاضر تمدید خودکار برای این سرویس در دسترس نیست.',
  'bot.service.transfer_button': '🔄 انتقال سرویس',
  'bot.service.transfer_prompt':
    'سرویس را به چه کاربری می‌خواهید انتقال دهید؟ شناسه کاربری عددی مقصد را ارسال کنید.',
  'bot.service.transfer_confirm':
    '🔄 انتقال سرویس\n\n{icon:user} نام کاربری: {service}\n{icon:location} موقعیت سرویس: {location}\n💢 حجم باقی‌مانده: {remainingTraffic}\n{icon:date} تاریخ اتمام: {expiresAt} ({remainingDays} روز)\n{noExpiry}\n\n{icon:identity} شناسه کاربری مقصد: {recipientId}\n{icon:user} نام کاربر مقصد: {recipientName}\n\nبا تأیید، این سرویس از فهرست سرویس‌های شما خارج و به کاربر مقصد منتقل می‌شود و یادداشت شما روی آن پاک می‌شود.\n{icon:warning} لینک اشتراک این سرویس تغییر نمی‌کند؛ هر کسی که لینک فعلی را دارد، از جمله خود شما، همچنان می‌تواند با آن متصل شود.\n\nآیا انتقال سرویس را تأیید می‌کنید؟',
  'bot.service.transfer_confirm_button': '✅ تأیید انتقال سرویس',
  'bot.service.transfer_done': '{icon:success} سرویس با موفقیت به کاربر مقصد منتقل شد.',
  'bot.service.transfer_received':
    '{icon:service} یک سرویس برای شما انتقال داده شد\n\n{icon:user} نام کاربری: {service}\n{icon:location} موقعیت سرویس: {location}\n💢 حجم باقی‌مانده: {remainingTraffic}\n{icon:date} تاریخ اتمام: {expiresAt} ({remainingDays} روز)\n{noExpiry}\n\nلینک اشتراک این سرویس تغییر نکرده و همان لینک قبلی است. برای دیدن مشخصات سرویس، دکمهٔ زیر را بزنید.',
  'bot.service.transfer_details_button': 'مشخصات سرویس',
  'bot.service.transfer_recipient_invalid':
    'این یک شناسه کاربری عددی معتبر نیست. شناسه کاربری عددی مقصد را دوباره ارسال کنید.',
  'bot.service.transfer_recipient_unavailable':
    'کاربری با این شناسه در ربات پیدا نشد یا امکان دریافت سرویس را ندارد. شناسه را بررسی کنید و دوباره ارسال کنید.',
  'bot.service.transfer_recipient_self':
    'نمی‌توانید سرویس را به خودتان انتقال دهید. شناسه کاربری عددی کاربر مقصد را ارسال کنید.',
  'bot.service.transfer_unavailable':
    'انتقال این سرویس در حال حاضر ممکن نیست. سرویس باید فعال یا خاموش باشد، سرویس تست نباشد و پرداخت، درخواست یا عملیات در جریانی نداشته باشد.',
  'bot.admin.refund_request_card':
    '📨 درخواست بازگشت وجه جدید\n\n🆔 شناسه درخواست: {requestId}\n🕒 زمان: {requestedAt}\n\n👤 کاربر: {displayName} | {username} | {telegramId}\n\n📦 سرویس: {serviceUsername} ({serviceId})\n🛍 محصول: {product}\n📍 وضعیت: {state}\n⏳ انقضا: {expiresAt}\n📊 مصرف: {usedTraffic} از {trafficLimit}\n\n💰 مبلغ اصلی خرید: {principal}\n💵 باقی‌مانده قابل بازگشت: {remaining}\n\n📝 دلیل کاربر: {reason}',
  'bot.admin.refund_request_approve_button': '✅ تأیید درخواست',
  'bot.admin.refund_request_reject_button': '❌ رد درخواست',
  'bot.admin.refund_request_user_button': '👤 مشاهده کاربر',
  'bot.admin.refund_request_service_button': '📦 مشاهده سرویس',
  'bot.admin.refund_request_amount_prompt':
    'مبلغی که باید به کاربر بازگردانده شود را وارد کنید.\nحداکثر قابل بازگشت: {remaining}\nفقط رقم، به همان واحد بفرستید. تا {minutes} دقیقه منتظر پیام شما هستم.',
  'bot.admin.refund_request_amount_invalid':
    'این مبلغ معتبر نیست. مبلغ باید بیشتر از صفر و حداکثر {remaining} باشد. دوباره بفرستید.',
  'bot.admin.refund_request_confirm':
    '⚠️ تأیید نهایی بازگشت وجه\n\nمبلغ: {amount}\nکاربر: {customer}\nسرویس: {service}\n\nبا تأیید، سرویس از پنل حذف می‌شود و پس از حذف موفق، این مبلغ به کیف پول کاربر در ربات واریز می‌شود. کارمزد درگاه پرداخت بازگردانده نمی‌شود. این کار برگشت‌پذیر نیست.',
  'bot.admin.refund_request_confirm_button': '✅ تأیید نهایی و حذف سرویس',
  'bot.admin.refund_request_cancel_button': '✖️ انصراف',
  'bot.admin.refund_request_cancelled':
    'انصراف ثبت شد و چیزی تغییر نکرد. درخواست همچنان در انتظار بررسی است.',
  'bot.admin.refund_request_executing':
    'درخواست تأیید شد و حذف سرویس آغاز شد. پس از حذف موفق، مبلغ {amount} به کیف پول کاربر واریز و به او اطلاع داده می‌شود.',
  'bot.admin.refund_request_reject_prompt':
    'دلیل رد درخواست را بفرستید. وارد کردن دلیل اجباری است و برای کاربر ارسال می‌شود. تا {minutes} دقیقه منتظر پیام شما هستم.',
  'bot.admin.refund_request_reject_invalid':
    'این پیام دلیل معتبری نیست. دلیل نباید خالی باشد و حداکثر {max} نویسه است. دوباره بفرستید.',
  'bot.admin.refund_request_rejected':
    'درخواست رد شد و دلیل آن برای کاربر ارسال می‌شود. سرویس و مبلغی تغییر نکرد.',
  'bot.admin.refund_request_closed':
    'این درخواست دیگر در انتظار بررسی نیست و تصمیم آن قبلاً ثبت شده است. چیزی تغییر نکرد.',
  'bot.admin.refund_request_not_executable':
    'این درخواست در وضعیت فعلی قابل اجرا نیست (سرویس قابل حذف نیست یا پرداخت مبدأ قابل بازگشت نیست). چیزی تغییر نکرد؛ می‌توانید درخواست را رد کنید.',
  'bot.admin.refund_request_expired':
    'مهلت پاسخ تمام شد و چیزی ثبت نشد. برای ادامه، دوباره از کارت درخواست اقدام کنید.',
  'ops.notification.test':
    'این یک پیام آزمایشی است. مقصد اعلان‌های عملیاتی به درستی پیکربندی شده است.\nدرخواست‌کننده: {requestedBy}\nزمان: {at}',

  // Customer-facing commerce — Phase 4.
  //
  // No greeting names the customer. `templates.ts` records why: a name placeholder is
  // a placeholder whose value comes from a third party, and the product has nothing
  // to gain from rendering it.
  //
  // Wording is deliberately plain and short. These are read on a phone, in a chat,
  // by someone who wants to buy something — not an operations channel.
  //
  // NEITHER greeting mentions a menu, and that is a correctness rule rather than a
  // style choice. Both of these said "use the menu to see the services you can buy" —
  // to every customer, as the first and only thing this head of the product says to
  // them — while `bot-runtime.ts` handles exactly two things: `/start`, and "I did not
  // understand that". There is no menu, no catalogue, no order and no service flow, so
  // the copy instructed a customer to do something that could only answer
  // `bot.unknown_command`.
  //
  // The keys below them — `bot.catalog.*`, `bot.order.*`, `bot.wallet.*` — were the
  // frozen catalogue for phases that had not shipped, and nothing rendered them. These
  // two ARE rendered, on every customer's first contact, so they say what is true now.
  // That sentence said "when the catalogue ships, the sentence changes with it", and
  // this is that change: `/catalog` answers, so it is named. Payment is NOT mentioned,
  // because a customer cannot pay yet and an instruction they cannot follow is the
  // defect this comment was written about.
  // R6 item 3: the owner's greetings. Every variable is filled at send time from the receiving
  // customer's own data; the «🔐 خرید اشتراک» and «اشتراک رایگان {تست}» names are the main-menu buttons'.
  'bot.start.welcome':
    '{firstName} عزیز، خوش آمدید.\n\n✓ اتصال پایدار با لوکیشن‌های متنوع\n✓ کار با همه اپ‌های داخلی بدون خاموش کردن فیلترشکن\n✓ سرویس تست رایگان قبل از خرید\n✓ پشتیبانی از داخل همین ربات\n\nبرای شروع از منوی پایین «🔐 خرید اشتراک» یا «اشتراک رایگان {تست}» را بزنید.',
  'bot.start.welcome_back':
    '👋 سلام {firstName}، خوش برگشتی\n\n📱 {activeServices} سرویس فعال داری\n{icon:time} نزدیک‌ترین انقضا: {nearestExpiry}\n\nاگه سرویست داره تموم می‌شه، از «🛍 سرویس های من» همین الان تمدیدش کن تا وسط کار قطع نشی 🔄',
  'bot.blocked': 'دسترسی این حساب به ربات بسته شده است.',
  // Package B: mandatory channel membership.
  'bot.channels.join_required':
    'برای استفاده از ربات ابتدا در کانال‌های زیر عضو شوید، سپس دکمهٔ «✅ بررسی عضویت» را بزنید.',
  'bot.channels.still_missing':
    'هنوز عضویت شما در همهٔ کانال‌های لازم تأیید نشده است. پس از عضویت دوباره «✅ بررسی عضویت» را بزنید.',
  'bot.channels.check_button': '✅ بررسی عضویت',
  'bot.channels.join_private_button': 'عضویت در کانال {number}',
  // Program §6: the terms and rules, shown at the one gate in front of every customer action.
  'bot.terms.required':
    '{icon:info} قوانین و مقررات\n\n{title}\n\n{body}\n\nبرای ادامهٔ استفاده از ربات، قوانین بالا را بخوانید و دکمهٔ «پذیرش قوانین» را بزنید.',
  'bot.terms.updated':
    '{icon:warning} قوانین ربات به‌روزرسانی شده است. برای ادامهٔ استفاده از ربات، نسخهٔ جدید را بخوانید و دکمهٔ «پذیرش قوانین» را بزنید.\n\n{title}\n\n{body}',
  'bot.terms.accepted':
    '{icon:success} قوانین و مقررات با موفقیت پذیرفته شد.\nاکنون می‌توانید از ربات استفاده کنید.',
  'bot.terms.accept_button': '✅ پذیرش قوانین',
  // R10 D5 (a): the /start captcha. Never says "blocked": a failure is only a cooldown.
  'bot.captcha.challenge':
    '{icon:info} برای شروع، به این سؤال ساده پاسخ دهید:\n\n{first} + {second} = ؟\n\nپاسخ درست را از دکمه‌های زیر انتخاب کنید.',
  'bot.captcha.wrong':
    '{icon:warning} پاسخ درست نبود. {remaining} فرصت دیگر دارید.\n\nسؤال تازه:\n{first} + {second} = ؟\n\nپاسخ درست را از دکمه‌های زیر انتخاب کنید.',
  'bot.captcha.expired':
    '{icon:info} زمان پاسخ به سؤال قبلی تمام شده بود.\n\nسؤال تازه:\n{first} + {second} = ؟\n\nپاسخ درست را از دکمه‌های زیر انتخاب کنید.',
  'bot.captcha.locked':
    '{icon:warning} تعداد پاسخ‌های نادرست به حد مجاز رسید.\nلطفاً {minutes} دقیقهٔ دیگر دوباره /start را بفرستید تا سؤال تازه‌ای برایتان بیاید.',
  'bot.captcha.option_button': '{answer}',
  // `captcha.kind`: the picture, emoji and number-in-words questions. Same promise: never "blocked".
  'bot.captcha.image_challenge':
    '{icon:info} برای شروع، عدد 4 رقمی داخل تصویر را بنویسید و بفرستید.',
  'bot.captcha.image_wrong':
    '{icon:warning} پاسخ درست نبود. {remaining} فرصت دیگر دارید.\n\nتصویر تازه: عدد 4 رقمی داخل آن را بنویسید و بفرستید.',
  'bot.captcha.image_expired':
    '{icon:info} زمان پاسخ به تصویر قبلی تمام شده بود.\n\nتصویر تازه: عدد 4 رقمی داخل آن را بنویسید و بفرستید.',
  'bot.captcha.refresh_button': '🔄 تصویر جدید',
  'bot.captcha.emoji_challenge':
    '{icon:info} برای شروع، به این سؤال ساده پاسخ دهید:\n\nروی {name} بزنید.\n\nپاسخ درست را از دکمه‌های زیر انتخاب کنید.',
  'bot.captcha.emoji_wrong':
    '{icon:warning} پاسخ درست نبود. {remaining} فرصت دیگر دارید.\n\nسؤال تازه:\nروی {name} بزنید.',
  'bot.captcha.emoji_expired':
    '{icon:info} زمان پاسخ به سؤال قبلی تمام شده بود.\n\nسؤال تازه:\nروی {name} بزنید.',
  'bot.captcha.emoji_option_button': '{emoji}',
  'bot.captcha.word_challenge':
    '{icon:info} برای شروع، به این سؤال ساده پاسخ دهید:\n\nعدد «{words}» کدام است؟\n\nپاسخ درست را از دکمه‌های زیر انتخاب کنید.',
  'bot.captcha.word_wrong':
    '{icon:warning} پاسخ درست نبود. {remaining} فرصت دیگر دارید.\n\nسؤال تازه:\nعدد «{words}» کدام است؟',
  'bot.captcha.word_expired':
    '{icon:info} زمان پاسخ به سؤال قبلی تمام شده بود.\n\nسؤال تازه:\nعدد «{words}» کدام است؟',
  // WP20, brief §3.5: the owner's sentence, word for word.
  'bot.blocked_spam':
    'کاربر گرامی، شما به دلیل ارسال پیام‌های سریع و مکرر (اسپم) از ربات مسدود شده‌اید. برای پیگیری با پشتیبانی در ارتباط باشید.',
  // File 01 §9, word for word: the account is blocked, why, and who to talk to.
  'bot.blocked_with_reason':
    'حساب شما مسدود شده است.\n\nدلیل:\n{reason}\n\nبرای بررسی یا رفع مسدودی با پشتیبانی در ارتباط باشید.',
  // R4 A5: the support link under every blocked reply, and the sentence an unblock sends.
  'bot.blocked.support_button': '📞 ارتباط با پشتیبانی',
  'bot.account.unblocked':
    '{icon:success} حساب شما از مسدودی خارج شد و می‌توانید دوباره از ربات استفاده کنید.',

  // What this bot can do, and the descriptions Telegram shows in its own command menu.
  // One list in `BOT_COMMANDS` feeds both, so a command cannot be registered and
  // undocumented, or documented and unregistered.
  'bot.help':
    'دستورهای این ربات:\n/catalog — دیدن و خرید سرویس‌ها\n/services — سرویس‌های من و مدیریت آن‌ها\n/wallet — موجودی کیف پول\n/apps — دانلود برنامه و آموزش اتصال\n/miniapp — باز کردن مینی‌اپ\n/paysupport — پشتیبانی پرداخت\n/tickets — تیکت‌های پشتیبانی\n/stop — قطع پیام‌های تبلیغاتی\n/help — همین راهنما',
  'bot.command.start': 'شروع',
  'bot.command.catalog': 'خرید سرویس',
  'bot.command.services': 'سرویس‌های من',
  'bot.command.wallet': 'کیف پول',
  'bot.command.help': 'پشتیبانی و سوالات متداول',
  'bot.command.miniapp': 'باز کردن مینی‌اپ این ربات',
  'bot.command.paysupport': 'پشتیبانی پرداخت',

  // The persistent main menu, as the owner specified it after v0.2.0 staging
  // acceptance. These four are ROUTES as well as labels: `intentOf` matches the
  // text a tap sends against exactly these strings, so an edit here changes what
  // the bot answers and not merely what it shows.
  'bot.menu.catalog': '🔐 خرید اشتراک',
  'bot.menu.services': '🛍 سرویس های من',
  'bot.menu.wallet': '🏦 کیف پول + شارژ',
  'bot.menu.help': '☎️ پشتیبانی',
  // R1: each behind its feature flag, and arranged on the bot-buttons page.
  'bot.menu.trial': 'اشتراک رایگان {تست}',
  'bot.menu.referral': '👥 زیر مجموعه گیری',

  'bot.catalog.empty': 'در حال حاضر سرویسی برای فروش تنظیم نشده است.',
  'bot.catalog.heading': 'سرویس‌های قابل خرید:',
  'bot.catalog.table_name_header': 'سرویس',
  'bot.catalog.table_traffic_header': 'حجم',
  'bot.catalog.table_days_header': 'مدت',
  'bot.catalog.table_price_header': 'قیمت',
  'bot.catalog.table_traffic_cell': '{traffic}',
  'bot.catalog.table_days_cell': '{durationDays}',
  'bot.catalog.categories_heading': 'یک دسته را انتخاب کنید:',
  'bot.catalog.category_empty':
    'در حال حاضر چیزی در این دسته برای فروش نیست. دسته‌های دیگر را ببینید.',
  'bot.catalog.next_page_button': 'بعدی ›',
  'bot.catalog.previous_page_button': '‹ قبلی',
  'bot.catalog.back_to_categories_button': 'بازگشت به دسته‌ها',
  'bot.catalog.servers_heading': 'یک سرور را انتخاب کنید:',
  'bot.catalog.back_to_servers_button': 'بازگشت به سرورها',

  // The username a customer's service is known by on the panel. The panel's policy
  // decides which of the two modes they are offered; with one enabled the choice is
  // skipped and that flow runs directly.
  'bot.username.choose': 'نام کاربری سرویس‌تان را چطور انتخاب می‌کنید؟',
  'bot.username.custom_button': '✍️ نام کاربری دلخواه',
  'bot.username.automatic_button': '🎲 انتخاب خودکار',
  // The rule, stated once and in full, because a customer who is refused twice for two
  // different reasons they were never told stops buying. Every clause here is one the
  // shared validator actually enforces.
  'bot.username.instructions':
    'نام کاربری دلخواه‌تان را بفرستید.\n' +
    '• بین ۴ تا ۲۰ نویسه\n' +
    '• فقط حروف انگلیسی (a تا z)، رقم انگلیسی (0 تا 9)، خط تیره (-) و زیرخط (_)\n' +
    '• حداقل یک حرف انگلیسی و حداقل یک رقم داشته باشد\n' +
    '• حروف بزرگ و کوچک فرقی ندارند و در نهایت با حروف کوچک ذخیره می‌شود\n' +
    '• حرف و رقم فارسی، فاصله، نقطه، @ و ایموجی پذیرفته نمی‌شود',
  'bot.username.invalid':
    'این نام کاربری پذیرفته نشد. لطفاً با توجه به شرایط بالا یک نام کاربری دیگر بفرستید.',
  'bot.username.taken':
    'این نام کاربری قبلاً گرفته شده است. لطفاً نام کاربری دیگری بفرستید. هیچ مبلغی کسر نشده است.',
  // Three refusals the customer did not cause. Each says that no money moved, because
  // that is the only part of the answer they can act on; none of them names a panel,
  // a preset or a template, because none of those is theirs to fix.
  'bot.username.exhausted':
    'ساخت خودکار نام کاربری در این لحظه ممکن نشد. لطفاً چند دقیقه دیگر دوباره تلاش کنید. هیچ مبلغی کسر نشده است.',
  'bot.username.unavailable':
    'ساخت خودکار نام کاربری برای این خرید ممکن نیست. لطفاً نام کاربری دلخواه خود را بفرستید یا با پشتیبانی تماس بگیرید. هیچ مبلغی کسر نشده است.',
  'bot.username.mode_unavailable':
    'انتخاب نام کاربری دلخواه برای این خرید در دسترس نیست. لطفاً گزینه‌ی انتخاب خودکار را بزنید. هیچ مبلغی کسر نشده است.',
  'bot.username.stale':
    'نام کاربری انتخاب‌شده برای این سفارش دیگر معتبر نیست و آزاد شد. لطفاً دوباره نام کاربری انتخاب کنید. هیچ مبلغی کسر نشده است.',
  'bot.order.summary':
    'سفارش شما\nسرویس: {productTitle}\nمدت: {durationDays}\nحجم: {trafficBytes}\nیوزرنیم: {username}\nمبلغ قابل پرداخت: {total}',
  'bot.order.summary_discounted':
    'سفارش شما\nسرویس: {productTitle}\nمدت: {durationDays}\nحجم: {trafficBytes}\nیوزرنیم: {username}\nمبلغ: {subtotal}\nتخفیف: {discount}\nمبلغ قابل پرداخت: {total}',
  'bot.order.summary_cashback':
    'سفارش شما\nسرویس: {productTitle}\nمدت: {durationDays}\nحجم: {trafficBytes}\nیوزرنیم: {username}\nمبلغ قابل پرداخت: {total}\nکش‌بک: {cashback} پس از تحویل سرویس به کیف پول شما افزوده می‌شود.',
  'bot.order.summary_discounted_cashback':
    'سفارش شما\nسرویس: {productTitle}\nمدت: {durationDays}\nحجم: {trafficBytes}\nیوزرنیم: {username}\nمبلغ: {subtotal}\nتخفیف: {discount}\nمبلغ قابل پرداخت: {total}\nکش‌بک: {cashback} پس از تحویل سرویس به کیف پول شما افزوده می‌شود.',
  'bot.order.confirm_button': 'تأیید و ثبت سفارش',
  'bot.order.unavailable': '{icon:warning} این سرویس در حال حاضر قابل خرید نیست.',
  'bot.order.terms_changed':
    'قیمت این سفارش تغییر کرده است. هیچ مبلغی کسر نشده است. لطفاً سفارش را دوباره شروع کنید.',
  'bot.order.expired': 'مهلت این سفارش به پایان رسیده است. لطفاً دوباره سفارش دهید.',
  'bot.order.not_awaiting_payment': 'این سفارش دیگر در انتظار پرداخت نیست.',
  'bot.digital_recovery.selection':
    'انتخاب «{title}» نیمه‌کاره ماند. می‌توانید دوباره آن را در فروشگاه دیجیتال ببینید.',
  'bot.digital_recovery.checkout':
    'سفارش «{title}» در انتظار پرداخت است. برای بررسی مبلغ و روش پرداخت، سفارش را باز کنید.',
  'bot.digital_recovery.expired':
    'مهلت سفارش «{title}» تمام شده است. اگر مایلید، شرایط فعلی را در فروشگاه دیجیتال ببینید.',
  'bot.digital_recovery.inactive':
    'مدتی از آخرین خرید شما گذشته است. می‌توانید محصولات فروشگاه دیجیتال را ببینید.',
  'bot.recovery.selection':
    'انتخاب «{title}» هنوز نیمه‌کاره مانده است. اگر هنوز آن را می‌خواهید، از فروشگاه ادامه دهید.',
  'bot.recovery.checkout':
    'سفارش «{title}» به مبلغ {total} آمادهٔ پرداخت است. برای ادامه، روش پرداخت را انتخاب کنید.',
  'bot.recovery.expired':
    'مهلت پرداخت سفارش «{title}» تمام شد. اگر هنوز آن را می‌خواهید، می‌توانید دوباره سفارش دهید.',
  'bot.recovery.inactive':
    'مدتی است از ما خرید نکرده‌اید. اگر سرویس تازه‌ای لازم دارید، فروشگاه باز است.',
  /* WP-A9: one reminder before an unpaid order's own window closes. */
  'bot.order.pending_reminder':
    '{icon:time} سفارش شما به مبلغ {total} هنوز پرداخت نشده و تنها {minutes} دقیقه تا پایان مهلت آن باقی مانده است (تا {expiresAt}).\n' +
    'برای نهایی کردن خرید، پیش از پایان مهلت پرداخت کنید.',
  'bot.order.awaiting_payment':
    'سفارش ثبت شد و در انتظار پرداخت است.\nمبلغ: {total}\nاعتبار تا: {expiresAt}',
  /*
   * Payment, and NOTHING about a service.
   *
   * The shipped copy said «سرویس شما در حال آماده‌سازی است» — "your service is being
   * prepared" — and Phase 4C is the phase that first SENDS this key. Nothing in this
   * release provisions anything: no panel call, no service row, no credential. A
   * message claiming an effect that did not happen is the defect this codebase is
   * organised around, and 4B could ship the sentence only because 4B never sent it.
   *
   * The KEY and its frozen description are untouched — `docs/phase4c-audit.md` records
   * that the description is a contract and the default copy is not. A tenant running a
   * later phase words it however they like; the default must not lie in the release
   * that ships it.
   */
  'bot.order.settled':
    '{icon:success} پرداخت شما تأیید شد و سفارش پرداخت‌شده است؛ انجام آن در حال پیگیری است و نتیجه در همین ربات به شما اعلام می‌شود.',
  'bot.order.cancelled': 'سفارش لغو شد.',
  /*
   * R11 A11: the order's payment message, edited into its end state. The summary stays (code,
   * product, amount); nothing that pays stays; no "no money was taken" line (owner).
   */
  'bot.order.expired_screen':
    '{icon:time} مهلت پرداخت این سفارش به پایان رسید.\n\n🔖 کد سفارش: {orderCode}\n{icon:service} سرویس: {productName}\n{icon:amount} مبلغ سفارش: {total}\n\nبرای خرید دوباره از دکمهٔ زیر استفاده کنید.',
  'bot.order.cancelled_screen':
    '{icon:info} این سفارش لغو شد.\n\n🔖 کد سفارش: {orderCode}\n{icon:service} سرویس: {productName}\n{icon:amount} مبلغ سفارش: {total}\n\nبرای خرید دوباره از دکمهٔ زیر استفاده کنید.',
  'bot.order.reorder_button': '🔁 سفارش دوباره',
  'bot.order.main_menu_button': '🏠 منوی اصلی',
  // R12 F3 (OQ-R11-A11-04): a pay tap on an order past its deadline whose payment is still live.
  'bot.order.payment_in_review':
    '{icon:time} پرداخت شما برای این سفارش هنوز در حال بررسی است. لطفاً دوباره پرداخت نکنید.\n\nنتیجهٔ بررسی در همین ربات به شما اطلاع داده می‌شود.',
  'bot.order.payment_status_button': '📊 وضعیت پرداخت',
  'bot.order.input_back_button': '🔙 بازگشت به پیش‌فاکتور',
  'bot.order.input_cancel_button': 'انصراف',
  /*
   * Three lines, and the two figures are the point of the change.
   *
   * The old sentence said the money came back and sent the customer to /wallet to
   * find out how much — which is the legacy answer the research records: true,
   * useless, and impossible to reconcile against what they paid. Both figures come
   * from the committed ledger, rendered by `formatMoney`, so no currency unit is
   * typed here.
   *
   * It says an error occurred and the order did not complete. It does NOT say
   * `ACTIVATION_INCOMPLETE` or any other internal code: which of the operator's
   * machines was misconfigured is not a fact a customer is owed, and it is not
   * something they can act on.
   */
  'bot.order.refunded_to_wallet':
    '{icon:error} در ساخت سرویس شما خطایی رخ داد و سفارش انجام نشد.\n' +
    '{icon:wallet} مبلغ {refundAmount} به کیف پول شما بازگردانده شد.\n' +
    'موجودی جدید کیف پول: {walletBalance}',
  'bot.order.cancel_button': 'لغو سفارش',
  /*
   * The two things the customer cannot take back, said before the destructive tap.
   *
   * `ORDER_MACHINE` has no edge out of CANCELLED, so the quoted price is gone with the
   * order: a new order is priced at whatever the plan costs today. Saying so is what
   * makes this a decision rather than a mis-touch on a message they scrolled past.
   */
  'bot.order.cancel_confirm':
    'آیا از لغو این سفارش مطمئن هستید؟ این کار برگشت‌پذیر نیست و قیمت فعلی شما از بین می‌رود؛ سفارش بعدی با قیمت روز ثبت می‌شود.',
  'bot.order.cancel_confirm_button': 'بله، سفارش را لغو کن',
  /*
   * NOT a refusal to argue with. The customer said they had paid, and money already
   * sent cannot be unsent by cancelling the order it was for.
   */
  'bot.order.transfer_under_review':
    'شما اعلام کرده‌اید که مبلغ این سفارش را واریز کرده‌اید، بنابراین تا پایان بررسی نمی‌توان آن را لغو کرد. نتیجهٔ بررسی به شما اطلاع داده می‌شود.',

  /*
   * Phase 5T — the management panel.
   *
   * Admin-facing Persian, and it says only what this build actually does. The two
   * section labels are the strings the Mirza research recorded on its own panel
   * (`👨‍💼 پنل مدیریت`, `💵 رسید های تایید نشده`, `👨‍🔧 بخش ادمین`), because an operator
   * moving across is looking for those words — and everything BELOW those labels is
   * Nexa's own behaviour rather than a reproduction of a runtime nobody observed.
   */
  'bot.menu.admin': '👨‍💼 پنل مدیریت',
  'bot.admin.assistant':
    'گفت‌وگو با دستیار هوشمند · {title}\n\n{message}\n\nبرای ادامه، پیام خود را بعد از /assistant بنویسید.',
  'bot.admin.assistant_button': 'گفت‌وگو با دستیار هوشمند',
  'bot.admin.assistant_cancel': 'انصراف',
  'bot.admin.assistant_confirm': 'تأیید و ثبت تغییر',
  'bot.admin.panel': 'پنل مدیریت. بخش مورد نظر را انتخاب کنید:',
  'bot.admin.receipts_button': '💵 رسید های تایید نشده',
  'bot.admin.section_button': '👨‍🔧 بخش ادمین',
  'bot.admin.receipts_list': 'پرداخت‌های در انتظار بررسی:',
  'bot.admin.receipts_none': 'در حال حاضر هیچ پرداختی در انتظار بررسی نیست.',
  'bot.admin.receipt':
    'پرداخت جدید برای بررسی\n\nنوع عملیات: {operation}\nنام کاربری سرویس: {serviceUsername}\nنام محصول: {order}\nحجم محصول: {trafficBytes}\nمدت محصول: {durationDays}\n\nنام اکانت کاربر: {name}\nشناسه عددی کاربر: {customer}\nیوزرنیم تلگرام: {username}\nموجودی فعلی کاربر: {balance}\n\nمبلغ پرداختی: {total}\nکد پیگیری پرداخت: {reference}\n\nتوضیحات کاربر: {note}',
  'bot.admin.receipt_balance': '{balance}',
  'bot.admin.receipt_duration': '{durationDays}',
  'bot.admin.receipt_traffic': '{trafficBytes}',
  'bot.admin.operation_new_service': 'خرید سرویس جدید',
  'bot.admin.operation_custom_service': 'خرید سرویس دلخواه',
  'bot.admin.operation_renew': 'تمدید سرویس',
  'bot.admin.operation_add_traffic': 'افزایش حجم سرویس',
  'bot.admin.operation_add_traffic_time': 'افزایش حجم و زمان سرویس',
  'bot.admin.operation_add_time': 'افزایش زمان سرویس',
  'bot.admin.operation_add_devices': 'افزایش کاربر / دستگاه سرویس',
  'bot.admin.operation_change_location': 'تغییر لوکیشن سرویس',
  'bot.admin.operation_topup': 'افزایش موجودی کیف پول',
  'bot.admin.receipt_already_approved':
    'این رسید قبلاً تأیید شده است. اقدام دیگری روی آن ممکن نیست و چیزی جابه‌جا نشد.',
  'bot.admin.receipt_already_rejected':
    'این رسید قبلاً رد شده است. اقدام دیگری روی آن ممکن نیست و چیزی جابه‌جا نشد.',
  'bot.admin.receipt_already_credited':
    'این رسید قبلاً با واریز {amount} به کیف پول مشتری بسته شده است. تأیید یا رد آن دیگر ممکن نیست و چیزی جابه‌جا نشد.',
  'bot.admin.receipt_gone': 'این پرداخت دیگر در انتظار بررسی نیست و نتیجهٔ آن قبلاً ثبت شده است.',
  'bot.admin.approve_button': '✅ تأیید پرداخت',
  'bot.admin.reject_button': '❌ رد پرداخت',
  'bot.admin.approved': 'پرداخت تأیید شد و نتیجه برای مشتری ثبت گردید.',
  'bot.admin.rejected': 'پرداخت رد شد و نتیجه برای مشتری ثبت گردید.',
  // R2 (item 3): the ORIGINAL review message, edited in place into the decision taken on it.
  'bot.admin.review_approved': '✅ پرداخت تأیید شد',
  'bot.admin.review_rejected': '❌ پرداخت رد شد',
  'bot.admin.review_blocked': '⛔ کاربر بلاک شد',
  'bot.admin.review_credited': '💳 مبلغ به کیف پول واریز شد',
  /*
   * F1 (round N): the COMPLETE final record the review message becomes. A line whose facts
   * the payment does not have is dropped whole by the renderer (optional placeholders).
   */
  'bot.admin.review_final':
    '{outcome}\n\nنوع عملیات: {operation}\nنام محصول: {order}\nحجم محصول: {trafficBytes}\nمدت محصول: {durationDays}\nنام کاربری سرویس: {serviceUsername}\n\nنام اکانت کاربر: {name}\nشناسه عددی کاربر: {customer}\nیوزرنیم تلگرام: {username}\n\nمبلغ پرداختی: {total}\nکد پیگیری پرداخت: {reference}\nمبلغ واریز شده به کیف پول: {creditedAmount}\nموجودی کیف پول پیش از واریز: {walletBefore}\nموجودی کیف پول پس از واریز: {walletAfter}',
  'bot.admin.review_final_short':
    '{outcome}\nکد پیگیری پرداخت: {reference}\n\nسابقهٔ کامل این تصمیم در پاسخ به همین پیام آمده است.',
  'bot.admin.review_repeat_approved': 'این پرداخت قبلاً تأیید شده است.',
  'bot.admin.review_repeat_rejected': 'این پرداخت قبلاً رد شده است.',
  'bot.admin.review_repeat_credited': 'مبلغ این پرداخت قبلاً به کیف پول واریز شده است.',
  'bot.admin.review_repeat_blocked': 'این کاربر قبلاً بلاک شده است.',
  'bot.admin.review_repeat_gone': 'این پرداخت دیگر در انتظار بررسی نیست.',
  /*
   * Payment File 02 §12 — the third disposition, in Telegram. The capture reads ONE
   * message from ONE administrator about ONE payment, for five minutes, and nothing moves
   * until the stated amount is confirmed.
   */
  'bot.admin.credit_button': '💳 واریز به کیف پول',
  'bot.admin.credit_amount_prompt':
    'واریز به کیف پول برای پرداخت {reference} (مبلغ پرداخت: {total}).\nمبلغی را که باید به کیف پول مشتری واریز شود، به همان واحد و فقط با رقم بفرستید؛ مثلاً 250000. تا {minutes} دقیقه منتظر پیام شما هستم.',
  'bot.admin.credit_amount_invalid':
    'این پیام مبلغ معتبری نیست. فقط رقم بفرستید (به همان واحد {total})؛ مبلغ باید بیشتر از صفر باشد.',
  'bot.admin.credit_confirm':
    'مبلغ {amount} به کیف پول مشتری {customer} واریز شود؟\nپرداخت: {reference} (مبلغ پرداخت: {total})\nپس از تأیید، این رسید بسته می‌شود و دیگر قابل تأیید یا رد نیست.',
  'bot.admin.credit_confirm_button': '✅ تأیید واریز',
  'bot.admin.credit_cancel_button': '✖️ انصراف',
  'bot.admin.credited':
    'مبلغ {amount} به کیف پول مشتری واریز شد و پرداخت {reference} بسته شد. این واریز پرداخت سفارش حساب نمی‌شود و به مشتری اطلاع داده می‌شود.',
  'bot.admin.credit_cancelled': 'واریز لغو شد و مبلغی جابه‌جا نشد. رسید همچنان در صف بررسی است.',
  'bot.admin.credit_expired':
    'مهلت وارد کردن مبلغ تمام شده است و مبلغی جابه‌جا نشد. برای واریز، دوباره از صف رسیدها اقدام کنید.',
  'bot.admin.credit_no_receipt':
    'این پرداخت رسیدی ندارد و نمی‌توان آن را به کیف پول واریز کرد. مبلغی جابه‌جا نشد.',
  'bot.admin.credit_currency':
    'واحد پول این پرداخت دیگر واحد فروش این مجموعه نیست و واریز آن به کیف پول ممکن نیست. مبلغی جابه‌جا نشد؛ همچنان می‌توانید پرداخت را تأیید یا رد کنید.',
  /*
   * WP10 follow-up — Block User from the receipt (File 01 §9): confirmation, then a
   * mandatory reason read by the same one-prompt-per-administrator capture, then a commit
   * that restates it. It blocks the customer and decides nothing about the payment.
   */
  /*
   * File 01 §7 — a rejection needs a mandatory reason, which the customer is told.
   */
  'bot.admin.reject_reason_prompt':
    'رد پرداخت {reference}: دلیل رد را بفرستید. وارد کردن دلیل اجباری است و برای مشتری ارسال می‌شود. تا {minutes} دقیقه منتظر پیام شما هستم.',
  'bot.admin.reject_reason_invalid':
    'این پیام دلیل معتبری نیست. دلیل نباید خالی باشد و حداکثر {max} نویسه است. دوباره بفرستید.',
  'bot.admin.reject_confirm':
    'پرداخت {reference} با این دلیل رد شود؟\nدلیل: {reason}\nاین دلیل برای مشتری ارسال می‌شود.',
  'bot.admin.reject_confirm_button': '❌ رد شود',
  'bot.admin.reject_cancel_button': '✖️ انصراف',
  'bot.admin.reject_cancelled': 'رد پرداخت لغو شد و چیزی جابه‌جا نشد. رسید همچنان در صف بررسی است.',
  'bot.admin.reject_expired':
    'مهلت وارد کردن دلیل تمام شده است و پرداخت رد نشد. برای رد کردن، دوباره از رسید اقدام کنید.',
  'bot.admin.block_button': '⛔ بلاک کردن کاربر',
  'bot.admin.block_ask':
    'کاربر {customer} بلاک شود؟\nبلاک کردن، این رسید را تأیید، رد یا به کیف پول واریز نمی‌کند و رسید همچنان در صف بررسی می‌ماند.',
  'bot.admin.block_yes_button': '✅ بله، دلیل را می‌نویسم',
  'bot.admin.block_cancel_button': '✖️ انصراف',
  'bot.admin.block_reason_prompt':
    'دلیل بلاک کردن کاربر {customer} را بفرستید. وارد کردن دلیل اجباری است. تا {minutes} دقیقه منتظر پیام شما هستم.',
  'bot.admin.block_reason_invalid':
    'این پیام دلیل معتبری نیست. دلیل نباید خالی باشد و حداکثر {max} نویسه است. دوباره بفرستید.',
  'bot.admin.block_confirm':
    'کاربر {customer} با این دلیل بلاک شود؟\nدلیل: {reason}\nرسید همچنان در صف بررسی می‌ماند.',
  'bot.admin.block_confirm_button': '⛔ بلاک شود',
  'bot.admin.blocked_from_receipt':
    'کاربر {customer} بلاک شد. این رسید هنوز بررسی نشده است و همچنان می‌توان آن را تأیید، رد یا به کیف پول واریز کرد.',
  'bot.admin.block_already':
    'کاربر {customer} از قبل بلاک بوده است و دلیل قبلی تغییری نکرد. رسید همچنان در صف بررسی است.',
  'bot.admin.block_cancelled': 'بلاک کردن لغو شد و وضعیت کاربر تغییری نکرد.',
  'bot.admin.block_expired':
    'مهلت وارد کردن دلیل تمام شده است و کاربر بلاک نشد. برای بلاک کردن، دوباره از رسید اقدام کنید.',
  /*
   * The services section, Phase 6A. Every action goes through the canonical path the
   * Web Admin uses; these strings are what an administrator reads while it does.
   */
  'bot.admin.services_button': '🧰 سرویس‌ها',
  'bot.admin.services_section':
    'سرویس‌هایی که رسیدگی می‌خواهند:\n\n• سرویس‌هایی که وضعیتشان روی پنل نامعلوم است\n• سرویس‌هایی که لینکشان به مشتری نرسیده است\n\nبرای دیدن یک سرویس مشخص:\n/service <شناسهٔ سرویس>',
  'bot.admin.services_none':
    'در حال حاضر هیچ سرویسی رسیدگی نمی‌خواهد. برای دیدن یک سرویس مشخص: /service <شناسهٔ سرویس>',
  'bot.admin.service':
    'مشتری: {customer}\nنام کاربری روی پنل: {username}\nپنل: {panel}\nپلن: {product}\nوضعیت: {state}\nتحویل به مشتری: {delivery}\nمصرف: {usedTrafficBytes} از {totalTrafficBytes}\nآخرین خواندن مصرف: {syncedAt}\nانقضا: {expiresAt}\nآخرین عملیات: {operation}\nشمار عملیات ثبت‌شده: {history}',
  'bot.admin.service_gone': 'این سرویس پیدا نشد.',
  'bot.admin.service_sync_button': '🔄 خواندن مصرف از پنل',
  'bot.admin.service_resend_button': '📨 ارسال مجدد لینک',
  'bot.admin.service_retry_button': '♻️ تلاش مجدد برای ساخت',
  'bot.admin.service_reconcile_button': '🧭 تطبیق با پنل',
  'bot.admin.service_suspend_button': '⏸ غیرفعال کردن',
  'bot.admin.service_resume_button': '▶️ فعال کردن',
  'bot.admin.service_rotate_link_button': '🔄 لینک اشتراک جدید',
  'bot.admin.service_rotate_link_ask':
    'پنل برای این سرویس یک لینک اشتراک تازه می‌سازد و لینک تازه برای مشتری فرستاده می‌شود.\n\nاگر مطمئن هستید، دکمهٔ زیر را بزنید.',
  'bot.admin.service_rotate_link_confirm_button': '🔄 بله، لینک جدید بساز',
  'bot.admin.service_terminate_button': '🗑 پایان دادن به سرویس',
  'bot.admin.service_terminate_ask':
    'با این کار حساب مشتری روی پنل حذف می‌شود و برگشت‌پذیر نیست. سفارشی که مشتری پرداخت کرده سر جایش می‌ماند.\n\nاگر مطمئن هستید، دکمهٔ زیر را بزنید.',
  'bot.admin.service_terminate_confirm_button': '🗑 بله، پایان بده',
  'bot.admin.service_planned':
    'درخواست ثبت شد. تا وقتی پنل آن را اعمال نکند، انجام‌شده نیست؛ نتیجه در تاریخچهٔ سرویس می‌آید.',
  'bot.admin.service_resent': 'لینک برای مشتری فرستاده شد.',
  'bot.admin.service_unavailable':
    'این کار روی این سرویس در حال حاضر ممکن نیست. دلیلش در پنل وب، روی صفحهٔ همین سرویس، نوشته شده است.',
  /*
   * Phase 6B — the panels section. No address, no credential, no provider body:
   * a chat message is forwardable and stays in that chat for ever.
   */
  /*
   * The reminder settings section.
   *
   * Every value is PRINTED before anything is editable — the cure for BC-SB-003, where
   * seven of twelve legacy screens ask for a new value without showing the old one.
   */
  'bot.admin.reminders_button': 'یادآورهای سرویس',
  'bot.admin.reminders_section':
    'تنظیمات یادآور سرویس‌ها\n\n' +
    'یادآور پیش از انقضا: {expiry}\n' +
    '  • یادآور اول: {firstDays} روز پیش از پایان\n' +
    '  • یادآور دوم: {secondDays} روز پیش از پایان\n' +
    'اعلام پایان اعتبار: {expired}\n\n' +
    'یادآور مصرف حجم: {usage}\n' +
    '  • آستانه اول: {firstPercent}٪\n' +
    '  • آستانه دوم: {secondPercent}٪\n' +
    '  • آستانه پایانی: {finalPercent}٪\n\n' +
    'برای تغییر هر مقدار، دکمهٔ آن را بزنید. روشن و خاموش کردن خودِ یادآورها از پنل وب ' +
    'انجام می‌شود، چون دامنهٔ اثر آن کل مشتریان است و به تأیید نوشتاری و ثبت دلیل نیاز دارد.',
  'bot.admin.reminder_expiry_first_button': 'یادآور اول انقضا',
  'bot.admin.reminder_expiry_second_button': 'یادآور دوم انقضا',
  'bot.admin.reminder_usage_first_button': 'آستانه اول مصرف',
  'bot.admin.reminder_usage_second_button': 'آستانه دوم مصرف',
  'bot.admin.reminder_usage_final_button': 'آستانه پایانی مصرف',
  'bot.admin.reminder_choose':
    'تنظیم: <code>{setting}</code>\nمقدار فعلی: {current}\n\nمقدار تازه را انتخاب کنید.',
  'bot.admin.reminder_saved': 'ذخیره شد.\n<code>{setting}</code> از این پس {value} است.',
  'bot.admin.reminder_refused': 'این مقدار پذیرفته نشد.\n\n{reason}',
  'bot.admin.panels_button': '🛰 پنل‌ها',
  'bot.admin.panels_section':
    'پنل‌های در سرویس، از تازه‌ترین. برای دیدن وضعیت و ظرفیت هر پنل، روی نامش بزنید.',
  'bot.admin.panels_none':
    'هیچ پنلی در سرویس نیست. پنل‌ها در پنل وب ساخته می‌شوند، چون ساختن پنل به اعتبارنامه نیاز دارد و اعتبارنامه در چت وارد نمی‌شود.',
  'bot.admin.panels_more_button': '▶️ صفحهٔ بعد',
  'bot.admin.panel_detail':
    'پنل: {name}\nارائه‌دهنده: {provider}\nوضعیت: {status}\nسلامت: {health}\nآخرین بررسی: {checkedAt}\nخطای آخرین بررسی: {failure}\n\nسرویس‌های فعال: {services}\nرزرو جاری: {reservations}\nسقف سرویس: {cap}\n\nیوزرنیم دلخواه: {usernameCustom}\nیوزرنیم خودکار: {usernameAutomatic}\nپیشوند: {usernamePrefix}\nالگوی یوزرنیم: {usernameTemplate}',
  'bot.admin.panel_gone': 'این پنل پیدا نشد.',
  'bot.admin.panel_username_usage':
    'دستور ناقص یا نامعتبر است.\n\n/panel_prefix <شمارهٔ پنل> <پیشوند>\n/panel_template <شمارهٔ پنل> <الگو>',
  'bot.admin.panel_test_button': '🔌 تست اتصال',
  'bot.admin.panel_tested': 'تست اتصال انجام شد و سلامت پنل به‌روز شد.',
  'bot.admin.panel_test_replayed':
    'تست تازه‌ای انجام نشد؛ همین درخواست پیش‌تر ثبت شده یا این پنل به‌تازگی بررسی شده است. آنچه می‌بینید سلامت ذخیره‌شده است.',
  'bot.admin.panel_enable_button': '▶️ بازگرداندن به سرویس',
  'bot.admin.panel_disable_button': '⏸ خارج کردن از سرویس',
  'bot.admin.panel_enabled':
    'پنل به سرویس برگشت: فروش تازه روی آن ممکن است و پایش دوباره شروع می‌شود.',
  'bot.admin.panel_disabled':
    'پنل از سرویس خارج شد: فروش تازه روی آن انجام نمی‌شود و پایش متوقف می‌شود. سرویس‌هایی که همین حالا روی آن هستند دست‌نخورده کار می‌کنند.',
  'bot.admin.panel_not_validated':
    'برای بازگرداندن این پنل به سرویس، اول باید یک تست اتصال موفق روی پیکربندی فعلی‌اش انجام شود. دکمهٔ «تست اتصال» روی همین صفحه است.',
  'bot.admin.panel_archive_button': '🗄 بایگانی کردن پنل',
  'bot.admin.panel_archive_ask':
    'با بایگانی کردن، این پنل از کاتالوگ، از زمان‌بندی پایش و از فهرست‌ها خارج می‌شود و نامش آزاد می‌شود. {services} سرویس روی این پنل هست و هیچ‌کدام با این کار پایان نمی‌یابد.\n\nاگر مطمئن هستید، دکمهٔ زیر را بزنید.',
  'bot.admin.panel_archive_confirm_button': '🗄 بله، بایگانی کن',
  'bot.admin.panel_archived':
    'پنل بایگانی شد و نامش آزاد است. بازگردانی از بایگانی در پنل وب انجام می‌شود، چون ممکن است به نام تازه نیاز داشته باشد.',
  'bot.admin.panel_unavailable':
    'این کار روی این پنل در حال حاضر ممکن نیست. دلیلش در پنل وب، روی صفحهٔ همین پنل، نوشته شده است.',
  /*
   * The syntax is IN the message, because these are commands rather than a prompt.
   * A prompt that captures the next message is what overwrote a production gateway
   * setting in INCIDENT-FIN-001; a command carries its argument with it.
   */
  // The panel's username policy, read back in full before anything is edited. The two
  // toggles and the four presets are taps; the prefix and the template are commands
  // that carry their argument, because a prompt that captures the next message is
  // INCIDENT-FIN-001.
  'bot.admin.username_button': '👤 یوزرنیم سرویس‌ها',
  'bot.admin.username_section':
    'یوزرنیم سرویس‌های پنل <b>{panel}</b>\n\n' +
    'انتخاب دلخواه توسط مشتری: {custom}\n' +
    'انتخاب خودکار: {automatic}\n' +
    'روش خودکار:\n' +
    '{random} تصادفی ۱۲ نویسه‌ای\n' +
    '{prefixRandom} پیشوند + تصادفی\n' +
    '{telegramIdRandom} شناسهٔ تلگرام + تصادفی\n' +
    '{customTemplate} الگوی دلخواه\n' +
    'پیشوند: <code>{prefix}</code>\n' +
    'الگو: <code>{template}</code>\n' +
    'نمونهٔ خروجی: <code>{preview}</code>\n\n' +
    'هر یوزرنیم جدید بین ۴ تا ۲۰ نویسه و فقط از حروف کوچک انگلیسی، رقم، خط تیره و زیرخط ساخته می‌شود.\n' +
    'برای تغییر پیشوند: <code>/panel_prefix &lt;شمارهٔ پنل&gt; &lt;پیشوند&gt;</code>\n' +
    'برای تغییر الگو: <code>/panel_template &lt;شمارهٔ پنل&gt; &lt;الگو&gt;</code>',
  'bot.admin.username_custom_button': 'انتخاب دلخواه',
  'bot.admin.username_automatic_button': 'انتخاب خودکار',
  'bot.admin.username_strategy_random': 'تصادفی ۱۲ نویسه‌ای',
  'bot.admin.username_strategy_prefix_random': 'پیشوند + تصادفی',
  'bot.admin.username_strategy_telegram_id_random': 'شناسهٔ تلگرام + تصادفی',
  'bot.admin.username_refused': 'ذخیره نشد: {reason}',
  'bot.admin.services_browse_button': '📋 همهٔ سرویس‌ها',
  'bot.admin.services_browse':
    'سرویس‌های این نصب، از تازه‌ترین. برای دیدن جزئیات و کارهای ممکن، روی نام هرکدام بزنید.\n\nبرای یافتن یک سرویس با نام کاربری‌اش روی پنل:\n/service <نام کاربری یا شناسهٔ سرویس>',
  'bot.admin.services_browse_none': 'سرویسی برای نمایش نیست.',
  'bot.admin.services_more_button': '▶️ صفحهٔ بعد',
  'bot.admin.services_back_button': 'بازگشت به بخش سرویس‌ها',
  'bot.admin.service_customer_button': '👤 مشتری این سرویس',
  'bot.admin.service_ambiguous':
    'این نام کاربری روی بیش از یک سرویس در این نصب وجود دارد؛ یکتا بودن نام فقط در محدودهٔ هر پنل تضمین شده است.\n\nبرای اینکه کاری روی سرویس اشتباه انجام نشود، انتخاب با شماست:',
  'bot.admin.service_usage':
    'دستور ناقص یا نامعتبر است.\n\n/service <نام کاربری روی پنل یا شناسهٔ سرویس>',
  'bot.admin.customers_button': '👤 مشتری‌ها',
  'bot.admin.customers_section':
    'مشتری‌های این نصب، از قدیمی‌ترین. برای دیدن جزئیات و مسدود کردن یا رفع مسدودی، روی نام هرکدام بزنید.\n\nبرای یافتن یک مشتری با شناسهٔ عددی تلگرام:\n/customer <شناسهٔ عددی تلگرام>',
  'bot.admin.customers_none': 'هنوز هیچ مشتری‌ای با این ربات تماس نگرفته است.',
  'bot.admin.customers_more_button': '▶️ صفحهٔ بعد',
  'bot.admin.customers_back_button': 'بازگشت به فهرست مشتری‌ها',
  'bot.admin.customer_detail':
    'شناسهٔ تلگرام: {telegramId}\nنام کاربری: {username}\nنام: {name}\nوضعیت: {status}\nدلیل مسدودی: {reason}\n\nاولین فعالیت: {firstSeen}\nآخرین فعالیت: {lastSeen}',
  'bot.admin.customer_gone': 'چنین مشتری‌ای یافت نشد.',
  'bot.admin.customer_block_button': '⛔️ مسدود کردن',
  'bot.admin.customer_unblock_button': '✅ رفع مسدودی',
  'bot.admin.customer_status_changed': 'وضعیت {telegramId} اکنون {status} است.',
  'bot.admin.customer_block_ask':
    'کاربر {customer} مسدود شود؟\nبرای مسدود کردن، نوشتن دلیل اجباری است و همان دلیل به مشتری نشان داده می‌شود.',
  'bot.admin.customer_block_reason_prompt':
    'دلیل مسدود کردن کاربر {customer} را بفرستید. وارد کردن دلیل اجباری است و به مشتری نشان داده می‌شود. تا {minutes} دقیقه منتظر پیام شما هستم.',
  'bot.admin.customer_block_confirm':
    'کاربر {customer} با این دلیل مسدود شود؟\nدلیل: {reason}\nاین دلیل به مشتری نشان داده می‌شود.',
  'bot.admin.customer_block_already':
    'کاربر {customer} از قبل مسدود بوده است و دلیل قبلی تغییری نکرد.',
  'bot.admin.customer_block_cancelled': 'مسدود کردن لغو شد و وضعیت کاربر تغییری نکرد.',
  'bot.admin.customer_block_expired':
    'مهلت وارد کردن دلیل تمام شده است و کاربر مسدود نشد. برای مسدود کردن، دوباره از صفحهٔ مشتری اقدام کنید.',
  'bot.admin.customer_unblock_ask': 'مسدودی کاربر {customer} برداشته شود؟',
  'bot.admin.customer_unblock_confirm_button': '✅ رفع مسدودی شود',
  'bot.admin.customer_usage': 'دستور ناقص یا نامعتبر است.\n\n/customer <شناسهٔ عددی تلگرام>',
  // Spec §7: the client apps section and the tutorial video wizard.
  'bot.admin.apps_button': '📱 برنامه‌ها و ویدیوی آموزشی',
  'bot.admin.apps_section':
    '📱 برنامه‌ها\n\nبرنامه‌ای را انتخاب کنید تا ویدیوی آموزشی آن را تنظیم یا حذف کنید.',
  'bot.admin.apps_empty':
    '📱 برنامه‌ها\n\nهنوز برنامه‌ای ثبت نشده است. برنامه‌ها از پنل مدیریت وب افزوده می‌شوند.',
  'bot.admin.app_detail_video':
    '📱 {app}\n\n🎬 ویدیوی آموزشی برای این ربات تنظیم شده است. با «تنظیم ویدیو» می‌توانید آن را جایگزین کنید.',
  'bot.admin.app_detail_no_video': '📱 {app}\n\nهنوز ویدیوی آموزشی برای این ربات تنظیم نشده است.',
  'bot.admin.app_video_set_button': '🎬 تنظیم ویدیو',
  'bot.admin.app_video_delete_button': '🗑 حذف ویدیو',
  'bot.admin.app_video_delete_ask':
    'ویدیوی آموزشی «{app}» حذف شود؟ مشتریان دیگر این ویدیو را نخواهند دید.',
  'bot.admin.app_video_delete_confirm_button': '✅ بله، حذف شود',
  'bot.admin.app_video_prompt':
    '🎬 ویدیوی آموزشی «{app}» را همین‌جا بفرستید.\n\nاین درخواست تا {minutes} دقیقه معتبر است.',
  'bot.admin.app_video_cancel_button': '✖️ انصراف',
  'bot.admin.app_video_saved': '✅ ویدیوی آموزشی «{app}» ذخیره شد.',
  'bot.admin.app_video_deleted': '🗑 ویدیوی آموزشی «{app}» حذف شد.',
  'bot.admin.app_video_cancelled': 'ارسال ویدیو لغو شد؛ چیزی ذخیره نشد.',
  'bot.admin.app_video_stale':
    '⌛️ این درخواست ارسال ویدیو دیگر باز نیست و چیزی ذخیره نشد. برای تنظیم ویدیو، برنامه را دوباره انتخاب کنید و «تنظیم ویدیو» را بزنید.',
  'bot.admin.description_capture_done':
    '✅ توضیح محصول «{product}» دریافت شد. به صفحهٔ محصول در پنل وب برگردید و «ذخیره» را بزنید.',
  'bot.admin.description_capture_expired':
    '⌛️ درخواست ارسال توضیح دیگر باز نیست و چیزی دریافت نشد. از صفحهٔ محصول دوباره «ارسال توضیح از تلگرام» را بزنید.',
  'bot.admin.description_capture_denied': '⛔️ اجازهٔ ویرایش محصول را ندارید؛ توضیحی دریافت نشد.',
  'bot.admin.description_capture_rejected':
    '⚠️ این پیام به‌عنوان توضیح محصول پذیرفته نشد (خالی است یا از حد مجاز طولانی‌تر است). پیام کوتاه‌تری بفرستید؛ درخواست هنوز باز است.',
  'bot.admin.apps_back_button': '🔙 بازگشت به برنامه‌ها',
  'bot.admin.app_back_button': '🔙 بازگشت',
  'bot.admin.app_not_found': 'این برنامه پیدا نشد؛ ممکن است حذف شده باشد.',
  'bot.admin.categories_button': '🗂 دسته‌بندی‌ها',
  'bot.admin.categories_section':
    'دسته‌بندی‌ها به همان ترتیبی که مشتری می‌بیند. کنار هر دسته وضعیت و نمایش آن آمده است؛ برای مدیریت روی هرکدام بزنید.\n\nبرای ساختن دستهٔ تازه:\n/category_new <نام>',
  'bot.admin.categories_none':
    'هنوز هیچ دسته‌ای ساخته نشده است. تا محصولی در دسته‌ای نباشد، فروخته نمی‌شود.\n\nبرای ساختن دستهٔ تازه:\n/category_new <نام>',
  'bot.admin.categories_next_button': '▶️ صفحهٔ بعد',
  'bot.admin.categories_previous_button': '◀️ صفحهٔ قبل',
  'bot.admin.categories_back_button': 'بازگشت به دسته‌بندی‌ها',
  'bot.admin.category_detail':
    'دسته: {emoji} {name}\nوضعیت: {status}\nنمایش: {visibility}\nتعداد محصولات: {products}\nشناسه: {id}\n\nبرای تغییر نام یا ایموجی:\n/category_rename <شناسهٔ دسته> <نام تازه>\n/category_emoji <شناسهٔ دسته> <ایموجی یا ->',
  'bot.admin.category_gone': 'چنین دسته‌ای یافت نشد.',
  'bot.admin.category_activate_button': '✅ فعال کردن',
  'bot.admin.category_deactivate_button': '⏸ غیرفعال کردن',
  'bot.admin.category_show_button': '👁 نمایش به مشتری',
  'bot.admin.category_hide_button': '🙈 پنهان کردن',
  'bot.admin.category_up_button': '⬆️ بالاتر',
  'bot.admin.category_down_button': '⬇️ پایین‌تر',
  'bot.admin.category_delete_button': '🗑 حذف دسته',
  'bot.admin.category_delete_ask':
    'دستهٔ «{name}» حذف شود؟ این کار برگشت‌پذیر نیست. سفارش‌های گذشته نام دسته را نگه می‌دارند.',
  'bot.admin.category_delete_confirm_button': 'بله، حذف شود',
  'bot.admin.category_deleted': 'دستهٔ «{name}» حذف شد.',
  'bot.admin.category_not_empty':
    'این دسته هنوز {products} محصول دارد و حذف نشد. ابتدا محصولاتش را به دستهٔ دیگری منتقل کنید.',
  'bot.admin.category_usage':
    'دستور ناقص یا نامعتبر است.\n\n/category_new <نام>\n/category_rename <شناسهٔ دسته> <نام تازه>\n/category_emoji <شناسهٔ دسته> <ایموجی یا ->',
  'bot.admin.category_products_button': '🔀 انتقال محصول به دستهٔ دیگر',
  'bot.admin.category_products':
    'محصولی را که می‌خواهید جابه‌جا کنید انتخاب کنید. کنار هر محصول دستهٔ فعلی‌اش آمده است؛ «—» یعنی بدون دسته، و چنین محصولی تا در دسته‌ای قرار نگیرد فروخته نمی‌شود.',
  'bot.admin.category_products_none': 'محصولی در این صفحه نیست.',
  'bot.admin.category_products_more_button': '▶️ محصولات بیشتر',
  'bot.admin.category_pick':
    'محصول «{product}» اکنون در دستهٔ «{category}» است. دستهٔ مقصد را انتخاب کنید.',
  'bot.admin.category_pick_none':
    'دستهٔ دیگری برای انتقال این محصول وجود ندارد.\n\nبرای ساختن دستهٔ تازه:\n/category_new <نام>',
  'bot.admin.category_moved': 'محصول «{product}» به دستهٔ «{category}» منتقل شد.',
  'bot.admin.product_gone': 'چنین محصولی یافت نشد.',
  'bot.admin.section':
    'فهرست ادمین‌های این نصب ({shown} از {total}). برای دیدن جزئیات و تغییر وضعیت، روی نام هرکدام بزنید.\n\nبرای دادن دسترسی تلگرام به یک ادمین موجود:\n/link <شناسهٔ عددی تلگرام> <نام کاربری ادمین>\n\nنقش ادمین‌ها فقط در پنل مدیریت وب تغییر می‌کند.',
  'bot.admin.admins_none':
    'هیچ ادمینی دسترسی تلگرام ندارد. ادمین‌ها در پنل وب ساخته می‌شوند و سپس با /link به تلگرام متصل می‌شوند.',
  'bot.admin.admin_detail':
    'نام کاربری: {username}\nنام نمایشی: {displayName}\nوضعیت: {status}\nنقش‌ها: {roles}\nتلگرام: {telegram}',
  'bot.admin.admin_enable_button': 'فعال کردن',
  'bot.admin.admin_disable_button': 'غیرفعال کردن',
  'bot.admin.admin_status_changed': 'وضعیت {username} اکنون {status} است.',
  'bot.admin.admin_gone': 'چنین ادمینی یافت نشد.',
  'bot.admin.revoke_button': 'قطع دسترسی تلگرام',
  'bot.admin.admins_back_button': 'بازگشت به فهرست ادمین‌ها',
  'bot.admin.linked': 'دسترسی تلگرام برای {username} ثبت شد.',
  'bot.admin.revoked': 'دسترسی تلگرام {username} حذف شد.',
  'bot.admin.roles_set': 'نقش‌های {username} به {roles} تغییر یافت.',
  'bot.admin.role_web_only':
    'تغییر نقش از تلگرام انجام نمی‌شود، چون به تأیید هویت شما نیاز دارد.\n\nپنل مدیریت وب را باز کنید و در بخش «ادمین‌ها» نقش را تغییر دهید.',
  'bot.admin.usage': 'دستور ناقص یا نامعتبر است.\n\n/link <شناسهٔ عددی تلگرام> <نام کاربری ادمین>',
  /*
   * ONE refusal for every case, on purpose. Which refusal it was belongs to the audit
   * row and the error code; spelling it out here would tell whoever holds the chat
   * whether the administrator exists, whether the Telegram account is already bound,
   * and which permission is missing.
   */
  'bot.admin.refused':
    'این درخواست انجام نشد. دسترسی یا اطلاعات وارد‌شده اجازهٔ این کار را نمی‌دهد.',
  'bot.admin.receipt_awaiting':
    'رسید تازه‌ای برای بررسی ثبت شد.\nکد پیگیری پرداخت: {reference}\nمبلغ: {total}\nاز بخش «رسید های تایید نشده» در پنل مدیریت آن را بررسی کنید.',

  'bot.wallet.balance': 'موجودی کیف پول شما: {balance}',
  'bot.wallet.insufficient': '{icon:warning} موجودی کیف پول کافی نیست. کمبود: {shortfall}',
  'bot.wallet.topup_button': '💰 افزایش موجودی',
  'bot.wallet.open_button': '💰 کیف پول',
  'bot.wallet.history_button': '📜 تراکنش‌ها',
  'bot.wallet.history': '📜 تراکنش‌های اخیر کیف پول\n\n{lines}',
  'bot.wallet.history_empty': '📜 هنوز تراکنشی در کیف پول شما ثبت نشده است.',
  'bot.wallet.history_line_credit': '➕ {amount} | {reason} | {at}',
  'bot.wallet.history_line_debit': '➖ {amount} | {reason} | {at}',
  'bot.catalog.open_button': '🛒 خرید سرویس',
  'bot.wallet.topup_choose': 'مبلغ شارژ را انتخاب کنید:',
  'bot.wallet.negative_balance':
    'موجودی کیف پول شما منفی است. برای خرید، ابتدا کیف پول را شارژ کنید.',
  'bot.wallet.topup_refused':
    'این مبلغ برای شارژ پذیرفته نشد. لطفاً مبلغ دیگری انتخاب کنید یا بفرستید.',
  'bot.wallet.gift_card_button': '🎁 کارت هدیه',
  'bot.wallet.gift_card_ask':
    '{icon:referral} کد کارت هدیه را همین‌جا بفرستید.\n\nکد ۲۰ حرفی است؛ با خط تیره یا بدون آن، با حروف کوچک یا بزرگ، فرقی نمی‌کند.',
  'bot.wallet.gift_card_redeemed':
    '{icon:success} کارت هدیه پذیرفته شد.\n\n{icon:wallet} {amount} به کیف پول شما اضافه شد.\n👛 موجودی فعلی: {balance}',
  'bot.wallet.gift_card_limit': 'شما به سقف مجاز استفاده از این سری کارت هدیه رسیده‌اید.',
  'bot.wallet.gift_card_own': 'شما قبلاً از این کارت هدیه استفاده کرده‌اید.',
  'bot.wallet.gift_card_ineligible': 'شما در حال حاضر شرایط استفاده از این هدیه را ندارید.',
  'bot.wallet.gift_card_invalid': 'کد هدیه واردشده معتبر نیست.',
  'bot.wallet.gift_card_rejected':
    '{icon:error} این کد پذیرفته نشد. ممکن است اشتباه وارد شده باشد، قبلاً استفاده شده باشد یا دیگر معتبر نباشد.',
  'bot.wallet.gift_card_rate_limited':
    '{icon:time} تعداد کدهای نادرست زیاد بود. لطفاً کمی بعد دوباره امتحان کنید.',
  'bot.wallet.gift_card_unavailable': 'کارت هدیه در حال حاضر فعال نیست.',
  'bot.wallet.topup_unavailable':
    'شارژ کیف پول در حال حاضر فعال نیست. لطفاً با پشتیبانی تماس بگیرید.',
  /*
   * Payment File 02 §18: the principal, then — as its own message — the gift. The figures
   * are read at send time from the payment's own ledger entries (a reader, not a payload:
   * ADR 0030 §1), and a missing entry sends nothing rather than a sentence with no amount.
   */
  /*
   * Owner spec §2.2: two lines and no command. The next actions are the two inline buttons
   * under it (`wallet.open`, `catalog.open`), never «/wallet» in the text.
   */
  'bot.wallet.topup_credited':
    '{icon:success} پرداخت شما بررسی و تأیید شد.\n{icon:credit} مبلغ {amount} به کیف پول شما اضافه شد.\n\n\nکد پیگیری پرداخت: {reference}',
  'bot.wallet.topup_gift_credited':
    '{icon:referral} مبلغ {amount} نیز بابت هدیهٔ شارژ به کیف پول شما واریز شد.',
  /* WP-A9: sent once per fall below the tenant's threshold. */
  'bot.digital.subscription_ending':
    '{icon:warning} {days} روز تا پایان اشتراک {product} مانده است.\nتاریخ پایان: {until}',
  'bot.digital.subscription_ended': 'مدت اشتراک {product} تمام شد.',
  'bot.wallet.low_balance':
    '{icon:warning} موجودی کیف پول شما به {balance} رسیده و کمتر از {threshold} است.\n' +
    'برای خرید و تمدید بدون وقفه، کیف پول خود را شارژ کنید.',
  /*
   * Payment File 02 §12: a reviewer credited the receipt to the wallet instead of taking
   * it as payment. The order, if any, is still unpaid — the sentence says so, because a
   * customer who sent money for an order will otherwise assume the order went through.
   */
  /*
   * Batch 2026-10-10 (brief C2.1) restores that sentence, which owner spec §2.2 had dropped
   * by making this body the top-up's: the disposition leaves the payment FAILED and the
   * order AWAITING_PAYMENT (`ReceiptDispositionService.creditToWallet`), so «پرداخت شما …
   * تأیید شد» read as "your order is paid". The lane carries no payload (ADR-0030 §1) and
   * the same kind serves a top-up receipt, so the order sentence is conditional rather than
   * a new placeholder. Still never sends the customer to «/wallet».
   */
  'bot.payment.receipt_credited_to_wallet':
    '{icon:success} رسید شما بررسی و تأیید شد.\n{icon:credit} مبلغ {amount} به کیف پول شما واریز شد.\nاین مبلغ به‌عنوان پرداخت سفارش ثبت نشده است؛ اگر رسید برای سفارشی بود، آن سفارش هنوز در انتظار پرداخت است و تا پایان مهلتش می‌توانید آن را از کیف پول پرداخت کنید.\n\n\nکد پیگیری پرداخت: {reference}',

  /*
   * It used to end «سپس رسید را ارسال نمایید» — "then send the receipt" — and no
   * surface in this product accepts one. Owner revision 17 says no receipt is stored,
   * archived or displayed, so the instruction described a step the customer could
   * attempt for ever without anything happening. 4H gives them the step that exists.
   */
  'bot.payment.manual_instructions':
    'برای پرداخت مبلغ زیر طبق راهنمای فروشنده اقدام کنید و سپس دکمهٔ «📤 ارسال رسید» را بزنید.\nمبلغ قابل واریز: {amountRial} ریال\n(معادل {amountToman} تومان)\nکد پیگیری پرداخت: {reference}',
  /*
   * The invoice layout the owner specified: heading, invoice id, payable amount, then
   * the destination lines, then the instructions.
   *
   * The trailing paragraph is the tenant-editable part of that layout — editable
   * because the whole body is a tenant-overridable template, which is also why there
   * is no second key for it.
   *
   * {destination} is composed from the payment's FROZEN snapshot, so editing the
   * account afterwards does not change what this customer was told.
   */
  'bot.payment.transfer_instructions':
    '{icon:invoice} فاکتور کارت‌به‌کارت\nمبلغ قابل واریز:\n<b>{amountRial} ریال</b>\n(معادل {amountToman} تومان)\n{icon:warning} دقیقاً همین مبلغ را واریز کنید، سپس تصویر رسید را ارسال کنید؛ پرداخت شما پس از بررسی رسید تأیید می‌شود.\n{destination}\n{icon:time} مهلت واریز: ساعت {expiresTime}\nکد پیگیری پرداخت: {reference}',
  'bot.payment.destination.bank': 'بانک: {value}',
  'bot.payment.destination.holder': '{icon:user} {value}',
  'bot.payment.destination.card': '{icon:payment} کارت مقصد:\n{value}',
  'bot.payment.destination.sheba': 'شبا: {value}',
  'bot.payment.copy_card_button': '💳 کپی شماره کارت',
  // R4 A1: rotate the receiving card on the same invoice.
  'bot.payment.switch_card_button': '🔄 تعویض کارت',
  'bot.payment.switch_card_cooldown': 'لطفاً {seconds} ثانیه دیگر دوباره امتحان کنید',
  'bot.payment.switch_card_refused': 'امکان تغییر کارت دیگری برای این پرداخت وجود ندارد',
  'bot.payment.copy_amount_button': '💵 کپی مبلغ',
  'bot.payment.copy_transfer_amount_button': '📋 کپی مبلغ (ریال)',
  'bot.payment.wallet_button': '💰 پرداخت از کیف پول',
  'bot.payment.manual_button': '🧾 ثبت پرداخت',
  'bot.payment.retry_button': '🧾 پرداخت دوباره',
  /*
   * The generic refusal, and it says two things on purpose: that the request cannot be
   * completed NOW (so trying later is sensible), and that nothing was charged — because
   * every cause that reaches this key rolled its transaction back, and a customer whose
   * tap vanished will otherwise assume the money moved.
   */
  'bot.request_unavailable':
    'انجام این درخواست در حال حاضر امکان‌پذیر نیست و مبلغی از شما کسر نشد. لطفاً کمی بعد دوباره تلاش کنید.',
  'bot.payment.unconfigured': 'این روش پرداخت در حال حاضر فعال نیست.',
  /*
   * ONE button naming both halves, and the Payment UX addendum fixes the wording.
   *
   * «ارسال رسید» is deliberately NOT a second button. The tap records the
   * customer’s claim and opens the upload window in one transaction, so two buttons
   * would be two ways to reach one action — and a customer who pressed only the first
   * would have a window open and no idea it was there.
   */
  'bot.payment.sent_button': '📤 ارسال رسید',
  /*
   * Whose claim this repeats is the whole of the wording.
   *
   * It used to read «رسید شما دریافت شد» — "your receipt has been received" — which was
   * two untruths at once: no receipt was accepted anywhere in this product, and nothing
   * had been received. 5R makes the FIRST half true and not the second: a receipt is now
   * stored and bound to this payment, and no money has still been received or verified.
   * So `bot.payment.receipt_received` may say the file arrived and this key may not say
   * anything more than it did — what is true here is that the CUSTOMER's claim is
   * recorded and a person will check it against a bank statement. A sentence that
   * blurred the two would be `PRBR-004` in a message.
   *
   * It is still reachable: it is the notification-lane wording for
   * `PAYMENT_TRANSFER_RECORDED`, which is what a customer is told when the interactive
   * reply could not be delivered.
   */
  'bot.payment.received_for_review':
    '{icon:info} اعلام شما ثبت شد. هنوز مبلغی دریافت یا تأیید نشده است؛ پس از بررسی، نتیجه به شما اطلاع داده می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.receipt_prompt':
    'اعلام شما ثبت شد. هنوز مبلغی دریافت یا تأیید نشده است.\n\nاکنون تصویر رسید را در همین گفتگو ارسال کنید. تا {minutes} دقیقه فرصت دارید.\n\nکد پیگیری پرداخت: {reference}',
  /*
   * A10 (pre-support brief §10, which supersedes owner spec §2.4 "state 3"): the ONE new
   * message the first receipt of a payment sends, word for word the brief's copy, with a
   * blank line between its two sentences. The invoice above it is edited into
   * `bot.payment.received_for_review`, button-less. Says the FILE arrived and is being
   * reviewed — never that money did.
   */
  'bot.payment.receipt_received':
    'رسید شما دریافت شد و در حال بررسی است.\n\nپس از بررسی، نتیجه به شما اطلاع داده می‌شود.',
  'bot.payment.receipt_not_expected':
    'در حال حاضر منتظر رسیدی از شما نیستیم. برای ارسال رسید، ابتدا پیام پرداخت خود را باز کنید و دکمهٔ ارسال رسید را بزنید.',
  'bot.payment.receipt_expired':
    'مهلت ارسال رسید به پایان رسید و این تصویر ثبت نشد. برای ارسال رسید، دکمهٔ زیر را بزنید و سپس تصویر رسید را دوباره بفرستید.',
  'bot.payment.receipt_limit':
    'برای این پرداخت {limit} رسید ثبت شده است و بیش از این پذیرفته نمی‌شود. همین رسیدها بررسی می‌شوند.',
  'bot.payment.window_too_short':
    'مهلت این سفارش برای پرداخت کارت به کارت کافی نیست. لطفاً دوباره سفارش دهید.',
  'bot.payment.cancel_button': '❌ لغو فاکتور',
  'bot.payment.cancel_confirm':
    'آیا از انصراف این پرداخت مطمئن هستید؟ کد پیگیری فعلی باطل می‌شود و اگر پس از آن مبلغی واریز کنید، قابل پیگیری نخواهد بود. این کار برگشت‌پذیر نیست.\n\nکد پیگیری پرداخت: {reference}',
  /* FIX-02: appended to an old tenant override of an invoice that lacks {reference}. */
  'bot.payment.tracking_code_line': 'کد پیگیری پرداخت: {reference}',
  'bot.order.order_code_line': '🔖 کد سفارش: {orderCode}',
  'bot.payment.cancel_confirm_button': 'بله، انصراف بده',
  'bot.payment.cancelled':
    '{icon:warning} پرداخت شما لغو شد و کد پیگیری قبلی دیگر معتبر نیست. سفارش تا پایان مهلت آن باز است و می‌توانید با روش دیگری پرداخت کنید.',
  // Sent by the customer notification lane, not as a reply. Both say the payment is
  // closed and neither says the ORDER is: a rejection and an expiry leave the order open
  // until its own deadline, which is the behaviour OQ-4G-05 records.
  /*
   * The second sentence is CONDITIONAL since 5B, and that is a correctness fix rather
   * than a wording preference. It used to assert «سفارش شما همچنان باز است» — your order
   * is still open — and a rejected wallet TOP-UP has no order at all, so the one sentence
   * this lane sends for a rejection was false for half of what it can now be sent about.
   * One kind, one frozen template (ADR 0030), so the sentence has to be true of both.
   */
  'bot.payment.rejected':
    '{icon:error} پرداخت شما بررسی شد و تأیید نشد.\nدلیل: {reason}\nاگر سفارشی در انتظار پرداخت دارید، تا پایان مهلت آن می‌توانید دوباره پرداخت کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.expired':
    '{icon:time} مهلت پرداخت شما به پایان رسید و این پرداخت بسته شد؛ از این پرداخت مبلغی ثبت نشده است.\nاگر پس از پایان مهلت مبلغی واریز یا پرداخت کرده‌اید، دوباره پرداخت نکنید و با همین کد پیگیری به پشتیبانی پیام دهید.\n\nکد پیگیری پرداخت: {reference}',
  /*
   * WP-A9: one reminder before the window closes, while it can still be paid. Brief C2.4:
   * the code is labelled the way every other payment message labels it, on its own line —
   * dropped with the line when the payment's reference cannot be read.
   */
  'bot.payment.pending_reminder':
    '{icon:time} تنها {minutes} دقیقه تا پایان مهلت پرداخت باقی مانده است (تا {expiresAt}).\n' +
    'اگر هنوز واریز نکرده‌اید، پیش از پایان مهلت واریز کنید و تصویر رسید را بفرستید.\n\n' +
    'کد پیگیری پرداخت: {reference}',
  /*
   * P2. Paying from the wallet while a transfer the customer vouched for is waiting: the
   * review decides this order, and nothing was taken from the wallet.
   */
  /*
   * Payment File 02 §9: a transfer with a receipt leaves review only through an
   * administrator. About the PAYMENT, so it reads true for a wallet top-up too.
   */
  'bot.payment.withdraw_under_review':
    'رسید این پرداخت را فرستاده‌اید و در انتظار بررسی است، بنابراین تا اعلام نتیجه نمی‌توان آن را لغو کرد. نتیجهٔ بررسی به شما اطلاع داده می‌شود.',
  'bot.payment.transfer_under_review':
    'شما اعلام کرده‌اید که مبلغ این سفارش را واریز کرده‌اید. تا پایان بررسی آن واریز، پرداخت از کیف پول برای این سفارش ممکن نیست و مبلغی از کیف پول شما کسر نشد. نتیجهٔ بررسی به شما اطلاع داده می‌شود.',
  'bot.payment.not_pending': 'این پرداخت دیگر در انتظار نیست.',

  'bot.service.list_empty': 'هنوز سرویسی ندارید.',
  'bot.service.list_heading': 'سرویس‌های شما:',
  'bot.service.list_more': 'سرویس‌های بیشتر',
  // ONE message for a service that is not theirs and one that does not exist. Telling
  // them apart would make the bot an oracle for guessing service ids; `templates.ts`
  // records the reasoning.
  'bot.service.not_found': 'این سرویس در دسترس شما نیست.',
  'bot.service.detail':
    'سرویس: {productTitle}\nوضعیت: {state}\nمصرف: {usedTrafficBytes} از {totalTrafficBytes}\nانقضا: {expiresAt}\nآخرین به‌روزرسانی مصرف: {syncedAt}',
  'bot.service.subscription': '{icon:link} لینک اشتراک شما:\n<code>{subscriptionUrl}</code>',
  'bot.service.resend_button': 'ارسال دوباره لینک اشتراک',
  'bot.service.rotate_button': '⚙️ تغییر لینک',
  'bot.service.files_button': '📁 دریافت فایل‌های اتصال',
  'bot.service.file_caption': '{caption}',
  // R3: the files' caption, the link-change result and the refresh failure notice.
  'bot.service.connection_file_caption': '{icon:user} نام کاربری: {serviceUsername}',
  // Track 3 §2: the default CUSTOM caption — once, on the last file by default; no username line.
  'bot.service.connection_files_caption':
    '📂 فایل‌های اتصال سرویس {service_name}\nفایل مخصوص دستگاه خود را در برنامه باز کنید.\n⌛ اعتبار تا {expires_at_jalali} ({days_left} روز)\n💬 پشتیبانی: {support}',
  'bot.service.link_rotated':
    '{icon:success} لینک اشتراک سرویس {serviceUsername} با موفقیت تغییر کرد.\nلینک قبلی دیگر قابل استفاده نیست. لطفاً لینک و فایل‌های جدید را در برنامه خود جایگزین کنید.\n\n{icon:link} لینک جدید:\n<code>{subscriptionUrl}</code>',
  'bot.service.back_to_card_button': '🔙 بازگشت به مشخصات سرویس',
  'bot.service.refresh_failed':
    'خواندن اطلاعات از سرور ممکن نشد. لطفاً کمی بعد دوباره امتحان کنید.',
  // Track 3 §1: the live panel check on opening a service card.
  'bot.service.panel_missing':
    'این سرویس در پنل پیدا نشد. اگر فکر می‌کنید اشتباه است با پشتیبانی تماس بگیرید.',
  'bot.service.last_updated': '{icon:time} آخرین به‌روزرسانی: {at}',
  'bot.service.support_button': '📨 تماس با پشتیبانی',
  'bot.service.files_partial':
    '{icon:warning} {failed} فرمت از فایل‌های اتصال آماده نشد. فایل‌های دیگر ارسال شدند.',
  'bot.service.files_unavailable':
    'فایل‌های اتصال این سرویس در حال حاضر در دسترس نیست. لطفاً کمی بعد دوباره امتحان کنید.',
  'bot.service.files_rate_limited':
    'فایل‌های اتصال به‌تازگی درخواست شده‌اند. لطفاً {seconds} ثانیه دیگر دوباره امتحان کنید.',
  // Says nothing about the old link on purpose: that it stops working is not proven
  // (OQ-RP-07), and templates.ts records why a sentence here must not imply it.
  'bot.service.rotate_ask':
    'برای این سرویس یک لینک اشتراک جدید ساخته می‌شود و باید آن را در برنامه‌های خود جایگزین کنید.\nپس از آن، تا {cooldownHours} ساعت نمی‌توانید دوباره لینک جدید بگیرید.\nادامه می‌دهید؟',
  'bot.service.rotate_confirm_button': 'بله، لینک جدید بساز',
  // R11 A4 — «فقط فایل، بدون لینک ساب»: none of these carries a link.
  'bot.service.delivered_files_only':
    '{icon:success} سرویس با موفقیت ایجاد شد\n\n{icon:user} نام کاربری سرویس: {serviceUsername}\n🌿 نام سرویس: {productName}\n{icon:location} لوکیشن: 🚀 {serviceLocation}\n⌛ مدت زمان: {durationDays}\n⏱ حجم سرویس: {trafficBytes}\n\n📂 فایل‌های اتصال شما در پیام‌های بعدی ارسال می‌شود. فایل مخصوص دستگاه خود را در برنامه باز کنید.\n\n🚶 شما می‌توانید شیوه اتصال را با فشردن دکمهٔ زیر و انتخاب سیستم‌عامل خود دریافت کنید.',
  'bot.service.delivered_words':
    '{icon:success} سرویس با موفقیت ایجاد شد\n\n{icon:user} نام کاربری سرویس: {serviceUsername}\n🌿 نام سرویس: {productName}\n{icon:location} لوکیشن: 🚀 {serviceLocation}\n⌛ مدت زمان: {durationDays}\n⏱ حجم سرویس: {trafficBytes}\n\n🔑 این سرویس با کلمات اتصال فعال می‌شود. برای دیدن آن‌ها «سرویس‌های من» را باز کنید، همین سرویس را انتخاب کنید و «کلمات اتصال» را بزنید.',
  'bot.service.words_renewed':
    '{icon:success} اتصال سرویس {serviceUsername} تغییر کرد.\nکلمات قبلی دیگر کار نمی‌کنند. کلمات جدید را از دکمهٔ «کلمات اتصال» بگیرید و در برنامه وارد کنید.',
  'bot.service.words_button': '🔑 کلمات اتصال',
  'bot.service.words':
    '🔑 کلمات اتصال سرویس {serviceUsername}:\n\n<code>{phrase}</code>\n\nدر برنامهٔ اتصال، گزینهٔ ورود با کلمات را بزنید و هر ده کلمه را به همین ترتیب وارد کنید.\nاین کلمات مثل رمز سرویس شماست؛ آن‌ها را برای کسی نفرستید. با تغییر لینک، این کلمات هم عوض می‌شوند.',
  'bot.service.words_unavailable':
    'الان نتوانستیم کلمات اتصال این سرویس را بگیریم. چند دقیقه دیگر دوباره امتحان کنید. اگر باز هم نشد به پشتیبانی پیام بدهید.',
  'bot.service.words_unavailable_link':
    'الان نتوانستیم کلمات اتصال این سرویس را بگیریم. چند دقیقه دیگر دوباره امتحان کنید یا از «لینک اشتراک» همین سرویس استفاده کنید.',
  'bot.service.files_renewed':
    '{icon:success} فایل‌های اتصال سرویس {serviceUsername} با موفقیت تغییر کرد.\nلطفاً فایل‌های جدید را که در پیام‌های بعدی ارسال می‌شود در برنامه خود جایگزین کنید.',
  // R11 A4 — «نوع بارکد»: the one-line captions when a panel shows both QRs.
  'bot.service.qr_caption_sublink': '📷 QR لینک اشتراک؛ آن را با برنامهٔ خود اسکن کنید.',
  'bot.service.qr_caption_singbox':
    '📷 QR مخصوص sing-box؛ با اسکن آن اشتراک در sing-box افزوده می‌شود.',
  'bot.service.files_new_button': '⚙️ دریافت فایل‌های جدید',
  'bot.service.files_new_ask':
    'برای این سرویس فایل‌های اتصال جدید ساخته می‌شود و باید آن را در برنامه‌های خود جایگزین کنید.\nپس از آن، تا {cooldownHours} ساعت نمی‌توانید دوباره فایل جدید بگیرید.\nادامه می‌دهید؟',
  'bot.service.files_new_confirm_button': 'بله، فایل‌های جدید بساز',
  'bot.service.files_new_cooldown':
    'شما به‌تازگی برای این سرویس فایل جدید گرفته‌اید.\nاز {availableAt} می‌توانید دوباره درخواست کنید.',
  'bot.service.rotate_cooldown':
    'شما به‌تازگی برای این سرویس لینک جدید گرفته‌اید.\nاز {availableAt} می‌توانید دوباره درخواست کنید.',
  'bot.service.provisioning':
    '{icon:service} سرویس شما در حال ساخته شدن است. نتیجه به شما اطلاع داده می‌شود.',
  // Deliberately does NOT invite a retry: `templates.ts` records that a retry after an
  // unknown outcome is how a duplicate account is created.
  /*
   * The six reminders.
   *
   * Each names the SERVICE, states the fact with the figures the reminder was raised
   * against, and gives the next step. The numbers are placeholders rather than words
   * because the thresholds are a tenant's settings now (CBR-003, CBR-011): a body that
   * said «سه روز» would be wrong the moment an operator configured five.
   *
   * The figures are a SNAPSHOT taken when the reminder was raised, not a value re-read
   * at send time, so the sentence cannot disagree with the threshold it names.
   */
  'bot.service.expiry_first':
    '{icon:warning} سرویس «{service}» تا {days} روز دیگر به پایان اعتبار می‌رسد (تاریخ: {expiresAt}).\n' +
    'برای جلوگیری از قطع شدن، از بخش «🛍 سرویس های من» تمدید کنید.',
  'bot.service.expiry_second':
    '{icon:warning} تنها {days} روز تا پایان اعتبار سرویس «{service}» مانده است (تاریخ: {expiresAt}).\n' +
    'برای جلوگیری از قطع شدن، همین حالا از بخش «🛍 سرویس های من» تمدید کنید.',
  'bot.service.expired':
    '{icon:inactive} اعتبار سرویس «{service}» در {expiresAt} به پایان رسید.\n' +
    'از بخش «🛍 سرویس های من» می‌توانید آن را تمدید کنید.',
  /* The usage templates show measured remaining traffic and the original allowance. */
  'bot.service.usage_first':
    '{icon:traffic} تنها {remainingTraffic} از حجم سرویس «{service}» باقی مانده است ({usedTraffic} از {totalTraffic} مصرف شده).\n' +
    'در صورت نیاز می‌توانید از بخش «🛍 سرویس های من» حجم اضافه کنید.',
  'bot.service.usage_second':
    '{icon:traffic} تنها {remainingTraffic} از حجم سرویس «{service}» باقی مانده است ({usedTraffic} از {totalTraffic} مصرف شده).\n' +
    'برای جلوگیری از قطع شدن، از بخش «🛍 سرویس های من» حجم اضافه کنید.',
  'bot.service.usage_final':
    '{icon:traffic} حجم سرویس «{service}» رو به پایان است: {remainingTraffic} باقی مانده ({usedTraffic} از {totalTraffic} مصرف شده).\n' +
    'از بخش «🛍 سرویس های من» می‌توانید حجم اضافه کنید.',
  /* WP-A9: the week-out warning and the day of expiry. */
  'bot.service.expiry_early':
    '{icon:warning} سرویس «{service}» تا {days} روز دیگر به پایان اعتبار می‌رسد (تاریخ: {expiresAt}).\n' +
    'می‌توانید از بخش «🛍 سرویس های من» آن را تمدید کنید.',
  // Not «امروز»: for a deadline just after local midnight this is sent before midnight.
  'bot.service.expiry_day':
    '{icon:warning} اعتبار سرویس «{service}» به‌زودی، در {expiresAt}، به پایان می‌رسد.\n' +
    'برای جلوگیری از قطع شدن، همین حالا از بخش «🛍 سرویس های من» تمدید کنید.',
  /* Round 10, D1: the two notices of automatic renewal. */
  'bot.service.auto_renew_funds_short':
    '{icon:warning} تمدید خودکار سرویس «{service}» انجام نشد، چون موجودی کیف پول برای مبلغ تمدید ({price}) کافی نیست.\n' +
    'مبلغی از حساب شما کسر نشده است. اگر پیش از پایان اعتبار ({expiresAt}) کیف پول را شارژ کنید، سرویس به‌طور خودکار تمدید می‌شود.',
  /* NEXA-OWNER-BATCH-1 PR-3: the one warning before an automatic deletion. */
  'bot.service.auto_delete_warning':
    '{icon:warning} سرویس «{service}» فردا حذف می‌شود؛ برای حفظ آن تمدید کنید.\n' +
    'زمان حذف: {deleteAt}',
  'bot.service.auto_renew_price_changed':
    '{icon:warning} تمدید خودکار سرویس «{service}» انجام نشد، چون مبلغ تمدید ({price}) از مبلغی که هنگام فعال‌سازی پذیرفته بودید ({consented}) بیشتر شده است.\n' +
    'مبلغی از حساب شما کسر نشده است. می‌توانید از بخش «🛍 سرویس های من» سرویس را تمدید کنید و تمدید خودکار را دوباره فعال کنید.',
  'bot.service.provision_delayed':
    'ساخت سرویس کامل نشد و موضوع به پشتیبانی اطلاع داده شد. لطفاً منتظر پیگیری بمانید.',
  'bot.service.renew_button': '💊 تمدید سرویس',
  'bot.service.add_traffic_button': '➕ خرید حجم اضافه',
  'bot.service.add_time_button': '⏳ خرید زمان اضافه',
  // WP-A5: extra users / devices, shown only where the panel can really raise the limit.
  'bot.service.add_devices_button': '👥 افزایش کاربر / دستگاه',
  'bot.service.devices_choice':
    '👥 تعداد کاربر / دستگاه مجاز فعلی این سرویس: {currentLimit}\n{icon:amount} قیمت هر کاربر اضافه: {unitPrice}\n➕ تا {remaining} کاربر دیگر قابل افزودن است.\n\nتعداد مورد نظر را انتخاب کنید:',
  'bot.service.devices_option': '➕ {quantity} کاربر — {price}',
  // WP-A6: location change, shown only where the panel can really move the account.
  'bot.service.change_location_button': '🌍 تغییر لوکیشن',
  'bot.service.location_choice':
    '{icon:location} تغییر لوکیشن سرویس\n\n📍 لوکیشن فعلی: {currentLocation}\n{locationRemaining}\n\nلوکیشن مقصد را انتخاب کنید:',
  // R11 B4: the line both screens above carry where a limit is set.
  'bot.service.location_remaining': '{icon:location} تغییر لوکیشن باقی‌مانده: {remaining} از {max}',
  'bot.service.location_option': '📍 {location} — {price}',
  'bot.service.location_option_free': '📍 {location} — رایگان',
  'bot.service.location_confirm_free':
    '{icon:location} تغییر لوکیشن سرویس\n\n📍 لوکیشن فعلی: {fromLocation}\n📍 لوکیشن جدید: {toLocation}\n{icon:amount} هزینه: رایگان\n\n{icon:info} ممکن است پس از تغییر لوکیشن، لینک یا اطلاعات اتصال سرویس تغییر کند. در این صورت اطلاعات جدید برای شما ارسال می‌شود.\n\nبرای انجام تغییر، دکمهٔ تأیید را بزنید.',
  'bot.service.location_confirm_button': '✅ تأیید تغییر لوکیشن',
  /*
   * Brief C4/C5.5: the request is QUEUED here (the provisioner runs it later), so the
   * message opens with the waiting marker, never the success one.
   */
  'bot.service.location_requested':
    '{icon:time} درخواست تغییر لوکیشن ثبت شد و در نوبت انجام روی سرور است؛ هنوز اعمال نشده است.\nنتیجه از طریق همین ربات به شما اطلاع داده می‌شود.',
  'bot.service.location_same': 'سرویس شما همین حالا در این لوکیشن است. تغییری انجام نشد.',
  'bot.service.location_cooldown':
    'لوکیشن این سرویس به‌تازگی تغییر کرده است. لطفاً بعداً دوباره تلاش کنید.',
  'bot.service.location_limit': 'تعداد مجاز تغییر لوکیشن این سرویس در این بازه به پایان رسیده است.',
  // ONE message for "no package is configured", "the plan behind this renewal was
  // withdrawn" and "this panel cannot do it". The customer's next step is the same for
  // all three, and naming which would tell them about an operator's configuration;
  // `templates.ts` records that the operational log carries the distinction.
  'bot.service.action_unavailable':
    '{icon:warning} این امکان در حال حاضر برای این سرویس در دسترس نیست.',
  'bot.service.action_not_allowed': '{icon:warning} وضعیت این سرویس اجازه‌ی این کار را نمی‌دهد.',
  'bot.service.action_in_progress':
    'یک درخواست قبلی برای این سرویس هنوز اعمال نشده است. چند لحظه بعد دوباره تلاش کنید.',
  'bot.service.addon_custom_button': '✏️ مقدار دلخواه',
  'bot.service.addon_both_button': '➕ حجم و زمان با هم',
  'bot.service.addon_ask_traffic':
    'چند گیگابایت حجم اضافه می‌خواهید؟\nاز {min} تا {max} گیگابایت.\nقیمت هر گیگابایت: {unitPrice}\n\nفقط عدد را بفرستید.',
  'bot.service.addon_ask_time':
    '{icon:traffic} حجم انتخاب‌شده: {trafficBytes}\nچند روز زمان اضافه می‌خواهید؟\nاز {min} تا {max} روز.\nقیمت هر روز: {unitPrice}\n\nفقط عدد را بفرستید.',
  'bot.service.addon_invalid_traffic':
    'این مقدار حجم قابل خرید نیست.\nیک عدد صحیح از {min} تا {max} گیگابایت بفرستید.\nقیمت هر گیگابایت: {unitPrice}',
  'bot.service.addon_invalid_time':
    'این تعداد روز قابل خرید نیست.\nیک عدد صحیح از {min} تا {max} روز بفرستید.\nقیمت هر روز: {unitPrice}',
  'bot.service.addon_choice': 'یکی از گزینه‌های زیر را انتخاب کنید:',
  'bot.service.addon_option': '{title} — {price}',
  'bot.service.action_quote':
    '{productTitle}\nحجم افزوده: {trafficBytes}\nمدت افزوده: {durationDays}\nمبلغ: {total}',
  'bot.service.action_confirm_button': 'تأیید و پرداخت',
  'bot.service.suspend_button': '❌ خاموش کردن سرویس',
  'bot.service.resume_button': '✅ روشن کردن سرویس',
  // B8: both directions of the switch ask first; nothing changes until the customer confirms.
  'bot.service.suspend_confirm':
    'آیا سرویس {serviceUsername} خاموش شود؟\nتا وقتی آن را دوباره روشن نکنید، اتصال برقرار نمی‌شود. اگر سرویس شما تاریخ اتمام دارد، زمان باقی‌ماندهٔ آن در این مدت هم سپری می‌شود و متوقف نمی‌شود.',
  'bot.service.resume_confirm': 'آیا سرویس {serviceUsername} دوباره روشن شود؟',
  'bot.service.suspend_confirm_button': '✅ بله، خاموش شود',
  'bot.service.resume_confirm_button': '✅ بله، روشن شود',
  'bot.service.toggle_cancel_button': '✖️ انصراف',
  'bot.service.terminate_button': 'حذف سرویس',
  'bot.service.terminate_confirm':
    'آیا از حذف «{productTitle}» مطمئن هستید؟ با تأیید، حساب شما روی سرور پاک می‌شود و این کار برگشت‌پذیر نیست.',
  'bot.service.terminate_confirm_button': 'بله، سرویس حذف شود',
  'bot.service.action_requested': 'درخواست شما ثبت شد و در حال اعمال روی سرور است.',
  // The counterparts to `action_requested`, sent by the notification lane once the
  // provisioner has an answer. `action_failed` deliberately carries no reason: a
  // provider failure is operational detail and belongs in the operations log.
  'bot.service.action_succeeded': '{icon:success} درخواست شما با موفقیت روی سرور اعمال شد.',
  'bot.service.action_failed':
    '{icon:error} درخواست شما اعمال نشد. لطفاً دوباره تلاش کنید یا با پشتیبانی تماس بگیرید.',
  // R2 (item 11): the dedicated renewal result, and what the paid renewal's message becomes.
  'bot.service.renewed':
    '{icon:success} سرویس شما با موفقیت تمدید شد\n\n{icon:user} نام کاربری: {username}\n{icon:time} مدت تمدید: {durationDays}\n{icon:traffic} حجم خریداری‌شده در تمدید: {renewedTraffic}\n{icon:date} تاریخ انقضای جدید: {expiresAt}\n{icon:invoice} کد پیگیری پرداخت: {reference}',
  'bot.service.renewed_details_button': '📊 مشخصات سرویس',
  // R5C-1 item 4: the receipt of a paid extra-traffic / extra-time package (the notification
  // lane edits the order's payment message into it) and the sentence it carries until then.
  'bot.service.addon_paid': '{icon:time} پرداخت شما ثبت شد؛ بسته در حال اعمال روی سرویس است…',
  'bot.service.addon_traffic_added':
    '{icon:success} حجم اضافه خریداری شد\n\n{icon:traffic} بسته: {title}\n{icon:traffic} حجم اضافه: {traffic}\n{icon:amount} مبلغ پرداختی: {price}\n{icon:wallet} موجودی کیف پول: {balanceBefore} ← {balanceAfter}\n{icon:invoice} کد پیگیری پرداخت: {reference}\n{icon:user} نام کاربری: {username}\n{icon:traffic} حجم کل جدید: {totalTraffic}\n{icon:invoice} کد پیگیری سفارش: {orderCode}',
  'bot.service.addon_time_added':
    '{icon:success} زمان اضافه خریداری شد\n\n{icon:time} بسته: {title}\n{icon:time} زمان اضافه: {durationDays}\n{icon:amount} مبلغ پرداختی: {price}\n{icon:wallet} موجودی کیف پول: {balanceBefore} ← {balanceAfter}\n{icon:invoice} کد پیگیری پرداخت: {reference}\n{icon:user} نام کاربری: {username}\n{icon:date} تاریخ انقضای جدید: {expiresAt}\n{icon:invoice} کد پیگیری سفارش: {orderCode}',
  'bot.service.renew_paid':
    '{icon:success} پرداخت تمدید ثبت شد؛ تمدید سرویس در حال انجام است و نتیجه در همین ربات به شما اعلام می‌شود.',
  'bot.service.capability_unsupported': 'این قابلیت برای سرویس شما در دسترس نیست.',
  /*
   * Round N, package D: the reseller monthly minimum. Informational only — nothing happens
   * to a reseller below it, so neither sentence threatens anything.
   */
  'bot.reseller.savings_short': '{percent} تخفیف',
  'bot.reseller.savings_breakdown':
    '{icon:wallet} قیمت اصلی: {listPrice}\n{icon:referral} تخفیف نمایندگی: {percent}\n{icon:amount} مبلغ تخفیف: {saved}\n{icon:success} قیمت نمایندگی: {resellerPrice}',
  'bot.reseller.minimum_reminder':
    '📊 یادآوری حداقل فروش ماهانه نمایندگی\n\n' +
    'تا پایان این ماه {days} روز باقی مانده است.\n' +
    'حداقل فروش ماهانه شما: {minimum}\n' +
    'فروش شما در این ماه تاکنون: {achievedSales}\n' +
    'مبلغ باقی‌مانده تا رسیدن به حداقل: {remainingSales}',
  'bot.reseller.expired':
    '{icon:warning} مهلت نمایندگی شما به پایان رسید و نمایندگی شما معلق شد.\n' +
    'از این پس خریدها با قیمت عادی انجام می‌شود. مبلغی از حساب شما کسر یا به آن اضافه نشده است.\n' +
    'برای تمدید نمایندگی با پشتیبانی تماس بگیرید.',
  'bot.reseller.minimum_achieved':
    '🎉 فروش شما در این ماه به حداقل فروش ماهانه نمایندگی رسید.\n\n' +
    'حداقل فروش ماهانه: {minimum}\n' +
    'فروش شما در این ماه: {achievedSales}',

  'bot.discount.applied': 'کد تخفیف {code} اعمال شد. مبلغ تخفیف: {amount}',
  // One message for every rejection reason, so the bot is not an oracle for guessing
  // codes. `templates.ts` records the reasoning.
  'bot.discount.limit': 'شما به سقف مجاز استفاده از این کد تخفیف رسیده‌اید.',
  'bot.discount.total': 'ظرفیت استفاده از این کد تخفیف تمام شده است.',
  'bot.discount.expired': 'مهلت استفاده از این کد تخفیف به پایان رسیده است.',
  'bot.discount.inactive': 'این کد تخفیف در حال حاضر فعال نیست.',
  'bot.discount.minimum': 'مبلغ خرید شما به حداقل لازم برای این تخفیف نرسیده است.',
  'bot.discount.ineligible': 'شما در حال حاضر شرایط استفاده از این تخفیف را ندارید.',
  'bot.discount.product': 'این تخفیف برای محصول یا دستهٔ انتخاب‌شده قابل استفاده نیست.',
  'bot.discount.purpose': 'این تخفیف برای این نوع خرید قابل استفاده نیست.',
  'bot.discount.rejected': 'این کد تخفیف قابل استفاده نیست.',
  'bot.discount.enter_button': '🏷 اعمال کد تخفیف',
  'bot.discount.remove_button': 'حذف کد تخفیف',
  'bot.discount.ask': 'کد تخفیف خود را ارسال کنید',
  'bot.discount.no_longer_valid':
    'تخفیف این سفارش دیگر معتبر نیست. هیچ مبلغی کسر نشده است. لطفاً سفارش را دوباره شروع کنید.',

  'bot.referral.invite':
    '{icon:referral} لینک دعوت شما:\n{referralLink}\n\nکد معرف: {referralCode}\nتعداد دوستانی که با لینک شما عضو شده‌اند: {referredCount}\n\nهر کسی که برای اولین بار با این لینک وارد ربات شود، برای همیشه زیرمجموعه شما ثبت می‌شود.',
  'bot.referral.button': '🎁 دعوت دوستان',
  'bot.referral.unconfigured': 'برنامه معرفی دوستان در حال حاضر فعال نیست.',

  'bot.trial.unavailable': '{icon:trial} در حال حاضر امکان دریافت سرویس تست برای شما وجود ندارد.',
  'bot.trial.issued':
    '{icon:trial} سرویس تست شما در حال ساخته شدن است. لینک اتصال به‌محض آماده شدن برایتان ارسال می‌شود.',
  'bot.trial.button': '🧪 دریافت سرویس تست',
  'bot.trial.choose_panel':
    '{icon:trial} سرویس تست را روی کدام سرور می‌خواهید؟ یکی را انتخاب کنید:',
  'bot.trial.panel_button': '{label} — {traffic} / {hours} ساعت',
  'bot.custom_service.button': '🛠 سرویس دلخواه',
  'bot.custom_service.back_button': '🔙 بازگشت به مکان‌ها',
  'bot.custom_service.locations': '📍 لوکیشن سرویس دلخواه خود را انتخاب کنید:',
  'bot.custom_service.ask_volume':
    '📍 لوکیشن: {location}\n\n📦 حجم مورد نظر خود را به گیگابایت بفرستید؛ حداکثر با دو رقم اعشار (مثلاً 10 یا 10.5).\n\n📏 حجم را بین {minGb} تا {maxGb} گیگابایت وارد کنید.',
  'bot.custom_service.invalid_volume':
    'حجم واردشده درست نیست. حجم را بین {minGb} تا {maxGb} گیگابایت وارد کنید (حداکثر دو رقم اعشار).',
  'bot.custom_service.ask_days':
    '📦 حجم: {volumeBytes}\n\n{icon:time} مدت مورد نظر خود را به روز بفرستید؛ یک عدد صحیح (مثلاً 30).\n\n📏 مدت را بین {minDays} تا {maxDays} روز وارد کنید.',
  'bot.custom_service.invalid_days':
    'مدت واردشده درست نیست. مدت را بین {minDays} تا {maxDays} روز وارد کنید (عدد صحیح).',
  'bot.custom_service.volume_unpriced':
    'برای این حجم قیمتی تعریف نشده است. حجم دیگری را امتحان کنید.',
  'bot.custom_service.days_unpriced':
    'برای این مدت قیمتی تعریف نشده است. مدت دیگری را امتحان کنید.',
  'bot.custom_service.unavailable':
    'سرویس دلخواه با این مشخصات در حال حاضر قابل خرید نیست. می‌توانید حجم یا مدت دیگری را امتحان کنید.',
  'bot.custom_service.not_extendable':
    'تمدید یا افزایش حجم و زمان برای سرویس دلخواه امکان‌پذیر نیست. می‌توانید یک سرویس دلخواه جدید خریداری کنید.',
  'bot.custom_service.terms_changed':
    'قیمت این سرویس دلخواه از زمان پیش‌فاکتور تغییر کرده است. مبلغی کسر نشد؛ لطفاً دوباره سفارش دهید تا قیمت فعلی را ببینید.',
  'bot.trial.not_delivered':
    '{icon:error} متأسفیم، سرویس آزمایشی شما ساخته نشد. این مورد جزو سهمیه سرویس آزمایشی شما حساب نمی‌شود.',
  /*
   * R5A item 4: the gateway approved after Nexa had told the customer the payment expired.
   * The owner's sentence, plus one line that keeps the order honest: the credit went to the
   * wallet and did not pay the order, which stays as it was (expired, or still awaiting payment).
   */
  'bot.payment.gateway_late_credited':
    '{icon:success} پرداخت شما با تأخیر تأیید شد و مبلغ {amount} به کیف پول شما اضافه شد.\n{icon:amount} موجودی فعلی: {balance}\n\nاین مبلغ به‌عنوان پرداخت سفارش ثبت نشده است؛ می‌توانید از موجودی کیف پول برای خرید استفاده کنید.\n\n\nکد پیگیری پرداخت: {reference}',
  /*
   * WP10 P3. True of both refund channels — the wallet and a transfer out of band — so it
   * names neither, and points at the one place a figure is shown.
   */
  'bot.refund.completed':
    'بازپرداخت شما انجام شد. اگر مبلغ به کیف پول بازگشته باشد، موجودی جدید را در «🏦 کیف پول + شارژ» ببینید.',

  /*
   * Customer UX completion — the owner's approved defaults, verbatim
   * (docs/customer-ux-completion-audit.md). A line whose only placeholders are
   * optional and absent is dropped by the renderer, which is what lets these bodies
   * carry the approved lines exactly as written.
   */
  'bot.service.delivered':
    '{icon:success} سرویس با موفقیت ایجاد شد\n\n{icon:user} نام کاربری سرویس: {serviceUsername}\n🌿 نام سرویس: {productName}\n{icon:location} لوکیشن: 🚀 {serviceLocation}\n⌛ مدت زمان: {durationDays}\n⏱ حجم سرویس: {trafficBytes}\n\nلینک اتصال:\n<code>{subscriptionUrl}</code>\n\n🚶 شما می‌توانید شیوه اتصال را با فشردن دکمهٔ زیر و انتخاب سیستم‌عامل خود دریافت کنید.',
  'bot.service.delivered_qr_caption':
    '📷 کد QR لینک اتصال شما. جزئیات سرویس در پیام بعدی آمده است.',
  'bot.service.link_qr_caption': '📷 کد QR همین لینک اتصال؛ آن را با برنامهٔ خود اسکن کنید.',
  'bot.service.delivery_tutorial': '{text}',
  'bot.service.tutorial_button': '📚 مشاهده آموزش استفاده',
  'bot.service.connected_button': '🥰 وصل شدم',
  'bot.service.problem_button': '😐 مشکل دارم',
  'bot.service.connected_ack':
    '🥰 عالی! از استفادهٔ شما سپاسگزاریم. هر زمان مشکلی داشتید از بخش «☎️ پشتیبانی» کمک بگیرید.',
  'bot.tutorial.choose': '📚 سیستم عامل خود را انتخاب کنید:',
  'bot.tutorial.android_button': '🤖 اندروید',
  'bot.tutorial.ios_button': '🍎 آیفون (iOS)',
  'bot.tutorial.windows_button': '🪟 ویندوز',
  'bot.tutorial.macos_button': '💻 مک',
  'bot.tutorial.linux_button': '🐧 لینوکس',
  // Short and neutral, on purpose: no copy was supplied for the guides, so each default
  // says only what is true of every v2ray-compatible client and points at support. The
  // operator rewrites them from Content for the apps they actually recommend.
  'bot.tutorial.android':
    '🤖 اتصال در اندروید\n\n1. یک برنامهٔ سازگار با v2ray را از فروشگاه نصب کنید.\n2. لینک اشتراک خود را کپی کنید و در برنامه گزینهٔ افزودن از کلیپ‌بورد (Import) را بزنید.\n3. اشتراک را به‌روزرسانی کنید و یکی از سرورها را انتخاب و متصل شوید.\n\nاگر با مشکلی روبه‌رو شدید، از بخش «☎️ پشتیبانی» کمک بگیرید.',
  'bot.tutorial.ios':
    '🍎 اتصال در آیفون\n\n1. یک برنامهٔ سازگار با v2ray را از App Store نصب کنید.\n2. لینک اشتراک خود را کپی کنید و در برنامه آن را به‌عنوان اشتراک (Subscription) اضافه کنید.\n3. اشتراک را به‌روزرسانی کنید و یکی از سرورها را انتخاب و متصل شوید.\n\nاگر با مشکلی روبه‌رو شدید، از بخش «☎️ پشتیبانی» کمک بگیرید.',
  'bot.tutorial.windows':
    '🪟 اتصال در ویندوز\n\n1. یک برنامهٔ سازگار با v2ray را دانلود و اجرا کنید.\n2. لینک اشتراک خود را کپی کنید و در برنامه آن را به‌عنوان اشتراک اضافه کنید.\n3. اشتراک را به‌روزرسانی کنید و یکی از سرورها را انتخاب و متصل شوید.\n\nاگر با مشکلی روبه‌رو شدید، از بخش «☎️ پشتیبانی» کمک بگیرید.',
  'bot.tutorial.macos':
    '💻 اتصال در مک\n\n1. یک برنامهٔ سازگار با v2ray را نصب کنید.\n2. لینک اشتراک خود را کپی کنید و در برنامه آن را به‌عنوان اشتراک اضافه کنید.\n3. اشتراک را به‌روزرسانی کنید و یکی از سرورها را انتخاب و متصل شوید.\n\nاگر با مشکلی روبه‌رو شدید، از بخش «☎️ پشتیبانی» کمک بگیرید.',
  'bot.tutorial.linux':
    '🐧 اتصال در لینوکس\n\n1. یک کلاینت سازگار با v2ray را نصب کنید.\n2. لینک اشتراک خود را کپی کنید و در برنامه آن را به‌عنوان اشتراک اضافه کنید.\n3. اشتراک را به‌روزرسانی کنید و یکی از سرورها را انتخاب و متصل شوید.\n\nاگر با مشکلی روبه‌رو شدید، از بخش «☎️ پشتیبانی» کمک بگیرید.',
  // WP-A10: app downloads and connection guides. No app, store or link is named: the
  // entries are the operator's, and the defaults below say only what is true of all.
  'bot.command.apps': 'دانلود برنامه و آموزش اتصال',
  'bot.menu.apps': '📚 آموزش',
  'bot.tutorial.other_button': '🧩 سایر',
  'bot.apps.platform':
    '📲 برنامه‌های پیشنهادی برای این سیستم عامل:\n\nبرای دیدن لینک دانلود و آموزش اتصال، یکی از برنامه‌های زیر را انتخاب کنید.',
  'bot.apps.platform_empty':
    'برای این بخش فعلاً برنامه‌ای معرفی نشده است. سیستم عامل دیگری را انتخاب کنید یا از بخش «☎️ پشتیبانی» کمک بگیرید.',
  'bot.apps.detail': '{app}\n\n📖 آموزش اتصال:\n{guide}',
  'bot.apps.detail_files':
    '{app}\n\n📖 آموزش اتصال:\n{guide}\n\n📁 این برنامه فایل‌های اتصال را هم می‌پذیرد. فایل‌ها را با دکمهٔ «📁 دریافت فایل‌های اتصال» در صفحهٔ سرویس خود دریافت کنید.',
  'bot.apps.download_button': '📥 دانلود',
  'bot.apps.alternative_button': '🔗 لینک جایگزین',
  'bot.apps.help_button': '🎬 ویدیو و راهنمای بیشتر',
  'bot.apps.back_button': '🔙 بازگشت به فهرست برنامه‌ها',
  'bot.apps.platforms_button': '🔙 انتخاب سیستم عامل دیگر',
  'bot.apps.not_found':
    'این برنامه دیگر در فهرست نیست. از فهرست برنامه‌ها یکی دیگر را انتخاب کنید.',
  'bot.menu.main_button': '🏠 بازگشت به منوی اصلی',
  'bot.faq.heading': '💡 سوالات متداول ⁉️',
  'bot.faq.item': '{number} {question}\n\n{icon:success} {answer}',
  'bot.faq.footer': '💡 در صورتی که جواب سوالتون رو نگرفتید میتونید به «☎️ پشتیبانی» مراجعه کنید.',
  'bot.faq.default_1_question':
    'فیلترشکن شما آیپی ثابته؟ میتونم برای صرافی های ارز دیجیتال استفاده کنم؟',
  'bot.faq.default_1_answer':
    'به دلیل وضعیت نت و محدودیت های کشور سرویس ما مناسب ترید نیست و فقط لوکیشن‌ ثابته.',
  'bot.faq.default_2_question': 'اگه قبل از منقضی شدن اکانت، تمدیدش کنم روزهای باقی مانده می سوزد؟',
  'bot.faq.default_2_answer':
    'خیر، روزهای باقیمونده اکانت موقع تمدید حساب میشن و اگه مثلا 5 روز قبل از منقضی شدن اکانت 1 ماهه خودتون اون رو تمدید کنید 5 روز باقیمونده + 30 روز تمدید میشه.',
  'bot.faq.default_3_question': 'اگه به یک اکانت بیشتر از حد مجاز متصل شیم چه اتفاقی میافته؟',
  'bot.faq.default_3_answer': 'در این صورت حجم سرویس شما زود تمام خواهد شد.',
  'bot.faq.default_4_question': 'فیلترشکن شما از چه نوعیه؟',
  'bot.faq.default_4_answer':
    'سرویس‌های ما بر پایهٔ v2ray هستند و از چند پروتکل پشتیبانی می‌کنند تا در زمان اختلال اینترنت هم گزینهٔ اتصال داشته باشید.',
  'bot.faq.default_5_question': 'فیلترشکن از کدوم کشور است؟',
  'bot.faq.default_5_answer':
    'لوکیشن سرویس شما پس از خرید در کارت سرویس نمایش داده می‌شود. برای اطلاع از لوکیشن‌های هر محصول پیش از خرید، توضیحات محصول را ببینید یا از پشتیبانی بپرسید.',
  'bot.faq.default_6_question': 'چطور باید از این فیلترشکن استفاده کنم؟',
  'bot.faq.default_6_answer': 'برای آموزش استفاده از برنامه، روی دکمه «📚 آموزش» بزنید.',
  'bot.faq.default_7_question': 'فیلترشکن وصل نمیشه، چیکار کنم؟',
  'bot.faq.default_7_answer': 'به همراه یک عکس از پیغام خطایی که میگیرید به پشتیبانی مراجعه کنید.',
  'bot.faq.default_8_question': 'فیلترشکن شما تضمینی هست که همیشه مواقع متصل بشه؟',
  'bot.faq.default_8_answer':
    'به دلیل قابل پیش‌بینی نبودن وضعیت نت کشور، امکان دادن تضمین نیست فقط می‌تونیم تضمین کنیم که تمام تلاشمون رو برای ارائه سرویس هر چه بهتر انجام بدیم.',
  'bot.faq.default_9_question': 'امکان بازگشت وجه دارید؟',
  'bot.faq.default_9_answer':
    'اگر مشکل سرویس از سمت ما برطرف نشود، امکان درخواست بازگشت وجه وجود دارد؛ پس از بررسی، مبلغ تأییدشده به کیف پول شما در ربات واریز می‌شود.',
  'bot.faq.page': '{content}',
  'bot.support.contact_button': '📨 ارسال پیام به پشتیبانی',
  'bot.support.contact': '{icon:support} برای ارتباط با پشتیبانی روی دکمهٔ زیر بزنید.',
  'bot.support.unconfigured': 'در حال حاضر راه ارتباطی با پشتیبانی تنظیم نشده است.',
  /* Brief C2.6: the «شما» form every other customer text uses, and no promised time. */
  'bot.support.handoff_notice':
    'پیام شما برای بررسی بیشتر به پشتیبان ارجاع شد و پاسخ در همین گفتگو داده می‌شود. لطفاً گفتگو را همین‌جا ادامه دهید؛ نیازی به ارسال دوبارهٔ پیام نیست.',
  /* Phase 4 PR-1: an unlinked Business customer asked about their own service. */
  'bot.support.ai_link_account':
    'برای دیدن سرویس، حجم، تاریخ پایان یا لینک اشتراک خودتان، لطفاً وارد ربات شوید؛ همهٔ این اطلاعات آنجا برایتان نمایش داده می‌شود:\n{botLink}',
  /* Phase 4 PR-3: the support AI's tools, deep links, check-before-handoff and buttons. */
  'bot.support.ai_subscription_link':
    '{icon:link} لینک اشتراک سرویس {service}:\n{link}\n\nاین لینک را در برنامهٔ اتصال وارد کنید. لطفاً آن را در اختیار کس دیگری نگذارید.',
  'bot.support.ai_choose_subscription':
    'سرویس موردنظرتان را در بخش «سرویس‌های من» انتخاب کنید تا اشتراک همان سرویس را ببینید.',
  'bot.support.ai_diagnostic_choose':
    'در بخش «سرویس‌های من» نام سرویس دارای مشکل را ببینید و همان نام را اینجا با عبارت «نام سرویس» بفرستید. پیوند یا فایل اتصال را نفرستید.',
  'bot.support.ai_diagnostic_platform': 'از چه دستگاه و سیستم‌عاملی استفاده می‌کنید؟',
  'bot.support.ai_diagnostic_app': 'نام برنامه‌ای که با آن وصل می‌شوید چیست؟',
  'bot.support.ai_diagnostic_symptom':
    'هنگام اتصال چه اتفاقی می‌افتد؟ مثلاً وصل نمی‌شود، وصل می‌شود ولی اینترنت ندارید، یا مدام قطع می‌شود؟',
  'bot.support.ai_diagnostic_error':
    'متن دقیق خطایی را که در برنامه می‌بینید بفرستید. نام کاربری، رمز و پیوند اتصال را حذف کنید.',
  'bot.support.ai_diagnostic_expired':
    'مدت سرویس انتخاب‌شده به پایان رسیده است. برای دیدن گزینه‌های تمدید، آن را در «سرویس‌های من» باز کنید.',
  'bot.support.ai_diagnostic_exhausted':
    'حجم سرویس انتخاب‌شده تمام شده است. برای دیدن گزینه‌های موجود، آن را در «سرویس‌های من» باز کنید.',
  'bot.support.ai_diagnostic_pending':
    'سرویس انتخاب‌شده هنوز در حال آماده‌سازی است. زمان تکمیل آن مشخص نیست.',
  'bot.support.ai_diagnostic_account_unverified':
    'وضعیت فعلی سرویس برای راهنمایی اتصال مشخص نیست و به بررسی پشتیبان نیاز دارد.',
  'bot.support.ai_files_in_bot':
    'فایل‌های اتصال سرویس {service} فقط از داخل ربات دریافت می‌شوند. با دکمهٔ زیر سرویس را در ربات باز کنید و «فایل‌ها» را بزنید.',
  'bot.support.ai_payment_provisioning_pending': 'سرویس این سفارش هنوز در صف آماده‌سازی است.',
  'bot.support.ai_payment_provisioning_unreconciled':
    'نتیجهٔ آماده‌سازی این سرویس هنوز مشخص نیست و به بررسی پشتیبانی نیاز دارد.',
  'bot.support.ai_payment_purchase_details':
    'مشخصات خرید ثبت‌شده: {plan}، حجم {traffic}، مدت {validity}.',
  'bot.support.ai_payment_refund_status': 'بازپرداخت ثبت‌شده در نکسا: {amount} — {state}.',
  'bot.support.ai_payment_refund_none': 'برای این پرداخت، بازپرداختی در نکسا ثبت نشده است.',
  'bot.support.ai_payment_refund_review': 'پشتیبانی اثر وضعیت بازپرداخت را بر سرویس بررسی می‌کند.',
  'bot.support.ai_payment_status_line': '• کد پیگیری {code} — {amount} — {route}: {state}',
  'bot.support.ai_followup_invite': 'حتماً، لطفاً سؤال بعدی‌تان را همین‌جا بپرسید.',
  'bot.support.ai_payment_review_estimate':
    'زمان معمول بررسی رسید پس از ثبت آن در درگاه حدود {minutes} دقیقه است. این زمان تقریبی است و زمان تأیید پرداخت را تضمین نمی‌کند.',
  'bot.support.ai_payment_review_exceeded':
    'زمان تقریبی بررسی رسید گذشته و وضعیت پرداخت هنوز در انتظار بررسی است.',
  'bot.support.ai_payment_status_none': 'در دو هفتهٔ گذشته پرداختی برای حساب شما ثبت نشده است.',
  'bot.support.ai_payment_under_review':
    'پرداخت شما با کد پیگیری {code} به مبلغ {amount} در مسیر {route} ثبت شده و در حال بررسی است. نتیجهٔ بررسی را همکاران پشتیبانی در همین گفتگو اطلاع می‌دهند؛ نیازی به ارسال دوبارهٔ پیام نیست.',
  'bot.support.ai_payment_delivered':
    'پرداخت شما با کد پیگیری {code} تأیید شده و سرویس {service} برایتان ساخته شده است. اطلاعات اتصال آن در ادامه است:',
  'bot.support.ai_payment_provisioned_status':
    'پرداخت شما با کد پیگیری {code} تأیید شده و سرویس {service} برایتان ساخته شده است.',
  'bot.support.ai_payment_telegram_delivery_confirmed':
    'ارسال قبلی اطلاعات این سرویس در تلگرام ثبت شده است.',
  'bot.support.ai_payment_settled_pending':
    'پرداخت شما با کد پیگیری {code} به مبلغ {amount} تأیید شده است. وضعیت سرویس آن را همکاران پشتیبانی بررسی می‌کنند و در همین گفتگو اطلاع می‌دهند.',
  'bot.support.ai_payment_not_found':
    'برای مشخص شدن پرداخت، لطفاً کد پیگیری پرداخت در ربات یا مبلغ و زمان تقریبی پرداخت را بفرستید.',
  'bot.support.ai_payment_older_choices':
    'برای دیدن موارد بیشتر، عبارت «پرداخت‌های قدیمی‌تر» را همین‌جا بفرستید.',
  'bot.support.ai_payment_unlinked':
    'برای بررسی پرداخت، حساب شما در ربات لازم است:\n{botLink}\nپیام شما برای بررسی به همکاران پشتیبانی هم ارجاع شد و پاسخ در همین گفتگو داده می‌شود.',
  'bot.support.ai_unsupported_content':
    'متأسفانه امکان شنیدن پیام صوتی یا باز کردن این نوع فایل را ندارم. لطفاً سؤالتان را به‌صورت متن بنویسید تا راهنمایی‌تان کنم.',
  'bot.support.ai_label': '🤖 پاسخ هوش مصنوعی',
  'bot.support.ai_feedback_question': 'مشکل حل شد؟',
  'bot.support.ai_feedback_thanks': 'ممنون از بازخوردتان 🙏',
  'bot.support.ai_feedback_handoff': 'پیام شما به همکاران پشتیبانی ارجاع شد.',
  'bot.support.ai_human_requested': 'گفتگو به پشتیبان انسانی سپرده شد.',
  'bot.support.ai_incident_service':
    'اتصال کدام سرویس را بررسی کنیم؟ فقط نام موقعیت آن را بفرمایید.',
  'bot.support.ai_incident_network': 'از اینترنت کدام اپراتور استفاده می‌کنید؟',
  'bot.support.ai_incident_app': 'با کدام برنامه وصل می‌شوید؟',
  'bot.support.ai_incident_os': 'سیستم‌عامل دستگاهتان چیست؟',
  'bot.support.ai_incident_gateway': 'در کدام روش پرداخت مشکل دارید؟',
  'bot.support.ai_incident_active':
    'برای این سرویس اختلال اتصال گزارش شده است. زمان قطعی رفع مشخص نیست.',
  'bot.support.ai_incident_overdue':
    'برای این سرویس قبلاً اختلال گزارش شده، اما وضعیت فعلی هنوز تأیید نشده. لطفاً فعلاً تنظیمات رو تغییر ندید.',
  'bot.support.ai_incident_ask_both': 'با چه برنامه‌ای وصل می‌شید و چه خطایی می‌بینید؟',
  'bot.support.ai_incident_ask_app': 'با چه برنامه‌ای وصل می‌شید؟',
  'bot.support.ai_incident_ask_error': 'چه خطایی می‌بینید؟',
  'bot.support.ai_incident_followup':
    'اختلالی که دربارهٔ آن پیام داده بودید رفع شده است. لطفاً یک بار دوباره وصل شوید. اگر هنوز مشکل دارید همین‌جا بنویسید.',
  'bot.support.ai_incident_optout': 'اگر نمی‌خواهید پیام پیگیری اختلال بگیرید، بنویسید «خبر نده».',
  'bot.support.ai_incident_optout_done': 'باشه. دیگر پیام پیگیری اختلال برای شما فرستاده نمی‌شود.',
  'bot.support.emergency_granted':
    'شارژ اضطراری سرویس شما فعال شد. این شارژ محدود است و فقط یک بار داده می‌شود. اشتراک را در برنامه به‌روزرسانی کنید و دوباره وصل شوید. برای ادامهٔ استفاده، سرویس را از «سرویس‌های من» در ربات فروشگاه تمدید کنید.',
  'bot.support.emergency_used':
    'شارژ اضطراری برای این سرویس در دسترس نیست. برای وصل شدن، سرویس را از «سرویس‌های من» در ربات فروشگاه تمدید کنید.',
  'bot.support.ai_incident_gateway_active':
    'درگاه مربوط به این فاکتور با اختلال روبه‌رو است. لطفاً پرداخت را تکرار نکنید.',
  'bot.support.ai_incident_gateway_resolved':
    'اختلال گزارش‌شدهٔ درگاه رفع شده است. این خبر تأیید پرداخت شما نیست. بدون پرداخت دوباره، وضعیت فاکتور را بررسی کنید.',
  'bot.support.ai_incident_resolved_error':
    'اختلال گزارش‌شده برای این سرویس رفع شده است. متأسفم که هنوز متصل نیستید. لطفاً فقط متن خطای فعلی را بدون لینک یا اطلاعات خصوصی بفرستید.',
  'bot.support.ai_incident_resolved_os':
    'اختلال گزارش‌شده برای این سرویس رفع شده است. متأسفم که هنوز متصل نیستید. سیستم‌عامل دستگاهتان چیست؟',
  'bot.support.ai_incident_resolved_app':
    'اختلال گزارش‌شده برای این سرویس رفع شده است. متأسفم که هنوز متصل نیستید. با کدام برنامه وصل می‌شوید؟',
  'bot.support.ai_incident_resolved_network':
    'اختلال گزارش‌شده برای این سرویس رفع شده است. متأسفم که هنوز متصل نیستید. از اینترنت کدام اپراتور استفاده می‌کنید؟',
  'bot.support.ai_incident_resolved_retry':
    'اختلال گزارش‌شده برای این سرویس رفع شده است. متأسفم که هنوز متصل نیستید. آیا با اینترنت دیگری هم همین خطا را می‌بینید؟',
  'bot.support.ai_callback_stale':
    'نتیجهٔ این درخواست تأیید نشد. برای کمک، «پشتیبان می‌خوام» را بنویسید یا در ربات تیکت بدهید.',
  'bot.support.ai_button_human': '{icon:user} گفت‌وگو با پشتیبان',
  'bot.support.ai_button_yes': '👍',
  'bot.support.ai_button_no': '👎',
  'bot.support.ai_button_buy': '{icon:purchase} خرید سرویس در ربات',
  'bot.support.ai_button_renew': '💊 تمدید سرویس در ربات',
  'bot.support.ai_button_add_traffic': '➕ خرید حجم اضافه در ربات',
  'bot.support.ai_button_add_time': '{icon:time} خرید زمان اضافه در ربات',
  'bot.support.ai_button_change_location': '{icon:location} تغییر لوکیشن در ربات',
  'bot.support.ai_button_trial': '{icon:trial} دریافت سرویس تست در ربات',
  'bot.support.ai_button_rotate': '⚙️ تغییر لینک در ربات',
  'bot.support.ai_button_topup': '{icon:wallet} شارژ کیف پول در ربات',
  'bot.support.ai_button_service_in_bot': '📄 باز کردن سرویس در ربات',
  'bot.support.ai_button_open_bot': '🤖 ورود به ربات',
  'bot.order.preinvoice':
    '{icon:invoice} پیش‌فاکتور\n🔖 کد سفارش: {orderCode}\n\n{icon:service} سرویس: {productName}\n{icon:user} نام کاربری: {serviceUsername}\n{icon:date} مدت: {durationDays}\n{icon:traffic} حجم: {trafficBytes}\n➕ حجم افزوده: {addedTrafficBytes}\n{customBlock}\n{devicesBlock}\n{locationChangeBlock}\n{discountLine}\n{cashbackLine}\n{icon:amount} مبلغ سفارش: {total}\n\n{description}\n\n{icon:wallet} موجودی کیف پول: {walletBalance}\n\n{icon:purchase} سفارش شما آماده پرداخت است؛ روش پرداخت را با دکمه‌های زیر انتخاب کنید. اگر روشی کارمزد داشته باشد، کارمزد و مبلغ قابل پرداخت در فاکتور همان روش جداگانه نمایش داده می‌شود.',
  'bot.order.preinvoice_custom':
    '🛠 سرویس دلخواه\n📍 لوکیشن: {location}\n📦 حجم: {volumeBytes} × {pricePerGb} = {volumePrice}\n{icon:time} مدت: {durationDays} × {pricePerDay} = {timePrice}',
  'bot.order.preinvoice_devices':
    '👥 افزایش کاربر / دستگاه: {quantity} × {unitPrice}\n🔢 تعداد مجاز: {currentLimit} ← {targetLimit}',
  'bot.order.preinvoice_location_change':
    '{icon:location} تغییر لوکیشن: {fromLocation} ← {toLocation}\n{icon:info} ممکن است پس از تغییر لوکیشن، لینک یا اطلاعات اتصال سرویس تغییر کند. در این صورت اطلاعات جدید برای شما ارسال می‌شود.',
  'bot.order.preinvoice_locations': '{icon:location} لوکیشن‌های محصول:\n{lines}',
  'bot.order.preinvoice_features': '{lines}',
  'bot.order.preinvoice_discount_line': '🏷 تخفیف: {discount} (قیمت پیش از تخفیف: {subtotal})',
  'bot.order.preinvoice_personal_discount_line':
    '🏷 تخفیف شخصی شما ({percent}٪): {discount} (قیمت پیش از تخفیف: {subtotal})',
  'bot.pricing.personal_discount_tag': 'تخفیف شخصی {percent}٪',
  'bot.pricing.personal_discount_button_suffix': '({percent}٪ تخفیف)',
  'bot.order.preinvoice_cashback_line': '{icon:referral} کش‌بک این سفارش پس از تحویل: {cashback}',
  'bot.payment.gateway_button': '💳 پرداخت با درگاه',
  'bot.payment.gateway_choose': '{icon:payment} درگاه پرداخت خود را انتخاب کنید:',
  'bot.payment.route_name_manual_transfer': 'کارت به کارت',
  'bot.payment.route_name_tonpays': 'درگاه پرداخت تون پی وبسایت',
  'bot.payment.route_name_tonpays_telegram': 'درگاه پرداخت تون پی تلگرام',
  'bot.payment.route_name_tonpays_v2': 'درگاه پرداخت تون‌پیز نسخهٔ ۲',
  'bot.payment.route_name_nowpayments': 'پرداخت با ارز دیجیتال',
  'bot.payment.tonpays_web_pay_button': '🌐 پرداخت در سایت تون‌پیز',
  'bot.payment.tonpays_bot_pay_button': '💳 پرداخت در ربات تون‌پیز',
  'bot.payment.nowpayments_pay_button': '💳 پرداخت با ارز دیجیتال',
  'bot.payment.nowpayments_in_review':
    '🕓 پرداخت ارز دیجیتال شما دریافت شده و در انتظار تأیید شبکه است.\n\n{icon:amount} مبلغ قابل پرداخت: {payable}\n{icon:time} پایان مهلت تأیید: {reviewUntil}\n\nلطفاً دوباره پرداخت نکنید. نتیجه پس از تأیید نهایی درگاه در همین پیام نمایش داده می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.nowpayments_review_unresolved':
    'پرداخت ارز دیجیتال شما نیاز به بررسی دارد؛ مبلغ دریافتی با فاکتور مطابقت ندارد یا تأیید نهایی آن هنوز قطعی نشده است. پرداخت شما ناموفق اعلام نشده و توسط پشتیبانی پیگیری می‌شود.\nتا روشن شدن نتیجه، از این پرداخت مبلغی به کیف پول شما واریز نشده و سفارشی با آن پرداخت نشده است.\n\nلطفاً دوباره پرداخت نکنید؛ پس از روشن شدن نتیجه به شما اطلاع داده می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.route_name_centralpay': 'پرداخت با CentralPay',
  'bot.payment.centralpay_pay_button': '💳 پرداخت با CentralPay',
  'bot.payment.centralpay_review_unresolved':
    'پرداخت شما از طریق CentralPay نیاز به بررسی دارد؛ اطلاعات تأیید درگاه با این پرداخت مطابقت ندارد. پرداخت شما ناموفق اعلام نشده و توسط پشتیبانی پیگیری می‌شود.\nتا روشن شدن نتیجه، از این پرداخت مبلغی به کیف پول شما واریز نشده و سفارشی با آن پرداخت نشده است.\n\nلطفاً دوباره پرداخت نکنید؛ پس از روشن شدن نتیجه به شما اطلاع داده می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.route_name_tetrapay': 'درگاه تتراپی',
  'bot.payment.tetrapay_review_unresolved':
    'پرداخت شما از طریق تتراپی نیاز به بررسی دارد؛ اطلاعات تأیید درگاه (مبلغ یا شناسهٔ سفارش) با این پرداخت مطابقت ندارد. پرداخت شما ناموفق اعلام نشده و توسط پشتیبانی پیگیری می‌شود.\nتا روشن شدن نتیجه، از این پرداخت مبلغی به کیف پول شما واریز نشده و سفارشی با آن پرداخت نشده است.\n\nلطفاً دوباره پرداخت نکنید؛ پس از روشن شدن نتیجه به شما اطلاع داده می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tetrapay_daily_limit':
    'سقف پرداخت روزانهٔ درگاه تتراپی پر شده است و این روش تا ساعت ۰۰:۰۰ به وقت تهران در دسترس نیست. از این پرداخت مبلغی ثبت نشده است؛ لطفاً روش پرداخت دیگری را انتخاب کنید یا فردا دوباره تلاش کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tetrapay_amount_out_of_range':
    'مبلغ این پرداخت در محدودهٔ مجاز درگاه تتراپی نیست و از آن مبلغی ثبت نشده است.\nحداقل مبلغ مجاز: {min}\nحداکثر مبلغ مجاز: {max}\n\nلطفاً مبلغ دیگری را انتخاب کنید یا روش پرداخت دیگری را امتحان کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.route_name_rialit': 'درگاه ریالیت',
  'bot.payment.rialit_review_unresolved':
    'پرداخت شما از طریق ریالیت نیاز به بررسی دارد؛ اطلاعات استعلام درگاه (مبلغ یا شناسهٔ سفارش) با این پرداخت مطابقت ندارد. پرداخت شما ناموفق اعلام نشده و توسط پشتیبانی پیگیری می‌شود.\nتا روشن شدن نتیجه، از این پرداخت مبلغی به کیف پول شما واریز نشده و سفارشی با آن پرداخت نشده است.\n\nلطفاً دوباره پرداخت نکنید؛ پس از روشن شدن نتیجه به شما اطلاع داده می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.rialit_amount_out_of_range':
    'مبلغ قابل پرداخت (همراه با کارمزد درگاه، اگر باشد) در محدودهٔ مجاز درگاه ریالیت نیست؛ پرداختی ساخته نشد و مبلغی از شما کسر نشده است.\nحداقل مبلغ مجاز: {min}\nحداکثر مبلغ مجاز: {max}\n\nلطفاً مبلغ دیگری را انتخاب کنید یا روش پرداخت دیگری را امتحان کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.rialit_misconfigured':
    'درگاه ریالیت در حال حاضر درست تنظیم نشده است و برای جلوگیری از دریافت کارمزد دوباره یا مبلغ نادرست از شما، لینک پرداخت نمایش داده نشد. از این پرداخت مبلغی کسر نشده است.\n\nلطفاً روش پرداخت دیگری را انتخاب کنید یا کمی بعد دوباره تلاش کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.route_name_custom': 'درگاه پرداخت',
  'bot.payment.route_name_telegram_stars': '⭐ تلگرام استارز',
  'bot.payment.stars_invoice_order':
    '{icon:invoice} فاکتور پرداخت با تلگرام استارز\n\n{icon:amount} مبلغ قابل پرداخت: {payable}\n⭐ مبلغ به استارز: {stars} استارز\n{icon:time} مهلت پرداخت: {expiresAt}\n\nفاکتور استارز در پیام بعدی برای شما ارسال می‌شود. پرداخت شما فقط پس از تأیید تلگرام ثبت می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.stars_invoice_order_fee':
    '{icon:invoice} فاکتور پرداخت با تلگرام استارز\n\n{icon:purchase} مبلغ سفارش: {principal}\n{icon:payment} کارمزد درگاه: {fee}\n{icon:amount} مبلغ قابل پرداخت: {payable}\n⭐ مبلغ به استارز: {stars} استارز\n{icon:time} مهلت پرداخت: {expiresAt}\n\nفاکتور استارز در پیام بعدی برای شما ارسال می‌شود. پرداخت شما فقط پس از تأیید تلگرام ثبت می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.stars_invoice_topup':
    '{icon:invoice} فاکتور شارژ کیف پول با تلگرام استارز\n\n{icon:wallet} مبلغ شارژ: {payable}\n⭐ مبلغ به استارز: {stars} استارز\n{icon:time} مهلت پرداخت: {expiresAt}\n\nفاکتور استارز در پیام بعدی برای شما ارسال می‌شود. پرداخت شما فقط پس از تأیید تلگرام ثبت می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.stars_invoice_topup_fee':
    '{icon:invoice} فاکتور شارژ کیف پول با تلگرام استارز\n\n{icon:wallet} مبلغ شارژ: {principal}\n{icon:payment} کارمزد درگاه: {fee}\n{icon:amount} مبلغ قابل پرداخت: {payable}\n⭐ مبلغ به استارز: {stars} استارز\n{icon:time} مهلت پرداخت: {expiresAt}\n\nکارمزد درگاه به کیف پول شما اضافه نمی‌شود و فقط مبلغ شارژ واریز خواهد شد. فاکتور استارز در پیام بعدی برای شما ارسال می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.checkout_in_progress':
    'پرداخت شما با تلگرام استارز در حال انجام است. لطفاً یک دقیقه صبر کنید و دوباره بررسی کنید.',
  'bot.payment.stars_invoice_title': 'پرداخت با تلگرام استارز',
  'bot.payment.stars_invoice_description':
    'پرداخت در ربات با تلگرام استارز. پرداخت شما پس از تأیید تلگرام ثبت می‌شود.',
  'bot.payment.stars_price_label': 'مبلغ قابل پرداخت',
  'bot.payment.stars_precheckout_refused':
    'این فاکتور دیگر قابل پرداخت نیست. لطفاً از داخل ربات دوباره پرداخت را آغاز کنید.',
  'bot.refund.digital_stars_completed':
    'بازپرداخت سفارش دیجیتال شما در تلگرام تأیید شد و استارز به حساب تلگرام شما برگشت.',
  'bot.order.digital_delivered': 'تحویل سفارش دیجیتال شما ثبت شد.',
  'bot.order.digital_preparing':
    'پرداخت سفارش دیجیتال شما تأیید شد و سفارش در حال آماده‌سازی است. نتیجه را همین‌جا خبر می‌دهیم.',
  'bot.order.digital_refunded': 'مبلغ سفارش دیجیتال شما بازگردانده شد.',
  'bot.payment.digital_stars_out_of_stock':
    'موجودی برای تعداد انتخاب‌شده کافی نیست. پرداخت انجام نشد.',
  'bot.payment.fx_unavailable':
    'نرخ ارز در این لحظه در دسترس نیست و فاکتور جدید با این روش صادر نمی‌شود.\n\nلطفاً چند دقیقهٔ دیگر دوباره تلاش کنید یا روش پرداخت دیگری را انتخاب کنید.',
  'bot.payment.gateway_preparing':
    '{icon:time} فاکتور پرداخت آنلاین شما در حال ساخت است.\n\nچند لحظه صبر کنید؛ لینک پرداخت به‌محض آماده شدن در همین پیام نمایش داده می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_invoice':
    '{icon:invoice} فاکتور پرداخت آنلاین\n\n{icon:purchase} مبلغ خرید یا شارژ: {principal}\n{icon:payment} کارمزد درگاه: {fee}\n{icon:payment} کارمزد تون‌پیز: {providerFee}\n{icon:amount} مبلغ قابل پرداخت: {total}\n{icon:time} مهلت پرداخت: {expiresAt}\n\nاین فاکتور {ways} راه پرداخت دارد: سایت یا ربات تون‌پیز. هر دو برای همین پرداخت‌اند؛ فقط از یکی پرداخت کنید.\nبا دکمهٔ زیر پرداخت کنید؛ پرداخت شما فقط پس از تأیید درگاه ثبت می‌شود.\nنتیجه به‌صورت خودکار در همین گفتگو اعلام می‌شود و پس از پرداخت نیازی به کار دیگری نیست.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_invoice_order_fee':
    '{icon:invoice} فاکتور پرداخت آنلاین سفارش\n\n{icon:purchase} مبلغ سفارش: {principal}\n{icon:payment} کارمزد درگاه: {fee}\n{icon:amount} مبلغ قابل پرداخت: {payable}\n{icon:time} مهلت پرداخت: {expiresAt}\n\nبا دکمهٔ زیر پرداخت کنید؛ پرداخت شما فقط پس از تأیید درگاه ثبت می‌شود.\nنتیجه به‌صورت خودکار در همین گفتگو اعلام می‌شود و پس از پرداخت نیازی به کار دیگری نیست.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_invoice_topup_fee':
    '{icon:invoice} فاکتور شارژ آنلاین کیف پول\n\n{icon:wallet} مبلغ شارژ: {principal}\n{icon:payment} کارمزد درگاه: {fee}\n{icon:amount} مبلغ قابل پرداخت: {payable}\n{icon:time} مهلت پرداخت: {expiresAt}\n\nفقط مبلغ شارژ به کیف پول شما واریز می‌شود و کارمزد درگاه واریز نمی‌شود.\nبا دکمهٔ زیر پرداخت کنید؛ پرداخت شما فقط پس از تأیید درگاه ثبت می‌شود.\nنتیجه به‌صورت خودکار در همین گفتگو اعلام می‌شود و پس از پرداخت نیازی به کار دیگری نیست.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_pay_button': '💳 پرداخت آنلاین',
  'bot.payment.gateway_check_button': '🔄 بررسی وضعیت پرداخت',
  'bot.payment.gateway_confirmed':
    '{icon:success} پرداخت شما توسط درگاه تأیید و ثبت شد.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_late_credited_screen':
    '{icon:success} پرداخت شما با تأخیر توسط درگاه تأیید شد و مبلغ آن به کیف پول شما اضافه شد.\nاین پرداخت، سفارش را پرداخت نکرده است؛ از موجودی کیف پول می‌توانید برای خرید استفاده کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_failed':
    '{icon:error} پرداخت آنلاین شما توسط درگاه تأیید نشد و از این پرداخت مبلغی ثبت نشد.\n\nدر صورت تمایل می‌توانید دوباره پرداخت کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_unavailable':
    'این روش پرداخت در حال حاضر در دسترس نیست. لطفاً روش دیگری را انتخاب کنید یا کمی بعد دوباره تلاش کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.amount_below_minimum':
    'مبلغ قابل پرداخت {amount} است. حداقل مبلغ این روش پرداخت {limit} است.',
  'bot.payment.amount_above_maximum':
    'مبلغ قابل پرداخت {amount} است. حداکثر مبلغ این روش پرداخت {limit} است.',
  'bot.payment.gateway_busy':
    'درگاه پرداخت در این لحظه شلوغ است و فاکتوری برای شما ساخته نشد؛ هیچ مبلغی از شما کسر یا ثبت نشده است.\n\nلطفاً یک دقیقه دیگر دوباره پرداخت را آغاز کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_unknown':
    'پاسخ درگاه برای ساخت این فاکتور دریافت نشد و لینکی برای آن در دسترس نیست. از این فاکتور مبلغی ثبت نشده است؛ می‌توانید دوباره پرداخت را آغاز کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_no_link':
    'درگاه ساخت این فاکتور را اعلام کرد اما لینک پرداختی برای آن نفرستاد، بنابراین از اینجا قابل پرداخت نیست. از این فاکتور مبلغی ثبت نشده است؛ می‌توانید دوباره پرداخت را آغاز کنید یا روش دیگری انتخاب کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_closed':
    'این فاکتور دیگر قابل پرداخت نیست (مهلت آن تمام شده یا بسته شده است). برای پرداخت می‌توانید دوباره اقدام کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_card_invoice':
    '{icon:invoice} فاکتور کارت‌به‌کارت تون‌پیز نسخهٔ ۲\nمبلغ دقیق قابل واریز:\n<b>{amountRial} ریال</b>\n(معادل {amountToman} تومان)\n{icon:payment} کارت مقصد: {cardGrouped}\n{icon:user} به نام: {cardName}\nبانک: {bankName}\n{icon:time} مهلت واریز: ساعت {expiresTime}\n\nدقیقاً همین مبلغ را واریز کنید و تصویر رسید را بفرستید. اگر واریز کرده‌اید، کارت را عوض نکنید و رسید همان واریز را بفرستید. پرداخت پس از دریافت تأیید معتبر ثبت می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_verify':
    'برای این پرداخت، تون‌پیز پیش از نمایش کارت مقصد باید مالکیت کارت شما را تأیید کند.\n\n۱) دکمهٔ زیر را بزنید و در صفحهٔ تون‌پیز احراز هویت کنید.\n۲) به همین گفتگو برگردید و «بررسی وضعیت» را بزنید تا کارت مقصد نمایش داده شود.\n\nتا نمایش کارت هیچ مبلغی واریز نکنید.\nمبلغ قابل پرداخت: {amountRial}\nتلاش باقی‌مانده: {attemptsLeft}\nمهلت پرداخت: {expiresAt}\nکد پیگیری پرداخت: {reference}\n\nما هرگز کد ملی یا تاریخ تولد شما را در این گفتگو نمی‌پرسیم.',
  'bot.payment.tonpays_v2_verify_button': '🔐 احراز هویت در تون‌پیز',
  'bot.payment.tonpays_v2_verification_blocked':
    '{icon:warning} تلاش‌های احراز هویت این فاکتور تمام شده و دیگر قابل پرداخت نیست. مبلغی از شما کسر نشده است.\nاین فاکتور را لغو کنید و دوباره پرداخت را آغاز کنید، یا روش دیگری را انتخاب کنید.\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_invoice_replaced':
    'وضعیت این فاکتور تغییر کرده است. برای دیدن آخرین وضعیت و ادامه، پیام تازهٔ همین فاکتور را باز کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_receipt_options_button': 'گزینه‌های رسید',
  'bot.payment.tonpays_v2_receipt_options':
    'اگر برای همین واریز مدرک دیگری دارید، می‌توانید تا پایان بررسی آن را به‌عنوان رسید تکمیلی بفرستید. لطفاً دوباره واریز نکنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_supplemental_receipt_button': '📎 ارسال رسید تکمیلی',
  'bot.payment.tonpays_v2_receipt_prompt':
    '📤 لطفاً تصویر رسید واریز را همین‌جا بفرستید. قالب‌های JPEG، PNG و WebP تا ۱۰ مگابایت پذیرفته می‌شوند.\n\nمهلت ارسال تصویر: {closesAt}',
  'bot.payment.tonpays_v2_withdraw_button': 'انصراف و درخواست بازگشت وجه',
  'bot.payment.tonpays_v2_withdraw_confirm':
    'از ادامهٔ این پرداخت منصرف می‌شوید؟ پس از ثبت کارت مقصد در تون‌پیز، فاکتور بسته می‌شود و بازگشت تمام مبلغ واریزشده درخواست می‌شود.\n\nاگر منصرف شده‌اید، «تأیید و ادامه در تون‌پیز» را بزنید. برای ادامهٔ پرداخت، «بررسی وضعیت» را بزنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_withdraw_continue_button': 'تأیید و ادامه در تون‌پیز',
  'bot.payment.tonpays_v2_refund_page_button': '↩️ پیگیری بازگشت وجه',
  'bot.payment.open_invoice_notice':
    'شما یک فاکتور باز دارید\n\nپیش از خرید یا شارژ جدید، ابتدا وضعیت فاکتور قبلی را بررسی و آن را تکمیل کنید. اگر گزینهٔ «انصراف و درخواست بازگشت وجه» در دسترس است، می‌توانید بازگشت وجه را درخواست کنید. اگر رسید در حال بررسی است، دوباره واریز نکنید.\n\nمبلغ فاکتور قبلی: {payable}\nمبلغ باقی‌مانده: {remainingRial} ریال\nشماره کارت مقصد: {cardNumber}\nنام صاحب کارت: {cardName}\nمهلت پرداخت: {expiresAt}\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_partial_review':
    'طبق آخرین استعلام تون‌پیز بخشی از مبلغ فاکتور واریز شده است. تا روشن شدن نتیجه دوباره واریز نکنید. برای پیگیری، وضعیت را بررسی کنید یا با پشتیبانی تماس بگیرید. اگر از تکمیل پرداخت منصرف شده‌اید، از صفحهٔ عودت تون‌پیز اقدام کنید.\n\nمبلغ فاکتور: {finalRial} ریال\nواریزی: {paidRial} ریال\nمانده: {remainingRial} ریال\nمهلت اولیه: {expiresAt}\nکد پیگیری: {reference}',
  'bot.payment.tonpays_v2_waiting_for_evidence':
    '{icon:time} تأیید معتبر پرداخت هنوز دریافت نشده است. سفارش با این فاکتور پرداخت نشده و اعتباری به کیف پول اضافه نشده است. لطفاً دوباره پرداخت نکنید. «بررسی وضعیت پرداخت» را بزنید. اگر نتیجه همچنان نامشخص بود، کد پیگیری را برای پشتیبانی بفرستید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_refund_card_prompt':
    '{icon:payment} قبل از ثبت کارت بازگشت وجه، شماره و نام صاحب کارت را بررسی کنید. پس از ثبت، کارت قابل تغییر نیست.\n\nدر یک پیام، خط اول شمارهٔ ۱۶ رقمی کارت، خط دوم نام صاحب کارت و خط سوم این عبارت را بنویسید: تأیید می‌کنم\n\nاین تأیید فقط برای ثبت مقصد عودت اضافه‌پرداخت است. نتیجهٔ واریز جداگانه بررسی می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_refund_destination_due':
    '{icon:warning} تون‌پیز مبلغی بیشتر از فاکتور ثبت کرده است.\nمبلغ اضافه: {amountRial} ریال\n\nبرای پیگیری عودت این مبلغ، کارت مقصد را با دکمهٔ «ثبت کارت بازگشت وجه» وارد و تأیید کنید. وضعیت پرداخت فاکتور جداگانه بررسی می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_refund_pending':
    '{icon:time} درخواست عودت مبلغ اضافه در انتظار پردازش است.\nمبلغ عودت: {amountRial} ریال\nکارت ثبت‌شده: {maskedCard}\n\nپس از تأیید تون‌پیز، نتیجهٔ واریز قابل مشاهده است.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_refund_paid':
    '{icon:success} تون‌پیز بازگشت وجه به کارت مقصد ثبت‌شده را تأیید کرد.\nمبلغ عودت: {amountRial} ریال\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_refund_rejected':
    '{icon:warning} تون‌پیز درخواست بازگشت وجه را رد کرد. برای پیگیری با پشتیبانی تماس بگیرید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.tonpays_v2_refund_cancelled':
    '{icon:warning} درخواست بازگشت وجه در تون‌پیز لغو شد. برای پیگیری با پشتیبانی تماس بگیرید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_invoice':
    '{icon:invoice} فاکتور کارت‌به‌کارت تون‌پی\nمبلغ قابل واریز:\n<b>{amountRial} ریال</b>\n(معادل {amountToman} تومان)\n{icon:warning} این مبلغ مخصوص پرداخت شماست؛ دقیقاً همین را واریز کنید تا خودکار تأیید شود.\n{icon:payment} کارت مقصد:\n{cardGrouped}\n{icon:user} {cardName}\n{icon:time} مهلت واریز: ساعت {expiresTime}\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_receipt_sent':
    '📤 رسید واریز شما برای تون‌پی ارسال شده و در انتظار پاسخ است.\n\nمبلغ قابل واریز:\n<b>{amountRial} ریال</b>\n(معادل {amountToman} تومان)\n{icon:time} مهلت: ساعت {expiresTime}\n\nپرداخت شما فقط پس از تأیید تون‌پی ثبت می‌شود و نتیجه در همین پیام نمایش داده می‌شود.\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_receipt_refused':
    '{icon:warning} تون‌پی آخرین تصویر را به‌عنوان رسید نپذیرفت یا ارسال آن ممکن نشد. لطفاً تصویر واضح رسید واریز را دوباره بفرستید.\n\nمبلغ قابل واریز:\n<b>{amountRial} ریال</b>\n(معادل {amountToman} تومان)\n{icon:payment} کارت مقصد:\n{cardGrouped}\n{icon:user} {cardName}\n{icon:time} مهلت واریز: ساعت {expiresTime}\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_changing':
    '🔄 درخواست کارت جدید برای تون‌پی ارسال شد. کارت جدید به‌محض آماده شدن در همین پیام نمایش داده می‌شود.\n\nمبلغ قابل واریز فعلی:\n<b>{amountRial} ریال</b>\n(معادل {amountToman} تومان)\nاگر با کارت جدید مبلغ تغییر کند، همین‌جا به‌روز می‌شود؛ پیش از واریز دوباره آن را ببینید.\n{icon:time} مهلت: ساعت {expiresTime}\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_unconfirmed':
    'پاسخ تون‌پی برای تعویض کارت دریافت نشد، بنابراین شمارهٔ کارتی نمایش داده نمی‌شود.\n\n{icon:amount} مبلغ قابل پرداخت: {amountRial} ریال\n(معادل {amountToman} تومان)\n{icon:time} مهلت: {expiresAt}\n\nاگر پیش‌تر واریز کرده‌اید، تصویر رسید آن را بفرستید؛ در غیر این صورت وضعیت را بررسی کنید یا پس از یک دقیقه دوباره کارت جدید بخواهید. از این پرداخت مبلغی ثبت نشده است.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_missing':
    'تون‌پی ساخت این فاکتور را اعلام کرد اما شماره کارتی برای واریز نفرستاد، بنابراین از اینجا قابل پرداخت نیست. از این فاکتور مبلغی ثبت نشده است؛ می‌توانید دوباره پرداخت را آغاز کنید یا روش دیگری انتخاب کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_in_review':
    '🕓 تون‌پی رسید واریز شما را دریافت کرده و در حال بررسی آن است.\n\n{icon:amount} مبلغ قابل پرداخت: {amountRial} ریال\n(معادل {amountToman} تومان)\n{icon:time} پایان مهلت بررسی: {reviewUntil}\n\nلطفاً دوباره پرداخت نکنید. نتیجه پس از تأیید تون‌پی در همین پیام نمایش داده می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_review_unresolved':
    'نتیجهٔ بررسی تون‌پی هنوز قطعی نشده است. پرداخت شما ناموفق اعلام نشده و در حال پیگیری است.\nتا روشن شدن نتیجه، از این پرداخت مبلغی به کیف پول شما واریز نشده و سفارشی با آن پرداخت نشده است.\n\nلطفاً دوباره پرداخت نکنید؛ پس از روشن شدن نتیجه به شما اطلاع داده می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_receipt_button': '📤 ارسال رسید',
  'bot.payment.gateway_change_card_button': '🔄 تعویض کارت',
  'bot.payment.gateway_card_check_button': '🔎 بررسی وضعیت',
  'bot.payment.gateway_receipt_prompt':
    '📤 لطفاً تصویر رسید واریز را همین‌جا بفرستید؛ به‌صورت عکس یا تصویری با قالب JPEG، PNG، WebP یا GIF.\n\nحجم تصویر حداکثر ۱۰ مگابایت است. این درخواست تا {closesAt} باز است.',
  'bot.payment.gateway_receipt_queued':
    '{icon:time} رسید شما دریافت شد و در حال ارسال برای تون‌پی است. نتیجه در پیام پرداخت نمایش داده می‌شود.',
  'bot.payment.gateway_receipt_photo_only':
    'فقط تصویر رسید پذیرفته می‌شود: عکس، یا تصویری با قالب JPEG، PNG، WebP یا GIF؛ نه ویدیو یا سند دیگر. لطفاً تصویر رسید واریز را دوباره بفرستید.',
  'bot.payment.gateway_receipt_already_sent':
    'این تصویر پیش‌تر برای همین پرداخت فرستاده شده است و دوباره ارسال نمی‌شود. اگر رسید دیگری دارید، تصویر آن را بفرستید.',
  'bot.payment.gateway_receipt_too_large':
    'حجم این تصویر بیش از ۱۰ مگابایت است. لطفاً تصویر کوچک‌تری از رسید واریز بفرستید.',
  'bot.payment.gateway_card_underpaid':
    '{icon:warning} مبلغ واریزی شما کمتر از مبلغ فاکتور بود؛ مابقی را به این کارت واریز کنید.\n\n{icon:amount} مبلغ مابقی قابل واریز: {amountRial} ریال\n(معادل {amountToman} تومان)\n{icon:payment} شماره کارت مقصد: {cardNumber}\n{icon:user} به نام: {cardName}\n{icon:time} مهلت واریز و ارسال رسید: {expiresAt}\n\nپس از واریز، اگر دکمهٔ «📤 ارسال رسید مابقی» نمایش داده می‌شود، از آن برای فرستادن تصویر رسید استفاده کنید. پرداخت شما فقط پس از تأیید تون‌پی ثبت می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_underpaid_receipt_sent':
    '📤 رسید مابقی شما برای تون‌پی ارسال شد و در انتظار پاسخ است.\n\n{icon:amount} مبلغ مابقی: {amountRial} ریال\n(معادل {amountToman} تومان)\n{icon:time} مهلت: {expiresAt}\n\nپرداخت شما فقط پس از تأیید تون‌پی ثبت می‌شود. برای دیدن آخرین وضعیت، دکمهٔ «🔎 بررسی وضعیت» را بزنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_underpaid_unavailable':
    '{icon:warning} تون‌پی اعلام کرده مبلغ واریزی شما کمتر از مبلغ فاکتور بوده، اما اطلاعات کارت مابقی را هنوز نفرستاده است.\n\n{icon:time} مهلت: {expiresAt}\n\nچند لحظه بعد دکمهٔ «🔎 بررسی وضعیت» را بزنید. تا زمانی که تون‌پی تأیید نکند، مبلغی به کیف پول شما اضافه نمی‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_overpaid':
    '{icon:warning} مبلغی بیشتر از مبلغ فاکتور واریز کرده‌اید.\n{icon:amount} مبلغ قابل بازگشت: {amountRial} ریال\n(معادل {amountToman} تومان)\n\nبرای بازگرداندن مبلغ اضافه، با دکمهٔ «💳 ثبت کارت بازگشت وجه» شمارهٔ کارت و نام صاحب کارت خود را ثبت کنید. تا زمانی که تون‌پی تأیید نکند، پرداخت شما ثبت نمی‌شود.\n\n{icon:time} مهلت: {expiresAt}\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_overpaid_pending':
    '🕓 درخواست بازگشت مبلغ اضافه برای تون‌پی ثبت شد و در حال بررسی است.\n{icon:amount} مبلغ قابل بازگشت: {amountRial} ریال\n(معادل {amountToman} تومان)\n{icon:payment} کارت ثبت‌شده: {maskedCard}\n{icon:time} مهلت: {expiresAt}\n\nنتیجه پس از تأیید تون‌پی در همین پیام نمایش داده می‌شود. دوباره پرداخت نکنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_refund_card_prompt':
    '{icon:payment} لطفاً شمارهٔ کارت و نام صاحب کارت خود را در یک پیام و در دو خط بفرستید:\n\nخط اول: شمارهٔ ۱۶ رقمی کارت\nخط دوم: نام و نام خانوادگی صاحب کارت\n\nاین اطلاعات فقط برای بازگرداندن مبلغ اضافه به تون‌پی فرستاده می‌شود و پس از ارسال، شمارهٔ کارت فقط به‌صورت پوشیده نگهداری می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_refund_card_invalid':
    '{icon:warning} اطلاعات کارت معتبر نبود. شمارهٔ کارت باید ۱۶ رقم و صحیح باشد و نام صاحب کارت فقط شامل حروف باشد.\n\nلطفاً شمارهٔ کارت را در خط اول و نام صاحب کارت را در خط دوم، در یک پیام بفرستید.',
  'bot.payment.gateway_refund_requested':
    '{icon:success} اطلاعات کارت دریافت شد و درخواست بازگشت مبلغ اضافه برای تون‌پی در حال ارسال است.\n{icon:payment} کارت ثبت‌شده: {maskedCard}\n\nنتیجه در پیام پرداخت نمایش داده می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_refund_not_allowed':
    '{icon:warning} تون‌پی بازگشت مبلغ را برای این فاکتور مجاز ندانست. اگر مبلغ اضافه‌ای واریز کرده‌اید، با پشتیبانی تماس بگیرید و کد پیگیری را اعلام کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_refund_card_refused':
    '{icon:warning} تون‌پی شمارهٔ کارت را نپذیرفت. لطفاً شمارهٔ کارت را بررسی کنید و با دکمهٔ «💳 ثبت کارت بازگشت وجه» دوباره ثبت کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_refund_holder_refused':
    '{icon:warning} تون‌پی نام صاحب کارت را نپذیرفت. لطفاً نام را دقیقاً مطابق کارت بنویسید و با دکمهٔ «💳 ثبت کارت بازگشت وجه» دوباره ثبت کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_refund_already_open':
    '🕓 برای این فاکتور پیش‌تر درخواست بازگشت مبلغ ثبت شده و در حال بررسی است. لازم نیست دوباره ثبت کنید. نتیجه در پیام پرداخت نمایش داده می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_refund_unknown':
    '{icon:warning} پاسخ تون‌پی به درخواست بازگشت مبلغ دریافت نشد و درخواست دوباره به‌صورت خودکار ارسال نمی‌شود. وضعیت را بررسی کنید یا با پشتیبانی تماس بگیرید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_cancel_confirm':
    '❓ آیا فاکتور لغو شود؟\n\nاگر مبلغی واریز کرده‌اید، فاکتور را لغو نکنید و رسید را بفرستید. پس از لغو، این فاکتور دیگر قابل پرداخت نیست.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_cancel_requested':
    '🔄 درخواست لغو فاکتور برای تون‌پی ارسال شد. نتیجه به‌زودی در همین پیام نمایش داده می‌شود.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_cancelled':
    '{icon:success} فاکتور لغو شد و مبلغی از شما ثبت نشد. برای پرداخت می‌توانید دوباره اقدام کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_cancel_not_allowed_processing':
    '{icon:warning} این فاکتور دیگر قابل لغو نیست، چون رسید شما در حال بررسی تون‌پی است. وضعیت را بررسی کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_cancel_not_allowed_less':
    '{icon:warning} این فاکتور دیگر قابل لغو نیست، چون مبلغ کمتری واریز شده و مابقی باید پرداخت شود. وضعیت را بررسی کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_cancel_not_allowed_more':
    '{icon:warning} این فاکتور دیگر قابل لغو نیست، چون مبلغ بیشتری واریز شده و باید کارت بازگشت وجه را ثبت کنید. وضعیت را بررسی کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_not_pending':
    '{icon:warning} این فاکتور دیگر در انتظار پرداخت نیست و این درخواست انجام نشد. وضعیت را بررسی کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_cancel_unknown':
    '{icon:warning} پاسخ تون‌پی به درخواست لغو دریافت نشد و درخواست دوباره به‌صورت خودکار ارسال نمی‌شود. وضعیت را بررسی کنید.\n\nکد پیگیری پرداخت: {reference}',
  // R12 F3: TonPays rate-limited the customer's cancel — its answer is known: it did nothing.
  'bot.payment.gateway_cancel_rate_limited':
    '{icon:warning} درخواست لغو فاکتور فعلاً توسط تون‌پی پذیرفته نشد، چون تعداد درخواست‌ها از حد مجاز گذشته بود. فاکتور هنوز لغو نشده است. اگر قصد پرداخت ندارید، چند دقیقه بعد دوباره «❌ لغو فاکتور» را بزنید. اگر مبلغی واریز کرده‌اید، لغو نکنید و رسید را بفرستید. لطفاً دوباره پرداخت نکنید.\n\nکد پیگیری پرداخت: {reference}',
  // R12 F3 lead review: the same, where «❌ لغو فاکتور» is no longer offered.
  'bot.payment.gateway_cancel_rate_limited_closed':
    '{icon:warning} درخواست لغو فاکتور فعلاً توسط تون‌پی پذیرفته نشد، چون تعداد درخواست‌ها از حد مجاز گذشته بود. فاکتور هنوز لغو نشده است. اگر مبلغی واریز کرده‌اید، رسید را بفرستید. لطفاً دوباره پرداخت نکنید.\n\nکد پیگیری پرداخت: {reference}',
  // R11 A8: a cancel tap on an invoice Nexa already knows was cancelled.
  'bot.payment.gateway_cancel_already_cancelled':
    '{icon:info} فاکتور قبلاً لغو شده است و دیگر قابل پرداخت نیست. برای پرداخت می‌توانید دوباره اقدام کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_buyer_pending':
    '{icon:warning} شما هم‌اکنون یک فاکتور باز در تون‌پی دارید و فاکتور تازه ساخته نشد. فاکتور باز را کامل یا لغو کنید و سپس دوباره اقدام کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_buyer_processing':
    '{icon:warning} فاکتور باز شما در تون‌پی در حال بررسی است و تا روشن شدن نتیجه فاکتور تازه ساخته نمی‌شود. وضعیت فاکتور باز را ببینید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_buyer_less':
    '{icon:warning} مبلغ فاکتور باز شما کمتر واریز شده و فاکتور تازه ساخته نمی‌شود. فاکتور باز را ببینید و مابقی را واریز کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_buyer_more':
    '{icon:warning} مبلغ فاکتور باز شما بیشتر واریز شده و فاکتور تازه ساخته نمی‌شود. فاکتور باز را ببینید و کارت بازگشت وجه را ثبت کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_rejected':
    '{icon:error} تون‌پی این پرداخت را نپذیرفت و مبلغی ثبت نشد.\n\nدلیل:\n{reasons}\n\nبرای پرداخت می‌توانید دوباره اقدام کنید.\n\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_receipt_empty':
    '{icon:warning} تصویر ارسالی خالی بود و تون‌پی آن را نپذیرفت. لطفاً دوباره تصویر رسید واریز را بفرستید.\n\nمبلغ قابل واریز: {amountRial} ریال\n(معادل {amountToman} تومان)\n{icon:payment} کارت مقصد:\n{cardGrouped}\n{icon:user} {cardName}\n{icon:time} مهلت واریز: ساعت {expiresTime}\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_card_receipt_invoice':
    '{icon:warning} تون‌پی رسید را برای این فاکتور نپذیرفت (شناسهٔ فاکتور مطابقت نداشت یا فاکتور مابقی پیدا نشد). اگر مشکل ادامه داشت با پشتیبانی تماس بگیرید.\n\nمبلغ قابل واریز: {amountRial} ریال\n(معادل {amountToman} تومان)\n{icon:payment} کارت مقصد:\n{cardGrouped}\n{icon:user} {cardName}\n{icon:time} مهلت واریز: ساعت {expiresTime}\nکد پیگیری پرداخت: {reference}',
  'bot.payment.gateway_cancel_button': '❌ لغو فاکتور',
  'bot.payment.gateway_cancel_confirm_button': '✅ بله، لغو شود',
  'bot.payment.gateway_remainder_receipt_button': '📤 ارسال رسید مابقی',
  'bot.payment.gateway_refund_card_button': '💳 ثبت کارت بازگشت وجه',
  'bot.payment.gateway_open_invoice_button': '🧾 مشاهدهٔ فاکتور باز',
  'bot.wallet.summary':
    '{icon:account} اطلاعات حساب کاربری شما:\n\n{icon:identity} شناسه کاربری: <code>{telegramId}</code>\n{icon:user} نام: {displayName}\n{icon:phone} شماره تماس: {phoneState}\n{icon:time} زمان ثبت‌نام: {registeredAt}\n{icon:wallet} موجودی: {balance}\n{icon:purchase} تعداد سرویس‌های خریداری‌شده: {serviceCount} عدد\n{icon:invoice} تعداد فاکتورهای پرداخت‌شده: {paidInvoiceCount} عدد\n{icon:referral} تعداد زیرمجموعه‌های شما: {referralCount} نفر\n{icon:group} گروه کاربری: {customerGroup}\n\n{icon:date} تاریخ: {nowDate}\n{icon:clock} ساعت: {nowTime}',
  'bot.wallet.phone_missing': '🔴 ارسال نشده است',
  'bot.wallet.phone_verified': '{icon:success} ثبت شده',
  'bot.wallet.phone_admin_verified': '{icon:success} تأیید توسط مدیر',
  'bot.wallet.phone_not_accepted': '{icon:warning} ثبت شده، مجاز نیست',
  'bot.wallet.group_customer': 'کاربر عادی',
  'bot.wallet.group_reseller': 'نماینده',
  // R4 A3: copies the numeric Telegram id.
  'bot.wallet.copy_id_button': '📋 کپی شناسه',
  'bot.wallet.topup_amount_prompt':
    '{icon:wallet} مبلغ مورد نظر برای افزایش موجودی را وارد کنید (فقط عدد):\nحداقل: {minimum}\nحداکثر: {maximum}',
  'bot.wallet.topup_amount_invalid':
    'مبلغ واردشده معتبر نیست. لطفاً فقط یک عدد صحیح و مثبت بفرستید.',
  'bot.wallet.topup_below_minimum': 'مبلغ واردشده کمتر از حداقل مجاز است. حداقل: {minimum}',
  'bot.wallet.topup_above_maximum': 'مبلغ واردشده بیشتر از حداکثر مجاز است. حداکثر: {maximum}',
  'bot.wallet.topup_method_prompt': '{icon:wallet} روش پرداخت را انتخاب کنید.',
  'bot.wallet.topup_method_button': 'پرداخت با {name}',
  'bot.wallet.topup_method_gift_button': '{name} (+{percent}٪ هدیه)',
  'bot.wallet.topup_close_button': '❌ بستن لیست',
  'bot.wallet.topup_closed': 'فهرست بسته شد. درخواستی ثبت نشد.',
  'bot.wallet.topup_none_available': 'در حال حاضر روش پرداختی برای این مبلغ در دسترس نیست.',
  'bot.wallet.topup_expired':
    'مهلت این درخواست به پایان رسیده است. لطفاً دوباره از کیف پول شروع کنید.',
  'bot.service.list':
    '{icon:service} سرویس‌های شما\n\nبرای دیدن جزئیات و مدیریت هر سرویس، روی نام کاربری آن بزنید.\nبرای پیدا کردن سریع یک سرویس، از دکمهٔ جستجو در پایین فهرست استفاده کنید.\n\n📄 صفحه {page} از {pages} | کل: {total} سرویس',
  // Batch 01 item 3: the marker is the service's DERIVED status (green serving, red over).
  'bot.service.list_item_button': '{marker} {username}',
  'bot.service.search_label_button': 'جستجوی نام کاربری یا یادداشت',
  'bot.service.search_button': '🔎 جستجو',
  'bot.service.page_button': '{page}/{pages}',
  'bot.service.prev_page_button': '◀️',
  'bot.service.next_page_button': '▶️',
  'bot.service.back_to_menu_button': '🔙 بازگشت به منوی اصلی',
  'bot.service.search_prompt': '🔎 ابتدای نام کاربری یا بخشی از یادداشت سرویس را بفرستید:',
  'bot.service.search_results': '🔎 نتایج جستجو برای «{query}»:',
  'bot.service.search_none': 'سرویسی با این نام کاربری یا یادداشت پیدا نشد.',
  'bot.service.search_invalid': 'عبارت جستجو معتبر نیست.',
  'bot.service.card':
    'وضعیت سرویس: {status}\n{icon:user} نام کاربری: {serviceUsername}\n\n{icon:location} موقعیت سرویس: {serviceLocation}\n📦 نام محصول: {productName}\n\n🗂 حجم کل: {trafficBytes}\n📥 حجم مصرفی: {usedTraffic}\n💢 حجم باقی‌مانده: {remainingTraffic}\n\n{icon:date} تاریخ اتمام: {expiresAt} ({remainingDays} روز)\n{noExpiry}\n\n📶 آخرین زمان اتصال شما: {lastSeen}\n\n📝 یادداشت: {note}\n\n{locationRemaining}\n\n{rotateHint}',
  // Round N (F4): the card while a change is applied, and its one-line notice.
  'bot.service.state_working': '{icon:time} در حال اعمال درخواست شما روی سرور…',
  'bot.service.status_with_notice': '{status}\n{notice}',
  'bot.service.notice_action_failed':
    '{icon:warning} درخواست قبلی شما روی سرور انجام نشد؛ وضعیت سرویس تغییری نکرد.',
  // Batch 01 item 3: one marker per shown status, the same on the card and the list button.
  'bot.service.state_pending_provision': '{icon:time} در حال ساخت',
  'bot.service.state_active': '{icon:active} فعال',
  'bot.service.state_suspended': '{icon:inactive} خاموش',
  'bot.service.state_expired': '{icon:date} منقضی شده',
  'bot.service.state_exhausted': '{icon:traffic} حجم تمام شده',
  'bot.service.state_terminated': '{icon:error} حذف شده',
  'bot.service.state_unreconciled': '{icon:warning} در حال بررسی',
  'bot.service.traffic_value': '{bytes}',
  'bot.service.traffic_unknown': 'هنوز از سرور خوانده نشده',
  'bot.service.remaining_value': '{bytes} ({percent}٪)',
  'bot.service.remaining_unlimited': 'نامحدود',
  'bot.service.no_expiry': '{icon:date} تاریخ اتمام: بدون محدودیت زمانی',
  'bot.service.last_seen_at': '{at} ({connectionAge})',
  'bot.service.last_seen_never': 'متصل نشده',
  'bot.service.last_seen_unavailable': 'در دسترس نیست',
  // Says nothing about the old link, for `rotate_ask`'s reason (OQ-RP-07): that a rotated
  // link stops working has not been observed on any panel (WP15 H5).
  'bot.service.rotate_hint':
    '💡 با گزینهٔ «تغییر لینک» یک لینک اشتراک جدید برای این سرویس ساخته می‌شود.',
  'bot.service.refresh_button': '♻️ بروزرسانی اطلاعات',
  'bot.service.link_button': '🔗 لینک اشتراک',
  'bot.service.blocks_button': 'مدیریت دسترسی برنامه‌ها',
  'bot.service.blocks_screen':
    '🛡 مدیریت دسترسی برنامه‌ها\n\nدسته‌های موردنظر خود را انتخاب کرده و در پایان تغییرات را ثبت کنید.\n\n🟢 آزاد | 🔴 مسدود | 🔒 غیرقابل تغییر\n\nپس از ثبت تغییرات، اشتراک خود را در برنامه اتصال به‌روزرسانی کنید.{details}',
  'bot.service.blocks_unavailable': 'دریافت وضعیت محدودیت‌ها ممکن نیست. دوباره تلاش کنید.',
  'bot.service.blocks_busy': 'مدیریت دسترسی برنامه‌ها فعلاً شلوغ است. کمی بعد دوباره تلاش کنید.',
  'bot.service.blocks_changed':
    '{icon:success} تغییرات با موفقیت ثبت شد.\n\nتنظیمات دسترسی برنامه‌های سرویس شما به‌روزرسانی شد.\n\n{icon:warning} برای اعمال تغییرات، لطفاً اشتراک خود را در برنامه اتصال به‌روزرسانی کنید.{details}',
  'bot.service.blocks_discard_locked': 'لغو انتخاب‌های قفل‌شده',
  'bot.service.blocks_inherited': '{name}',
  'bot.service.blocks_blocked': '🔴 {name}',
  'bot.service.blocks_allowed': '🟢 {name}',
  'bot.service.blocks_cooldown': '{icon:time} {name} · {seconds} ثانیه',
  'bot.service.blocks_save': '{icon:success} ثبت تغییرات ({count})',
  'bot.service.blocks_cancel': '{icon:error} لغو تغییرات',
  'bot.service.blocks_back': '🔙 بازگشت به مشخصات سرویس',
  'bot.service.blocks_back_alert': 'برای بازگشت، ابتدا تغییرات را ثبت یا لغو کنید.',
  'bot.service.blocks_cooldown_alert':
    '{icon:time} امکان تغییر این دسته تا {duration} دیگر وجود ندارد.',
  'bot.service.blocks_inherited_alert': '🔐 این محدودیت توسط مدیریت اعمال شده و قابل تغییر نیست.',
  'bot.service.blocks_refresh': 'خواندن دوبارهٔ محدودیت‌ها',
  'bot.service.blocks_previous': 'صفحهٔ قبل',
  'bot.service.blocks_next': 'صفحهٔ بعد',
  'bot.service.note_button': '📝 تغییر یادداشت',
  'bot.service.back_to_list_button': '🏠 بازگشت به لیست سرویس ها',
  'bot.service.refresh_requested':
    '♻️ درخواست به‌روزرسانی ثبت شد. نتیجه پس از خواندن از سرور به شما اعلام می‌شود.',
  'bot.service.refresh_too_soon':
    'اطلاعات این سرویس به‌تازگی به‌روزرسانی شده است. کمی بعد دوباره تلاش کنید.',
  'bot.service.note_prompt':
    '📝 یادداشت خود را برای این سرویس بفرستید (حداکثر {max} نویسه).\nبرای حذف یادداشت فعلی، فقط یک خط تیره (-) بفرستید.',
  'bot.service.note_saved': '📝 یادداشت ذخیره شد.',
  'bot.service.note_cleared': '📝 یادداشت حذف شد.',
  'bot.service.note_invalid': 'یادداشت معتبر نیست. متنی بین ۱ تا {max} نویسه بفرستید.',
  'bot.service.renew_choose': 'یکی از گزینه‌های تمدید را انتخاب کنید:',
  'bot.service.renew_option_button': '🔄 تمدید {title} — {price}',
  'bot.service.renew_unavailable':
    '{icon:warning} در حال حاضر گزینه‌ای برای تمدید این سرویس در دسترس نیست.',
  'bot.service.renew_no_plan':
    '{icon:warning} در حال حاضر هیچ پلنی برای تمدید این سرویس روی سرور آن موجود نیست.\nلطفاً کمی بعد دوباره سر بزنید یا با پشتیبانی در تماس باشید.',
  'bot.referral.screen':
    '💼 زیرمجموعه‌گیری\n\n📤 لینک دعوت اختصاصی خود را برای دوستانتان بفرستید. به ازای خرید کاربرانی که برای نخستین بار با لینک شما وارد ربات شوند، طبق شرایط برنامه {commissionPercent} درصد پورسانت پس از تحویل سرویس به کیف پول شما در ربات واریز می‌شود.\n\n{icon:link} {referralLink}\n\n{giftBlock}\n\n📊 آمار شما:\n• زیرمجموعه‌ها: {referralCount} نفر\n• خریدها: {referredPurchaseCount} عدد\n• مجموع خرید: {referredPurchaseTotal}\n• پورسانت دریافتی: {commissionReceivedTotal}',
  'bot.referral.gift_block':
    '{icon:referral} هدیه عضویت:\n• مجموع هدیه: {total}\n• {referrerPercent}٪ برای شما (معرف)\n• {referredPercent}٪ برای زیرمجموعه (کاربر جدید)',
  'bot.referral.share_button': '🔗 اشتراک گذاری لینک',
  'bot.referral.gift_button': '🎁 دریافت هدیه عضویت',
  'bot.referral.gift_claimed': '{icon:referral} هدیهٔ عضویت به کیف پول شما واریز شد: {amount}',
  'bot.referral.gift_nothing': 'در حال حاضر هدیهٔ عضویتی برای دریافت ندارید.',
  'bot.referral.gift_disabled': 'هدیهٔ عضویت در حال حاضر فعال نیست.',
  // R10 D5 (b): the referral-gift guard.
  'bot.referral.gift_after_purchase':
    '{icon:time} هدیهٔ عضویت هر زیرمجموعه پس از نخستین خرید او (و تحویل سرویس) قابل دریافت می‌شود.',
  'bot.referral.gift_daily_cap':
    '{icon:info} سقف دریافت هدیهٔ عضویت برای امروز پر شده است. سهم‌های باقی‌مانده محفوظ است و از فردا می‌توانید آن‌ها را دریافت کنید.',
  // R1: the forwardable invite (no figures) and the customer's own dashboard.
  'bot.referral.invite_card':
    '💼 دعوت به ربات\n\nبا لینک زیر وارد ربات شوید و سرویس موردنیاز خود را تهیه کنید.\n\n💸 دعوت‌کننده به ازای خرید کاربرانی که برای نخستین بار با این لینک وارد ربات شوند، طبق شرایط برنامهٔ زیرمجموعه‌گیری {commissionPercent} درصد پورسانت می‌گیرد که پس از تحویل سرویس به کیف پول او در ربات واریز می‌شود.\n\n{icon:link} {referralLink}',
  'bot.referral.dashboard':
    '📊 زیرمجموعه‌گیری — آمار و شرایط شما\n\n{giftBlock}\n\n💸 پورسانت خرید:\n• {commissionPercent} درصد از مبلغ خرید زیرمجموعه به شما تعلق می‌گیرد\n• {commissionScope}\n• حداقل مبلغ خرید: {minimumOrder}\n\n📊 آمار شما:\n• زیرمجموعه‌ها: {referralCount} نفر\n• خریدها: {referredPurchaseCount} عدد\n• مجموع خرید: {referredPurchaseTotal}\n• پورسانت دریافتی: {commissionReceivedTotal}\n\n📤 پیام بالا را برای دوستانتان هدایت (فوروارد) کنید، یا با دکمهٔ زیر لینک خود را به اشتراک بگذارید.',
  'bot.referral.scope_first_order': 'فقط برای اولین خرید هر زیرمجموعه',
  'bot.referral.scope_every_order': 'برای همهٔ خریدهای زیرمجموعه',

  // WP-A7 — support tickets (`docs/wp-a7-tickets-audit.md`).
  'bot.command.tickets': 'تیکت‌های پشتیبانی',
  // Round N close: the promotional opt-out.
  'bot.command.stop': 'قطع پیام‌های تبلیغاتی',
  'bot.marketing.opted_out':
    '🔕 پیام‌های تبلیغاتی برای شما قطع شد.\nاطلاع‌رسانی‌های مربوط به پرداخت، سرویس و پشتیبانی شما همچنان ارسال می‌شود. هر وقت خواستید، با دکمهٔ زیر دوباره فعال کنید.',
  'bot.marketing.opted_in': '🔔 پیام‌های تبلیغاتی دوباره برای شما فعال شد.',
  'bot.marketing.opt_out_button': '🔕 قطع پیام‌های تبلیغاتی',
  'bot.marketing.opt_in_button': '🔔 دریافت پیام‌های تبلیغاتی',
  'bot.marketing.unavailable':
    '{icon:info} در حال حاضر امکان قطع یا وصل پیام‌های تبلیغاتی در این ربات فعال نیست.\nاطلاع‌رسانی‌های مربوط به پرداخت، سرویس و پشتیبانی شما مثل همیشه ارسال می‌شود.',
  // R11 B7: phone verification by the customer's own Telegram contact.
  'bot.phone.verify_button': '📱 تأیید شماره تلفن',
  'bot.phone.prompt':
    '📱 تأیید شماره تلفن\n\nبرای تأیید شمارهٔ خود، دکمهٔ «📞 Share Contact» را در پایین صفحه بزنید. فقط شمارهٔ خود حساب تلگرام شما پذیرفته می‌شود؛ شمارهٔ دیگران یا مخاطب بازارسال‌شده پذیرفته نمی‌شود.\nبرای بازگشت، دکمهٔ انصراف پایین صفحه را بزنید.',
  'bot.phone.share_button': '📞 Share Contact',
  'bot.phone.cancel_button': '🔙 انصراف و بازگشت به منو',
  'bot.phone.verified': '{icon:success} شمارهٔ تلفن شما ({phone}) تأیید شد.',
  'bot.phone.not_own':
    '⛔️ فقط شمارهٔ خود حساب تلگرامتان پذیرفته می‌شود. شمارهٔ شخص دیگر یا مخاطب بازارسال‌شده قابل قبول نیست.\nلطفاً دکمهٔ «📞 Share Contact» را بزنید.',
  'bot.phone.invalid':
    '⛔️ این شماره قابل ثبت نیست. لطفاً با دکمهٔ «📞 Share Contact» شمارهٔ خود را بفرستید.',
  'bot.phone.unavailable': '{icon:info} تأیید شماره تلفن در حال حاضر در این ربات فعال نیست.',
  'bot.phone.cancelled': 'تأیید شماره تلفن لغو شد؛ چیزی ثبت نشد.',
  'bot.payment.phone_required':
    '📱 این روش پرداخت فقط برای کاربرانی است که شماره تلفن خود را تأیید کرده‌اند. مبلغی کسر نشد.\nبرای استفاده از آن، ابتدا با دکمهٔ زیر شمارهٔ خود را تأیید کنید.',
  // NEXA v095 PR-4: the bot-wide phone gate, the gateway rule, the allowed numbers.
  'bot.phone.required':
    '📱 تأیید شماره تلفن\n\nبرای استفاده از ربات، ابتدا شمارهٔ تلفن خود را تأیید کنید: دکمهٔ «📞 Share Contact» را در پایین صفحه بزنید. فقط شمارهٔ خود حساب تلگرام شما پذیرفته می‌شود.',
  'bot.phone.gateway_required':
    '📱 برای پرداخت با این درگاه، ابتدا باید شمارهٔ تلفن خود را تأیید کنید. مبلغی کسر نشد و پرداختی شروع نشد.\nدکمهٔ «📞 Share Contact» را در پایین صفحه بزنید؛ پس از تأیید، مستقیم به پرداخت با همین درگاه می‌روید. برای روش دیگر، «↩️ انتخاب درگاه دیگر» را بزنید.',
  'bot.phone.other_gateway_button': '↩️ انتخاب درگاه دیگر',
  'bot.phone.iran_only': '⛔️ فقط شماره‌های ایران (+98) پذیرفته می‌شود. شمارهٔ شما ثبت نشد.',
  // NEXA v099 (owner): the stored, not-accepted non-+98 number. Worded by the owner.
  'bot.phone.not_accepted':
    'فقط شماره‌های ایران (+98) اجازهٔ استفاده از ربات را دارند. اگر فکر می‌کنید اشتباه شده، با پشتیبانی در تماس باشید.',
  // Round 11 B6: the customer's switch for service expiry / volume reminders.
  'bot.reminders.opted_out':
    '🔕 یادآوری‌های انقضا و حجم سرویس‌های شما قطع شد.\nدیگر پیامی دربارهٔ نزدیک شدن به پایان زمان یا حجم سرویس‌هایتان نمی‌فرستیم؛ سرویس‌ها همچنان طبق زمان و حجم خودشان پایان می‌یابند. اطلاع‌رسانی‌های مربوط به پرداخت، تحویل سرویس، کیف پول و پشتیبانی شما همچنان ارسال می‌شود. هر وقت خواستید، با دکمهٔ زیر دوباره فعال کنید.',
  'bot.reminders.opted_in': '🔔 یادآوری‌های انقضا و حجم سرویس‌های شما دوباره فعال شد.',
  'bot.reminders.opt_out_button': '🔕 قطع یادآوری انقضا و حجم',
  'bot.reminders.opt_in_button': '🔔 دریافت یادآوری انقضا و حجم',
  'bot.reminders.unavailable':
    '{icon:info} در حال حاضر امکان قطع یا وصل یادآوری‌های انقضا و حجم در این ربات فعال نیست.\nاطلاع‌رسانی‌های مربوط به پرداخت، سرویس و پشتیبانی شما مثل همیشه ارسال می‌شود.',
  'bot.menu.tickets': '🎫 پشتیبانی / تیکت‌ها',
  'bot.menu.lucky_wheel': '🎡 گردونه شانس',
  'bot.menu.digital_shop': '🛍 خدمات مجازی',
  'bot.shop.home': '🛍 فروشگاه خدمات مجازی\nیک دسته یا محصول را انتخاب کنید.',
  'bot.shop.category': '🛍 {title}\nمحصول را انتخاب کنید.',
  'bot.shop.empty': 'هنوز محصولی در این بخش نیست.',
  'bot.shop.closed':
    'فروشگاه خدمات مجازی فعلاً سفارش جدید نمی‌پذیرد. سفارش‌های قبلی شما در دسترس است.',
  'bot.shop.product': '{title}\n{description}\n\nنوع محصول را انتخاب کنید.',
  'bot.shop.variant':
    '{product} · {variant}\n{details}\n\nقیمت هر عدد: {unit} استارز\nتعداد: {quantity}\nمبلغ سفارش: {total} استارز\n{delivery}\n\nشرایط خرید:\n{terms}',
  'bot.shop.detail_region': 'منطقه: {value}',
  'bot.shop.detail_value': 'ارزش: {value}',
  'bot.shop.detail_duration': 'مدت: {days}',
  'bot.shop.detail_warranty': 'ضمانت: {days}',
  'bot.shop.instant': 'بلافاصله پس از پرداخت تحویل می‌شود.',
  'bot.shop.by_hand': 'پس از پرداخت، پشتیبان سفارش را آماده و تحویل می‌دهد.',
  'bot.shop.out_of_stock': 'این محصول فعلاً موجود نیست.',
  'bot.shop.changed':
    'مشخصات، قیمت یا موجودی این محصول تغییر کرده یا پرداخت آن فعلاً ممکن نیست. سفارشی ثبت نشد. دوباره محصول را باز کنید.',
  'bot.shop.missing': 'این مورد پیدا نشد.',
  'bot.shop.orders': '📦 سفارش‌های خدمات مجازی شما',
  'bot.shop.no_orders': 'هنوز سفارش خدمات مجازی ثبت نکرده‌اید.',
  'bot.shop.order':
    '{product} · {variant}\nکد سفارش: {code}\nتعداد: {quantity}\nمبلغ: {price}\nوضعیت: {status}\n\n{note}',
  'bot.shop.state_awaiting': 'در انتظار پرداخت',
  'bot.shop.state_paid': 'پرداخت‌شده',
  'bot.shop.state_preparing': 'در حال آماده‌سازی',
  'bot.shop.state_partial': 'بخشی تحویل شد',
  'bot.shop.state_delivered': 'تحویل شد',
  'bot.shop.state_refunding': 'در حال بازپرداخت',
  'bot.shop.state_refunded': 'بازپرداخت شد',
  'bot.shop.state_expired': 'مهلت پرداخت تمام شد',
  'bot.shop.state_cancelled': 'لغو شد',
  'bot.shop.note_pay': 'صورت‌حساب استارز در همین گفتگو برای شما فرستاده می‌شود. مهلت پرداخت: {at}',
  'bot.shop.note_web': 'این سفارش در نشانی وب فروشگاه ثبت شده و همان‌جا پرداخت می‌شود.',
  'bot.shop.note_wait': 'نیازی به کار دیگری نیست. پس از آماده‌شدن در همین گفتگو خبر می‌دهیم.',
  'bot.shop.note_receive':
    'برای دیدن محصول، «دریافت محصول» را بزنید. محتوای آن در گفتگو فرستاده نمی‌شود.',
  'bot.shop.note_period': 'مدت اشتراک تا {until}',
  'bot.shop.note_period_pending': 'مدت اشتراک پس از تأیید فعال‌سازی شروع می‌شود.',
  'bot.shop.note_period_ended': 'مدت اشتراک در {until} تمام شد.',
  'bot.shop.note_warranty': 'ضمانت تا {until}',
  'bot.shop.note_warranty_open':
    'برای این سفارش تیکت بازی در پشتیبانی دارید؛ پاسخ در همان تیکت می‌آید.',
  'bot.shop.warranty_ask':
    'مشکل {product} چیست؟ با انتخاب هر گزینه یک تیکت پشتیبانی برای همین سفارش باز می‌شود.',
  'bot.shop.warranty_message': 'درخواست ضمانت برای {product}\nکد سفارش: {code}\nمشکل: {reason}',
  'bot.shop.warranty_opened':
    'درخواست ضمانت {product} برای پشتیبانی فرستاده شد. می‌توانید در همان تیکت توضیح یا عکس بفرستید.',
  'bot.shop.note_stars_wallet_offer':
    'بازپرداخت استارز ناموفق بوده است. با انتخاب گزینهٔ پذیرش، موافقت می‌کنید مبلغ اصلی سفارش، {amount}، به کیف پول نکسا برگردد.',
  'bot.shop.note_stars_wallet_consented':
    'موافقت شما ثبت شد. واریز به کیف پول در انتظار بررسی مدیر است.',
  'bot.shop.stars_wallet_consent_button': 'پذیرش بازپرداخت به کیف پول',
  'bot.shop.note_refund_asked': 'درخواست بازپرداخت شما ثبت شده و در انتظار بررسی است.',
  'bot.shop.note_refund_declined': 'درخواست بازپرداخت پذیرفته نشد: {reason}',
  'bot.shop.cancel_ask': 'سفارش {product} لغو شود؟ مبلغی از شما کم نشده است.',
  'bot.shop.refund_ask':
    'دلیل درخواست بازپرداخت {product} را انتخاب کنید. فروشگاه درخواست را بررسی می‌کند و نتیجه را می‌فرستد.',
  'bot.shop.price_stars': '{stars} استارز',
  'bot.shop.item_button': '{title} · ⭐ {stars}',
  'bot.shop.sold_out_button': '{title} · ناموجود',
  'bot.shop.order_button': '{title} · {status}',
  'bot.shop.more_button': 'بیشتر ⬅️',
  'bot.shop.home_button': '🛍 صفحهٔ فروشگاه',
  'bot.shop.orders_button': '📦 سفارش‌های من',
  'bot.shop.fewer_button': '➖ کمتر',
  'bot.shop.add_button': '➕ بیشتر',
  'bot.shop.buy_button': '✅ پذیرش شرایط و خرید با ⭐ {stars}',
  'bot.shop.fill_form_button': '📝 تکمیل مشخصات و خرید',
  'bot.shop.receive_button': '🔑 دریافت محصول',
  'bot.shop.refresh_button': '🔄 تازه‌سازی وضعیت',
  'bot.shop.cancel_button': '❌ لغو سفارش',
  'bot.shop.cancel_confirm_button': 'بله، لغو شود',
  'bot.shop.refund_button': '↩️ درخواست بازپرداخت',
  'bot.shop.refund_broken_button': 'محصول کار نکرد',
  'bot.shop.refund_late_button': 'تحویل طول کشید',
  'bot.shop.refund_mistake_button': 'اشتباه خریدم',
  'bot.shop.warranty_button': '🛡 درخواست ضمانت',
  'bot.shop.warranty_broken_button': 'محصول کار نمی‌کند',
  'bot.shop.warranty_stopped_button': 'بعد از مدتی قطع شد',
  'bot.shop.warranty_other_button': 'مشکل دیگری دارم',
  'bot.menu.miniapp_button': '📱 مینی‌اپ',
  'bot.menu.miniapp_open': 'برای باز کردن مینی‌اپ، روی دکمهٔ زیر بزنید.',
  'bot.menu.miniapp_unavailable': 'مینی‌اپ این ربات در دسترس نیست.',
  'bot.support.tickets_button': '🎫 تیکت‌های پشتیبانی',
  'bot.ticket.list':
    '{icon:ticket} تیکت‌های پشتیبانی\n\nتیکت‌های شما در زیر آمده است؛ برای دیدن گفتگو روی هر تیکت بزنید. برای طرح موضوعی تازه «➕ تیکت جدید» را بزنید.',
  'bot.ticket.list_empty':
    '{icon:ticket} تیکت‌های پشتیبانی\n\nهنوز تیکتی ثبت نکرده‌اید. برای ارتباط با پشتیبانی «➕ تیکت جدید» را بزنید.',
  'bot.ticket.list_item_button': '{status} | #{number} {category}',
  'bot.ticket.new_button': '➕ تیکت جدید',
  'bot.ticket.back_button': '🔙 بازگشت به تیکت‌ها',
  'bot.ticket.choose_category': '📂 موضوع تیکت خود را انتخاب کنید:',
  'bot.ticket.category_button': '{title}',
  'bot.ticket.no_categories': 'در حال حاضر ثبت تیکت ممکن نیست. لطفاً بعداً دوباره تلاش کنید.',
  'bot.ticket.message_prompt':
    '📝 موضوع: {category}\n\nپیام خود را بنویسید و بفرستید (حداکثر {max} نویسه).\nمی‌توانید به‌جای متن، یک عکس یا فایل (PDF، تصویر یا متن) همراه با توضیح بفرستید.',
  'bot.ticket.reply_prompt':
    '✍️ پاسخ خود را برای تیکت #{number} بنویسید و بفرستید (حداکثر {max} نویسه).\nمی‌توانید یک عکس یا فایل (PDF، تصویر یا متن) هم بفرستید.',
  'bot.ticket.message_invalid': 'پیام باید بین ۱ تا {max} نویسه باشد. لطفاً دوباره بفرستید.',
  'bot.ticket.attachment_too_large':
    'حجم فایل بیش از حد مجاز ({maxBytes}) است. لطفاً فایل کوچک‌تری بفرستید.',
  'bot.ticket.attachment_type_refused':
    'این نوع فایل پذیرفته نمی‌شود. فقط عکس، PDF، تصویر (JPG، PNG، WEBP) یا فایل متنی (TXT) بفرستید.',
  'bot.ticket.created':
    '{icon:success} تیکت #{number} ثبت شد.\nپاسخ پشتیبانی در همین ربات برای شما فرستاده می‌شود.',
  'bot.ticket.reply_sent': '{icon:success} پیام شما به تیکت #{number} افزوده شد.',
  'bot.ticket.open_limit':
    'شما {max} تیکت باز دارید. پیش از ثبت تیکت تازه، منتظر پاسخ بمانید یا یکی از تیکت‌های باز را ببندید.',
  'bot.ticket.message_limit': 'این تیکت به سقف پیام‌ها رسیده است. لطفاً یک تیکت تازه ثبت کنید.',
  'bot.ticket.view':
    '{icon:ticket} تیکت #{number}\n📂 موضوع: {category}\n📌 وضعیت: {status}\n\n{olderLine}\n{conversation}',
  'bot.ticket.view_older': '… {count} پیام قدیمی‌تر در پنل پشتیبانی نگه داشته شده است.',
  'bot.ticket.line_customer': '{icon:user} شما — {at}\n{text}',
  'bot.ticket.line_support': '{icon:support} پشتیبانی — {at}\n{text}',
  'bot.ticket.line_ai': '🤖 پاسخ هوش مصنوعی — {at}\n{text}',
  'bot.ticket.line_closed_by_customer': '🔒 {at} — تیکت را بستید.',
  'bot.ticket.line_closed_by_support': '🔒 {at} — پشتیبانی تیکت را بست.',
  'bot.ticket.line_reopened': '🔓 {at} — پشتیبانی تیکت را دوباره باز کرد.',
  'bot.ticket.line_system': '{at} — رویداد تیکت.',
  'bot.ticket.line_escalated': '🧑‍💼 {at} — گفتگوی شما در تلگرام به پشتیبانی ارجاع شد.',
  'bot.ticket.attachment_marker': '📎 پیوست',
  'bot.ticket.reply_button': '✍️ ارسال پاسخ',
  'bot.ticket.close_button': '🔒 بستن تیکت',
  'bot.ticket.close_ask':
    'تیکت #{number} بسته شود؟ پس از بستن، پیامی در این تیکت فرستاده نمی‌شود و برای موضوع تازه باید تیکت جدید ثبت کنید.',
  'bot.ticket.reopen_button': 'باز کردن دوبارهٔ تیکت',
  'bot.ticket.close_confirm_button': '✅ بله، بسته شود',
  'bot.ticket.closed': '🔒 تیکت #{number} بسته شد. از همراهی شما سپاسگزاریم.',
  'bot.ticket.already_closed': 'این تیکت بسته شده است. برای ادامهٔ گفتگو یک تیکت جدید ثبت کنید.',
  'bot.ticket.not_found': 'این تیکت پیدا نشد.',
  'bot.ticket.status_open': '🆕 باز',
  'bot.ticket.status_waiting_for_customer': '💬 منتظر پاسخ شما',
  'bot.ticket.status_waiting_for_support': '{icon:time} در انتظار پشتیبانی',
  'bot.ticket.status_closed': '🔒 بسته‌شده',
  'bot.ticket.support_replied':
    '📩 پاسخ پشتیبانی به تیکت #{number}\n📂 موضوع: {category}\n\n{text}',
  'bot.ticket.ai_replied':
    '🤖 پاسخ هوش مصنوعی به تیکت #{number}\n📂 موضوع: {category}\n\n{text}\n\nاگر پاسخ کافی نبود، همکاران پشتیبانی به‌زودی بررسی می‌کنند.',
  'bot.ticket.ai_open_in_bot': '👈 برای انجام این کار، این لینک را در ربات باز کنید:\n{link}',
  'bot.ticket.support_attachment': '📎 پیوست پاسخ پشتیبانی به تیکت #{number}\n📂 موضوع: {category}',
  'bot.ticket.view_button': '🎫 مشاهده تیکت',
  'bot.direct_message.text': '{icon:support} پیام پشتیبانی\n\n{text}',
  'bot.direct_message.media': '{icon:support} پیام پشتیبانی\n\n{caption}',
  'bot.custom_button.text': '{text}',
  'bot.custom_button.caption': '{caption}',
  'bot.custom_button.link': 'برای باز کردن لینک، دکمهٔ زیر را بزنید.\n\n{text}',
  'bot.custom_button.open_link_button': '🔗 باز کردن لینک',
  'bot.custom_button.unavailable':
    'این گزینه فعلاً در دسترس نیست. برای دیدن منوی به‌روز /start را بزنید.',
  'bot.incident.notice': '{icon:warning} اطلاع‌رسانی\n\n{message}',
  'bot.ticket.category_default_1': 'مشکل اتصال',
  'bot.ticket.category_default_2': 'خرید و پرداخت',
  'bot.ticket.category_default_3': 'سرویس',
  'bot.ticket.category_default_4': 'حساب کاربری',
  'bot.ticket.category_default_5': 'سایر',
  // Round N: broadcast and safe mass actions.
  'bot.broadcast.message': '{message}',
  'bot.wallet.mass_credited': '{icon:referral} مبلغ {amount} به کیف پول شما اضافه شد.',
  // R4 A5: an administrator's own credit or debit. The reason line only when it was ticked.
  'bot.wallet.referral_commission_credited':
    '{icon:referral} پورسانت معرفی به کیف پول شما واریز شد.\n' +
    'مبلغ خرید: {purchase}\nدرصد پورسانت: {percent}٪\n' +
    'پورسانت واریزشده: {amount}\n{icon:wallet} موجودی کیف پول: {balance}',
  'bot.wallet.admin_credited':
    '{icon:wallet} مبلغ {amount} به کیف پول شما اضافه شد.\n\n{icon:amount} موجودی جدید: {balance}\n📝 دلیل: {reason}',
  'bot.wallet.admin_debited':
    '{icon:wallet} مبلغ {amount} از کیف پول شما کسر شد.\n\n{icon:amount} موجودی جدید: {balance}\n📝 دلیل: {reason}',
  'bot.service.gift_applied':
    '{icon:referral} هدیه برای سرویس {service} اعمال شد.\n📦 حجم اضافه: {traffic}\n{icon:time} زمان اضافه: {days}',
  /*
   * Premium UI: one line per appearance slot, each with its marker. Where Telegram accepts
   * the tenant's custom emoji the icon is the custom one; everywhere else it is the fallback.
   */
  'bot.appearance.test_message':
    'پیام آزمایشی ظاهر ربات\n\n' +
    'در خط زیر، هر جایگاهی که ایموجی سفارشی برایش تنظیم شده با همان ایموجی فرستاده شده و بقیه با ایموجی پیش‌فرض. ' +
    'اگر آیکون‌های سفارشی را می‌بینید، این ربات می‌تواند از ایموجی سفارشی استفاده کند.',
  // --- PR-2: «درخواست نمایندگی» ------------------------------------------------------------
  'bot.menu.reseller_request': '👨‍💻 درخواست نمایندگی',
  'bot.menu.reseller_panel': '👨‍💻 پنل نمایندگی',
  'bot.reseller_request.intro':
    '👨‍💻 درخواست نمایندگی\n\nبرای نماینده شدن چند سؤال کوتاه را پاسخ بدهید. پاسخ‌های شما همراه درخواست برای مدیریت فرستاده می‌شود و نتیجه همین‌جا به شما اطلاع داده می‌شود.',
  'bot.reseller_request.question':
    'سؤال {index} از {total}\n\n{question}\n\nپاسخ این سؤال لازم است؛ آن را بنویسید و بفرستید.\n✍️ پاسخ قبلی شما: {current}',
  'bot.reseller_request.question_optional':
    'سؤال {index} از {total}\n\n{question}\n\nپاسخ این سؤال اختیاری است؛ بنویسید یا «رد کردن» را بزنید.\n✍️ پاسخ قبلی شما: {current}',
  'bot.reseller_request.summary':
    '📋 خلاصهٔ درخواست شما\n\n{answers}\n\nاگر درست است «ارسال» را بزنید، وگرنه «ویرایش».',
  'bot.reseller_request.submitted':
    '{icon:success} درخواست شما ثبت شد.\nشمارهٔ درخواست: {number}\nنتیجه و هر پیام مدیریت همین‌جا برایتان فرستاده می‌شود.',
  'bot.reseller_web.home':
    '👨‍💻 پنل نمایندگی\n\nخوش آمدید. نمایندگی شما فعال است.\nخرید برای مشتریان، سرویس‌ها و گزارش فروش در پنل وب است.\n\nبرای ورود دکمهٔ زیر را بزنید. لینک ورود فقط برای شما ساخته می‌شود و یک بار باز می‌شود.',
  'bot.reseller_web.renew_button': '🔄 ساخت لینک تازه',
  'bot.reseller_web.open_button': '🌐 ورود به پنل وب',
  'bot.reseller_web.link':
    '🔐 لینک ورود به پنل نماینده آماده است.\n\nاین لینک فقط یک بار باز می‌شود و تا {minutes} دقیقه معتبر است. آن را برای کسی نفرستید.',
  'bot.reseller_web.link_button': 'بازکردن پنل نماینده',
  'bot.reseller_web.link_rate_limited':
    '{icon:time} در یک ساعت گذشته چند لینک ورود گرفته‌اید. کمی بعد دوباره امتحان کنید.',
  'bot.reseller_web.unavailable': 'پنل وب نماینده در حال حاضر در دسترس نیست.',
  'bot.reseller_web.expiring_digest':
    '{icon:time} سرویس‌های رو به اتمام شما ({count} سرویس)\n\n{list}\n\nبرای تمدید، پنل نماینده یا بخش «سرویس‌های من» را باز کنید.',
  'bot.reseller_web.daily_sales': '📊 گزارش فروش {date}\n\nتعداد فروش: {count}\nمجموع: {amount}',
  'bot.reseller_web.new_device':
    '🔔 ورود تازه به پنل نماینده از یک دستگاه یا مرورگر جدید انجام شد.\nاگر این ورود کار شما نبود، از بخش «امنیت» پنل یا با پشتیبانی همهٔ ورودها را ببندید.',
  'bot.reseller_request.already_reseller':
    '👨‍💻 پنل نمایندگی\n\nنمایندگی شما فعال است و قیمت نمایندگی هنگام خرید سرویس اعمال می‌شود.\nورود به پنل وب در حال حاضر باز نیست.',
  'bot.reseller_request.suspended':
    'نمایندگی شما در حال حاضر فعال نیست و ورود به پنل ممکن نیست.\nبرای پیگیری به پشتیبانی پیام دهید. نیازی به درخواست تازه نیست.',
  'bot.reseller_request.status_pending':
    '{icon:time} درخواست نمایندگی شما (شمارهٔ {number}) در انتظار بررسی است.',
  'bot.reseller_request.status_conversing':
    '💬 درخواست نمایندگی شما (شمارهٔ {number}) در حال گفتگو با مدیریت است. پیام‌های مدیریت را با دکمهٔ «پاسخ» جواب بدهید.',
  'bot.reseller_request.cooldown':
    'درخواست قبلی شما رد شد. می‌توانید حدود {days} روز دیگر دوباره درخواست بدهید.\n📝 دلیل: {reason}',
  'bot.reseller_request.unavailable': 'درخواست نمایندگی در حال حاضر در دسترس نیست.',
  'bot.reseller_request.answer_invalid':
    'پاسخ باید خالی نباشد و حداکثر {max} نویسه باشد. دوباره بنویسید.',
  'bot.reseller_request.approved':
    '🎉 درخواست نمایندگی شما تأیید شد و اکنون با سطح «{tier}» نماینده هستید.',
  'bot.reseller_request.rejected':
    '{icon:error} درخواست نمایندگی شما تأیید نشد.\n📝 دلیل: {reason}',
  'bot.reseller_request.message_from_owner':
    '💬 پیام مدیریت دربارهٔ درخواست نمایندگی شما (شمارهٔ {number})\n\n{text}',
  'bot.reseller_request.reply_prompt':
    'پاسخ خود را برای درخواست شمارهٔ {number} بنویسید یا یک عکس بفرستید.',
  'bot.reseller_request.reply_sent': '{icon:success} پاسخ شما به درخواست اضافه شد.',
  'bot.hosted_bot.activation_link':
    '{icon:success} ربات اختصاصی شما (@{bot}) آماده است.\nبرای راه‌اندازی پنل مدیریت آن، این لینک یک‌بارمصرف را باز کنید:\n{url}\n{icon:time} اعتبار لینک تا {expiresAt}',
  'bot.hosted_bot.fee_short':
    '{icon:warning} موجودی کیف پول شما برای هزینهٔ ماهانهٔ ربات اختصاصی @{bot} کافی نیست.\n{icon:amount} هزینهٔ ماهانه: {fee}\n{icon:wallet} کمبود: {shortfall}\nاگر تا {deadline} کیف پول را شارژ نکنید، ربات متوقف می‌شود؛ داده‌های آن حفظ می‌شود و با پرداخت دوباره فعال می‌شود.',
  'bot.reseller_request.thread_closed': 'دربارهٔ این درخواست تصمیم گرفته شده و گفتگو بسته است.',
  'bot.reseller_request.button_start': '▶️ شروع',
  'bot.reseller_request.button_skip': '⏭ رد کردن',
  'bot.reseller_request.button_back': '🔙 بازگشت',
  'bot.reseller_request.button_send': '📤 ارسال',
  'bot.reseller_request.button_edit': '✏️ ویرایش',
  'bot.reseller_request.button_reply': '↩️ پاسخ',
  'bot.admin.reseller_request.tiers':
    '👨‍💻 درخواست نمایندگی شمارهٔ {number}\n\nمتقاضی با کدام سطح نماینده شود؟',
  'bot.admin.reseller_request.confirm':
    '⚠️ تأیید نهایی\n\nمتقاضیِ درخواست {number} با سطح «{tier}» نماینده می‌شود. موجودی و اعتبار او تغییری نمی‌کند.',
  'bot.admin.reseller_request.reject_prompt':
    '❌ رد درخواست {number}\n\nدلیل را بنویسید و بفرستید (اختیاری)، یا «رد بدون دلیل» را بزنید.',
  'bot.admin.reseller_request.message_prompt':
    '💬 پیام به متقاضیِ درخواست {number}\n\nمتن پیام را بنویسید و بفرستید.',
  'bot.admin.reseller_request.done_approved':
    '✅ درخواست {number} تأیید شد؛ متقاضی با سطح «{tier}» نماینده است.',
  'bot.admin.reseller_request.done_rejected': '❌ درخواست {number} رد شد.',
  'bot.admin.reseller_request.done_message':
    '✅ پیام شما برای متقاضیِ درخواست {number} فرستاده شد.',
  'bot.admin.reseller_request.closed':
    'دربارهٔ این درخواست قبلاً تصمیم گرفته شده یا سطح انتخابی دیگر وجود ندارد؛ چیزی تغییر نکرد.',
  'bot.admin.reseller_request.start_bot':
    'برای ادامه، ربات را یک بار در چت خصوصی باز کنید (/start) و دوباره دکمه را بزنید.',
  'bot.admin.reseller_request.cancelled': 'انصراف داده شد؛ چیزی فرستاده نشد.',
  'bot.admin.reseller_request.already_reseller':
    'این متقاضی همین حالا نماینده است؛ چیزی تغییر نکرد و درخواست باز ماند. می‌توانید آن را رد کنید یا سطح او را در صفحهٔ نمایندگان تغییر دهید.',
  'bot.admin.reseller_request.button_confirm': '✅ تأیید نهایی',
  'bot.admin.reseller_request.button_cancel': '✖️ انصراف',
  'bot.admin.reseller_request.button_reject_plain': '❌ رد بدون دلیل',
};
