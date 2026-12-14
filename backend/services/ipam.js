// services/ipam.js — כתובות IP: רשתות, היסטוריית שימוש לכל כתובת, וסריקת ping.
//
// מאיפה יודעים שכתובת בשימוש:
//   1. טבלאות ה-ARP שה-poller כבר קורא מהמתגים (mac_entries). syncFromArp מעתיק משם כל 10 דקות
//      לטבלה ip_history, שבה הכתובת נשמרת גם אחרי ש-mac_entries מוחקת אותה (30 יום).
//   2. סריקת ping של רשת: יומית (רשתות שסומנו) או בלחיצה על "סרוק עכשיו". תופסת מכשירים
//      דלוקים שעוד לא הופיעו ב-ARP. מכשיר שחוסם ping לא יימצא כך.
// כתובת שלא נראתה אף פעם מוצגת כפנויה. כתובת שנראתה, אבל לא בשבוע האחרון, מוצגת כ"הייתה בשימוש".
const { execFile } = require('child_process');
const { getDb } = require('../db/database');
const { queryRows } = require('./dbReader');

const ACTIVE_DAYS      = 7;      // נראתה בתקופה הזו = בשימוש
const MIN_PREFIX       = 22;     // עד 1,024 כתובות ברשת אחת
const MAX_PREFIX       = 30;
const PING_TIMEOUT_MS  = 700;
const SCAN_CONCURRENCY = 32;
const WRITE_CHUNK      = 200;

const IP_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function ipToNum(ip) {
  if (!IP_RE.test(String(ip))) return null;
  return ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
}
function numToIp(n) {
  return [24, 16, 8, 0].map(s => Math.floor(n / 2 ** s) % 256).join('.');
}

// "172.19.4.0/24" → { cidr, network, broadcast, prefix, size }. כתובת עם ביטים של מארח מנורמלת
// לכתובת הרשת (172.19.4.9/24 → 172.19.4.0/24). מחזיר { error } אם לא תקין.
function parseCidr(input) {
  const m = /^\s*([\d.]+)\s*\/\s*(\d{1,2})\s*$/.exec(String(input || ''));
  if (!m) return { error: 'נדרשת רשת בצורה 172.19.4.0/24' };
  const num = ipToNum(m[1]);
  const prefix = Number(m[2]);
  if (num == null) return { error: 'כתובת הרשת לא תקינה' };
  if (prefix < MIN_PREFIX || prefix > MAX_PREFIX) return { error: `גודל הרשת חייב להיות בין /${MIN_PREFIX} ל-/${MAX_PREFIX}` };
  const size = 2 ** (32 - prefix);
  const network = num - (num % size);
  return { cidr: `${numToIp(network)}/${prefix}`, network, broadcast: network + size - 1, prefix, size };
}

// כתובות המארחים ברשת (בלי כתובת הרשת והשידור)
function hostRange(net) {
  return { first: net.network + 1, last: net.broadcast - 1 };
}

// ---- סנכרון מטבלאות ה-ARP ----

// מעתיק מ-mac_entries לכל כתובת: מתי נראתה לראשונה ולאחרונה, ובאיזה MAC לאחרונה. במנות, עם
// שחרור של התהליך בין מנה למנה (כל כתיבה למסד עוצרת את התהליך, ראה writeInChunks ב-poller.js).
async function syncFromArp() {
  const db = getDb();
  // הקריאה הכבדה (כל mac_entries) רצה בחוט נפרד, כדי שלא תעצור את הפולר (ראה dbReader.js).
  // SQLite: עמודה רגילה לצד MAX() נלקחת מהשורה של המקסימום, כלומר ה-MAC האחרון
  const rows = await queryRows(`
    SELECT ip_address AS ip, MIN(last_seen) AS first_seen, MAX(last_seen) AS last_seen, mac_address AS mac
    FROM mac_entries
    WHERE ip_address IS NOT NULL AND ip_address != '' AND last_seen IS NOT NULL
    GROUP BY ip_address
  `);
  const upsert = db.prepare(`
    INSERT INTO ip_history (ip, ip_num, first_seen, last_seen, last_mac, last_source)
    VALUES (?, ?, ?, ?, ?, 'arp')
    ON CONFLICT(ip) DO UPDATE SET
      first_seen  = MIN(first_seen, excluded.first_seen),
      last_mac    = CASE WHEN excluded.last_seen >= last_seen THEN excluded.last_mac ELSE last_mac END,
      last_source = CASE WHEN excluded.last_seen >= last_seen THEN 'arp' ELSE last_source END,
      last_seen   = MAX(last_seen, excluded.last_seen)
  `);
  const valid = rows.map(r => ({ ...r, num: ipToNum(r.ip) })).filter(r => r.num != null);
  for (let i = 0; i < valid.length; i += WRITE_CHUNK) {
    const part = valid.slice(i, i + WRITE_CHUNK);
    db.transaction(() => { for (const r of part) upsert.run(r.ip, r.num, r.first_seen, r.last_seen, r.mac); })();
    await new Promise(r => setImmediate(r));
  }
  return valid.length;
}

// ---- סריקת ping ----

// הצלחה רק כשהגיעה תשובה מהיעד עצמו (TTL=). ping של Windows מחזיר הצלחה גם על
// "Destination host unreachable" מנתב בדרך (כמו ב-fastPing.js).
function pingOnce(ip) {
  return new Promise((resolve) => {
    execFile('ping', ['-n', '1', '-w', String(PING_TIMEOUT_MS), ip],
      { timeout: PING_TIMEOUT_MS + 3000, windowsHide: true },
      (err, stdout) => resolve(!err && /TTL=/i.test(stdout || '')));
  });
}

const _scanning = new Set();   // רשתות שנסרקות עכשיו (באותו תהליך)

// סורק את כל כתובות המארחים ברשת. כתובת שענתה נרשמת ב-ip_history כנראתה עכשיו.
// ping: פונקציה להחלפה בבדיקות.
async function scanSubnet(subnet, { ping = pingOnce } = {}) {
  const net = parseCidr(subnet.cidr);
  if (net.error) throw new Error(net.error);
  if (_scanning.has(subnet.id)) return { busy: true };
  _scanning.add(subnet.id);
  try {
    const { first, last } = hostRange(net);
    const alive = [];
    let next = first;
    async function worker() {
      while (next <= last) {
        const ip = numToIp(next++);
        if (await ping(ip)) alive.push(ip);
      }
    }
    await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, last - first + 1) }, worker));

    const db = getDb();
    const now = Math.floor(Date.now() / 1000);
    const upsert = db.prepare(`
      INSERT INTO ip_history (ip, ip_num, first_seen, last_seen, last_source, last_ping_at)
      VALUES (?, ?, ?, ?, 'ping', ?)
      ON CONFLICT(ip) DO UPDATE SET last_seen = excluded.last_seen, last_source = 'ping', last_ping_at = excluded.last_ping_at
    `);
    for (let i = 0; i < alive.length; i += WRITE_CHUNK) {
      const part = alive.slice(i, i + WRITE_CHUNK);
      db.transaction(() => { for (const ip of part) upsert.run(ip, ipToNum(ip), now, now, now); })();
      await new Promise(r => setImmediate(r));
    }
    db.prepare('UPDATE ip_subnets SET last_scan_at = ?, last_scan_alive = ? WHERE id = ?').run(now, alive.length, subnet.id);
    return { scanned: last - first + 1, alive: alive.length };
  } finally {
    _scanning.delete(subnet.id);
  }
}

// סריקה יומית של הרשתות שסומנו, אחת אחרי השנייה
async function dailyScan() {
  const subnets = getDb().prepare('SELECT * FROM ip_subnets WHERE scan_daily = 1 ORDER BY id').all();
  for (const s of subnets) {
    try {
      const r = await scanSubnet(s);
      if (!r.busy) console.log(`[IPAM] סריקה יומית ${s.cidr}: ${r.alive} מתוך ${r.scanned} ענו`);
    } catch (err) {
      console.warn(`[IPAM] סריקת ${s.cidr} נכשלה:`, err.message);
    }
  }
}

// ---- מצב הכתובות ברשת ----

// status: free (לא נראתה אף פעם) | active (נראתה ב-7 הימים האחרונים) | past (נראתה קודם) |
// device (מכשיר מנוטר במערכת). כתובת הרשת והשידור לא מוחזרות.
function subnetAddresses(db, subnet) {
  const net = parseCidr(subnet.cidr);
  const { first, last } = hostRange(net);
  const now = Math.floor(Date.now() / 1000);
  const activeFrom = now - ACTIVE_DAYS * 86400;

  const hist = new Map(db.prepare(`
    SELECT h.ip, h.ip_num, h.first_seen, h.last_seen, h.last_mac, h.last_source, h.last_ping_at,
           CASE WHEN c.mac IS NULL OR h.last_mac IS NULL OR c.mac = h.last_mac THEN c.hostname END AS hostname
    FROM ip_history h
    LEFT JOIN hostname_cache c ON c.ip = h.ip
    WHERE h.ip_num BETWEEN ? AND ?
  `).all(first, last).map(r => [r.ip_num, r]));

  const devices = new Map();
  for (const d of db.prepare(`SELECT id, ip, COALESCE(NULLIF(TRIM(name), ''), NULLIF(TRIM(sys_name), ''), ip) AS label FROM devices`).all()) {
    const n = ipToNum(d.ip);
    if (n != null && n >= first && n <= last) devices.set(n, d);
  }

  const out = [];
  const counts = { free: 0, active: 0, past: 0, device: 0 };
  for (let n = first; n <= last; n++) {
    const h = hist.get(n);
    const d = devices.get(n);
    let status = 'free';
    if (d) status = 'device';
    else if (h) status = h.last_seen >= activeFrom ? 'active' : 'past';
    counts[status]++;
    out.push({
      ip: numToIp(n), status,
      first_seen: h?.first_seen ?? null, last_seen: h?.last_seen ?? null,
      mac: h?.last_mac ?? null, source: h?.last_source ?? null, last_ping_at: h?.last_ping_at ?? null,
      hostname: h?.hostname ?? null,
      device_id: d?.id ?? null, device_name: d?.label ?? null,
    });
  }
  return { addresses: out, counts, activeDays: ACTIVE_DAYS };
}

// מספרים לכל רשת, לרשימה (בלי לבנות את כל הכתובות)
function subnetCounts(db, subnet) {
  return subnetAddresses(db, subnet).counts;
}

module.exports = {
  ipToNum, numToIp, parseCidr, hostRange, syncFromArp, scanSubnet, dailyScan,
  subnetAddresses, subnetCounts, pingOnce, ACTIVE_DAYS,
};
