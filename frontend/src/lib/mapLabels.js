// mapLabels — איפה לכתוב את מהירות הקו על המפה, בלי שהכיתובים יעלו זה על זה.
// קו קצר מדי על המסך, או קו שאין לו מקום פנוי, לא מקבל כיתוב (הגדלה מגלה עוד, ומעבר עכבר תמיד מראה).

const MIN_LINE = 40;                          // פיקסלים
const HEIGHT   = 14;
const SPOTS    = [0.5, 0.35, 0.65, 0.25, 0.75]; // מקומות לאורך הקו, לפי סדר העדפה

export function placeLabels(lines, screenPoint) {
  const placed = [];
  // הקווים המהירים קודם: הם מקבלים את המקום
  for (const line of [...lines].sort((x, y) => (y.speed || 0) - (x.speed || 0))) {
    const a = screenPoint(line.a);
    const b = screenPoint(line.b);
    if (!a || !b || Math.hypot(b.x - a.x, b.y - a.y) < MIN_LINE) continue;
    const w = line.label.length * 6.2 + 8;
    for (const at of SPOTS) {
      const x = a.x + (b.x - a.x) * at;
      const y = a.y + (b.y - a.y) * at;
      if (placed.some(o => Math.abs(o.x - x) < (o.w + w) / 2 + 2 && Math.abs(o.y - y) < HEIGHT + 2)) continue;
      placed.push({ key: line.key, text: line.label, x, y, w, h: HEIGHT });
      break;
    }
  }
  return placed;
}
