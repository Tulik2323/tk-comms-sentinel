// services/topology.js — בניית גרף טופולוגיה מנתוני LLDP שב-DB
const { getDb } = require('../db/database');

// ספי העומס על חיבור, באחוזים ממהירות הקו
const LOAD_BUSY  = 60;
const LOAD_HEAVY = 80;

// מצבי פורט שמשמעותם שהכבל לא עובד
const DOWN_STATES = new Set(['down', 'lowerLayerDown', 'notPresent']);

// קבל גרף טופולוגיה מלא
// includeStubs: אם true — כולל עמדות קצה שאינן ב-DB (ברירת מחדל: false)
// מחזיר { nodes, edges } בפורמט שמתאים ל-vis-network בצד הלקוח
function getTopologyGraph({ includeStubs = false } = {}) {
  const db = getDb();

  // כל המכשירים הידועים
  const devices = db.prepare(`
    SELECT id, name, ip, status, sys_name, sys_descr
    FROM devices
  `).all();

  // כל קשרי LLDP שנראו ב-24 שעות אחרונות, עם המהירות והתעבורה של הפורט המקומי
  const links = db.prepare(`
    SELECT l.local_device_id, l.local_port_index,
           l.remote_chassis_id, l.remote_port_id, l.remote_sys_name,
           p.if_name AS local_port_name, p.if_speed, p.in_bps, p.out_bps, p.oper_status,
           d_remote.id AS remote_device_id
    FROM lldp_links l
    LEFT JOIN ports p ON p.device_id = l.local_device_id AND p.if_index = l.local_port_index
    LEFT JOIN devices d_remote ON (
      d_remote.sys_name = l.remote_sys_name
      OR d_remote.ip = l.remote_sys_name
    )
    WHERE l.last_seen > unixepoch() - 86400
  `).all();

  // metrics נוכחיות, לפרטי הצומת
  const latestMetrics = db.prepare(`
    SELECT m.device_id, m.total_in_bps, m.total_out_bps, m.cpu_pct
    FROM metrics m
    INNER JOIN (
      SELECT device_id, MAX(ts) AS max_ts
      FROM metrics GROUP BY device_id
    ) latest ON m.device_id = latest.device_id AND m.ts = latest.max_ts
  `).all();

  const metricsMap = {};
  for (const m of latestMetrics) metricsMap[m.device_id] = m;

  // ספור כמה קישורים לציוד מנוטר יש לכל מכשיר (לסימון ריכוז)
  const deviceEdgeCount = {}; // device_id -> count of known-device neighbors
  for (const link of links) {
    if (link.remote_device_id) {
      deviceEdgeCount[link.local_device_id]  = (deviceEdgeCount[link.local_device_id]  || 0) + 1;
      deviceEdgeCount[link.remote_device_id] = (deviceEdgeCount[link.remote_device_id] || 0) + 1;
    }
  }

  // קבץ את הדיווחים לפי זוג מכשירים, ובתוך כל זוג לפי הצד המדווח ולפי הפורט שלו
  const pairs     = new Map(); // 'a-b' -> { from, to, sides: Map(reporterId -> Map(portIndex -> row)) }
  const stubNodes = new Map(); // chassis_id -> stub node

  for (const link of links) {
    const fromId = link.local_device_id;
    let toId     = link.remote_device_id;

    // שכן לא בDB
    if (!toId && link.remote_chassis_id) {
      if (!includeStubs) continue; // מסנן עמדות קצה כברירת מחדל

      const stubId = `stub_${link.remote_chassis_id}`;
      if (!stubNodes.has(stubId)) {
        stubNodes.set(stubId, {
          id:     stubId,
          label:  link.remote_sys_name || link.remote_chassis_id.substring(0, 14),
          title:  `לא ב-DB\n${link.remote_sys_name || ''}\n${link.remote_chassis_id}`,
          color:  { background: '#4b5563', border: '#6b7280' },
          font:   { color: '#d1d5db' },
          shape:  'box',
          status: 'unknown',
          util: 0, in_bps: 0, out_bps: 0, cpu_pct: 0,
        });
      }
      toId = stubId;
    }

    if (!toId) continue;

    // מנע כפילויות דו-כיווניות
    const key  = [String(fromId), String(toId)].sort().join('-');
    const pair = pairs.get(key) || { from: fromId, to: toId, sides: new Map() };
    if (!pair.sides.has(fromId)) pair.sides.set(fromId, new Map());
    pair.sides.get(fromId).set(link.local_port_index, link);
    pairs.set(key, pair);
  }

  // בנה edges: צבע הקו לפי העומס על הפורטים של החיבור עצמו
  const status    = new Map(devices.map(d => [d.id, d.status]));
  const nodeUtil  = new Map(); // העומס בחיבור העמוס ביותר של כל מכשיר
  const edges     = [];
  for (const { from, to, sides } of pairs.values()) {
    const physical = physicalLinks(sides, from, status);
    const load     = loadOf(physical);
    for (const id of [from, to]) nodeUtil.set(id, Math.max(nodeUtil.get(id) || 0, load.util));

    edges.push({
      id:     `${from}-${to}`,
      from,
      to,
      links:  physical,
      color:  { color: load.color, hover: '#ffffff' },
      width:  load.width,
      util:   load.util,
      title:  [load.downCount ? `✕ ${load.downCount}/${physical.length} DOWN` : '', speedText(physical),
        load.down ? '' : formatBps(load.bps), load.speed ? `${load.util}%` : ''].filter(Boolean).join(' · '),
      bps:    load.bps,
      down:   load.down,
      dashes: load.downCount > 0 || typeof to === 'string',
    });
  }

  // בנה nodes
  const nodes = devices.map(d => {
    const m    = metricsMap[d.id] || {};
    const util = nodeUtil.get(d.id) || 0;

    let color = '#22c55e'; // ירוק — OK
    if (d.status === 'down') color = '#ef4444'; // אדום — DOWN
    else if (util > LOAD_HEAVY) color = '#ef4444'; // אדום — חיבור עמוס מאוד
    else if (util > LOAD_BUSY)  color = '#f97316'; // כתום — חיבור עמוס

    // ריכוז = מכשיר שמחובר ל-2+ ציודים מנוטרים
    const connCount     = deviceEdgeCount[d.id] || 0;
    const isConcentrator = connCount >= 2;

    const name  = d.name || d.sys_name || d.ip;
    const label = name +
                  (name !== d.ip ? `\n${d.ip}` : '') +
                  (isConcentrator ? '\n(ריכוז)' : '');

    return {
      id:              d.id,
      label,
      name,
      ip:              d.ip,
      sys_name:        d.sys_name || '',
      title:           `${d.ip}\n${d.sys_descr || ''}`,
      color:           { background: color, border: isConcentrator ? '#facc15' : color },
      borderWidth:     isConcentrator ? 3 : 2,
      font:            { color: '#ffffff' },
      shape:           'box',
      status:          d.status,
      util,
      in_bps:          m.total_in_bps  || 0,
      out_bps:         m.total_out_bps || 0,
      cpu_pct:         m.cpu_pct       || 0,
      isConcentrator,
      connCount,
    };
  });

  // הוסף stub nodes לרשימה (רק אם includeStubs)
  if (includeStubs) nodes.push(...stubNodes.values());

  return { nodes, edges };
}

// החיבורים הפיזיים בין שני מכשירים. כל צד מדווח על הפורטים שלו, ולכן לוקחים צד אחד בלבד כדי לא לספור
// כל כבל פעמיים: צד שמגיב, שמדווח על יותר פורטים, ושמות הפורטים שלו מגלים יותר יחידות.
// in ו-out הם מנקודת המבט של fromId.
function physicalLinks(sides, fromId, status) {
  let best = null;
  for (const [reporter, ports] of sides) {
    const stale = status.get(reporter) === 'down'; // מתג שלא מגיב: התעבורה שנשמרה ישנה
    const list  = [...ports.values()].map(row => {
      const mine   = portMember(row.local_port_name);
      const theirs = portMember(row.remote_port_id);
      const broken = DOWN_STATES.has(row.oper_status);
      const down   = broken && !stale;
      const speed  = broken ? 0 : row.if_speed || 0;
      const inBps  = stale || broken ? 0 : row.in_bps  || 0;
      const outBps = stale || broken ? 0 : row.out_bps || 0;
      return reporter === fromId
        ? { fromUnit: mine, toUnit: theirs, speed, in: inBps, out: outBps, down, stale }
        : { fromUnit: theirs, toUnit: mine, speed, in: outBps, out: inBps, down, stale };
    });
    const units = list.reduce((n, l) => n + (l.fromUnit != null) + (l.toUnit != null), 0);
    const score = (stale ? 0 : 1e6) + list.length * 1000 + units;
    if (!best || score > best.score) best = { score, list };
  }
  return best ? best.list : [];
}

// עומס של חיבור: התעבורה בכיוון העמוס יותר, ביחס למהירות הפורטים של החיבור (קו מלא דו-כיווני).
// אותם ספים וכללי ניתוק גם במפה (frontend/src/lib/mapLines.js).
function loadOf(list) {
  const total = field => list.reduce((sum, l) => sum + l[field], 0);
  const speed = total('speed');
  const inBps = total('in');
  const outBps = total('out');
  const util  = speed ? Math.min(100, Math.round((Math.max(inBps, outBps) / speed) * 100)) : 0;
  const downCount = list.filter(l => l.down).length;
  const down  = list.length > 0 && downCount === list.length;
  let color = util > LOAD_HEAVY ? '#ef4444' : util > LOAD_BUSY ? '#f97316' : '#22c55e';
  if (list.length > 0 && list.every(l => l.stale)) color = '#94a3b8';   // אין דיווח עדכני
  if (downCount && util <= LOAD_HEAVY) color = '#f97316';              // חלק מהכבלים מנותקים
  if (down) color = '#ef4444';
  const width = down ? 3 : util > LOAD_HEAVY ? 4 : util > LOAD_BUSY ? 2 : 1;
  return { speed, bps: inBps + outBps, util, color, width, down, downCount };
}

// "10G", ‏"2×10G", ‏"10G+1G"
function speedText(list) {
  const count = new Map();
  for (const l of list) if (l.speed) count.set(l.speed, (count.get(l.speed) || 0) + 1);
  return [...count.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([speed, n]) => {
      const one = speed >= 1e9 ? `${+(speed / 1e9).toFixed(1)}G` : `${Math.round(speed / 1e6)}M`;
      return n > 1 ? `${n}×${one}` : one;
    })
    .join('+');
}

// עזר: מספר היחידה במחסנית לפי שם הפורט. "Ten-GigabitEthernet2/0/0/5" הוא יחידה 2, "1/1" הוא יחידה 1.
// מזהה מספרי בלי לוכסן (כמו "26") לא אומר כלום על היחידה.
function portMember(name) {
  const m = /(\d+)(?:\/[A-Za-z]?\d+){1,3}$/.exec(String(name || '').trim());
  return m ? Number(m[1]) : null;
}

// עזר: פורמט bps ל-"12.5 Mbps"
function formatBps(bps) {
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(1)} Gbps`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} Mbps`;
  if (bps >= 1e3) return `${(bps / 1e3).toFixed(1)} Kbps`;
  return `${Math.round(bps)} bps`;
}

module.exports = { getTopologyGraph, portMember, DOWN_STATES };
