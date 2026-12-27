// mapLines — אילו קווים לצייר במפה, מתוך קשרי ה-LLDP והמתגים שמוצבים עליה.
// קו ישיר: שני המתגים על המפה. קו עקיף (מקווקו): מתג על המפה שאין לו קשר ישיר למתג אחר על המפה,
// ומגיע אליו דרך מתגים שלא הוצבו. נקודות במתג מפוצל: "id" ליחידה 1 ו-"id:2" לשאר היחידות.

const MAX_HOPS = 4;

// ספי העומס, באחוזים ממהירות הקו. אותם ספים בשרת (backend/services/topology.js)
const LOAD_BUSY  = 60;
const LOAD_HEAVY = 80;

// עומס של קו: התעבורה בכיוון העמוס יותר ביחס למהירות הפורטים שהקו מייצג
function loadOf(links) {
  const total = field => links.reduce((sum, l) => sum + (l[field] || 0), 0);
  const speed = total('speed');
  const inBps = total('in');
  const outBps = total('out');
  const util  = speed ? Math.min(100, Math.round((Math.max(inBps, outBps) / speed) * 100)) : 0;
  const count     = links.length;
  const downCount = links.filter(l => l.down).length;
  const down      = count > 0 && downCount === count;
  const partial   = downCount > 0 && !down;
  const stale     = count > 0 && links.every(l => l.stale);   // אין דיווח עדכני על הקו
  let color = util > LOAD_HEAVY ? '#ef4444' : util > LOAD_BUSY ? '#f97316' : '#22c55e';
  if (stale) color = '#94a3b8';
  if (partial && util <= LOAD_HEAVY) color = '#f97316';
  if (down) color = '#ef4444';
  return {
    speed, util, inBps, outBps, count, downCount, down, partial, stale, color,
    width: down ? 3 : util > LOAD_HEAVY ? 4 : util > LOAD_BUSY ? 2 : 1,
  };
}

// תעבורה בקיצור לכיתוב על קו
const shortBps = bps => (bps >= 1e9 ? `${+(bps / 1e9).toFixed(1)}G` : bps >= 1e6 ? `${Math.round(bps / 1e6)}M`
  : bps >= 1e3 ? `${Math.round(bps / 1e3)}K` : '0');

// מה כתוב על הקו. ניתוק נכתב תמיד; מהירות ועומס לפי הכפתורים
export function lineText(line, { speeds, load, downText }) {
  if (line.stack || line.via) return '';
  if (line.down) return `✕ ${downText}`;
  const parts = [];
  if (line.partial) parts.push(`✕ ${line.downCount}/${line.count}`);
  if (speeds && line.speed) parts.push(line.label);
  if (load && line.speed && !line.stale) {
    const busiest = Math.max(line.inBps, line.outBps);
    parts.push(`${shortBps(busiest)} ${line.util || (busiest ? '<1' : 0)}%`);
  }
  return parts.join(' · ');
}

// "10G", ‏"2×10G", ‏"10G+1G"
function speedText(links) {
  const count = new Map();
  for (const l of links) if (l.speed) count.set(l.speed, (count.get(l.speed) || 0) + 1);
  return [...count.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([speed, n]) => {
      const one = speed >= 1e9 ? `${+(speed / 1e9).toFixed(1)}G` : `${Math.round(speed / 1e6)}M`;
      return n > 1 ? `${n}×${one}` : one;
    })
    .join('+');
}

// הנקודה של המתג שאליה מגיע חיבור שיושב על היחידה הזאת
const pointKey = (device, unit) => (device.map_x2 != null && unit >= 2 ? `${device.id}:2` : String(device.id));

// אילו נקודות של המתג משתתפות בקשר, לפי היחידות שהקשר יושב עליהן
function pointKeys(device, members) {
  const units = members.length ? members : [1];
  return [...new Set(units.map(u => pointKey(device, u)))];
}

const unitsOf = (links, field) => links.map(l => l[field]).filter(u => u != null);

export function buildMapLines(edges, positions) {
  const placed = new Map(positions.map(p => [p.id, p]));
  const lines  = [];
  const direct = new Set();   // מתגים שיש להם קשר ישיר למתג אחר שעל המפה

  const links = new Map();    // id -> [{ to, mine, theirs }]
  const link  = (from, to, mine, theirs, down) => {
    if (!links.has(from)) links.set(from, []);
    links.get(from).push({ to, mine, theirs, down });
  };

  for (const e of edges) {
    const physical    = e.links || [];
    const fromMembers = unitsOf(physical, 'fromUnit');
    const toMembers   = unitsOf(physical, 'toUnit');
    const down = physical.length > 0 && physical.every(l => l.down);
    link(e.from, e.to, fromMembers, toMembers, down);
    link(e.to, e.from, toMembers, fromMembers, down);
    if (e.from === e.to || !placed.has(e.from) || !placed.has(e.to)) continue;

    // קו אחד לכל זוג נקודות: כמה כבלים בין אותן נקודות מתאחדים לקו אחד
    const groups = new Map();
    for (const l of physical) {
      const a = pointKey(placed.get(e.from), l.fromUnit);
      const b = pointKey(placed.get(e.to), l.toUnit);
      if (!groups.has(`${a}-${b}`)) groups.set(`${a}-${b}`, { a, b, links: [] });
      groups.get(`${a}-${b}`).links.push(l);
    }
    for (const [key, group] of groups) {
      lines.push({ key, a: group.a, b: group.b, ids: [e.from, e.to], label: speedText(group.links), ...loadOf(group.links) });
    }
    direct.add(e.from);
    direct.add(e.to);
  }

  const done = new Set();     // זוגות שכבר קיבלו קו עקיף
  for (const start of placed.keys()) {
    if (direct.has(start)) continue;

    // חיפוש לרוחב דרך מתגים שלא על המפה, עד המתג הראשון שעל המפה
    const seen = new Set([start]);
    let level = [{ id: start, path: [], first: null, down: false }];
    let best  = null;
    for (let hop = 0; hop < MAX_HOPS && level.length && !best; hop++) {
      const next = [];
      for (const node of level) {
        for (const l of links.get(node.id) || []) {
          const first = node.first || l.mine;
          const down  = node.down || l.down;
          if (placed.has(l.to)) {
            if (l.to === start || !node.path.length) continue;
            // כמה אפשרויות באותו מרחק: קודם דרך תקינה, ואז המתג עם הכי הרבה קשרים (ליבת הרשת)
            const degree = (links.get(l.to) || []).length;
            const better = !best || (best.down && !down) || (best.down === down && degree > best.degree);
            if (better) best = { to: l.to, degree, path: node.path, first, last: l.theirs, down };
          } else if (!seen.has(l.to)) {
            seen.add(l.to);
            next.push({ id: l.to, path: [...node.path, l.to], first, down });
          }
        }
      }
      level = next;
    }
    if (!best) continue;

    const pair = [start, best.to].sort().join('-');
    if (done.has(pair)) continue;
    done.add(pair);
    for (const a of pointKeys(placed.get(start), best.first)) {
      for (const b of pointKeys(placed.get(best.to), best.last)) {
        lines.push({ key: `via-${a}-${b}`, a, b, ids: [start, best.to], via: best.path, down: best.down,
          color: best.down ? '#ef4444' : '#e2e8f0', width: best.down ? 2 : 1 });
      }
    }
  }

  // מתג מפוצל: קו נקודות בין שתי הנקודות, כדי שיהיה ברור שזה אותו מתג
  for (const p of positions) {
    if (p.map_x2 != null) lines.push({ key: `stack-${p.id}`, a: String(p.id), b: `${p.id}:2`, ids: [p.id], stack: true });
  }

  // קווים תקולים מצוירים אחרונים, כדי שקו אחר לא יסתיר אותם
  const fault = l => (l.down || l.partial ? 1 : 0);
  return lines.sort((a, b) => fault(a) - fault(b));
}
