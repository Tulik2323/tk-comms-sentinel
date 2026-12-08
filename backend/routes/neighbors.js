// routes/neighbors.js — דף "שכנים": קשרים בין מתגים מנוטרים, והרשתות (VLAN) שעוברות בכל קשר
const express = require('express');
const router  = express.Router();
const { requireAuth } = require('../middleware/auth');
const { getNeighborLinks } = require('../services/neighbors');

router.get('/', requireAuth, (req, res) => {
  try {
    res.json(getNeighborLinks());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
