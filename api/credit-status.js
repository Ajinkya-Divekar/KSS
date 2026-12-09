// GET /api/credit-status?id=<id>   (called by the form page when it opens)
// Read-only. Returns { status: "open" | "used" | "invalid", prefill? }.
// "invalid" covers unknown, expired and malformed ids, so nobody can tell them apart.
const store = require('../lib/credit-store.js');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  const id = String((req.query && req.query.id) || '');
  if (!store.isValidId(id)) return res.status(200).json({ status: 'invalid' });
  try {
    return res.status(200).json(await store.getStatus(id));
  } catch (e) {
    return res.status(503).json({ error: 'Could not check this link right now.' });
  }
};
