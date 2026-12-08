// services/loopWatch.js — רושם ללוג כל פעם שתהליך ה-poller עמד יותר מ-15 שניות, ולמה כנראה.
//
// ב-07/12/2026 וב-08/12/2026 השומר סגר את ה-poller אחרי שה-heartbeat לא התעדכן 6-9 דקות. בשני
// המקרים גם מנוע הזיהוי של פרויקט ההקשחה, תהליך נפרד לגמרי, עמד באותן דקות: כנראה השרת כולו
// קפא (מכונה וירטואלית), ולא ה-poller. בלוג לא נשאר שום סימן למה. השעון הזה מתקתק כל שנייה
// ומשווה שלושה מדדים בין שני תקתוקים:
//   * הזמן שעבר בשעון המונוטוני ובשעון המערכת: פער גדול ביניהם אומר שהשעון קפץ, למשל
//     כשמכונה וירטואלית שהוקפאה מסנכרנת את השעון אחרי שהיא חוזרת.
//   * זמן ה-CPU של התהליך: אם הוא קרוב לזמן העצירה, התהליך היה עסוק בחישוב (קוד או שאילתה
//     כבדה). אם הוא נמוך, התהליך חיכה: לדיסק, למסד נעול, או שכל השרת עמד.
// פקודת SQL איטית נרשמת בנפרד ב-db/database.js, עם ה-SQL עצמו.
const TICK_MS = 1000;
const WARN_MS = 15000;

function startLoopWatch() {
  let mono = process.hrtime.bigint();
  let wall = Date.now();
  let cpu  = process.cpuUsage();

  setInterval(() => {
    const m = process.hrtime.bigint();
    const w = Date.now();
    const c = process.cpuUsage();
    const monoMs = Number(m - mono) / 1e6;
    const wallMs = w - wall;
    const cpuMs  = (c.user - cpu.user + c.system - cpu.system) / 1000;
    mono = m; wall = w; cpu = c;

    const stuckMs = Math.max(monoMs, wallMs) - TICK_MS;
    if (stuckMs < WARN_MS) return;
    const jumpMs = wallMs - monoMs;
    let why;
    if (Math.abs(jumpMs) >= 5000) {
      why = `שעון המערכת קפץ ב-${Math.round(jumpMs / 1000)} שניות: כנראה כל השרת הוקפא`;
    } else if (cpuMs >= 0.7 * stuckMs) {
      why = 'התהליך היה עסוק בחישוב (קוד או שאילתה כבדה)';
    } else {
      why = 'התהליך חיכה: לדיסק, למסד נעול, או שכל השרת עמד';
    }
    console.warn(`[LoopWatch] התהליך עמד ${Math.round(stuckMs / 1000)} שניות ` +
      `(CPU ${Math.round(cpuMs / 1000)} שניות). ${why}`);
  }, TICK_MS).unref();
}

module.exports = { startLoopWatch };
