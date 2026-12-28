// services/linkWatch.js — התראה על קו בין שני מתגים שמתנתק, ועל חזרתו
//
// קו = חיבור LLDP בין שני מתגים מנוטרים. שורת ה-LLDP נשארת 24 שעות אחרי הניתוק, ולכן ידוע איזה
// פורט נפל ולאן היה מחובר. הבדיקה רצה פעם בדקה ב-poller ונשענת על נתוני הפורטים של הסבב הרגיל
// (poll_interval_sec, ברירת מחדל 5 דקות), בלי שאילתות SNMP משלה.
//
// ההתראה היא לקו (זוג מתגים) ולא לפורט: שני הצדדים של אותו כבל לא שולחים שתי הודעות, ובקו של
// כמה כבלים נשלחת הודעה כשמספר הכבלים המנותקים עולה.
const { getDb, getSetting } = require('../db/database');
const { sendTelegram } = require('./telegram');
const { sendAlertEmail, emailAllowed } = require('./alerts');
const { DOWN_STATES } = require('./topology');
const { deviceLabel } = require('../lib/deviceLabel');

// ניתוק חייב להימשך כך לפני התראה. מתג שנפל מנתק את כל הקווים אליו, ובזמן הזה בדיקת ה-ping
// מספיקה לסמן אותו DOWN — ואז נשלחת רק התראת המתג, ולא עוד התראה לכל קו שלו.
const CONFIRM_SEC = 90;
// נתוני פורט שנקראו לפני שמתג חזר (או עד דקה אחרי) עדיין לא משקפים את מצב הקו
const RECOVERY_SETTLE_SEC = 60;
// נתוני פורט ישנים מזה (ומשלושה מרווחי בדיקה) לא אומרים כלום על המצב עכשיו
const MIN_FRESH_SEC = 900;
// ה-poller כותב את הפורטים לפני ה-LLDP. פורט בלי שכן נחשב "משמש למשהו אחר" רק אחרי הזמן הזה
const LLDP_SETTLE_SEC = 120;
// יותר קווים מזה באותה בדיקה (למשל יחידה של הליבה שנפלה) נשלחים בהודעה מרוכזת אחת
const GROUP_ABOVE = 3;
const GROUP_TELEGRAM_LINES = 30;  // הודעת טלגרם מוגבלת באורך; הרשימה המלאה במייל ובמסך ההתראות

// link_down_ports.status
const PENDING  = 0;  // נראה מנותק, עוד לא אושר
const ALERTED  = 1;  // מנותק, ההתראה נשלחה
const RESTORED = 2;  // חזר, וממתין לשאר הכבלים של הקו לפני הודעת "חזר"

const portKey = (deviceId, ifIndex, peerId) => `${deviceId}:${ifIndex}:${peerId}`;
const pairKey = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);

// מספר הכבלים בקו: כל צד מדווח על הפורטים שלו, ולכן לוקחים את הצד עם הכי הרבה ולא את הסכום
function cableCount(list) {
  const perSide = new Map();
  for (const p of list) perSide.set(p.deviceId, (perSide.get(p.deviceId) || 0) + 1);
  return Math.max(0, ...perSide.values());
}

function portName(port, ifIndex) {
  const name = port?.if_name || port?.if_descr || `Port ${ifIndex}`;
  return port?.if_alias && port.if_alias !== name ? `${name} (${port.if_alias})` : name;
}

function portLink(deviceId, ifIndex) {
  const base = (getSetting('app_base_url') || '').trim().replace(/\/$/, '');
  return base ? `\nקישור לפורט: ${base}/devices/${deviceId}?port=${ifIndex}` : '';
}

function openEvent(db, a, b) {
  return db.prepare(`
    SELECT id FROM alert_events
    WHERE metric = 'link' AND resolved_at IS NULL
      AND ((device_id = ? AND peer_device_id = ?) OR (device_id = ? AND peer_device_id = ?))
    LIMIT 1
  `).get(a, b, b, a);
}

function closeEvent(db, a, b) {
  const open = openEvent(db, a, b);
  if (open) db.prepare('UPDATE alert_events SET resolved_at = unixepoch() WHERE id = ?').run(open.id);
}

function alertDown(db, devices, down, broken, total) {
  const first = down[0];
  const a = devices.get(first.deviceId), b = devices.get(first.peerId);
  const names = `${deviceLabel(a)} ↔ ${deviceLabel(b)}`;
  const all = broken >= total;
  const what = all
    ? (total > 1 ? `קו מנותק (כל ${total} הכבלים)` : 'קו מנותק')
    : `חלק מהקו מנותק (${broken} מתוך ${total} כבלים)`;
  const ports = down.map(p => `פורט ${portName(p.port, p.ifIndex)} במתג ${deviceLabel(devices.get(p.deviceId))}`).join('; ');
  const message = `${what}: ${names} — ${ports}`;

  const open = openEvent(db, first.deviceId, first.peerId);
  if (open) {
    db.prepare('UPDATE alert_events SET device_id = ?, peer_device_id = ?, port_if_index = ?, value = ?, threshold = ?, message = ? WHERE id = ?')
      .run(first.deviceId, first.peerId, first.ifIndex, broken, total, message, open.id);
  } else {
    db.prepare(`
      INSERT INTO alert_events (device_id, peer_device_id, port_if_index, metric, value, threshold, message)
      VALUES (?, ?, ?, 'link', ?, ?, ?)
    `).run(first.deviceId, first.peerId, first.ifIndex, broken, total, message);
  }

  return { names, what, ports, all, link: portLink(first.deviceId, first.ifIndex) };
}

function restoredInfo(devices, aId, bId, since, now) {
  const a = devices.get(aId), b = devices.get(bId);
  return { names: `${deviceLabel(a)} ↔ ${deviceLabel(b)}`, mins: Math.max(1, Math.round((now - since) / 60)) };
}

function telegramList(lines) {
  if (lines.length <= GROUP_TELEGRAM_LINES) return lines.join('\n');
  return `${lines.slice(0, GROUP_TELEGRAM_LINES).join('\n')}\nועוד ${lines.length - GROUP_TELEGRAM_LINES}, ראה במסך ההתראות`;
}

function sendDown(list) {
  if (list.length > GROUP_ABOVE) {
    const head = `${list.length} קווים בין מתגים התנתקו`;
    sendTelegram('link_down', `🔴 🔗 ${head}\n${telegramList(list.map(x => `${x.all ? '🔴' : '🟠'} ${x.names}: ${x.what}`))}`);
    if (!emailAllowed('link_down')) return;
    sendAlertEmail(`[NetMonitor] ${head}`,
      `${list.map(x => `${x.names}\n  ${x.what} — ${x.ports}`).join('\n')}\n\nזמן הזיהוי: ${new Date().toLocaleString('he-IL')}`);
    return;
  }
  for (const x of list) {
    sendTelegram('link_down', `${x.all ? '🔴' : '🟠'} 🔗 ${x.what}\n${x.names}\n${x.ports}${x.link}`);
    if (!emailAllowed('link_down')) continue;
    sendAlertEmail(
      `[NetMonitor] ${x.all ? 'קו מנותק' : 'חלק מהקו מנותק'}: ${x.names}`,
      `קו: ${x.names}\n` +
      `מצב: ${x.what}\n` +
      `${x.ports}\n` +
      `זמן הזיהוי: ${new Date().toLocaleString('he-IL')}` +
      x.link
    );
  }
}

function sendRestored(list) {
  if (list.length > GROUP_ABOVE) {
    const head = `${list.length} קווים בין מתגים חזרו`;
    const lines = list.map(x => `${x.names}: היה מנותק כ-${x.mins} דקות`);
    sendTelegram('link_up', `🟢 🔗 ${head}\n${telegramList(lines)}`);
    if (!emailAllowed('link_up')) return;
    sendAlertEmail(`[NetMonitor] ${head}`, `${lines.join('\n')}\n\nזמן: ${new Date().toLocaleString('he-IL')}`);
    return;
  }
  for (const x of list) {
    sendTelegram('link_up', `🟢 🔗 הקו חזר\n${x.names}\nהיה מנותק כ-${x.mins} דקות.`);
    if (!emailAllowed('link_up')) continue;
    sendAlertEmail(
      `[NetMonitor] הקו חזר: ${x.names}`,
      `קו: ${x.names}\n` +
      `מצב: חזר לפעול — היה מנותק כ-${x.mins} דקות\n` +
      `זמן: ${new Date().toLocaleString('he-IL')}`
    );
  }
}

function checkLinks(now = Math.floor(Date.now() / 1000)) {
  const db = getDb();
  const devices = new Map(
    db.prepare('SELECT id, name, sys_name, ip, status, poll_interval_sec FROM devices').all().map(d => [d.id, d]));

  const lldp = db.prepare(`
    SELECT l.local_device_id AS deviceId, l.local_port_index AS ifIndex, d.id AS peerId, l.last_seen AS lastSeen
    FROM lldp_links l
    JOIN devices d ON (d.sys_name = l.remote_sys_name OR d.ip = l.remote_sys_name)
    WHERE l.last_seen > ? AND d.id <> l.local_device_id
  `).all(now - 86400);

  const tracked = new Map();   // portKey -> row
  for (const r of db.prepare('SELECT device_id AS deviceId, if_index AS ifIndex, peer_id AS peerId, since, status FROM link_down_ports').all()) {
    tracked.set(portKey(r.deviceId, r.ifIndex, r.peerId), r);
  }

  // כל הפורטים לבדיקה: אלה שיש להם שכן ב-LLDP, ואלה שכבר במעקב (שורת ה-LLDP שלהם עלולה לפוג)
  const lastSeen = new Map();  // portKey -> מתי השכן נראה לאחרונה בפורט
  const pairs = new Map();     // pairKey -> Map(portKey -> { deviceId, ifIndex, peerId })
  const addCandidate = (p) => {
    const pk = pairKey(p.deviceId, p.peerId);
    if (!pairs.has(pk)) pairs.set(pk, new Map());
    pairs.get(pk).set(portKey(p.deviceId, p.ifIndex, p.peerId), { deviceId: p.deviceId, ifIndex: p.ifIndex, peerId: p.peerId });
  };
  for (const l of lldp) {
    const k = portKey(l.deviceId, l.ifIndex, l.peerId);
    lastSeen.set(k, Math.max(lastSeen.get(k) || 0, l.lastSeen));
    addCandidate(l);
  }
  for (const t of tracked.values()) addCandidate(t);

  // מתי כל מתג חזר לאחרונה מנפילה: נתוני פורט שנקראו לפני כן לא תקפים
  const recovered = new Map(db.prepare(
    'SELECT device_id AS id, MAX(ended_at) AS at FROM device_outages WHERE ended_at > ? GROUP BY device_id'
  ).all(now - 86400).map(r => [r.id, r.at]));

  const portStmt = db.prepare(
    'SELECT oper_status, admin_status, last_updated, if_name, if_descr, if_alias FROM ports WHERE device_id = ? AND if_index = ?');

  // מצב צד אחד של כבל: 'down' | 'up' | 'off' (כובה ידנית) | null (לא ידוע)
  function sideState(p) {
    const dev = devices.get(p.deviceId), peer = devices.get(p.peerId);
    const port = portStmt.get(p.deviceId, p.ifIndex);
    // מתג שלא מגיב בקצה הקו: על כך נשלחת התראת המתג, והקו לא נבדק עד שיחזור
    if (!port || dev.status === 'down' || peer.status === 'down') return { state: null, port };
    if (port.last_updated < now - Math.max(MIN_FRESH_SEC, 3 * (dev.poll_interval_sec || 300))) return { state: null, port };
    const back = Math.max(recovered.get(p.deviceId) || 0, recovered.get(p.peerId) || 0);
    if (back && port.last_updated < back + RECOVERY_SETTLE_SEC) return { state: null, port };
    if (port.admin_status === 'down') return { state: 'off', port };
    if (DOWN_STATES.has(port.oper_status)) return { state: 'down', port };
    return { state: port.oper_status === 'up' ? 'up' : null, port };
  }

  const insert  = db.prepare('INSERT INTO link_down_ports (device_id, if_index, peer_id, since, status) VALUES (?, ?, ?, ?, 0)');
  const update  = db.prepare('UPDATE link_down_ports SET since = ?, status = ? WHERE device_id = ? AND if_index = ? AND peer_id = ?');
  const remove  = db.prepare('DELETE FROM link_down_ports WHERE device_id = ? AND if_index = ? AND peer_id = ?');
  const set = (row, status, since = row.since) => {
    row.status = status; row.since = since;
    update.run(since, status, row.deviceId, row.ifIndex, row.peerId);
  };

  // שורות המעקב של מתג שנמחק נמחקות איתו (ON DELETE CASCADE); את האירוע הפתוח שלו סוגרים כאן
  db.prepare(`
    UPDATE alert_events SET resolved_at = unixepoch()
    WHERE metric = 'link' AND resolved_at IS NULL
      AND (device_id IS NULL OR peer_device_id NOT IN (SELECT id FROM devices))
  `).run();

  const wentDown = [];
  const cameBack = [];
  for (const candidates of pairs.values()) {
    const rows = new Map();     // portKey -> שורת מעקב של הקו הזה
    const current = new Map();  // portKey -> { state, port }
    let wasReported = false;    // דווח על ניתוק בקו הזה (ייתכן שיש אירוע פתוח)
    let restoredNow = false;

    for (const [k, p] of candidates) {
      if (!devices.has(p.deviceId) || !devices.has(p.peerId)) continue;
      let row = tracked.get(k);
      if (row && row.status !== PENDING) wasReported = true;
      const st = sideState(p);
      current.set(k, st);

      if (st.state === 'down') {
        if (!row) {
          insert.run(p.deviceId, p.ifIndex, p.peerId, now);
          row = { ...p, since: now, status: PENDING };
        } else if (row.status === RESTORED) {
          set(row, PENDING, now);
        }
      } else if (row) {
        if (st.state === 'off') {                                  // כובה ידנית: נסגר בלי הודעה
          remove.run(p.deviceId, p.ifIndex, p.peerId); row = null;
        } else if (row.status === PENDING) {                       // חלף לפני שאושר, או שאין מידע
          remove.run(p.deviceId, p.ifIndex, p.peerId); row = null;
        } else if (st.state === 'up' && row.status === ALERTED) {
          const seen = lastSeen.get(k);
          if (seen >= row.since) { set(row, RESTORED); restoredNow = true; }  // אותו שכן נראה שוב: הכבל חזר
          else if (!seen && now - st.port.last_updated >= LLDP_SETTLE_SEC) {
            remove.run(p.deviceId, p.ifIndex, p.peerId); row = null;  // הפורט משמש עכשיו למשהו אחר
          }
        }
      }
      if (row) rows.set(k, row);
    }

    if (rows.size === 0) {
      if (wasReported) {
        const any = candidates.values().next().value;
        closeEvent(db, any.deviceId, any.peerId);
      }
      continue;
    }

    const list = [...rows.values()];
    // חלק מהכבלים חזרו: ההתראה הפתוחה מתעדכנת למספר שעדיין מנותק, בלי הודעה נוספת
    const still = list.filter(r => r.status === ALERTED);
    if (restoredNow && still.length) {
      const open = openEvent(db, still[0].deviceId, still[0].peerId);
      if (open) {
        db.prepare('UPDATE alert_events SET device_id = ?, peer_device_id = ?, port_if_index = ?, value = ? WHERE id = ?')
          .run(still[0].deviceId, still[0].peerId, still[0].ifIndex, cableCount(still), open.id);
      }
    }
    const ready = list.filter(r => r.status === PENDING && now - r.since >= CONFIRM_SEC);
    if (ready.length) {
      const before = cableCount(list.filter(r => r.status === ALERTED));
      for (const r of ready) set(r, ALERTED);
      const broken = cableCount(list.filter(r => r.status === ALERTED));
      // הצד השני של כבל שכבר דווח לא מעלה את הספירה, ולכן לא נשלחת הודעה שנייה
      if (broken > before) {
        // בהודעה נרשמים הפורטים מצד אחד בלבד, זה שרואה את מספר הכבלים המנותקים: כך שני הצדדים של
        // אותו כבל לא מופיעים כשני פורטים
        const alerted = list.filter(r => r.status === ALERTED);
        const from = alerted.find(r => cableCount(alerted.filter(x => x.deviceId === r.deviceId)) === broken).deviceId;
        const down = alerted.filter(r => r.deviceId === from)
          .map(r => ({ ...r, port: current.get(portKey(r.deviceId, r.ifIndex, r.peerId)).port }));
        wentDown.push(alertDown(db, devices, down, broken, Math.max(broken, cableCount([...candidates.values()]))));
      }
    }

    // הקו חזר כשלא נשאר בו כבל מנותק או ממתין, ולפחות אחד חזר באמת
    if (list.every(r => r.status === RESTORED)) {
      const { deviceId, peerId } = list[0];
      closeEvent(db, deviceId, peerId);
      cameBack.push(restoredInfo(devices, deviceId, peerId, Math.min(...list.map(r => r.since)), now));
      for (const r of list) remove.run(r.deviceId, r.ifIndex, r.peerId);
    }
  }
  sendDown(wentDown);
  sendRestored(cameBack);
}

module.exports = { checkLinks, CONFIRM_SEC };
