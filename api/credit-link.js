// POST /api/credit-link   (called by your WhatsApp bot, never by the browser)
// Creates a one-time credit form link and returns it.
//
//   curl -X POST https://ksstissue.com/api/credit-link \
//     -H "Authorization: Bearer YOUR_CREDIT_LINK_SECRET" \
//     -H "Content-Type: application/json" \
//     -d '{"name":"Ravi Shah","phone":"9876543210","period":"30 Days","days":7}'
//
// All body fields are optional. name/phone/period pre-fill the form. days = how long the link stays valid (1 to 30, default 7).
// Returns: { ok: true, url: "https://ksstissue.com/credit/<id>", id, expiresAt }
const store = require('../lib/credit-store.js');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  if (!store.authorized(req)) return res.status(401).json({ error: 'Unauthorized.' });

  let b = req.body;
  if (typeof b === 'string') {
    try { b = JSON.parse(b); } catch (e) { b = {}; }
  }
  try {
    const { id, expiresAt } = await store.createLink(b && typeof b === 'object' ? b : {});
    const site = (process.env.SITE_URL || 'https://ksstissue.com').replace(/\/+$/, '');
    return res.status(200).json({ ok: true, url: `${site}/credit/${id}`, id, expiresAt });
  } catch (e) {
    console.error('credit-link error', e.message);
    return res.status(503).json({ error: 'Could not create the link right now.' });
  }
};
