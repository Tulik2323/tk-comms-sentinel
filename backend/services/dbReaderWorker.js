// services/dbReaderWorker.js — חוט הקריאה של services/dbReader.js.
// רץ בחוט נפרד, עם חיבור משלו למסד, לקריאה בלבד. node:sqlite סינכרוני, לכן שאילתה כבדה בחוט
// הראשי עוצרת את כל הפולר (כולל ה-heartbeat). כאן היא עוצרת רק את החוט הזה.
const { parentPort, workerData } = require('worker_threads');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(workerData.dbPath, { readOnly: true });
db.exec('PRAGMA busy_timeout = 5000');

parentPort.on('message', ({ id, sql, params }) => {
  const t0 = Date.now();
  try {
    const rows = db.prepare(sql).all(...(params || []));
    parentPort.postMessage({ id, rows, ms: Date.now() - t0 });
  } catch (err) {
    parentPort.postMessage({ id, error: err.message, ms: Date.now() - t0 });
  }
});
