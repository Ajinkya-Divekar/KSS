// Vercel serverless function: POST /api/credit
// Receives the credit-policy acceptance form and emails it (with the GST
// certificate attached) to the KSS inbox using the Resend email API.
//
// Environment variables (set in Vercel > Project > Settings > Environment Variables):
//   RESEND_API_KEY     required. Your Resend API key (never put it in the page).
//   TO_EMAIL           optional. Defaults to info@ksstissue.com
//   FROM_EMAIL         optional. e.g. "KSS Credit Form <credit@ksstissue.com>" (needs a verified domain in Resend)
//   COPY_TO_CUSTOMER   optional. Set to "1" to also email the customer a copy of what they accepted
//   ALLOWED_ORIGINS    optional. Comma-separated origins allowed to post, e.g. https://kothadia-services-supplies.vercel.app

const MAX_BYTES = 3 * 1024 * 1024;

const PERIODS = [
  'Immediate Payment – Upon Delivery',
  '7 Days',
  '15 Days',
  '30 Days',
];

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function sniff(buf) {
  if (buf.length > 4 && buf.slice(0, 4).toString('latin1') === '%PDF') return { ext: 'pdf', type: 'application/pdf' };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', type: 'image/jpeg' };
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return { ext: 'png', type: 'image/png' };
  return null;
}

async function sendMail(payload) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    console.error('Resend error', r.status, t);
    throw new Error('mail');
  }
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  // Optional origin check
  const allowed = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (allowed.length && req.headers.origin && !allowed.includes(req.headers.origin)) {
    return res.status(403).json({ error: 'Not allowed.' });
  }

  if (!process.env.RESEND_API_KEY) {
    console.error('RESEND_API_KEY is not set');
    return res.status(500).json({ error: 'The form is not set up yet.' });
  }

  let b = req.body;
  if (typeof b === 'string') {
    try { b = JSON.parse(b); } catch (e) { b = null; }
  }
  if (!b || typeof b !== 'object') return res.status(400).json({ error: 'Invalid request.' });

  // Honeypot: bots fill this in. Pretend success and drop it.
  if (b.website) return res.status(200).json({ ok: true });

  const name = String(b.name || '').trim().slice(0, 120);
  const email = String(b.email || '').trim().slice(0, 160);
  const phone = String(b.phone || '').replace(/\D/g, '').slice(0, 15);
  const period = String(b.period || '');
  const policyVersion = String(b.policyVersion || '').slice(0, 40);

  if (name.length < 2) return res.status(400).json({ error: 'Enter your name.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (!/^[6-9]\d{9}$/.test(phone)) return res.status(400).json({ error: 'Enter a valid 10-digit mobile number.' });
  if (!PERIODS.includes(period)) return res.status(400).json({ error: 'Choose a credit period.' });
  if (b.accepted !== true) return res.status(400).json({ error: 'You must accept the credit policy.' });

  const f = b.file;
  if (!f || typeof f.data !== 'string') return res.status(400).json({ error: 'Upload your GST certificate.' });
  const buf = Buffer.from(f.data.replace(/\s/g, ''), 'base64');
  if (!buf.length) return res.status(400).json({ error: 'The uploaded file is empty.' });
  if (buf.length > MAX_BYTES) return res.status(413).json({ error: 'File is too large. Upload a file under 3 MB.' });
  const kind = sniff(buf);
  if (!kind) return res.status(400).json({ error: 'Upload a PDF, JPG or PNG file.' });

  const ip =
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.headers['x-real-ip'] ||
    (req.socket && req.socket.remoteAddress) ||
    'unknown';
  const ua = String(req.headers['user-agent'] || '').slice(0, 300);
  const when = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'long', timeStyle: 'medium' }) + ' IST';
  const safe = name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40) || 'customer';
  const filename = `GST-certificate-${safe}.${kind.ext}`;

  const rows = [
    ['Credit period requested', period],
    ['Name', name],
    ['Mobile', phone],
    ['Email', email],
    ['Accepted at', when],
    ['Policy version', policyVersion || 'n/a'],
    ['IP address', ip],
    ['Device', ua || 'n/a'],
  ];
  const html = `
    <div style="font-family:Arial,sans-serif;color:#1e2228;max-width:560px">
      <h2 style="margin:0 0 6px">Credit policy accepted</h2>
      <p style="margin:0 0 16px;color:#5b6470">A customer accepted the KSS credit policy on the website. GST certificate attached.</p>
      <table style="border-collapse:collapse;width:100%">
        ${rows.map(([k, v]) => `<tr><td style="padding:8px 10px;border:1px solid #e3e6eb;background:#f7f8fa;font-weight:bold;width:180px">${esc(k)}</td><td style="padding:8px 10px;border:1px solid #e3e6eb">${esc(v)}</td></tr>`).join('')}
      </table>
      <p style="margin:16px 0 0;color:#5b6470">Next step: check the GSTIN on the certificate using Search Taxpayer at gst.gov.in, then confirm the credit period with the customer. No credit applies until KSS approves it.</p>
    </div>`;

  const from = process.env.FROM_EMAIL || 'KSS Credit Form <onboarding@resend.dev>';
  const to = process.env.TO_EMAIL || 'info@ksstissue.com';

  try {
    await sendMail({
      from,
      to: [to],
      reply_to: email,
      subject: `Credit policy acceptance: ${name} (${period})`,
      html,
      attachments: [{ filename, content: buf.toString('base64') }],
    });
  } catch (e) {
    return res.status(502).json({ error: 'We could not send your form.' });
  }

  // Optional copy to the customer (best effort, never fails the request)
  if (process.env.COPY_TO_CUSTOMER === '1') {
    try {
      await sendMail({
        from,
        to: [email],
        subject: 'Your KSS credit policy acceptance',
        html: `
          <div style="font-family:Arial,sans-serif;color:#1e2228;max-width:560px">
            <h2 style="margin:0 0 8px">Thank you, ${esc(name)}</h2>
            <p>You accepted the Credit Policy of Kothadia Services and Supplies on ${esc(when)}.</p>
            <p><b>Credit period requested:</b> ${esc(period)}<br><b>Policy version:</b> ${esc(policyVersion || 'n/a')}</p>
            <p>KSS will verify your GST details and confirm your approved credit period. No credit applies until KSS approves it.</p>
          </div>`,
      });
    } catch (e) { /* ignore */ }
  }

  return res.status(200).json({ ok: true });
};
