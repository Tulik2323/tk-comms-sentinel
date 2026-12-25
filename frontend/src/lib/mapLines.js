// mapLines — אילו קווים לצייר במפה, מתוך קשרי ה-LLDP והמתגים שמוצבים עליה.
// קו ישיר: שני המתגים על המפה. קו עקיף (מקווקו): מתג על המפה שאין לו קשר ישיר למתג אחר על המפה,
// ומגיע אליו דרך מתגים שלא הוצבו. נקודות במתג מפוצל: "id" ליחידה 1 ו-"id:2" לשאר היחידות.

const MAX_HOPS = 4;

// אילו נקודות של המתג משתתפות בקשר, לפי היחידות שהקשר יושב עליהן
function pointKeys(device, members) {
  if (device.map_x2 == null) return [String(device.id)];
  const units = [...new Set((members || []).map(m => (m >= 2 ? 2 : 1)))];
  return (units.length ? units : [1]).map(u => (u === 2 ? `${device.id}:2` : String(device.id)));
}

export function buildMapLines(edges, positions) {
  const placed = new Map(positions.map(p => [p.id, p]));
  const lines  = [];
  const direct = new Set();   // מתגים שיש להם קשר ישיר למתג אחר שעל המפה

  const add = (from, fromMembers, to, toMembers, extra) => {
    for (const a of pointKeys(placed.get(from), fromMembers)) {
      for (const b of pointKeys(placed.get(to), toMembers)) {
        lines.push({ key: `${extra.via ? 'via-' : ''}${a}-${b}`, a, b, ids: [from, to], ...extra });
      }
    }
  };

  const links = new Map();    // id -> [{ to, mine, theirs }]
  const link  = (from, to, mine, theirs) => {
    if (!links.has(from)) links.set(from, []);
    links.get(from).push({ to, mine, theirs });
  };

  for (const e of edges) {
    link(e.from, e.to, e.fromMembers, e.toMembers);
    link(e.to, e.from, e.toMembers, e.fromMembers);
    if (e.from === e.to || !placed.has(e.from) || !placed.has(e.to)) continue;
    add(e.from, e.fromMembers, e.to, e.toMembers, { color: e.color?.color, width: e.width, bps: e.bps });
    direct.add(e.from);
    direct.add(e.to);
  }

  const done = new Set();     // זוגות שכבר קיבלו קו עקיף
  for (const start of placed.keys()) {
    if (direct.has(start)) continue;

    // חיפוש לרוחב דרך מתגים שלא על המפה, עד המתג הראשון שעל המפה
    const seen = new Set([start]);
    let level = [{ id: start, path: [], first: null }];
    let best  = null;
    for (let hop = 0; hop < MAX_HOPS && level.length && !best; hop++) {
      const next = [];
      for (const node of level) {
        for (const l of links.get(node.id) || []) {
          const first = node.first || l.mine;
          if (placed.has(l.to)) {
            if (l.to === start || !node.path.length) continue;
            // כמה אפשרויות באותו מרחק: המתג עם הכי הרבה קשרים (ליבת הרשת)
            const degree = (links.get(l.to) || []).length;
            if (!best || degree > best.degree) best = { to: l.to, degree, path: node.path, first, last: l.theirs };
          } else if (!seen.has(l.to)) {
            seen.add(l.to);
            next.push({ id: l.to, path: [...node.path, l.to], first });
          }
        }
      }
      level = next;
    }
    if (!best) continue;

    const pair = [start, best.to].sort().join('-');
    if (done.has(pair)) continue;
    done.add(pair);
    add(start, best.first, best.to, best.last, { via: best.path, color: '#e2e8f0', width: 1 });
  }

  // מתג מפוצל: קו נקודות בין שתי הנקודות, כדי שיהיה ברור שזה אותו מתג
  for (const p of positions) {
    if (p.map_x2 != null) lines.push({ key: `stack-${p.id}`, a: String(p.id), b: `${p.id}:2`, ids: [p.id], stack: true });
  }

  return lines;
}
