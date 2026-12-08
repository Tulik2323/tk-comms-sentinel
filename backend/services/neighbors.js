// services/neighbors.js — קשרים בין מתגים מנוטרים (LLDP), והרשתות (VLAN) שעוברות בכל קשר.
// הכול נלקח ממה שה-poller כבר שמר: lldp_links (מי מדווח על מי), ports (שמות הפורטים),
// port_vlans (ה-VLANים של כל פורט). קשר מוצג רק כשגם השכן הוא מכשיר מנוטר.
const { getDb } = require('../db/database');

// כמו בטופולוגיה: קשר שלא נראה 24 שעות לא נחשב.
const LINK_WINDOW_S = 86400;

const norm    = (s) => String(s ?? '').trim().toLowerCase();
const portKey = (devId, idx) => `${devId}:${idx}`;

// קצה של קשר: מכשיר ופורט. אם הפורט בצד השני לא זוהה, משתמשים בטקסט שהשכן דיווח.
function endKey(end) {
  return `${end.dev}:${end.port != null ? end.port : 'raw:' + norm(end.raw)}`;
}

function getNeighborLinks() {
  const db = getDb();

  const devices = db.prepare('SELECT id, name, sys_name, ip FROM devices').all();
  const devById = new Map(devices.map(d => [d.id, d]));
  const devByName = new Map(); // השם שמכשיר מדווח על עצמו ב-LLDP, או הכתובת שלו
  for (const d of devices) {
    if (d.sys_name) devByName.set(d.sys_name, d);
    if (d.ip) devByName.set(d.ip, d);
  }

  const lldp = db.prepare(`
    SELECT local_device_id, local_port_index, remote_port_id, remote_sys_name, last_seen
    FROM lldp_links
    WHERE last_seen > unixepoch() - ? AND local_port_index IS NOT NULL
  `).all(LINK_WINDOW_S);

  const ports      = new Map(); // "מכשיר:פורט" -> שורת הפורט
  const portByName = new Map(); // "מכשיר:שם הפורט" -> מספר הפורט
  for (const p of db.prepare(`
    SELECT device_id, if_index, if_name, if_alias, oper_status FROM ports
  `).all()) {
    ports.set(portKey(p.device_id, p.if_index), p);
    if (p.if_name) portByName.set(`${p.device_id}:${norm(p.if_name)}`, p.if_index);
  }

  const vlansByPort   = new Map(); // "מכשיר:פורט" -> [{ vlan, untagged }]
  const devicesWithVlans = new Set();
  for (const r of db.prepare('SELECT device_id, if_index, vlan_id, untagged FROM port_vlans ORDER BY vlan_id').all()) {
    const k = portKey(r.device_id, r.if_index);
    if (!vlansByPort.has(k)) vlansByPort.set(k, []);
    vlansByPort.get(k).push({ vlan: r.vlan_id, untagged: !!r.untagged });
    devicesWithVlans.add(r.device_id);
  }

  // שורות LLDP לפי זוג (מכשיר מדווח, שכן). כך מוצאים מדיווח השכן את הפורט שלו
  const pairRows = new Map();
  const linkRows = [];
  for (const l of lldp) {
    const remote = devByName.get(l.remote_sys_name);
    if (!remote || remote.id === l.local_device_id) continue;
    const row = { ...l, remote_id: remote.id };
    linkRows.push(row);
    const k = `${l.local_device_id}>${remote.id}`;
    if (!pairRows.has(k)) pairRows.set(k, []);
    pairRows.get(k).push(row);
  }

  // הפורט בצד השני של שורת LLDP. סדר ההחלטה:
  // 1. מדיווח השכן עצמו: השכן מדווח על הפורט שלנו בשמו, ומשם יודעים את הפורט שלו.
  // 2. לפי השם שהשכן דיווח, מול שמות הפורטים שה-poller קרא.
  // 3. לפעמים השכן דיווח מספר (ifIndex) במקום שם. מקבלים אותו רק אם הפורט הזה מדווח בעצמו על הקשר הזה.
  const farPortOf = (row) => {
    const reverse = pairRows.get(`${row.remote_id}>${row.local_device_id}`) || [];
    const localName = norm(ports.get(portKey(row.local_device_id, row.local_port_index))?.if_name);
    const back = localName ? reverse.find(b => norm(b.remote_port_id) === localName) : null;
    if (back) return back.local_port_index;
    const byName = portByName.get(`${row.remote_id}:${norm(row.remote_port_id)}`);
    if (byName != null) return byName;
    const n = Number(row.remote_port_id);
    if (Number.isInteger(n) && reverse.some(b => b.local_port_index === n)) return n;
    return null;
  };

  // כל קשר נשמר פעם אחת, גם כשכל צד מדווח עליו בנפרד
  const links = new Map();
  for (const row of linkRows) {
    const farPort = farPortOf(row);
    const ends = [
      { dev: row.local_device_id, port: row.local_port_index, raw: null },
      { dev: row.remote_id,       port: farPort,              raw: row.remote_port_id },
    ].sort((x, y) => (endKey(x) < endKey(y) ? -1 : 1));
    const key  = `${endKey(ends[0])}|${endKey(ends[1])}`;
    const link = links.get(key) || { ends, last_seen: 0 };
    link.last_seen = Math.max(link.last_seen, row.last_seen || 0);
    links.set(key, link);
  }

  const endInfo = (end) => {
    const dev  = devById.get(end.dev);
    const port = end.port != null ? ports.get(portKey(end.dev, end.port)) : null;
    return {
      device_id:    end.dev,
      device_name:  dev ? (dev.name || dev.sys_name || dev.ip) : String(end.dev),
      port_index:   end.port,
      port_name:    port?.if_name || end.raw || null,
      port_alias:   port?.if_alias || null,
      port_matched: !!port,
      oper_status:  port?.oper_status || null,
      // null = אין נתוני VLAN למכשיר הזה, אז לא אפשר להשוות
      vlans: devicesWithVlans.has(end.dev) && end.port != null
        ? (vlansByPort.get(portKey(end.dev, end.port)) || [])
        : null,
    };
  };

  // קשר שבצד השני לא זוהה, ואותו פורט מקומי כבר נמצא בקשר מזוהה לאותו מכשיר: זה אותו כבל, ולא מציגים אותו פעמיים
  const resolvedPairs = new Set();
  for (const link of links.values()) {
    if (link.ends.every(e => e.port != null)) {
      resolvedPairs.add(`${link.ends[0].dev}:${link.ends[0].port}>${link.ends[1].dev}`);
      resolvedPairs.add(`${link.ends[1].dev}:${link.ends[1].port}>${link.ends[0].dev}`);
    }
  }
  const kept = [...links.values()].filter(link => {
    if (link.ends.every(e => e.port != null)) return true;
    const local = link.ends.find(e => e.port != null);
    const far   = link.ends.find(e => e.port == null);
    if (!local || !far) return true;
    return !resolvedPairs.has(`${local.dev}:${local.port}>${far.dev}`);
  });

  const out = [];
  for (const link of kept) {
    const a = endInfo(link.ends[0]);
    const b = endInfo(link.ends[1]);

    // השוואה: משותף לשני הצדדים, ורשת שמופיעה רק בצד אחד (היא לא מגיעה לצד השני)
    let split = null;
    if (a.vlans && b.vlans) {
      const va = new Set(a.vlans.map(v => v.vlan));
      const vb = new Set(b.vlans.map(v => v.vlan));
      const asc = (arr) => arr.sort((x, y) => x - y);
      split = {
        both:   asc([...va].filter(v => vb.has(v))),
        only_a: asc([...va].filter(v => !vb.has(v))),
        only_b: asc([...vb].filter(v => !va.has(v))),
      };
    }

    out.push({
      id: `${endKey(link.ends[0])}|${endKey(link.ends[1])}`,
      a,
      b,
      last_seen:  link.last_seen,
      vlan_split: split,
      mismatch:   !!split && (split.only_a.length > 0 || split.only_b.length > 0),
    });
  }

  out.sort((x, y) => String(x.a.device_name).localeCompare(String(y.a.device_name), 'he')
                  || String(x.b.device_name).localeCompare(String(y.b.device_name), 'he'));

  return {
    generated_at: Math.floor(Date.now() / 1000),
    links: out,
    summary: {
      links:     out.length,
      mismatch:  out.filter(l => l.mismatch).length,
      unchecked: out.filter(l => !l.vlan_split).length,
    },
  };
}

module.exports = { getNeighborLinks };
