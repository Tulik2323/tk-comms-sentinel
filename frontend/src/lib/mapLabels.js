// mapLabels — איפה לכתוב את נתוני הקו על המפה, בלי שהכיתובים יעלו זה על זה.
// קו קצר מדי על המסך, או קו שאין לו מקום פנוי, לא מקבל כיתוב (הגדלה מגלה עוד, ומעבר עכבר תמיד מראה).

const MIN_LINE = 40;                          // פיקסלים
const HEIGHT   = 14;
const SPOTS    = [0.5, 0.35, 0.65, 0.25, 0.75]; // מקומות לאורך הקו, לפי סדר העדפה

export function placeLabels(lines, screenPoint) {
  const placed = [];
  // סדר קבלת המקום: תקלות, אחר כך קווים עמוסים, אחר כך מהירים
  const fault = l => (l.down || l.partial ? 1 : 0);
  const sorted = [...lines].sort((x, y) => fault(y) - fault(x) || (y.util || 0) - (x.util || 0) || (y.speed || 0) - (x.speed || 0));
  for (const line of sorted) {
    const a = screenPoint(line.a);
    const b = screenPoint(line.b);
    // כיתוב של תקלה מוצג גם על קו קצר
    if (!a || !b || (!fault(line) && Math.hypot(b.x - a.x, b.y - a.y) < MIN_LINE)) continue;
    const w = line.text.length * 6.2 + 8;
    for (const at of SPOTS) {
      const x = a.x + (b.x - a.x) * at;
      const y = a.y + (b.y - a.y) * at;
      if (placed.some(o => Math.abs(o.x - x) < (o.w + w) / 2 + 2 && Math.abs(o.y - y) < HEIGHT + 2)) continue;
      placed.push({ key: line.key, text: line.text, x, y, w, h: HEIGHT, fault: !!fault(line) });
      break;
    }
  }
  return placed;
}
