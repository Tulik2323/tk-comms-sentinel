// services/poller.js — לב המערכת: לולאת polling לכל מכשיר
// פועל ברקע, בודק כל מכשיר לפי poll_interval_sec שלו
const cron = require('node-cron');
const { getDb } = require('../db/database');
const { getDeviceInfo, getInterfaces, getLldpNeighbors, getCpuMemory, getHardwareStatus, getStackMembers, getPortVlans, getVlanMembership, getArpTable, getMacBridgeTable, explainSnmpError, parseVendorModel } = require('./snmp');
const { saveMetrics, pruneOldMetrics } = require('./history');
const { checkThresholds, checkDeviceDown, resolveDeviceDown, alertDeviceReboot, maintainAlertEvents, sendAlertEmail, emailAllowed } = require('./alerts');
const { logAudit } = require('../db/audit');
const { refreshStaleHostnames } = require('./hostnames');
const { prunePortHistory } = require('./portHistory');
const { sendTelegram, flushDelayedPortAlerts, flushTelegramOutbox } = require('./telegram');
const { noteFailure, noteRecovery, closeOrphanOutage, noteUptime, markPathOutage, pruneUptimeLog } = require('./uptimeLog');
const { startFastPing, pingReachable } = require('./fastPing');
const { beat, checkDisk, reportStartupGap } = require('./systemHealth');
const { deviceLabel } = require('../lib/deviceLabel');
const { startLoopWatch } = require('./loopWatch');
const { syncFromArp, dailyScan } = require('./ipam');
const { checkLinks } = require('./linkWatch');

// Map: deviceId -> last poll timestamp
const lastPollTime = new Map();
// Map: deviceId_ifIndex -> { in_octets, out_octets, ts }
// משמש לחישוב בps (delta / elapsed)
const prevCounters = new Map();
// Map: deviceId -> מספר כשלונות רצופים
// התראת DOWN יוצאת רק אחרי FAIL_THRESHOLD כשלונות ברצף —
// מונע spam על blip חולף של SNMP בודד.
const failCount = new Map();
const FAIL_THRESHOLD = 3;

// MAC/ARP polling: כל כמה סבבים לסרוק ARP (לא כל poll — לחסוך SNMP load)
const macPollCount  = new Map();
const MAC_POLL_EVERY = 5;

// מספר הסוויצ'ים הפיזיים במחסנית משתנה רק כשמישהו מוסיף או מסיר חבר, ולכן די לבדוק אותו
// אחת לשעה (12 סבבים בברירת המחדל של 5 דקות). הבדיקה הראשונה רצה בסבב הראשון אחרי
// הפעלת ה-poller, כך שהמספר מתמלא מיד אחרי עדכון גרסה.
const stackPollCount  = new Map();
const STACK_POLL_EVERY = 12;

// VLAN לכל פורט (לדף "שכנים"): כל כמה סבבים, כמו ה-MAC. ה-VLANים במתג משתנים לעיתים רחוקות.
const vlanPollCount  = new Map();
const VLAN_POLL_EVERY = 2;

// כתיבת הרבה שורות בלי לחנוק את התהליך: כל מנה בפעולה אחת (commit אחד), ובין המנות התהליך
// מתפנה לטיימרים (בדיקת ה-ping המהירה, ה-heartbeat). מתג אחד מחזיר עד ~5,000 כתובות MAC;
// ב-1.15.7 הן נכתבו שורה-שורה בבת אחת, והתהליך עמד שניות ארוכות לכל מתג (15/11/2026).
// המנה קטנה בכוונה: כשהדיסק של השרת עמוס, מנה של 500 שורות לבדה החזיקה את התהליך עד 4.5 שניות.
const WRITE_CHUNK = 100;
async function writeInChunks(db, rows, write) {
  for (let i = 0; i < rows.length; i += WRITE_CHUNK) {
    const part = rows.slice(i, i + WRITE_CHUNK);
    db.transaction(() => { for (const r of part) write(r); })();
    if (i + WRITE_CHUNK < rows.length) await new Promise(r => setImmediate(r));
  }
}

// פולל מכשיר אחד — מחזיר { ok: true/false }
//
// opts.deferDownAlert — לא לשלוח התראת DOWN מיד, אלא להחזיר את העובדה
// לקורא. הסבב כולו מחליט: אם *כל* המכשירים נפלו יחד זו נפילת נתיב אחת,
// ולא עשרות תקלות נפרדות.
async function pollDevice(device, opts = {}) {
  const db = getDb();
  const now = Math.floor(Date.now() / 1000);

  try {
    // --- מידע בסיסי ---
    const info = await getDeviceInfo(device);

    // ירידה ב-uptime בין שני polls = אתחול. device.uptime_sec הוא הערך מה-poll הקודם.
    // device הוא תמונת המצב מתחילת הסבב; uptime_sec/uptime_at נשמרים רק כאן, ולכן הם עדכניים
    let bootedAt = null;
    try {
      bootedAt = noteUptime(device.id, device.uptime_sec, info.uptime_sec, now, device.uptime_at || null);
    } catch (e) { console.warn(`[Poller] רישום אתחול נכשל עבור ${device.ip}: ${e.message}`); }

    // עדכן מידע וסטטוס UP (כולל vendor/model מה-sysDescr)
    const { vendor, model } = parseVendorModel(info.sys_descr);
    // הסטטוס הנוכחי נקרא מה-DB ולא מ-device: האובייקט נטען בתחילת הסבב (שיכול להימשך
    // דקות), וה-ping המהיר עשוי היה לסמן DOWN בינתיים. עם הסטטוס הישן הנפילה נשארה
    // פתוחה וההתראה לא נסגרה (10.221.0.90, 17/10/2026).
    const statusBefore = db.prepare('SELECT status FROM devices WHERE id = ?').get(device.id)?.status;
    // נפילה שהסתיימה לאחרונה, לפני שזוהה האתחול (ה-ping המהיר כבר שלח את הודעת החזרה)
    const recentOutage = bootedAt && statusBefore !== 'down'
      ? db.prepare(`SELECT ended_at FROM device_outages WHERE device_id = ? AND ended_at >= ? AND started_at <= ?
                    ORDER BY ended_at DESC LIMIT 1`).get(device.id, now - 3600, bootedAt + 120)
      : null;
    db.prepare(`
      UPDATE devices
      SET status = 'up', sys_name = ?, sys_descr = ?, uptime_sec = ?, uptime_at = ?, vendor = ?, model = ?
      WHERE id = ?
    `).run(info.sys_name, info.sys_descr, info.uptime_sec, now, vendor, model, device.id);

    // אם חזר מ-down — סגור event ורשום audit
    // אתחול שזוהה יחד עם החזרה נכנס להודעת החזרה; אחרת הודעת אתחול נפרדת
    if (statusBefore === 'down') {
      try { noteRecovery(device.id, now); }
      catch (e) { console.warn(`[Poller] סגירת נפילה נכשלה עבור ${device.ip}: ${e.message}`); }
      const reboot = bootedAt ? { bootedAt, prevUptimeSec: device.uptime_sec } : null;
      const told = resolveDeviceDown(device, reboot);
      if (bootedAt && !told) {
        try { alertDeviceReboot(device, bootedAt, device.uptime_sec); }
        catch (e) { console.warn(`[Poller] התראת אתחול נכשלה עבור ${device.ip}: ${e.message}`); }
      }
      logAudit('info', 'poller', 'device_back_online', { device: deviceLabel(device) }, { device_id: device.id, ip: device.ip });
    } else {
      if (bootedAt) {
        try { alertDeviceReboot(device, bootedAt, device.uptime_sec, recentOutage?.ended_at || null); }
        catch (e) { console.warn(`[Poller] התראת אתחול נכשלה עבור ${device.ip}: ${e.message}`); }
      }
      // ניקוי יתומים: נפילה או התראת DOWN שנשארו פתוחות על מכשיר שמסומן UP
      try { closeOrphanOutage(device.id, now); }
      catch (e) { console.warn(`[Poller] סגירת נפילה יתומה נכשלה עבור ${device.ip}: ${e.message}`); }
    }

    // --- פורטים ---
    let totalInBps  = 0;
    let totalOutBps = 0;

    try {
      // קרא ערכים ישנים מה-DB לפני עדכון — לזיהוי שינויים
      const prevPortMap = {};
      try {
        const prevPorts = db.prepare(
          'SELECT if_index, if_alias, oper_status, admin_status, if_speed, pvid FROM ports WHERE device_id=?'
        ).all(device.id);
        for (const p of prevPorts) prevPortMap[p.if_index] = p;
      } catch (_) {}

      // קבל interfaces ו-VLANs במקביל
      const [ports, pvids] = await Promise.all([
        getInterfaces(device),
        getPortVlans(device).catch(() => ({})),
      ]);

      // שלב pvid לכל פורט
      for (const port of ports) {
        port.pvid = pvids[port.if_index] || null;
      }

      // כל הכתיבות של הפורטים בפעולה אחת: כל כתיבה נפרדת היא commit משלו, וזה עוצר את התהליך כולו
      // (15/11/2026: כתיבות בודדות חנקו את ה-poller עד שבדיקת ה-ping לא רצה, והשומר סגר אותו)
      db.transaction(() => {
      for (const port of ports) {
        // חשב bps מ-counter delta
        const counterKey = `${device.id}_${port.if_index}`;
        const prev = prevCounters.get(counterKey);
        let inBps = 0, outBps = 0;

        if (prev && port.raw_in_octets != null && port.raw_out_octets != null) {
          const elapsed = now - prev.ts;
          if (elapsed > 0) {
            const inDelta  = Number(port.raw_in_octets  - prev.in_octets);
            const outDelta = Number(port.raw_out_octets - prev.out_octets);
            inBps  = Math.max(0, inDelta  * 8 / elapsed);
            outBps = Math.max(0, outDelta * 8 / elapsed);
          }
        }

        // שמור counters נוכחיים לpoll הבא
        if (port.raw_in_octets != null) {
          prevCounters.set(counterKey, {
            ts: now,
            in_octets:  port.raw_in_octets,
            out_octets: port.raw_out_octets,
          });
        }

        totalInBps  += inBps;
        totalOutBps += outBps;
        // שמור את ה-bps המחושב על האובייקט — לולאת port_samples למטה זקוקה לו
        port._inBps  = inBps;
        port._outBps = outBps;

        // שמור/עדכן port ב-DB (כולל pvid)
        db.prepare(`
          INSERT INTO ports (device_id, if_index, if_name, if_descr, if_alias, if_speed,
                             oper_status, admin_status, in_bps, out_bps,
                             in_errors, out_errors, pvid, last_updated)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(device_id, if_index) DO UPDATE SET
            if_name      = excluded.if_name,
            if_descr     = excluded.if_descr,
            if_alias     = CASE WHEN excluded.if_alias IS NOT NULL THEN excluded.if_alias ELSE if_alias END,
            if_speed     = excluded.if_speed,
            oper_status  = excluded.oper_status,
            admin_status = excluded.admin_status,
            in_bps       = excluded.in_bps,
            out_bps      = excluded.out_bps,
            in_errors    = excluded.in_errors,
            out_errors   = excluded.out_errors,
            pvid         = CASE WHEN excluded.pvid IS NOT NULL THEN excluded.pvid ELSE pvid END,
            last_updated = excluded.last_updated
        `).run(
          device.id, port.if_index, port.if_name, port.if_descr, port.if_alias, port.if_speed,
          port.oper_status, port.admin_status, inBps, outBps,
          port.in_errors, port.out_errors, port.pvid, now
        );
      }

      // זיהוי שינויים בפורטים ורישום ל-port_changes
      try {
        const changeStmt = db.prepare(
          'INSERT INTO port_changes (device_id, if_index, if_name, attribute, old_value, new_value) VALUES (?,?,?,?,?,?)'
        );
        for (const port of ports) {
          const prev = prevPortMap[port.if_index];
          if (!prev) continue; // פורט חדש — לא מדווחים על ה"שינוי" הראשון
          const portLabel = port.if_descr || port.if_name || String(port.if_index);

          const toStr = v => (v != null && v !== '' ? String(v) : null);
          // if_alias: רק כשSNMP החזיר ערך (לא null) ושונה מה-DB
          const newAlias = port.if_alias !== null ? toStr(port.if_alias) : toStr(prev.if_alias);
          if (toStr(prev.if_alias) !== newAlias) {
            changeStmt.run(device.id, port.if_index, portLabel, 'if_alias', toStr(prev.if_alias), newAlias);
          }
          // oper_status — חיבור/ניתוק כבל. נרשם רק כשהפורט עבר בין up ללא-up;
          // 'unknown' (walk חלקי שנכשל) לא נחשב שינוי, כדי לא לייצר רשומות שווא.
          const oldOper = toStr(prev.oper_status), newOper = toStr(port.oper_status);
          if (oldOper && newOper && oldOper !== 'unknown' && newOper !== 'unknown' &&
              (oldOper === 'up') !== (newOper === 'up')) {
            changeStmt.run(device.id, port.if_index, portLabel, 'oper_status', oldOper, newOper);
          }
          // admin_status, if_speed, pvid — רק כשהערך הישן כבר קיים (לא null)
          // null בערך ישן = עמודה חדשה/אתחול, לא שינוי אמיתי
          for (const [attr, oldV, newV] of [
            ['admin_status', toStr(prev.admin_status), toStr(port.admin_status)],
            ['if_speed',     toStr(prev.if_speed),     toStr(port.if_speed)],
            ['pvid',         toStr(prev.pvid),          toStr(port.pvid)],
          ]) {
            if (oldV !== newV && oldV != null && newV != null) {
              changeStmt.run(device.id, port.if_index, portLabel, attr, oldV, newV);
            }
          }
        }
      } catch (_) {}

      // --- דגימות פורט לגרף היסטורי (48h) ---
      try {
        const sampleInsert = db.prepare(
          'INSERT INTO port_samples (device_id, if_index, ts, in_bps, out_bps, in_errors, out_errors) VALUES (?,?,unixepoch(),?,?,?,?)'
        );
        for (const port of ports) {
          if (port.oper_status !== 'up') continue; // רק פורטים פעילים
          sampleInsert.run(device.id, port.if_index, port._inBps || 0, port._outBps || 0, port.in_errors || 0, port.out_errors || 0);
        }
      } catch (_) {}
      })();
      // מחיקת רשומות ישנות (port_changes, port_samples) רצה פעם בשעה, ראה pruneTables

    } catch (portErr) {
      console.warn(`[Poller] שגיאת ports עבור ${device.ip}: ${portErr.message}`);
    }

    // --- CPU/Memory ---
    let cpuPct = null, memPct = null;
    try {
      const cm = await getCpuMemory(device);
      cpuPct = cm.cpu_pct;
      memPct = cm.mem_pct;
    } catch (_) {}

    // --- Hardware (FAN / PSU / Temp) — Comware only ---
    try {
      const hw = await getHardwareStatus(device);
      if (hw) {
        db.prepare('UPDATE devices SET hw_status=? WHERE id=?')
          .run(JSON.stringify(hw), device.id);
      }
    } catch (_) {}

    // --- שמור metrics ---
    const metricsData = {
      cpu_pct:       cpuPct,
      mem_pct:       memPct,
      total_in_bps:  totalInBps,
      total_out_bps: totalOutBps,
    };
    saveMetrics(device.id, metricsData);

    // --- LLDP (פחות קריטי — catch לכשלון) ---
    try {
      const neighbors = await getLldpNeighbors(device);
      for (const n of neighbors) {
        db.prepare(`
          INSERT INTO lldp_links
            (local_device_id, local_port_index, remote_chassis_id, remote_port_id, remote_sys_name, last_seen)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(local_device_id, local_port_index, remote_chassis_id) DO UPDATE SET
            remote_port_id  = excluded.remote_port_id,
            remote_sys_name = excluded.remote_sys_name,
            last_seen       = excluded.last_seen
        `).run(
          device.id, n.local_port_index,
          n.remote_chassis_id, n.remote_port_id, n.remote_sys_name,
          now
        );
      }
    } catch (_) {}

    // --- מספר סוויצ'ים פיזיים מאחורי הכתובת (מחסנית) ---
    try {
      const n = (stackPollCount.get(device.id) || 0) + 1;
      stackPollCount.set(device.id, n);
      if (n % STACK_POLL_EVERY === 1) {
        const members = await getStackMembers(device);
        if (members !== null) {
          db.prepare('UPDATE devices SET stack_members = ? WHERE id = ?').run(members, device.id);
        }
      }
    } catch (_) {}

    // --- MAC/ARP (כל MAC_POLL_EVERY polls, לחסוך SNMP load) ---
    try {
      // מכשיר שעוד לא נסרק מתחיל בהיסט לפי המזהה שלו: בלי זה, הסבב הראשון אחרי כל הפעלה קרא את
      // טבלאות ה-MAC של כל המכשירים יחד (~99), וזה היה העומס הכבד ביותר. כך רק כחמישית מהם בכל סבב.
      const count = macPollCount.has(device.id)
        ? macPollCount.get(device.id) + 1
        : 1 + (device.id % MAC_POLL_EVERY);
      macPollCount.set(device.id, count);
      if (count % MAC_POLL_EVERY === 1) {
        // ARP table → IP↔MAC mapping (if_index = VLAN interface)
        const arpEntries = await getArpTable(device);
        if (arpEntries.length > 0) {
          const upsert = db.prepare(`
            INSERT INTO mac_entries (mac_address, ip_address, device_id, if_index, last_seen)
            VALUES (?, ?, ?, ?, unixepoch())
            ON CONFLICT(mac_address, device_id) DO UPDATE SET
              ip_address = excluded.ip_address,
              if_index   = excluded.if_index,
              last_seen  = excluded.last_seen
          `);
          await writeInChunks(db, arpEntries, e => upsert.run(e.mac, e.ip, device.id, e.if_index));
        }

        // Bridge MAC table → MAC→physical port mapping (dot1dTpFdbTable)
        const bridgeEntries = await getMacBridgeTable(device).catch(() => []);
        if (bridgeEntries.length > 0) {
          const bridgeUpsert = db.prepare(`
            INSERT INTO mac_entries (mac_address, device_id, phys_if_index, last_seen)
            VALUES (?, ?, ?, unixepoch())
            ON CONFLICT(mac_address, device_id) DO UPDATE SET
              phys_if_index = excluded.phys_if_index,
              last_seen     = CASE WHEN last_seen > excluded.last_seen THEN last_seen ELSE excluded.last_seen END
          `);
          // כל מתג רואה כמעט את כל הכתובות ברשת (3,500-4,800 שורות). שורה-שורה זה לקח עד כ-8 שניות
          // למתג שבהן התהליך לא עשה דבר אחר (נמדד על העתק של מסד הנתונים, 15/11/2026)
          await writeInChunks(db, bridgeEntries, e => bridgeUpsert.run(e.mac, device.id, e.if_index));
        }
      }
    } catch (_) {}

    // --- VLAN לכל פורט (לדף "שכנים"), כל VLAN_POLL_EVERY סבבים. שורה שלא נראתה בסבב הזה נמחקת ---
    try {
      const vcount = vlanPollCount.has(device.id)
        ? vlanPollCount.get(device.id) + 1
        : 1 + (device.id % VLAN_POLL_EVERY);
      vlanPollCount.set(device.id, vcount);
      if (vcount % VLAN_POLL_EVERY === 1) {
        const members = await getVlanMembership(device);
        if (members.length > 0) {
          const upsertVlan = db.prepare(`
            INSERT INTO port_vlans (device_id, if_index, vlan_id, untagged, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(device_id, if_index, vlan_id) DO UPDATE SET
              untagged   = excluded.untagged,
              updated_at = excluded.updated_at
          `);
          await writeInChunks(db, members, m => upsertVlan.run(device.id, m.if_index, m.vlan_id, m.untagged, now));
          db.prepare('DELETE FROM port_vlans WHERE device_id = ? AND updated_at < ?').run(device.id, now);
        }
      }
    } catch (_) {}

    // --- בדוק התראות ---
    const updatedDevice = db.prepare('SELECT * FROM devices WHERE id = ?').get(device.id);
    await checkThresholds(updatedDevice, metricsData);

    // הצלחה — אפס מונה כשלונות
    failCount.delete(device.id);
    lastPollTime.set(device.id, now);
    return { ok: true };

  } catch (err) {
    // מכשיר לא מגיב — סמן DOWN
    // הסבר במקום השגיאה הגולמית: "Unknown User Name" לבדו לא אומר
    // לאיש ה-IT מה לתקן, וזה בדיוק מה שנראה ב-audit.
    const why = explainSnmpError(err, device);
    const fails = (failCount.get(device.id) || 0) + 1;
    failCount.set(device.id, fails);

    const wasUp = (db.prepare('SELECT status FROM devices WHERE id = ?').get(device.id)?.status ?? device.status) !== 'down';

    // סמן DOWN ב-DB תמיד — אבל שלח התראה רק אחרי FAIL_THRESHOLD כשלונות ברצף.
    // כשל בודד (blip של SNMP) לא מצדיק מייל.
    db.prepare("UPDATE devices SET status = 'down' WHERE id = ?").run(device.id);
    try { noteFailure(device.id, fails, FAIL_THRESHOLD, now); }
    catch (e) { console.warn(`[Poller] רישום נפילה נכשל עבור ${device.ip}: ${e.message}`); }
    console.warn(`[Poller] ${device.ip} DOWN (${fails}/${FAIL_THRESHOLD}): ${err.message} | ${why}`);

    lastPollTime.set(device.id, now);

    if (fails < FAIL_THRESHOLD) {
      // עדיין לא הגענו לסף — לא מתריעים
      return { ok: false, wasUp: false, confirmed: false, why, deviceId: device.id };
    }

    // הגענו לסף — הסבב יחליט אם זו תקלה נקודתית או נפילת נתיב
    if (opts.deferDownAlert) {
      return { ok: false, wasUp, confirmed: true, why, deviceId: device.id };
    }

    if (wasUp) {
      logAudit('warn', 'poller',
        'device_unresponsive', { device: deviceLabel(device), why, error: err.message },
        { device_id: device.id, ip: device.ip });
    }

    return { ok: false, wasUp, why, deviceId: device.id };
  }
}

// הכרעה: האם הגיע הזמן לפולל מכשיר זה?
function isDue(device) {
  const lastPoll = lastPollTime.get(device.id) || 0;
  const elapsed  = Math.floor(Date.now() / 1000) - lastPoll;
  return elapsed >= device.poll_interval_sec;
}

// כמה מכשירים לפולל במקביל.
// סדרתי לא מתאים: מכשיר שלא עונה עולה ~10 שניות (timeout כפול retry),
// ועם עשרות מכשירים סבב אחד ארוך מהמרווח בין הסבבים — כך שמכשירים
// תקינים לא נסרקים בזמן ומסומנים DOWN בטעות.
const POLL_CONCURRENCY = 4;

// מונע חפיפה בין סבבים. cron יורה כל 30 שניות גם אם הסבב הקודם
// עדיין רץ, וסבבים מצטברים היו מציפים את הרשת ואת ה-sockets.
let _cycleRunning = false;

// כמה מכשירים צריכים ליפול יחד כדי שזו תיחשב נפילת נתיב ולא תקלה נקודתית.
// נמדד בשטח: כשה-FW הפסיק לנתב, *כל* המכשירים נפלו באותו סבב בדיוק.
const PATH_OUTAGE_MIN_DEVICES = 3;

// האם אנחנו כרגע במצב נפילת נתיב. נשמר כדי לרשום רק מעברים,
// ולא הודעה זהה בכל סבב.
let _pathDown = false;

async function runCycle() {
  if (_cycleRunning) {
    console.warn('[Poller] הסבב הקודם עדיין רץ — מדלג על סבב זה');
    return;
  }
  _cycleRunning = true;
  const started = Date.now();

  try {
    const db  = getDb();
    const due = db.prepare('SELECT * FROM devices').all().filter(isDue);
    if (due.length === 0) return;

    const results = [];
    let idx = 0;
    const worker = async () => {
      while (idx < due.length) {
        const device = due[idx++];
        const r = await pollDevice(device, { deferDownAlert: true })
          .catch(err => {
            console.error(`[Poller] שגיאה קריטית עבור ${device.ip}: ${err.message}`);
            return { ok: false, wasUp: false, deviceId: device.id };
          });
        results.push(r);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(POLL_CONCURRENCY, due.length) }, worker)
    );

    const failed = results.filter(r => r && !r.ok);
    const allFailed = failed.length === results.length && results.length >= PATH_OUTAGE_MIN_DEVICES;

    if (allFailed) {
      // הנפילות שאושרו בסבב הזה הן נפילת נתיב ולא תקלות של המכשירים עצמם
      try { markPathOutage(failed.map(r => r.deviceId).filter(Boolean), Math.floor(started / 1000)); }
      catch (e) { console.warn(`[Poller] סימון נפילת נתיב נכשל: ${e.message}`); }
      // נפילת נתיב: התראה אחת במקום עשרות. סימון המכשירים כ-DOWN כבר
      // בוצע — הם באמת בלתי נגישים מכאן — אבל אין טעם להציף את ההיסטוריה
      // בתקלה נפרדת לכל אחד מהם.
      if (!_pathDown) {
        _pathDown = true;
        const msg = `Path outage: all ${results.length} devices unresponsive simultaneously. ` +
                    `Likely a routing or firewall issue, not the devices themselves.`;
        console.error(`[Poller] ${msg}`);
        logAudit('error', 'poller', 'path_outage', { count: results.length }, {});
        sendTelegram('path_outage', '🌐 נפילת נתיב: כל ' + results.length + ' המכשירים נפלו יחד. כנראה תקלת ניתוב או חומת אש ולא תקלה במכשירים עצמם.');
        if (emailAllowed('path_outage')) {
          sendAlertEmail('[NetMonitor] נפילת נתיב: ' + results.length + ' מכשירים',
            'כל ' + results.length + ' המכשירים בסבב נפלו יחד. כנראה תקלת ניתוב או חומת אש ולא תקלה במכשירים עצמם.\n' +
            'זמן: ' + new Date().toLocaleString('he-IL'));
        }
        try {
          db.prepare(`
            INSERT INTO alert_events (device_id, metric, value, threshold, message)
            VALUES (NULL, 'path', ?, ?, ?)
          `).run(results.length, PATH_OUTAGE_MIN_DEVICES, msg);
        } catch (e) {
          console.error('[Poller] כשל ברישום אירוע נפילת נתיב:', e.message);
        }
      }
    } else {
      // התאוששות מוכרזת רק אם מישהו באמת ענה. בסבב שבו פחות מהסף
      // מכשירים בתור, allFailed יוצא false גם כשכולם נכשלו — ובלי
      // התנאי הזה הייתה נרשמת התאוששות שקרית.
      const anySucceeded = failed.length < results.length;
      if (_pathDown && anySucceeded) {
        _pathDown = false;
        const msg = `Path recovered: ${results.length - failed.length} of ${results.length} devices responding.`;
        console.log(`[Poller] ${msg}`);
        logAudit('info', 'poller', 'path_recovered', { responding: results.length - failed.length, total: results.length }, {});
        sendTelegram('path_outage', '🟢 הנתיב חזר: ' + (results.length - failed.length) + ' מתוך ' + results.length + ' מכשירים עונים.');
        if (emailAllowed('path_outage')) {
          sendAlertEmail('[NetMonitor] הנתיב חזר',
            (results.length - failed.length) + ' מתוך ' + results.length + ' מכשירים עונים.\n' +
            'זמן: ' + new Date().toLocaleString('he-IL'));
        }
        db.prepare(`
          UPDATE alert_events SET resolved_at = unixepoch()
          WHERE metric = 'path' AND resolved_at IS NULL
        `).run();
      }

      // תקלות נקודתיות — כל אחת מקבלת את הטיפול הרגיל. התראה רק אחרי FAIL_THRESHOLD
      // כשלונות ברצף: עד 1.13.1 נשלחה התראת DOWN כבר על timeout בודד של SNMP (117 כאלה
      // בלוג, רק 10 הגיעו ל-3 ברצף), ומיד אחריה "חזר" מה-ping המהיר.
      for (const r of failed) {
        if (!r.confirmed) continue;
        if (r.wasUp) {
          const dev = db.prepare('SELECT * FROM devices WHERE id = ?').get(r.deviceId);
          if (!dev) continue;
          logAudit('warn', 'poller',
            `מכשיר לא מגיב: ${deviceLabel(dev)} — ${r.why || 'לא ידוע'}`,
            { device_id: dev.id, ip: dev.ip });
        }
        // SNMP לא עונה אבל ה-ping המהיר כן: המכשיר ברשת, רק הסוכן שלו לא עונה — לא DOWN
        if (pingReachable(r.deviceId)) {
          const d = db.prepare('SELECT ip FROM devices WHERE id = ?').get(r.deviceId);
          console.warn(`[Poller] ${d ? d.ip : r.deviceId}: SNMP לא עונה ${FAIL_THRESHOLD} פעמים ברצף אבל ping עונה — לא נשלחת התראת DOWN`);
          continue;
        }
        const dev = db.prepare('SELECT * FROM devices WHERE id = ?').get(r.deviceId);
        if (dev) await checkDeviceDown(dev).catch(() => {});
      }
    }

    beat();
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`[Poller] סבב הושלם: ${due.length} מכשירים ב-${secs} שניות` +
                (failed.length ? ` | ${failed.length} כשלים` : ''));
  } finally {
    _cycleRunning = false;
  }
}

// מחיקת רשומות ישנות. עד 1.15.7 רצה בכל poll של כל מכשיר וסרקה בכל פעם את כל הטבלה
// (כ-3 מיליון דגימות, מיליון כתובות MAC), והתהליך עמד בזמן הזה.
//
// דגימות הפורטים (כ-60 אלף בשעה) נמחקות כל 10 דקות, במנות בעזרת האינדקס על ts.
// כל שורה יושבת גם באינדקס לפי מכשיר ופורט, ולכן כל מחיקה היא קריאות דיסק אקראיות: כשהדיסק עמוס
// מנה של 100 שורות לקחה 3 עד 6 שניות, והתהליך עמד בכל מנה (ב-14/12 בלילה: מנות איטיות כל 10 דקות).
// לכן גודל המנה מתכוונן: כל מנה שואפת לכ-200 מילישניות. מנה איטית מקטינה את הבאה, ומנה מהירה
// מגדילה, בין 10 ל-500 שורות. בין מנה למנה התהליך מתפנה לטיימרים (ping מהיר, heartbeat).
// ריצה אחת בכל רגע: הפעלה נוספת של המשימה המתוזמנת בזמן שהקודמת עוד רצה מדולגת.
const PRUNE_TARGET_MS = 200;
const PRUNE_MIN_ROWS = 10;
const PRUNE_MAX_ROWS = 500;
let _pruningSamples = false;
async function pruneSamples() {
  if (_pruningSamples) return;
  _pruningSamples = true;
  try {
    const del = getDb().prepare(`DELETE FROM port_samples WHERE rowid IN
      (SELECT rowid FROM port_samples WHERE ts < unixepoch() - 48*3600 LIMIT ?)`);
    let size = 100;
    for (;;) {
      const t0 = Date.now();
      const changes = del.run(size).changes;
      if (changes === 0) break;
      const ms = Math.max(Date.now() - t0, 1);
      // שינוי לכל היותר פי 2 בכל מנה, כדי שמנה מהירה במיוחד לא תגדיל מדי את הבאה
      const want = Math.round(size * PRUNE_TARGET_MS / ms);
      size = Math.min(PRUNE_MAX_ROWS, Math.max(PRUNE_MIN_ROWS, Math.min(size * 2, Math.max(Math.floor(size / 2), want))));
      await new Promise(r => setImmediate(r));
    }
  } finally {
    _pruningSamples = false;
  }
}

// שינויי פורטים (14 יום) וכתובות MAC (30 יום): פעם ביום מספיק.
// בטבלת ה-MAC יש כמיליון שורות ואין אינדקס על last_seen. מחיקה אחת סרקה את כל הטבלה והעמידה
// את התהליך כ-2.5 דקות כל לילה ב-00:41. אינדקס היה עולה בכתיבה נוספת לכל אחת מאלפי השורות
// שמתעדכנות בכל סבב MAC, ולכן עוברים על הטבלה לפי המפתח הראשי, 2,000 שורות בכל פעם, ומשחררים
// את התהליך בין מנה למנה. המזהים בטבלה לא רציפים (עד 1.5 מיליארד), ולכן כל מנה מתחילה מהמזהה
// שבו הקודמת נגמרה.
const MAC_PRUNE_SCAN = 2000;
async function pruneMacEntries() {
  const db = getDb();
  const cutoff = Math.floor(Date.now() / 1000) - 30 * 24 * 3600;
  const nextHi = db.prepare(`SELECT MAX(id) AS hi FROM
    (SELECT id FROM mac_entries WHERE id > ? ORDER BY id LIMIT ${MAC_PRUNE_SCAN})`);
  const del = db.prepare('DELETE FROM mac_entries WHERE id > ? AND id <= ? AND last_seen < ?');
  let lo = 0, deleted = 0;
  for (;;) {
    const hi = nextHi.get(lo)?.hi;
    if (hi == null) break;
    deleted += del.run(lo, hi, cutoff).changes;
    lo = hi;
    await new Promise(r => setImmediate(r));
  }
  return deleted;
}

async function pruneTables() {
  try { getDb().prepare('DELETE FROM port_changes WHERE changed_at < unixepoch() - 14*24*3600').run(); }
  catch (err) { console.warn('[Poller] ניקוי port_changes נכשל:', err.message); }
  try { prunePortHistory(getDb()); }
  catch (err) { console.warn('[Poller] ניקוי היסטוריית פורטים נכשל:', err.message); }
  try { await pruneMacEntries(); }
  catch (err) { console.warn('[Poller] ניקוי mac_entries נכשל:', err.message); }
}

// הפעל polling
function startPoller() {
  console.log('[Poller] מתחיל polling scheduler');

  // רישום של עצירות התהליך עצמו, ולמה כנראה (ראה services/loopWatch.js)
  startLoopWatch();

  // כל 30 שניות בדוק אילו מכשירים צריך לפולל
  cron.schedule('*/30 * * * * *', runCycle);

  // בדיקת ping מהירה ועצמאית — ראה services/fastPing.js (למה קיימת בכלל)
  startFastPing();

  // בריאות מערכת הניטור עצמה (ראה services/systemHealth.js): heartbeat מיד בהפעלה, ובדיקת
  // מקום פנוי בדיסק כל 5 דקות — התראה לפני שהדיסק מתמלא והניטור נעצר.
  try { reportStartupGap(); } catch (err) { console.error('[Health] דיווח הפסקה נכשל:', err.message); }
  beat();
  const diskCheck = () => { try { checkDisk(); } catch (err) { console.error('[Health] בדיקת דיסק נכשלה:', err.message); } };
  cron.schedule('*/5 * * * *', diskCheck);
  diskCheck();

  // checkpoint מלא פעם בשעה: מעביר את ה-WAL לקובץ הראשי ומקצץ אותו (journal_size_limit).
  // נכשל בשקט אם יש קורא פעיל באותו רגע — ינסה שוב בשעה הבאה.
  cron.schedule('23 * * * *', () => {
    try { getDb().exec('PRAGMA wal_checkpoint(TRUNCATE)'); }
    catch (err) { console.warn('[Poller] checkpoint נכשל:', err.message); }
  });

  // ניקוי metrics ישנים — פעם ביום בחצות
  cron.schedule('0 0 * * *', () => {
    pruneOldMetrics();
    try { pruneUptimeLog(); } catch (err) { console.error('[Poller] ניקוי יומן נפילות נכשל:', err.message); }
  });

  // אירועי התראה של מכשירים שנמחקו — סגירה אוטומטית אחרי 14 ימים. פעם בשעה, ופעם בהפעלה.
  const maintainAlerts = () => {
    try { maintainAlertEvents(); } catch (err) { console.error('[Poller] תחזוקת אירועי התראה נכשלה:', err.message); }
  };
  cron.schedule('7 * * * *', maintainAlerts);
  cron.schedule('*/10 * * * *', () => {
    pruneSamples().catch(err => console.warn('[Poller] ניקוי port_samples נכשל:', err.message));
  });
  cron.schedule('41 0 * * *', () => { pruneTables().catch(() => {}); });

  // התראות פורט עמוס שממתינות לטלגרם: עולות רק אם העומס נמשך מספיק זמן (ראה services/telegram.js)
  // באותו סבב: הודעות שלא יצאו קודם (תור השליחה, ראה services/telegram.js) נשלחות שוב
  cron.schedule('* * * * *', () => {
    flushTelegramOutbox()
      .catch(err => console.error('[Poller] שליחת תור הטלגרם נכשלה:', err.message))
      .then(() => flushDelayedPortAlerts())
      .catch(err => console.error('[Poller] שליחת התראות פורט לטלגרם נכשלה:', err.message));
  });
  maintainAlerts();

  // קו בין שני מתגים שהתנתק או חזר (ראה services/linkWatch.js). בחצי הדקה, כדי לא להתנגש בשאר המשימות
  cron.schedule('30 * * * * *', () => {
    try { checkLinks(); }
    catch (err) { console.error('[Poller] בדיקת קווים בין מתגים נכשלה:', err.message); }
  });

  // כתובות IP (ראה services/ipam.js): העתקה מטבלאות ה-ARP להיסטוריה כל 10 דקות, ודקה אחרי
  // ההפעלה. סריקת ping יומית ב-10:30, כשרוב המחשבים דלוקים.
  const ipSync = () => { syncFromArp().catch(err => console.warn('[IPAM] סנכרון מ-ARP נכשל:', err.message)); };
  cron.schedule('4,14,24,34,44,54 * * * *', ipSync);
  setTimeout(ipSync, 60 * 1000).unref();
  cron.schedule('30 10 * * *', () => { dailyScan().catch(err => console.warn('[IPAM] סריקה יומית נכשלה:', err.message)); });

  // רענון hostname (reverse DNS) לכתובות IP שנצפו ב-mac_entries — כל 5 דקות
  cron.schedule('*/5 * * * *', () => {
    refreshStaleHostnames().catch(err => console.error('[Poller] hostname refresh failed:', err.message));
  });
}

// force-poll מכשיר אחד (נקרא מ-route כשמוסיפים מכשיר חדש)
async function forcePoll(deviceId) {
  const db = getDb();
  const device = db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
  if (!device) throw new Error('מכשיר לא נמצא');
  return pollDevice(device);
}

// runCycle מיוצא כדי לאפשר בדיקה של זיהוי נפילת נתיב בלי להמתין ל-cron
module.exports = { startPoller, forcePoll, pollDevice, runCycle, pruneTables, pruneSamples, pruneMacEntries };
