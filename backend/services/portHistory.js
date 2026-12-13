// services/portHistory.js — היסטוריית MAC לפי פורט: כמה זמן שומרים, ומחיקה של מה שישן מכך.
// הטבלה port_mac_history מתמלאת בטריגר trg_mac_port_move (ראה db/database.js), רק כש-MAC עובר פורט.
const PORT_HISTORY_DAYS = 21;

function prunePortHistory(db) {
  const cutoff = Math.floor(Date.now() / 1000) - PORT_HISTORY_DAYS * 86400;
  return db.prepare('DELETE FROM port_mac_history WHERE last_seen < ?').run(cutoff).changes;
}

module.exports = { PORT_HISTORY_DAYS, prunePortHistory };
