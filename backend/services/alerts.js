// services/alerts.js — בדיקת סף ושליחת מיילים
const nodemailer = require('nodemailer');
const { getDb, getSetting } = require('../db/database');
const { decrypt }           = require('./secrets');
const { DEFAULT_DURATION_MIN } = require('./thresholds');
const { tlsOptions }           = require('./smtp');
const { sendTelegram, KINDS }  = require('./telegram');
const { deviceLabel } = require('../lib/deviceLabel');

// מטריקת סף של מכשיר -> סוג ההתראה שהמשתמש בוחר (לטלגרם ולמייל)
const TELEGRAM_KIND = { bandwidth_in: 'device_bandwidth', bandwidth_out: 'device_bandwidth', cpu: 'cpu', mem: 'mem' };

// ברירת המחדל כש-email_types לא נשמר מעולם: מה שהמייל קיבל לפני שאפשר היה לבחור, וגם קו מנותק
const EMAIL_DEFAULT_KINDS = ['device_down', 'link_down', 'device_bandwidth', 'cpu', 'mem', 'port_bandwidth'];

function emailKinds() {
  const stored = getSetting('email_types');
  if (stored == null) return EMAIL_DEFAULT_KINDS;
  return String(stored).split(',').map(s => s.trim()).filter(k => KINDS.includes(k));
}

// האם לשלוח מייל על סוג ההתראה הזה עכשיו: הסוג מסומן בהגדרות, ולא בשעות השקט
function emailAllowed(kind) {
  if (!emailKinds().includes(kind)) return false;
  if (isQuietHours()) {
    console.log(`[Alerts] שעות שקט — מייל (${kind}) לא נשלח`);
    return false;
  }
  return true;
}

// Map של מכשירים שנשלחה להם התראה (למניעת spam)
// deviceId_metric -> unixtime of last alert
const lastAlertSent = new Map();
const ALERT_COOLDOWN_SEC = 3600; // לא לשלוח יותר מפעם בשעה

// הערך חייב להישאר מעל הסף לפחות duration_min דקות לפני שליחת התראה
// (כדי לסנן ספייקים חולפים). המשך נקבע לכל סף בנפרד, ולכן הזמן נמדד בשעון
// ולא בספירת pollים.
// breachRun: key -> { since, last } — תחילת הרצף הנוכחי מעל הסף והדגימה האחרונה בו (unixtime)
const breachRun = new Map();

// האם הרצף מעל הסף נמשך מספיק זמן? רושם את הדגימה הנוכחית ברצף.
function sustainedLongEnough(key, now, durationMin, intervalSec) {
  let run = breachRun.get(key);
  // חלפו יותר משני מרווחי poll וחצי מהדגימה הקודמת: לא ראינו מה קרה בינתיים,
  // ולכן הרצף מתחיל מחדש ולא נחשב כאילו נמשך ברציפות.
  if (!run || now - run.last > intervalSec * 2.5) {
    run = { since: now, last: now };
    breachRun.set(key, run);
  } else {
    run.last = now;
  }
  if (durationMin <= 0) return true;

  // המרווח בין שני pollים של אותו מכשיר סוטה בכמה שניות מ-poll_interval_sec (ה-SNMP walk
  // לא נמשך אותו זמן בכל סבב). הסטייה לא צריכה לדחות את ההתראה סבב שלם, אבל הרצף
  // חייב להשתרע על לפחות שתי דגימות.
  const slack   = Math.min(60, Math.floor(intervalSec * 0.2));
  const elapsed = now - run.since;
  return elapsed > 0 && elapsed + slack >= durationMin * 60;
}

// ערכי placeholder שהגיעו עם הפרויקט. אם הם נשארו — SMTP לא הוגדר באמת,
// וניסיון לשלוח אליהם רק תולה את התהליך על פתרון DNS שלעולם לא יצליח.
const PLACEHOLDER_HOSTS = ['mail.company.local', 'smtp.company.local', 'localhost.localdomain'];

// בנה transporter על פי הגדרות SMTP שב-DB
function createTransporter() {
  const host = (getSetting('smtp_host') || process.env.SMTP_HOST || '').trim();
  const port = parseInt(getSetting('smtp_port') || process.env.SMTP_PORT || '25');
  const user = getSetting('smtp_user') || process.env.SMTP_USER || '';
  const pass = decrypt(getSetting('smtp_pass') || '') || process.env.SMTP_PASS || '';

  if (!host) return null;
  if (PLACEHOLDER_HOSTS.includes(host.toLowerCase())) return null;

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: user ? { user, pass } : undefined,
    tls: tlsOptions(), // ראה services/smtp.js: מאמתים תעודה כשנשלחות סיסמאות (smtp_tls_verify לשליטה ידנית)
    // תקרות זמן מפורשות. ברירות המחדל של nodemailer הן דקתיים לחיבור
    // ועשר דקות ל-socket — נצח מבחינת לולאת ניטור.
    connectionTimeout: 5000,
    greetingTimeout:   5000,
    socketTimeout:     10000,
    dnsTimeout:        3000,
  });
}

// מפסק: אחרי כשל, לא מנסים שוב במשך דקות. בלי זה כל מכשיר שנופל
// מייצר ניסיון DNS/SMTP נוסף, וההשהיות מצטברות על כל הסבב.
let _smtpFailedUntil = 0;
const SMTP_BACKOFF_MS = 5 * 60 * 1000;

// בדיקה האם כרגע בתוך חלון שעות שקט (maintenance window).
// אם כן — לא שולחים מיילים, אבל ממשיכים לרשום ל-DB.
function isQuietHours() {
  const from = (getSetting('alert_quiet_from') || '').trim();  // e.g. "02:00"
  const to   = (getSetting('alert_quiet_to')   || '').trim();  // e.g. "08:00"
  if (!from || !to) return false;

  const now  = new Date();
  const cur  = now.getHours() * 60 + now.getMinutes();
  const [fh, fm] = from.split(':').map(Number);
  const [th, tm] = to.split(':').map(Number);
  const start = fh * 60 + fm;
  const end   = th * 60 + tm;

  return start <= end ? (cur >= start && cur < end)   // e.g. 02:00-08:00
                      : (cur >= start || cur < end);  // e.g. 22:00-06:00 (חוצה חצות)
}

// שלח מייל התראה.
//
// חשוב: הפונקציה הזו נקראת מתוך לולאת ה-polling. היא לעולם לא תחזיק
// את הקורא — כשל SMTP או DNS תלוי היה מקפיא את סריקת כל שאר המכשירים
// ומפיל את הניטור כולו בגלל בעיה במייל.
function sendAlertEmail(subject, body) {
  if (Date.now() < _smtpFailedUntil) return Promise.resolve();

  const transporter = createTransporter();
  if (!transporter) return Promise.resolve();

  const from       = getSetting('smtp_from')        || process.env.SMTP_FROM;
  const recipients = getSetting('alert_recipients') || process.env.ALERT_RECIPIENTS;
  if (!recipients) return Promise.resolve();

  transporter.sendMail({ from, to: recipients, subject, text: body })
    .then(() => {
      _smtpFailedUntil = 0;
      console.log(`[Alerts] מייל נשלח: ${subject}`);
    })
    .catch((err) => {
      _smtpFailedUntil = Date.now() + SMTP_BACKOFF_MS;
      console.error(`[Alerts] כשל בשליחת מייל (${err.message}). ` +
                    `משהה ניסיונות ל-${SMTP_BACKOFF_MS / 60000} דקות.`);
    })
    .finally(() => { try { transporter.close(); } catch {} });

  // לא ממתינים לתוצאה — הניטור ממשיך
  return Promise.resolve();
}

// בנה קישור ישיר למכשיר בממשק (אם app_base_url מוגדר)
function deviceLink(deviceId) {
  const base = (getSetting('app_base_url') || '').trim().replace(/\/$/, '');
  return base ? `\nקישור: ${base}/devices/${deviceId}` : '';
}

// קישור ישיר לפורט ספציפי (גולל ומדגיש את הפורט)
function portLink(deviceId, ifIndex) {
  const base = (getSetting('app_base_url') || '').trim().replace(/\/$/, '');
  return base ? `\nקישור לפורט: ${base}/devices/${deviceId}?port=${ifIndex}` : '';
}

// בדוק metrics של מכשיר וצור התראה אם חצה סף
async function checkThresholds(device, metrics) {
  const db = getDb();
  const now = Math.floor(Date.now() / 1000);

  // טען pragim לכל מכשיר ואת ברירת המחדל הגלובלית
  const thresholds = db.prepare(`
    SELECT metric, threshold_pct, duration_min
    FROM alert_thresholds
    WHERE (device_id = ? OR device_id IS NULL) AND port_if_index IS NULL AND enabled = 1
    ORDER BY device_id DESC  -- מכשיר ספציפי מנצח גלובלי
  `).all(device.id);

  // בנה map של metric -> { pct, durationMin } (הראשון שנמצא הוא הספציפי ביותר)
  const threshMap = {};
  for (const t of thresholds) {
    if (!(t.metric in threshMap)) {
      threshMap[t.metric] = { pct: t.threshold_pct, durationMin: t.duration_min ?? DEFAULT_DURATION_MIN };
    }
  }

  // כמה זמן עובר בין שני pollים של המכשיר — הבסיס לחישוב משך הרצף מעל הסף
  const intervalSec = device.poll_interval_sec > 0 ? device.poll_interval_sec : 300;

  // מפתחות של אירועים שחייבים להישאר פתוחים: התנאי עדיין מתקיים, או שאין קריאה
  // ולכן לא ידוע אם הוא חלף. כל אירוע פתוח אחר של המכשיר נסגר בסוף הבדיקה.
  const keepOpen = new Set();

  const maxBps = getMaxBps(device);
  const checks = [
    { metric: 'bandwidth_in',  value: metrics.total_in_bps,  maxBps, label: 'תעבורה נכנסת כוללת' },
    { metric: 'bandwidth_out', value: metrics.total_out_bps, maxBps, label: 'תעבורה יוצאת כוללת' },
    { metric: 'cpu',           value: metrics.cpu_pct,  maxBps: 100, label: 'CPU' },
    { metric: 'mem',           value: metrics.mem_pct,  maxBps: 100, label: 'זיכרון' },
  ];

  for (const check of checks) {
    if (check.value == null) { keepOpen.add(check.metric); continue; }  // אין קריאה — לא ידוע אם התנאי חלף
    if (!(check.metric in threshMap)) continue;

    const pct = check.metric.startsWith('bandwidth')
      ? (check.value / (check.maxBps || 1)) * 100
      : check.value;

    const { pct: threshold, durationMin } = threshMap[check.metric];
    const key = `${device.id}_${check.metric}`;

    if (pct < threshold) {
      breachRun.delete(key); // ספייק נעלם — אפס את הרצף
      continue;
    }

    keepOpen.add(check.metric);  // הערך מעל הסף: אירוע פתוח נשאר פתוח, גם בזמן ה-cooldown

    // הרצף מעל הסף עדיין לא נמשך מספיק זמן
    if (!sustainedLongEnough(key, now, durationMin, intervalSec)) continue;

    const lastSent = lastAlertSent.get(key) || 0;
    if (now - lastSent < ALERT_COOLDOWN_SEC) continue;

    // מצא את הפורט הכי עמוס עבור התראות bandwidth
    let topPortDetail = '';
    if (check.metric.startsWith('bandwidth')) {
      const bpsCol = check.metric === 'bandwidth_out' ? 'out_bps' : 'in_bps';
      const topPort = db.prepare(`
        SELECT if_name, if_descr, if_alias, if_speed, ${bpsCol} AS bps
        FROM ports
        WHERE device_id = ? AND oper_status = 'up' AND if_speed > 0 AND ${bpsCol} > 0
        ORDER BY ${bpsCol} DESC LIMIT 1
      `).get(device.id);

      if (topPort) {
        const portName = topPort.if_alias || topPort.if_name || topPort.if_descr || 'Port?';
        const portPct  = Math.round((topPort.bps / topPort.if_speed) * 100);
        topPortDetail  = ` | פורט: ${portName} (${portPct}%)`;
      }
    }

    const message = `${deviceLabel(device)} — ${check.label}: ${Math.round(pct)}%${topPortDetail} (סף: ${threshold}%)`;

    db.prepare(`
      INSERT INTO alert_events (device_id, metric, value, threshold, message)
      VALUES (?, ?, ?, ?, ?)
    `).run(device.id, check.metric, Math.round(pct * 10) / 10, threshold, message);

    lastAlertSent.set(key, now);

    // טלגרם: לא מחכים לתוצאה, והמייל למטה נשלח בכל מקרה
    sendTelegram(TELEGRAM_KIND[check.metric], `⚠️ ${message}${deviceLink(device.id)}`);

    if (emailAllowed(TELEGRAM_KIND[check.metric])) await sendAlertEmail(
      `[NetMonitor] התראה: ${deviceLabel(device)} — ${check.label} ${Math.round(pct)}%`,
      `מכשיר: ${deviceLabel(device)} (${device.ip})\n` +
      `מטריקה: ${check.label}\n` +
      `ערך: ${Math.round(pct)}%\n` +
      `סף: ${threshold}%\n` +
      (durationMin > 0 ? `מעל הסף לפחות: ${durationMin} דקות\n` : '') +
      (topPortDetail ? `פורט הכי עמוס:${topPortDetail.replace(' | פורט: ', ' ')}\n` : '') +
      `זמן: ${new Date().toLocaleString('he-IL')}` +
      deviceLink(device.id)
    );
  }

  // התראות per-port — כל פורט פעיל עם מהירות ידועה נבדק בנפרד
  await checkPortThresholds(device, threshMap, now, intervalSec, keepOpen);

  closeClearedEvents(device.id, keepOpen);
}

const THRESHOLD_EVENT_METRICS_SQL =
  "'bandwidth_in','bandwidth_out','cpu','mem','port_bandwidth_in','port_bandwidth_out'";

// מפתח של אירוע פתוח: המטריקה, ובאירוע פורט גם ה-if_index
function eventKey(metric, ifIndex) {
  return ifIndex == null ? metric : `${metric}:${ifIndex}`;
}

// אירוע תעבורה/CPU/זיכרון נסגר מעצמו כשהתנאי חלף: הערך חזר מתחת לסף, הסף הוסר או כובה,
// או שהפורט כבר לא פעיל. כל עוד התנאי מתקיים האירוע נשאר פתוח, גם כשלא נשלחת התראה
// חדשה בגלל ה-cooldown. אירועי DOWN ונפילת נתיב נסגרים במסלולים שלהם.
function closeClearedEvents(deviceId, keepOpen) {
  try {
    const db = getDb();
    const open = db.prepare(`
      SELECT id, metric, port_if_index FROM alert_events
      WHERE device_id = ? AND resolved_at IS NULL AND metric IN (${THRESHOLD_EVENT_METRICS_SQL})
    `).all(deviceId);
    const cleared = open.filter(e => !keepOpen.has(eventKey(e.metric, e.port_if_index)));
    if (cleared.length === 0) return;

    const close = db.prepare('UPDATE alert_events SET resolved_at = unixepoch() WHERE id = ? AND resolved_at IS NULL');
    db.transaction(() => { for (const e of cleared) close.run(e.id); })();
  } catch (err) {
    // כשל בסגירת אירועים לא יכול להפיל את סבב ה-polling: חריגה מ-checkThresholds
    // נתפסת ב-pollDevice ומסמנת את המכשיר כ-DOWN.
    console.error(`[Alerts] סגירת אירועים שחלפו נכשלה: ${err.message}`);
  }
}

// אירועים של מכשיר שנמחק (device_id = NULL) נסגרים רק 14 ימים אחרי שהמכשיר נמחק,
// כדי שיישארו גלויים לזמן מה. ה-DB לא שומר מתי המכשיר נמחק, ולכן הריצה הראשונה שרואה
// אירוע יתום רושמת את הזמן (orphaned_at), והסגירה נספרת ממנו. נקרא פעם בשעה מה-poller.
const ORPHAN_CLOSE_AFTER_DAYS = 14;

function maintainAlertEvents() {
  const db = getDb();
  // אירוע 'path' הוא של המערכת כולה ולכן device_id שלו NULL מלכתחילה — הוא נסגר בהתאוששות הנתיב
  db.prepare(`
    UPDATE alert_events SET orphaned_at = unixepoch()
    WHERE device_id IS NULL AND orphaned_at IS NULL AND resolved_at IS NULL AND metric != 'path'
  `).run();
  const closed = db.prepare(`
    UPDATE alert_events SET resolved_at = unixepoch()
    WHERE orphaned_at IS NOT NULL AND resolved_at IS NULL AND orphaned_at < unixepoch() - ?
  `).run(ORPHAN_CLOSE_AFTER_DAYS * 86400).changes;
  if (closed > 0) {
    console.log(`[Alerts] נסגרו ${closed} אירועים של מכשירים שנמחקו לפני יותר מ-${ORPHAN_CLOSE_AFTER_DAYS} ימים`);
  }
  return closed;
}

// סף פורט ייעודי מנצח את סף המכשיר/הגלובלי. סף פורט בלי משך משלו יורש את המשך של הסף שהוא דורס.
function effectivePortRule(portRule, baseRule) {
  if (!portRule) return baseRule || null;
  return {
    pct:         portRule.pct,
    durationMin: portRule.durationMin ?? (baseRule ? baseRule.durationMin : DEFAULT_DURATION_MIN),
  };
}

async function checkPortThresholds(device, threshMap, now, intervalSec, keepOpen) {
  const db = getDb();

  // טען כל ה-overrides הייעודיים לפורטים של מכשיר זה בבת אחת
  const portOverrideRows = db.prepare(`
    SELECT if_index, metric, threshold_pct, duration_min
    FROM alert_port_thresholds
    WHERE device_id = ? AND enabled = 1
  `).all(device.id);
  if (!threshMap['bandwidth_in'] && !threshMap['bandwidth_out'] && portOverrideRows.length === 0) return;

  const portOverrides = {};
  for (const r of portOverrideRows) {
    if (!portOverrides[r.if_index]) portOverrides[r.if_index] = {};
    portOverrides[r.if_index][r.metric] = { pct: r.threshold_pct, durationMin: r.duration_min };
  }

  const ports = db.prepare(`
    SELECT if_index, if_name, if_descr, if_alias, if_speed, in_bps, out_bps
    FROM ports
    WHERE device_id = ? AND oper_status = 'up' AND if_speed > 0
  `).all(device.id);

  const devLabel = deviceLabel(device);

  for (const port of ports) {
    const portLabel = port.if_alias || port.if_name || port.if_descr || `Port ${port.if_index}`;
    const po = portOverrides[port.if_index] || {};

    const inRule  = effectivePortRule(po['bandwidth_in'],  threshMap['bandwidth_in']);
    const outRule = effectivePortRule(po['bandwidth_out'], threshMap['bandwidth_out']);

    const portChecks = [
      { dir: 'out', bps: port.out_bps, rule: outRule, label: 'תעבורה יוצאת',  metric: 'port_bandwidth_out' },
      { dir: 'in',  bps: port.in_bps,  rule: inRule,  label: 'תעבורה נכנסת', metric: 'port_bandwidth_in'  },
    ];

    for (const pc of portChecks) {
      if (pc.bps == null) { keepOpen.add(eventKey(pc.metric, port.if_index)); continue; }  // אין קריאה
      if (!pc.rule) continue;
      const { pct: threshold, durationMin } = pc.rule;
      const pct = (pc.bps / port.if_speed) * 100;
      const key = `${device.id}_port_${port.if_index}_${pc.dir}`;

      if (pct < threshold) {
        breachRun.delete(key); // ספייק נעלם — אפס את הרצף
        continue;
      }

      keepOpen.add(eventKey(pc.metric, port.if_index));  // הפורט מעל הסף: אירוע פתוח נשאר פתוח

      // הרצף מעל הסף עדיין לא נמשך מספיק זמן
      if (!sustainedLongEnough(key, now, durationMin, intervalSec)) continue;

      const lastSent = lastAlertSent.get(key) || 0;
      if (now - lastSent < ALERT_COOLDOWN_SEC) continue;

      const msg = `${devLabel} — פורט ${portLabel} [${port.if_index}]: ${pc.label} ${Math.round(pct)}% (סף: ${threshold}%)`;
      db.prepare(`
        INSERT INTO alert_events (device_id, metric, value, threshold, message, port_if_index)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(device.id, pc.metric, Math.round(pct * 10) / 10, threshold, msg, port.if_index);

      lastAlertSent.set(key, now);

      if (emailAllowed('port_bandwidth')) await sendAlertEmail(
        `[NetMonitor] פורט עמוס: ${devLabel} — ${portLabel}`,
        `מכשיר: ${devLabel} (${device.ip})\n` +
        `פורט: ${portLabel} [if_index: ${port.if_index}]\n` +
        `מטריקה: ${pc.label}\n` +
        `ערך: ${Math.round(pct)}%\n` +
        `סף: ${threshold}%\n` +
        (durationMin > 0 ? `מעל הסף לפחות: ${durationMin} דקות\n` : '') +
        `זמן: ${new Date().toLocaleString('he-IL')}` +
        portLink(device.id, port.if_index)
      );
    }
  }
}

// סך קיבולת bandwidth של המכשיר (bps) — סכום כל הפורטים הפיזיים הפעילים.
// Bridge-Aggregation ו-Eth-Trunk הם ממשקים לוגיים שמסכמים פורטים פיזיים;
// כללתם יגרום לספירה כפולה מול total_out_bps שמסכם אותם.
function getMaxBps(device) {
  const db = getDb();
  const row = db.prepare(`
    SELECT SUM(if_speed) AS total_speed FROM ports
    WHERE device_id = ? AND oper_status = 'up' AND if_speed > 0
      AND if_name NOT LIKE 'Bridge-Aggregation%'
      AND if_name NOT LIKE 'Eth-Trunk%'
      AND if_name NOT LIKE 'Port-Channel%'
      AND if_name NOT LIKE 'LAG%'
  `).get(device.id);
  return row?.total_speed || (1000 * 1000 * 1000); // ברירת מחדל 1Gbps
}

// רשום התראת DOWN לפי סטטוס
async function checkDeviceDown(device) {
  if (device.status !== 'down') return;

  const db = getDb();
  const key = `${device.id}_status`;
  const now = Math.floor(Date.now() / 1000);
  const lastSent = lastAlertSent.get(key) || 0;

  if (now - lastSent < ALERT_COOLDOWN_SEC) return;

  // בדוק שאין כבר event פתוח (resolved_at IS NULL)
  const existing = db.prepare(`
    SELECT id FROM alert_events
    WHERE device_id = ? AND metric = 'status' AND resolved_at IS NULL
    LIMIT 1
  `).get(device.id);

  if (existing) return;

  db.prepare(`
    INSERT INTO alert_events (device_id, metric, value, threshold, message)
    VALUES (?, 'status', 0, 1, ?)
  `).run(device.id, `${deviceLabel(device)} ירד מהרשת (DOWN)`);

  lastAlertSent.set(key, now);

  // טלגרם לא כפוף לשעות שקט: המטרה שלו היא שנפילה לא תיפול בין הכיסאות בערב
  sendTelegram('device_down', `🔴 ${deviceLabel(device)} (${device.ip}) לא מגיב — DOWN${deviceLink(device.id)}`);

  if (!emailAllowed('device_down')) return;

  await sendAlertEmail(
    `[NetMonitor] מכשיר DOWN: ${deviceLabel(device)}`,
    `מכשיר: ${deviceLabel(device)} (${device.ip})\n` +
    `סטטוס: DOWN — לא מגיב\n` +
    `זמן: ${new Date().toLocaleString('he-IL')}` +
    deviceLink(device.id)
  );
}

// אתחול מתג: זמן הפעולה (sysUpTime) ירד מאז הבדיקה הקודמת. נשלח גם כשהנפילה עצמה לא
// נתפסה — אתחול מהיר, או שהניטור לא פעל באותה שעה (22/10/2026: מתגים אותחלו בלילה
// בזמן שה-poller היה מושבת, ולא נשלחה שום הודעה). נרשם כאירוע סגור בלוג ההתראות,
// ונשלח באותו ערוץ של התראות DOWN.
//
// הודעת האתחול נשלחת עם הודעות החזרה (device_up), כי המתג פועל ברגע שהיא נכתבת. אם האתחול
// היה בזמן נפילה שהודעת החזרה שלה כבר יצאה, recoveredAt הוא רגע החזרה, וההודעה אומרת זאת.
// כשהאתחול ידוע כבר ברגע החזרה, הוא נכנס להודעת החזרה עצמה (resolveDeviceDown) ולא נשלח כאן.
function eventTime(ts) {
  const d = new Date(ts * 1000);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString('he-IL')
    : d.toLocaleString('he-IL');
}

function uptimeDays(sec) {
  return Math.max(0, Math.round((sec || 0) / 86400));
}

function recordReboot(device, bootedAt, prevUptimeSec) {
  getDb().prepare(`
    INSERT INTO alert_events (device_id, metric, value, threshold, message, resolved_at)
    VALUES (?, 'reboot', ?, 0, ?, unixepoch())
  `).run(device.id, uptimeDays(prevUptimeSec),
    `${deviceLabel(device)} אותחל (זמן הפעולה התאפס) — עלה ב-${new Date(bootedAt * 1000).toLocaleString('he-IL')}`);
}

function alertDeviceReboot(device, bootedAt, prevUptimeSec, recoveredAt = null) {
  const label = deviceLabel(device);
  const prevDays = uptimeDays(prevUptimeSec);
  recordReboot(device, bootedAt, prevUptimeSec);

  const what = recoveredAt
    ? `אותחל ב-${eventTime(bootedAt)} במהלך הנפילה, וחזר לפעול ב-${eventTime(recoveredAt)}.`
    : `אותחל ב-${eventTime(bootedAt)} בלי שזוהתה נפילה, וכרגע הוא פועל.`;
  sendTelegram('device_up',
    `🔄 ${label} (${device.ip}) ${what} לפני כן פעל ${prevDays} ימים.${deviceLink(device.id)}`);
  if (!emailAllowed('device_up')) return;
  sendAlertEmail(
    `[NetMonitor] מתג אותחל: ${label}`,
    `מכשיר: ${label} (${device.ip})\n` +
    `${what}\n` +
    `לפני האתחול פעל ${prevDays} ימים\n` +
    `זמן הזיהוי: ${new Date().toLocaleString('he-IL')}` +
    deviceLink(device.id)
  );
}

// סגור event DOWN כשמכשיר חוזר UP ושלח הודעת חזרה. reboot = { bootedAt, prevUptimeSec } כשכבר
// ידוע שהמתג אותחל, ואז האתחול נכנס לאותה הודעה. מחזיר true אם נשלחה הודעת חזרה.
function resolveDeviceDown(device, reboot = null) {
  const db = getDb();
  // הודעת "חזר" רק אם נפילה באמת נפתחה (3 כשלונות ברצף), כדי שכשל חולף לא ייצור הודעת חזרה בלי הודעת נפילה
  const open = db.prepare(`
    SELECT sent_at FROM alert_events
    WHERE device_id = ? AND metric = 'status' AND resolved_at IS NULL LIMIT 1
  `).get(device.id);
  if (open) {
    const nowSec = Math.floor(Date.now() / 1000);
    const mins = Math.max(1, Math.round((nowSec - open.sent_at) / 60));
    const label = deviceLabel(device);
    let rebootText = '';
    if (reboot) {
      recordReboot(device, reboot.bootedAt, reboot.prevUptimeSec);
      rebootText = ` המתג אותחל ב-${eventTime(reboot.bootedAt)}, ולפני כן פעל ${uptimeDays(reboot.prevUptimeSec)} ימים.`;
    }
    sendTelegram('device_up',
      `🟢 ${label} (${device.ip}) חזר לפעול ב-${eventTime(nowSec)}, אחרי ${mins} דקות למטה.${rebootText}${deviceLink(device.id)}`);
    if (emailAllowed('device_up')) {
      sendAlertEmail(
        `[NetMonitor] מכשיר חזר: ${label}`,
        `מכשיר: ${label} (${device.ip})\n` +
        `סטטוס: חזר לפעול — היה למטה כ-${mins} דקות\n` +
        (reboot ? `אותחל: המתג עלה ב-${new Date(reboot.bootedAt * 1000).toLocaleString('he-IL')}, ולפני כן פעל ${uptimeDays(reboot.prevUptimeSec)} ימים\n` : '') +
        `זמן: ${new Date().toLocaleString('he-IL')}` +
        deviceLink(device.id)
      );
    }
  }

  db.prepare(`
    UPDATE alert_events
    SET resolved_at = unixepoch()
    WHERE device_id = ? AND metric = 'status' AND resolved_at IS NULL
  `).run(device.id);

  // נקה cooldown
  lastAlertSent.delete(`${device.id}_status`);
  return !!open;
}

module.exports = { checkThresholds, checkDeviceDown, resolveDeviceDown, alertDeviceReboot, sendAlertEmail, emailAllowed, isQuietHoursNow: () => isQuietHours(), maintainAlertEvents, EMAIL_DEFAULT_KINDS };
