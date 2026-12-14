// services/hostnames.js — reverse DNS (PTR) עבור כתובות IP שנצפו ברשת.
// המטרה: להראות שם מחשב לצד IP בכל מקום שמציג endpoints, בהנחה שה-DHCP
// רושם dynamic DNS updates (ברירת מחדל נפוצה בסביבת AD).
//
// כל שורה במטמון נשמרת יחד עם ה-MAC שנראה לכתובת בזמן התרגום. כש-DHCP נותן את אותה כתובת למכשיר אחר
// (MAC אחר), השם הישן לא מוצג, והכתובת מתורגמת מחדש בסבב הבא, בלי לחכות ל-TTL.
const dns = require('dns');
const { getDb } = require('../db/database');
const { queryRows } = require('./dbReader');

const TTL_SEC        = 6 * 3600;   // כמה זמן תוצאה (כולל "לא נמצא") נחשבת טרייה
const ACTIVE_SEC     = 30 * 86400; // כתובות שנראו בחלון הזה נכללות (כמו השמירה של mac_entries)
const MAC_RECHECK_SEC = 900;       // MAC שהתחלף לא מתורגם שוב לפני 15 דקות (נגד הבהוב בין שני מכשירים)
const LOOKUP_TIMEOUT = 1500;       // ms — לא לתקוע את הבדיקה אם ה-DNS לא עונה
const BATCH_SIZE     = 150;        // כמה IPים לרענן בכל סבב cron (כל 5 דקות)
const CONCURRENCY    = 10;         // בדיקות מקבילות בכל סבב

function reverseLookup(ip) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, LOOKUP_TIMEOUT);
    dns.reverse(ip, (err, hostnames) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(!err && hostnames && hostnames.length ? hostnames[0] : null);
    });
  });
}

// הכתובות שצריך לתרגם עכשיו, לפי דחיפות:
//   0. ה-MAC של הכתובת השתנה מאז התרגום: השם שבמטמון כבר לא נכון
//   1. השורה ישנה מ-TTL: שם שאולי לא נכון
//   2. אין שורה במטמון בכלל: עוד לא מוצג שם, ולכן פחות דחוף
// בתוך כל דרגה: הישנה ביותר קודם. כך כתובת שחיכתה ימים לא נדחפת מאחורי רשימה מסודרת בכל סבב.
async function pendingIps(now) {
  const since = now - ACTIVE_SEC;
  // SQLite: עמודה רגילה לצד MAX() נלקחת מהשורה של המקסימום, כלומר ה-MAC האחרון שנראה לכתובת
  // השאילתות רצות בחוט נפרד (ראה dbReader.js), כדי שסריקה של mac_entries לא תעצור את הפולר
  const active = new Map();
  for (const r of await queryRows(`
    SELECT ip_address AS ip, mac_address AS mac, MAX(last_seen) AS seen
    FROM mac_entries
    WHERE ip_address IS NOT NULL AND ip_address != '' AND last_seen > ?
    GROUP BY ip_address
  `, [since])) active.set(r.ip, r.mac);
  // כתובות שנמצאו רק בסריקת ping (ip_history) מקבלות שם גם הן, בלי MAC
  for (const r of await queryRows('SELECT ip FROM ip_history WHERE last_seen > ?', [since])) {
    if (!active.has(r.ip)) active.set(r.ip, null);
  }

  const cache = new Map((await queryRows('SELECT ip, mac, resolved_at FROM hostname_cache')).map(r => [r.ip, r]));
  const todo = [];
  for (const [ip, mac] of active) {
    const c = cache.get(ip);
    if (!c) { todo.push({ ip, mac, rank: 2, at: 0 }); continue; }
    const macChanged = !!mac && !!c.mac && c.mac !== mac && c.resolved_at <= now - MAC_RECHECK_SEC;
    if (macChanged) todo.push({ ip, mac, rank: 0, at: c.resolved_at });
    else if (c.resolved_at <= now - TTL_SEC) todo.push({ ip, mac, rank: 1, at: c.resolved_at });
  }
  todo.sort((a, b) => a.rank - b.rank || a.at - b.at);
  return todo.slice(0, BATCH_SIZE);
}

// מרענן batch של IPים שאין להם תרגום טרי, או ש-MAC שלהם השתנה. נקרא מ-cron תקופתי (services/poller.js)
// ולא בנתיב הבקשה, כדי שדפי ה-UI תמיד יקראו מהמטמון בלבד ולא ימתינו ל-DNS.
async function refreshStaleHostnames() {
  const todo = await pendingIps(Math.floor(Date.now() / 1000));
  if (todo.length === 0) return;
  const db = getDb();

  const upsert = db.prepare(`
    INSERT INTO hostname_cache (ip, hostname, mac, resolved_at)
    VALUES (?, ?, ?, unixepoch())
    ON CONFLICT(ip) DO UPDATE SET hostname = excluded.hostname, mac = excluded.mac, resolved_at = excluded.resolved_at
  `);

  let idx = 0;
  async function worker() {
    while (idx < todo.length) {
      const { ip, mac } = todo[idx++];
      try {
        const hostname = await reverseLookup(ip);
        upsert.run(ip, hostname, mac);
      } catch (_) { /* השאר לא פתור — ינוסה שוב בסבב הבא */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
}

// מצרף hostname לכל שורה עם ip_address, מתוך המטמון בלבד (סינכרוני, מהיר).
// אם לשורה יש MAC, ושם השמור נקבע ל-MAC אחר, השם לא מוצג: הכתובת כבר שייכת למכשיר אחר.
function attachHostnames(rows) {
  const ips = [...new Set(rows.map(r => r.ip_address).filter(Boolean))];
  if (ips.length === 0) return rows;
  const db = getDb();
  const placeholders = ips.map(() => '?').join(',');
  const found = db.prepare(`SELECT ip, hostname, mac FROM hostname_cache WHERE ip IN (${placeholders})`).all(...ips);
  const byIp = new Map(found.map(r => [r.ip, r]));
  return rows.map(r => {
    const c = r.ip_address ? byIp.get(r.ip_address) : null;
    const otherMac = !!(c && c.mac && r.mac_address && c.mac !== r.mac_address);
    return { ...r, hostname: c && !otherMac ? (c.hostname || null) : null };
  });
}

module.exports = { refreshStaleHostnames, attachHostnames, pendingIps };
