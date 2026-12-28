// db/database.js — SQLite דרך node:sqlite (מובנה ב-Node, ללא compilation)
// מחליף את sql.js: קובץ אמיתי עם נעילות OS במקום עותק בזיכרון שנכתב במלואו
// בכל שינוי — מה שאיפשר לתהליכים מקבילים לדרוס זה את זה.
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs   = require('fs');

let _sqlDb  = null;   // ה-DatabaseSync הפנימי
let _facade = null;   // wrapper שמחקה better-sqlite3

// ---- נתיב ----

// נתיב יחסי נפתר מול שורש ה-backend, לא מול ה-CWD — כדי שה-poller
// יוכל לרוץ כתהליך נפרד שמופעל מכל תיקייה.
function getDbPath() {
  const configured = process.env.DB_PATH || './db/netmonitor.db';
  return path.isAbsolute(configured)
    ? configured
    : path.resolve(path.join(__dirname, '..'), configured);
}

// ---- המרת ערכים ----

// node:sqlite מקבל רק null/number/bigint/string/Buffer.
// ממיר undefined ו-boolean כמו ש-better-sqlite3 היה מצפה.
function toBindable(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

// ---- Statement wrapper (API זהה ל-better-sqlite3) ----

// שומר statements מוכנים לפי SQL — ה-poller מכין את אותן שאילתות
// בלולאות חמות, ואין טעם לקמפל אותן מחדש בכל איטרציה.
const _stmtCache = new Map();

// פקודה איטית: כל קריאה למסד היא סינכרונית ועוצרת את כל התהליך עד שהיא נגמרת. פקודה שלקחה
// יותר מ-3 שניות נרשמת ללוג עם תחילת ה-SQL, כדי שבהקפאה הבאה יהיה ברור מה עצר את התהליך
// (מסד נעול, דיסק איטי או שאילתה כבדה), ולא רק שהוא עמד.
const SLOW_SQL_MS = 3000;
function timed(label, fn) {
  const t0 = process.hrtime.bigint();
  try { return fn(); }
  finally {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (ms >= SLOW_SQL_MS) {
      console.warn(`[DB] פקודה איטית ${(ms / 1000).toFixed(1)} שניות: ${label.replace(/\s+/g, ' ').trim().slice(0, 120)}`);
    }
  }
}

function compiled(sql) {
  let stmt = _stmtCache.get(sql);
  if (!stmt) {
    stmt = _sqlDb.prepare(sql);
    _stmtCache.set(sql, stmt);
  }
  return stmt;
}

class Statement {
  constructor(sql) {
    this._sql = sql;
  }

  all(...args) {
    return timed(this._sql, () => compiled(this._sql).all(...args.flat().map(toBindable)));
  }

  get(...args) {
    return timed(this._sql, () => compiled(this._sql).get(...args.flat().map(toBindable)));
  }

  run(...args) {
    const { changes, lastInsertRowid } = timed(this._sql, () => compiled(this._sql).run(...args.flat().map(toBindable)));
    // node:sqlite עשוי להחזיר BigInt בטבלאות גדולות — הקוד הקורא מצפה למספר
    return {
      changes:         typeof changes === 'bigint' ? Number(changes) : changes,
      lastInsertRowid: typeof lastInsertRowid === 'bigint' ? Number(lastInsertRowid) : lastInsertRowid,
    };
  }
}

// ---- DbFacade — ה-API החיצוני ----

class DbFacade {
  prepare(sql) {
    return new Statement(sql);
  }

  // מריץ SQL מרובה-שאילתות (למשל schema.sql)
  exec(sql) {
    timed(sql, () => _sqlDb.exec(sql));
  }

  // PRAGMA: journal_mode, foreign_keys וכו'
  pragma(str) {
    try { _sqlDb.exec(`PRAGMA ${str}`); } catch {}
  }

  // עוטף פונקציה ב-transaction
  transaction(fn) {
    return (...args) => {
      timed('BEGIN', () => _sqlDb.exec('BEGIN'));
      try {
        const result = fn(...args);
        timed('COMMIT', () => _sqlDb.exec('COMMIT'));
        return result;
      } catch (e) {
        try { _sqlDb.exec('ROLLBACK'); } catch {}
        throw e;
      }
    };
  }
}

// ---- Init (async, קרא פעם אחת מ-server.js) ----

async function initDb() {
  if (_facade) return _facade;

  const dbPath = getDbPath();
  const dir    = path.dirname(dbPath);

  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  _sqlDb = new DatabaseSync(dbPath);

  // הגדרות ביצועים וזהות
  // WAL מאפשר קורא וכותב במקביל — קריטי כשה-poller בתהליך נפרד מה-web.
  _sqlDb.exec('PRAGMA journal_mode = WAL');
  _sqlDb.exec('PRAGMA foreign_keys = ON');
  _sqlDb.exec('PRAGMA synchronous = NORMAL');
  // אם תהליך אחר מחזיק כתיבה — המתן במקום ליפול על SQLITE_BUSY
  _sqlDb.exec('PRAGMA busy_timeout = 5000');
  // אחרי checkpoint מלא קובץ ה-WAL מקוצץ לגודל הזה. בלי מגבלה הוא נשאר בגודל המרבי שהגיע
  // אליו (1.1GB ב-2026-10), וכל פתיחה ראשונה אחרי נפילה צריכה לסרוק את כולו.
  _sqlDb.exec('PRAGMA journal_size_limit = 67108864');
  // מטמון של 32MB במקום ברירת המחדל (2MB): מסד הנתונים כ-365MB, וטבלת ה-MAC לבדה מיליון שורות
  _sqlDb.exec('PRAGMA cache_size = -32768');

  // הפעל schema (יוצר טבלאות אם לא קיימות)
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  _sqlDb.exec(schema);

  // migrations — עמודות שנוספו אחרי schema ראשוני
  for (const sql of [
    'ALTER TABLE ports            ADD COLUMN if_alias      TEXT',
    'ALTER TABLE devices          ADD COLUMN vendor        TEXT',
    'ALTER TABLE devices          ADD COLUMN model         TEXT',
    'ALTER TABLE devices          ADD COLUMN hw_status     TEXT',
    'ALTER TABLE alert_thresholds ADD COLUMN port_if_index INTEGER',
    // כמה דקות הערך חייב להישאר מעל הסף לפני התראה. שורות קיימות מקבלות 5 — ההתנהגות שהייתה קודם.
    'ALTER TABLE alert_thresholds ADD COLUMN duration_min  INTEGER DEFAULT 5',
    'ALTER TABLE alert_events     ADD COLUMN port_if_index INTEGER',
    // מתי התגלה שהמכשיר של האירוע נמחק — האירוע נסגר אוטומטית 14 ימים אחרי (ראה maintainAlertEvents)
    'ALTER TABLE alert_events     ADD COLUMN orphaned_at   INTEGER',
    // ביטול טוקנים: כל טוקן שהונפק לפני הרגע הזה נדחה (יציאה, החלפת סיסמה/תפקיד, איפוס 2FA)
    'ALTER TABLE user_accounts    ADD COLUMN token_valid_after INTEGER DEFAULT 0',
    // סוד 2FA חדש שממתין לאישור בקוד. הסוד הפעיל (totp_secret) לא נדרס עד שהקוד אושר.
    'ALTER TABLE user_accounts    ADD COLUMN totp_pending_secret TEXT',
    'ALTER TABLE audit_log        ADD COLUMN msg_key       TEXT',
    'ALTER TABLE audit_log        ADD COLUMN msg_params    TEXT',
    // מתי נשמר uptime_sec — זיהוי אתחול משווה לזמן הפעולה הצפוי (ישן + הזמן שעבר מאז)
    'ALTER TABLE devices          ADD COLUMN uptime_at     INTEGER',
  ]) {
    try { _sqlDb.exec(sql); } catch (_) {}   // כבר קיים — מתעלמים
  }

  // unique index: אפשר סף ייעודי לפורט ספציפי (device + port + metric)
  try {
    _sqlDb.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_at_port_threshold ' +
      'ON alert_thresholds(device_id, port_if_index, metric) WHERE port_if_index IS NOT NULL'
    );
  } catch (_) {}

  // תיקון: UNIQUE(device_id, metric) לא מונע כפילויות כש-device_id IS NULL
  // (ב-SQLite NULL != NULL). מנקים כפילויות קיימות ומוסיפים partial index.
  _sqlDb.exec(`
    DELETE FROM alert_thresholds
    WHERE device_id IS NULL
      AND id NOT IN (
        SELECT MIN(id) FROM alert_thresholds
        WHERE device_id IS NULL
        GROUP BY metric
      )
  `);
  try {
    _sqlDb.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_at_global_metric ' +
      'ON alert_thresholds(metric) WHERE device_id IS NULL'
    );
  } catch (_) {}

  // סגירת אירועים שחלפו בודקת בכל poll את האירועים הפתוחים של המכשיר
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_alert_events_device ON alert_events(device_id, resolved_at)'); } catch (_) {}

  // ספי התראה ייעודיים לפורט. טבלה נפרדת ולא alert_thresholds: שם יש UNIQUE(device_id, metric)
  // ברמת הטבלה, שחוסם סף פורט לצד סף המכשיר ושני פורטים על אותו מכשיר, והוא לא ניתן להסרה
  // בלי לבנות את הטבלה מחדש. ה-UNIQUE כאן הוא לא-חלקי, כך ש-ON CONFLICT מתאים לו.
  // duration_min = NULL: המשך עובר בירושה מסף המכשיר/הגלובלי.
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS alert_port_thresholds (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id     INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      if_index      INTEGER NOT NULL,
      metric        TEXT    NOT NULL,
      threshold_pct REAL    NOT NULL,
      duration_min  INTEGER,
      enabled       INTEGER DEFAULT 1,
      UNIQUE(device_id, if_index, metric)
    )
  `);

  // איפוס של התראה חוזרת: הפאנל "התראות שחוזרות" סופר רק אירועים אחרי reset_at.
  // port_key = if_index של הפורט, או -1 להתראת מכשיר (כדי שה-UNIQUE יעבוד גם בלי פורט).
  // האירועים עצמם לא נמחקים.
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS alert_recurring_resets (
      device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      metric    TEXT    NOT NULL,
      port_key  INTEGER NOT NULL DEFAULT -1,
      reset_at  INTEGER NOT NULL,
      PRIMARY KEY (device_id, metric, port_key)
    )
  `);

  // כתובות IP (דף "כתובות IP", ראה services/ipam.js). ip_subnets: הרשתות שמנהל הגדיר.
  // ip_history: לכל כתובת שנראתה אי פעם (בטבלאות ה-ARP או בסריקת ping), מתי לראשונה ומתי לאחרונה.
  // בניגוד ל-mac_entries, שנמחקת אחרי 30 יום, ההיסטוריה הזו נשמרת, כדי שאפשר יהיה לדעת שכתובת
  // "פנויה" הייתה בשימוש בעבר. ip_num הוא הכתובת כמספר, לשאילתות לפי טווח.
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS ip_subnets (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      cidr            TEXT    NOT NULL UNIQUE,
      name            TEXT,
      vlan            TEXT,
      description     TEXT,
      scan_daily      INTEGER NOT NULL DEFAULT 1,
      last_scan_at    INTEGER,
      last_scan_alive INTEGER,
      created_at      INTEGER DEFAULT (unixepoch())
    )
  `);
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS ip_history (
      ip           TEXT    PRIMARY KEY,
      ip_num       INTEGER NOT NULL,
      first_seen   INTEGER NOT NULL,
      last_seen    INTEGER NOT NULL,
      last_mac     TEXT,
      last_source  TEXT,
      last_ping_at INTEGER
    )
  `);
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_ip_history_num ON ip_history(ip_num)'); } catch (_) {}

  // VLANים שכל פורט חבר בהם (Q-BRIDGE), לדף "שכנים". ה-poller כותב אותה כל כמה סבבים,
  // ושורה שלא נראתה בסבב האחרון נמחקת. untagged=1 הפורט בלי תג, 0 עם תג (trunk).
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS port_vlans (
      device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      if_index   INTEGER NOT NULL,
      vlan_id    INTEGER NOT NULL,
      untagged   INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (device_id, if_index, vlan_id)
    )
  `);

  // טוקנים (לפי jti) שבוטלו ביציאה מהמערכת. שורה שהטוקן שלה פג ממילא נמחקת בניקוי.
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS revoked_tokens (
      jti        TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    )
  `);

  // הגדרות ברירת מחדל שנוספו בגרסאות מאוחרות
  _sqlDb.exec("INSERT OR IGNORE INTO system_settings VALUES ('app_base_url', '')");

  // Feature 2: port change log
  try { _sqlDb.exec('ALTER TABLE ports ADD COLUMN pvid INTEGER'); } catch (_) {}
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS port_changes (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id  INTEGER NOT NULL,
      if_index   INTEGER NOT NULL,
      if_name    TEXT,
      attribute  TEXT NOT NULL,
      old_value  TEXT,
      new_value  TEXT,
      changed_at INTEGER DEFAULT (unixepoch())
    )
  `);
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_port_changes_lookup ON port_changes(device_id, changed_at DESC)'); } catch (_) {}

  // Feature 3: MAC/ARP table
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS mac_entries (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      mac_address TEXT NOT NULL,
      ip_address  TEXT,
      device_id   INTEGER NOT NULL,
      if_index    INTEGER,
      last_seen   INTEGER DEFAULT (unixepoch()),
      UNIQUE(mac_address, device_id)
    )
  `);
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_mac_ip  ON mac_entries(ip_address)'); } catch (_) {}
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_mac_mac ON mac_entries(mac_address)'); } catch (_) {}
  // אינדקס מכסה ל-COUNT(DISTINCT mac_address) פר-פורט (חיפוש endpoint —
  // זיהוי פורט קצה מול uplink). בלעדיו כל ספירה סורקת את כל הטבלה (~1M
  // שורות, ~86ms), והחיפוש נתקע. עם האינדקס: ~0ms.
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_mac_devport ON mac_entries(device_id, phys_if_index, mac_address)'); } catch (_) {}
  try { _sqlDb.exec('ALTER TABLE mac_entries ADD COLUMN phys_if_index INTEGER'); } catch (_) {}

  // היסטוריית פורטים: ב-mac_entries יש שורה אחת לכל MAC, והפורט שלה מתעדכן בכל מעבר, כך שהפורט הקודם נשכח.
  // הטריגר שומר בכל מעבר את השהות האחרונה בפורט הקודם. הנתונים נמחקים אחרי PORT_HISTORY_DAYS (ראה services/portHistory.js).
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS port_mac_history (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id     INTEGER NOT NULL,
      phys_if_index INTEGER NOT NULL,
      mac_address   TEXT NOT NULL,
      ip_address    TEXT,
      last_seen     INTEGER NOT NULL
    )
  `);
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_pmh_port ON port_mac_history(device_id, phys_if_index, last_seen)'); } catch (_) {}
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_pmh_seen ON port_mac_history(last_seen)'); } catch (_) {}
  _sqlDb.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_mac_port_move
    AFTER UPDATE OF phys_if_index ON mac_entries
    WHEN OLD.phys_if_index IS NOT NULL AND OLD.phys_if_index IS NOT NEW.phys_if_index
    BEGIN
      INSERT INTO port_mac_history (device_id, phys_if_index, mac_address, ip_address, last_seen)
      VALUES (OLD.device_id, OLD.phys_if_index, OLD.mac_address, OLD.ip_address, OLD.last_seen);
    END
  `);

  // שמות VLAN שהמשתמש נותן בדף Inventory. category (אופציונלי) מסווג
  // תחנות שנשארו Unknown אחרי סיווג OUI/hostname.
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS vlan_names (
      vlan_id    INTEGER PRIMARY KEY,
      name       TEXT,
      category   TEXT,
      updated_at INTEGER DEFAULT (unixepoch())
    )
  `);

  // כמה סוויצ'ים פיזיים מאחורי כתובת ה-IP של המכשיר (מחסנית). NULL = עדיין לא נמדד.
  try { _sqlDb.exec('ALTER TABLE devices ADD COLUMN stack_members INTEGER'); } catch (_) {}

  // נקודה שנייה על המפה למתג מחסנית שיחידותיו נמצאות במקומות שונים (למשל שני חדרים). NULL = נקודה אחת.
  try { _sqlDb.exec('ALTER TABLE devices ADD COLUMN map_x2 REAL'); } catch (_) {}
  try { _sqlDb.exec('ALTER TABLE devices ADD COLUMN map_y2 REAL'); } catch (_) {}

  // שם החדר של כל נקודה (למשל DR), לכפתורי ההדגשה במפה
  try { _sqlDb.exec('ALTER TABLE devices ADD COLUMN map_room TEXT'); } catch (_) {}
  try { _sqlDb.exec('ALTER TABLE devices ADD COLUMN map_room2 TEXT'); } catch (_) {}

  // force=1: הקטגוריה של ה-VLAN גוברת גם על מכשירים שסווגו אוטומטית (ולא רק על Unknown).
  try { _sqlDb.exec('ALTER TABLE vlan_names ADD COLUMN force INTEGER DEFAULT 0'); } catch (_) {}

  // קטגוריות Inventory שהמשתמש הגדיר בעצמו (בנוסף לקטגוריות המובנות).
  // vlan_names.category מצביע אליהן במפתח 'custom_<id>'.
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS inv_categories (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      icon       TEXT NOT NULL,
      created_at INTEGER DEFAULT (unixepoch())
    )
  `);

  // מטמון תרגום IP -> hostname (reverse DNS). hostname=NULL means "checked,
  // no PTR record" — עדיין נשמר עם resolved_at כדי לא לנסות שוב מייד.
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS hostname_cache (
      ip          TEXT PRIMARY KEY,
      hostname    TEXT,
      resolved_at INTEGER NOT NULL DEFAULT (unixepoch())
    )
  `);
  // ה-MAC שנראה לכתובת בזמן התרגום. שורה ישנה בלי MAC מתורגמת מחדש בסבב הרגיל.
  try { _sqlDb.exec('ALTER TABLE hostname_cache ADD COLUMN mac TEXT'); } catch (_) {}

  // היסטוריית תעבורה פר-פורט — שומרים 48 שעות אחורה
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS port_samples (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id  INTEGER NOT NULL,
      if_index   INTEGER NOT NULL,
      ts         INTEGER DEFAULT (unixepoch()),
      in_bps     REAL,
      out_bps    REAL,
      in_errors  INTEGER,
      out_errors INTEGER
    )
  `);
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_port_samples ON port_samples(device_id, if_index, ts)'); } catch (_) {}
  // למחיקת הדגימות הישנות (כל 10 דקות, ראה pruneSamples): בלי אינדקס על ts כל מחיקה סורקת כ-3 מיליון שורות
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_port_samples_ts ON port_samples(ts)'); } catch (_) {}

  // היסטוריית נפילות ואתחולים (ראה services/uptimeLog.js). additive בלבד: גם ה-web וגם ה-poller מריצים initDb.
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS device_outages (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id    INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      started_at   INTEGER NOT NULL,
      confirmed_at INTEGER NOT NULL,
      ended_at     INTEGER,
      path_outage  INTEGER NOT NULL DEFAULT 0
    )
  `);
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_device_outages_device ON device_outages(device_id, started_at DESC)'); } catch (_) {}
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_device_outages_started ON device_outages(started_at)'); } catch (_) {}
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS device_reboots (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id       INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      detected_at     INTEGER NOT NULL,
      booted_at       INTEGER NOT NULL,
      prev_uptime_sec INTEGER,
      new_uptime_sec  INTEGER
    )
  `);
  try { _sqlDb.exec('CREATE INDEX IF NOT EXISTS idx_device_reboots_device ON device_reboots(device_id, detected_at DESC)'); } catch (_) {}
  // תקופות שבהן תהליך הניטור לא פעל (נרשמות כשהוא עולה אחרי הפסקה). מוצגות בהיסטוריית
  // הנפילות: בזמן כזה נפילות לא נתפסו, וחשוב שזה ייראה (22/10/2026: 11.5 שעות עיוורון).
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS monitor_gaps (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at INTEGER NOT NULL,
      ended_at   INTEGER NOT NULL
    )
  `);
  // הודעות טלגרם שלא יצאו (אין גישה לטלגרם, או בזמן ההשהיה אחרי כשל). נשלחות שוב בסדר שבו נוצרו,
  // עם שעת האירוע המקורית (10/11/2026: הודעות "חזר לפעול" של שני מתגים אבדו בכשל רגעי).
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS telegram_outbox (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      kind       TEXT NOT NULL,
      text       TEXT NOT NULL,
      event_at   INTEGER NOT NULL,
      attempts   INTEGER NOT NULL DEFAULT 0,
      last_error TEXT
    )
  `);
  // כמה שעות התחברות של המשתמש בתוקף. NULL = ברירת המחדל (8). נקבע על ידי מנהל בדף המשתמשים.
  try { _sqlDb.exec('ALTER TABLE user_accounts ADD COLUMN session_hours INTEGER'); } catch (_) {}
  // מתי התראת פורט עמוס עלתה לטלגרם (NULL = עוד לא, למשל כי העומס חלף לפני שעבר זמן ההשהיה)
  try {
    _sqlDb.exec('ALTER TABLE alert_events ADD COLUMN tg_sent_at INTEGER');
    // רק ברגע שהעמודה נוצרת: אירועים קיימים מסומנים כמטופלים, כדי שהפעלת הטלגרם לא תשטוף אותו בהתראות ישנות
    _sqlDb.exec('UPDATE alert_events SET tg_sent_at = 0 WHERE tg_sent_at IS NULL');
  } catch (_) {}
  // התראה על קו מנותק בין שני מתגים (ראה services/linkWatch.js): באירוע נשמר גם המתג שבצד השני,
  // ובטבלה הפורטים שבמעקב, כדי שהפעלה מחדש של ה-poller לא תשלח שוב את אותה התראה
  try { _sqlDb.exec('ALTER TABLE alert_events ADD COLUMN peer_device_id INTEGER'); } catch (_) {}
  _sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS link_down_ports (
      device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      if_index  INTEGER NOT NULL,
      peer_id   INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      since     INTEGER NOT NULL,
      status    INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (device_id, if_index, peer_id)
    )
  `);
  // פעם אחת בשדרוג: מי שבחר לקבל התראה על מתג שנפל או חזר מקבל גם את התראות הקו המקבילות.
  // ה-web וה-poller מריצים את initDb, ורק מי שיצר את הסימון משנה את ההגדרות.
  if (_sqlDb.prepare("INSERT OR IGNORE INTO system_settings (key, value) VALUES ('link_alert_kinds_added', '1')").run().changes === 1) {
    for (const key of ['email_types', 'telegram_types']) {
      const stored = _sqlDb.prepare('SELECT value FROM system_settings WHERE key = ?').get(key)?.value;
      if (stored == null) continue;   // לא נשמר מעולם: ברירת המחדל כבר כוללת את הסוגים החדשים
      const kinds = String(stored).split(',').map(s => s.trim()).filter(Boolean);
      for (const [have, add] of [['device_down', 'link_down'], ['device_up', 'link_up']]) {
        if (kinds.includes(have) && !kinds.includes(add)) kinds.push(add);
      }
      _sqlDb.prepare('UPDATE system_settings SET value = ? WHERE key = ?').run(kinds.join(','), key);
    }
  }

  // מאז מתי יש היסטוריה: נקבע פעם אחת (OR IGNORE), ומשמש לחישוב אחוזי זמינות
  _sqlDb.exec("INSERT OR IGNORE INTO system_settings (key, value) VALUES ('uptime_tracking_since', CAST(unixepoch() AS TEXT))");

  // סגירה מסודרת. אין יותר צורך לייצא את ה-DB לדיסק — SQLite כותב
  // בעצמו — ולכן גם אין את מרוץ ה-exit שגרם ל-UV_HANDLE_CLOSING.
  const closeQuietly = () => {
    try { _stmtCache.clear(); _sqlDb.close(); } catch {}
  };
  process.on('SIGINT',  () => { closeQuietly(); process.exit(0); });
  process.on('SIGTERM', () => { closeQuietly(); process.exit(0); });

  _facade = new DbFacade();
  console.log(`[DB] מסד נתונים: ${dbPath}`);
  return _facade;
}

// פתיחה לקריאה בלבד, בלי schema ובלי migrations — לשומר ה-poller (poller-watchdog.js),
// שחייב לעבוד גם כשהדיסק מלא או כשתהליך אחר מחזיק נעילת כתיבה.
function openDbReadOnly() {
  if (_facade) return _facade;
  _sqlDb = new DatabaseSync(getDbPath(), { readOnly: true });
  _sqlDb.exec('PRAGMA busy_timeout = 5000');
  _facade = new DbFacade();
  return _facade;
}

function getDb() {
  if (!_facade) throw new Error('[DB] לא אותחל — קרא initDb() לפני שימוש');
  return _facade;
}

function getSetting(key) {
  const row = getDb().prepare('SELECT value FROM system_settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setSetting(key, value) {
  getDb().prepare('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)').run(key, value);
}

module.exports = { initDb, openDbReadOnly, getDb, getSetting, setSetting, getDbPath };
