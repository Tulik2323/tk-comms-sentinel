// services/dbReader.js — שאילתות קריאה כבדות בחוט נפרד (ראה dbReaderWorker.js).
// למה: שאילתה סינכרונית על כל mac_entries (כמיליון שורות) בחוט הראשי עוצרת את הפולר עד שהיא נגמרת.
// כשהדיסק עמוס היא לוקחת עשרות שניות: אות החיים (heartbeat) נעצר, והשומר הורג את התהליך.
// כאן הקריאה רצה בחוט אחר, והחוט הראשי ממשיך להפעיל את הטיימרים בזמן שהיא רצה.
const path = require('path');
const { Worker } = require('worker_threads');
const { getDbPath } = require('../db/database');

const SLOW_MS = 3000;   // מעל זה נרשמת שורה ביומן, כמו פקודה איטית בחוט הראשי
const pending = new Map();
let worker = null;
let nextId = 1;

function failAll(err) {
  for (const p of pending.values()) p.reject(err);
  pending.clear();
}

function ensureWorker() {
  if (worker) return worker;
  const w = new Worker(path.join(__dirname, 'dbReaderWorker.js'), { workerData: { dbPath: getDbPath() } });
  w.on('message', (m) => {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ms >= SLOW_MS) console.warn(`[DB] קריאת רקע איטית ${(m.ms / 1000).toFixed(1)} שניות: ${p.label}`);
    if (m.error) p.reject(new Error(m.error));
    else p.resolve(m.rows);
  });
  const dead = (err) => {
    if (worker === w) worker = null;
    failAll(err || new Error('dbReader stopped'));
  };
  w.on('error', dead);
  w.on('exit', () => dead());
  worker = w;
  return w;
}

// מחזיר את כל השורות של שאילתת SELECT, מחוט הקריאה. השגיאות חוזרות כ-reject, כמו בשאילתה רגילה.
function queryRows(sql, params = []) {
  const w = ensureWorker();
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject, label: sql.replace(/\s+/g, ' ').trim().slice(0, 80) });
    w.postMessage({ id, sql, params });
  });
}

module.exports = { queryRows };
