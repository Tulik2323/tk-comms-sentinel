// routes/ipam.js — דף "כתובות IP": רשתות, מצב כל כתובת, וסריקה (ראה services/ipam.js)
const express = require('express');
const router  = express.Router();
const { getDb } = require('../db/database');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { logAudit } = require('../db/audit');
const { parseCidr, subnetAddresses, subnetCounts, scanSubnet } = require('../services/ipam');

const TEXT_MAX = 200;
const cleanText = (v) => (v == null ? null : String(v).trim().slice(0, TEXT_MAX) || null);
const audit = (req, key, params) => logAudit('info', 'admin', key, params, { username: req.user?.username, ip: req.ip });

function getSubnet(db, id) {
  return db.prepare('SELECT * FROM ip_subnets WHERE id = ?').get(Number(id));
}

// רשת שחופפת לרשת קיימת מבלבלת: אותה כתובת הייתה מופיעה בשני מקומות עם מצבים שונים
function overlapping(db, net, exceptId = null) {
  for (const s of db.prepare('SELECT id, cidr FROM ip_subnets').all()) {
    if (s.id === exceptId) continue;
    const o = parseCidr(s.cidr);
    if (!o.error && net.network <= o.broadcast && o.network <= net.broadcast) return s;
  }
  return null;
}

// רשימת הרשתות עם מספר הכתובות בכל מצב
router.get('/subnets', requireAuth, (req, res) => {
  const db = getDb();
  const subnets = db.prepare('SELECT * FROM ip_subnets').all()
    .map(s => ({ ...s, ...parseCidr(s.cidr), counts: subnetCounts(db, s) }))
    .sort((a, b) => a.network - b.network);
  res.json(subnets);
});

// כל הכתובות ברשת אחת, עם המצב של כל כתובת
router.get('/subnets/:id', requireAuth, (req, res) => {
  const db = getDb();
  const s = getSubnet(db, req.params.id);
  if (!s) return res.status(404).json({ error: 'הרשת לא נמצאה' });
  res.json({ subnet: { ...s, ...parseCidr(s.cidr) }, ...subnetAddresses(db, s) });
});

router.post('/subnets', requireAdmin, (req, res) => {
  const db = getDb();
  const net = parseCidr(req.body?.cidr);
  if (net.error) return res.status(400).json({ error: net.error });
  const clash = overlapping(db, net);
  if (clash) return res.status(409).json({ error: `הרשת חופפת לרשת קיימת: ${clash.cidr}` });
  const { name, vlan, description, scan_daily } = req.body || {};
  const r = db.prepare(`INSERT INTO ip_subnets (cidr, name, vlan, description, scan_daily) VALUES (?, ?, ?, ?, ?)`)
    .run(net.cidr, cleanText(name), cleanText(vlan), cleanText(description), scan_daily === false ? 0 : 1);
  audit(req, 'ipam_subnet_added', { cidr: net.cidr });
  res.json({ ok: true, id: r.lastInsertRowid, cidr: net.cidr });
});

// עדכון שם, VLAN, תיאור וסריקה יומית. הרשת עצמה לא משתנה: מוחקים ומוסיפים מחדש.
router.put('/subnets/:id', requireAdmin, (req, res) => {
  const db = getDb();
  const s = getSubnet(db, req.params.id);
  if (!s) return res.status(404).json({ error: 'הרשת לא נמצאה' });
  const { name, vlan, description, scan_daily } = req.body || {};
  db.prepare('UPDATE ip_subnets SET name = ?, vlan = ?, description = ?, scan_daily = ? WHERE id = ?')
    .run(cleanText(name), cleanText(vlan), cleanText(description), scan_daily === false ? 0 : 1, s.id);
  audit(req, 'ipam_subnet_updated', { cidr: s.cidr });
  res.json({ ok: true });
});

// מחיקת רשת מהרשימה בלבד. היסטוריית הכתובות נשארת, ותופיע שוב אם הרשת תוגדר מחדש.
router.delete('/subnets/:id', requireAdmin, (req, res) => {
  const db = getDb();
  const s = getSubnet(db, req.params.id);
  if (!s) return res.status(404).json({ error: 'הרשת לא נמצאה' });
  db.prepare('DELETE FROM ip_subnets WHERE id = ?').run(s.id);
  audit(req, 'ipam_subnet_deleted', { cidr: s.cidr });
  res.json({ ok: true });
});

// סריקת ping מיידית של רשת. לוקחת כמה שניות עד חצי דקה, לפי גודל הרשת.
router.post('/subnets/:id/scan', requireAdmin, async (req, res) => {
  const db = getDb();
  const s = getSubnet(db, req.params.id);
  if (!s) return res.status(404).json({ error: 'הרשת לא נמצאה' });
  try {
    const r = await scanSubnet(s);
    if (r.busy) return res.status(409).json({ error: 'הרשת כבר נסרקת עכשיו' });
    audit(req, 'ipam_scan', { cidr: s.cidr, alive: r.alive, scanned: r.scanned });
    res.json({ ok: true, ...r });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
