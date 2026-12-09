// Vercel serverless function: POST /api/credit
//
// When a customer submits the credit form this sends TWO emails through Resend:
//
//   1. APPROVAL REQUEST MAIL  -> business owner (TO_EMAIL, default info@ksstissue.com)
//      Says a customer has filled the form and is requesting approval. Contains the details,
//      the GST certificate and a PDF copy of the form, plus Approve / Deny buttons.
//   2. CONFIRMATION MAIL      -> the customer (the email they typed in the form)
//      Confirms the form was received, with a PDF copy of the form attached.
//
// It also returns the same PDF to the page so the customer can download it straight away.
//
// Environment variables (Vercel > Project > Settings > Environment Variables):
//   RESEND_API_KEY   required
//   FROM_EMAIL       e.g.  KSS Credit Form <no-reply@ksstissue.com>   (domain verified in Resend)
//   TO_EMAIL         optional, defaults to info@ksstissue.com
//   ALLOWED_ORIGINS  optional, comma separated, e.g. https://ksstissue.com
//   plus the Upstash Redis variables and CREDIT_LINK_SECRET used by lib/credit-store.js
//
// Each form link (/credit/<id>) can be submitted only once: the id is claimed before anything is sent,
// and handed back if the approval email cannot be sent.

const crypto = require('crypto');
const { buildCreditPdf } = require('../lib/credit-pdf.js');
const store = require('../lib/credit-store.js');

const MAX_BYTES = 3 * 1024 * 1024;
const PERIODS = store.PERIODS;

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const oneLine = (s) => String(s).replace(/[\r\n\t]+/g, ' ').trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sniff(buf) {
  if (buf.length > 4 && buf.slice(0, 4).toString('latin1') === '%PDF') return { ext: 'pdf' };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg' };
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png' };
  return null;
}

// Resend allows ~2 requests per second, so retry politely if we are told to slow down.
async function sendMail(payload) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (r.ok) return;
    if (r.status === 429 && attempt < 2) {
      await sleep(900);
      continue;
    }
    const t = await r.text().catch(() => '');
    console.error('Resend error', r.status, t);
    throw new Error('mail');
  }
}

function detailsTable(rows) {
  return `<table role="presentation" style="border-collapse:collapse;width:100%;margin:16px 0">${rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:9px 12px;border:1px solid #e3e6eb;background:#f7f8fa;font-weight:bold;width:170px;font-size:14px">${esc(k)}</td><td style="padding:9px 12px;border:1px solid #e3e6eb;font-size:14px">${esc(v)}</td></tr>`
    )
    .join('')}</table>`;
}

const button = (href, label, bg) =>
  `<a href="${esc(href)}" style="display:inline-block;background:${bg};color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;padding:12px 26px;border-radius:99px;margin:0 8px 8px 0">${esc(label)}</a>`;

// ---- 1. APPROVAL REQUEST MAIL (to the business owner)
function approvalRequestMail(d) {
  const approveSubject = `Your credit request is approved (Ref ${d.ref})`;
  const approveBody = `Hello ${d.name},\n\nThank you for submitting the KSS credit form. Your request for the "${d.period}" credit period (Ref ${d.ref}) has been approved.\n\nRegards,\nKothadia Services and Supplies`;
  const denySubject = `Update on your credit request (Ref ${d.ref})`;
  const denyBody = `Hello ${d.name},\n\nThank you for submitting the KSS credit form (Ref ${d.ref}). We are unable to approve credit for the "${d.period}" period at this time. Please contact us to discuss options.\n\nRegards,\nKothadia Services and Supplies`;
  const mailto = (s, b) => `mailto:${d.email}?subject=${encodeURIComponent(s)}&body=${encodeURIComponent(b)}`;
  const wa = `https://wa.me/91${d.phone}?text=${encodeURIComponent(`Hello ${d.name}, this is Kothadia Services and Supplies regarding your credit request (Ref ${d.ref}).`)}`;

  const html = `
  <div style="font-family:Arial,Helvetica,sans-serif;color:#1e2228;max-width:600px;line-height:1.5">
    <p style="margin:0 0 4px;font-size:12px;font-weight:bold;letter-spacing:.04em;color:#cf4317">APPROVAL REQUEST</p>
    <h2 style="margin:0 0 10px;font-size:22px">${esc(d.name)} is requesting credit approval</h2>
    <p style="margin:0">A customer has filled the credit form on the website and accepted the credit policy. Please check their GST certificate (attached) and approve or deny the request.</p>
    ${detailsTable([
      ['Reference', d.ref],
      ['Credit period requested', d.period],
      ['Name', d.name],
      ['Mobile', d.phone],
      ['Email', d.email],
      ['Submitted', d.when],
      ['Policy version', d.policyVersion || 'n/a'],
      ['IP address', d.ip],
      ['Device', d.ua || 'n/a'],
    ])}
    <p style="margin:0 0 8px"><b>Step 1.</b> Verify the GSTIN on the certificate using Search Taxpayer at gst.gov.in.</p>
    <p style="margin:0 0 12px"><b>Step 2.</b> Reply to the customer. These buttons open a ready-written email to them:</p>
    <div>
      ${button(mailto(approveSubject, approveBody), 'Approve', '#1e7a46')}
      ${button(mailto(denySubject, denyBody), 'Deny', '#c0392b')}
    </div>
    <p style="margin:6px 0 0;font-size:13px"><a href="${esc(wa)}" style="color:#5b6470">Or message the customer on WhatsApp</a></p>
    <p style="margin:18px 0 0;font-size:12px;color:#5b6470">Attached: the customer's GST certificate and a PDF copy of the submitted form. No credit applies until KSS approves it. You can also reply to this email to write to the customer directly.</p>
  </div>`;
  return {
    subject: `Approval request: ${d.name} \u2013 ${d.period} (Ref ${d.ref})`,
    html,
  };
}

// ---- 2. CONFIRMATION MAIL (to the customer)
function confirmationMail(d) {
  const html = `
  <div style="font-family:Arial,Helvetica,sans-serif;color:#1e2228;max-width:600px;line-height:1.55">
    <p style="margin:0 0 4px;font-size:12px;font-weight:bold;letter-spacing:.04em;color:#cf4317">KOTHADIA SERVICES AND SUPPLIES</p>
    <h2 style="margin:0 0 10px;font-size:22px">We have received your credit form</h2>
    <p style="margin:0 0 10px">Hello ${esc(d.name)},</p>
    <p style="margin:0">Thank you for submitting the credit form and accepting the KSS Credit Policy. Your GST certificate has been received. KSS will verify your details and you will receive feedback soon.</p>
    ${detailsTable([
      ['Reference', d.ref],
      ['Credit period requested', d.period],
      ['Submitted', d.when],
    ])}
    <p style="margin:0 0 10px">A PDF copy of your submitted form is attached to this email for your records.</p>
    <p style="margin:0 0 10px;font-size:13px;color:#5b6470">Please note that no credit applies until KSS approves it. You do not need to submit the form again, as this agreement applies to all further deals between KSS and you. If you have a question, reply to this email.</p>
    <p style="margin:16px 0 0">Regards,<br>Kothadia Services and Supplies</p>
  </div>`;
  return { subject: `We received your credit form (Ref ${d.ref})`, html };
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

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
  if (b.website) return res.status(200).json({ ok: true, dropped: true });

  const id = String(b.id || '');
  if (!store.isValidId(id)) return res.status(410).json({ status: 'invalid', error: 'This link is no longer active.' });

  const name = oneLine(b.name || '').slice(0, 120);
  const email = oneLine(b.email || '').slice(0, 160);
  const phone = String(b.phone || '').replace(/\D/g, '').slice(0, 15);
  const period = String(b.period || '');
  const policyVersion = oneLine(b.policyVersion || '').slice(0, 40);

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

  // Claim the one-time link before sending anything. Only one submission can win.
  try {
    const c = await store.claim(id);
    if (c === 'used') return res.status(409).json({ status: 'used', error: 'This form has already been submitted.' });
    if (c !== 'ok') return res.status(410).json({ status: 'invalid', error: 'This link is no longer active.' });
  } catch (e) {
    return res.status(503).json({ error: 'The service is busy. Please try again in a moment.' });
  }

  const now = new Date();
  const ymd = now.toISOString().slice(2, 10).replace(/-/g, '');
  const ref = `KSS-${ymd}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const when = now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'long', timeStyle: 'medium' }) + ' IST';
  const ip =
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.headers['x-real-ip'] ||
    (req.socket && req.socket.remoteAddress) ||
    'unknown';
  const ua = oneLine(req.headers['user-agent'] || '').slice(0, 300);
  const safe = name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40) || 'customer';
  const gstFilename = `GST-certificate-${safe}.${kind.ext}`;

  const d = { ref, when, name, phone, email, period, policyVersion, ip, ua, gstFile: gstFilename };

  let pdf;
  try {
    pdf = buildCreditPdf(d);
  } catch (e) {
    console.error('PDF error', e);
    await store.release(id);
    return res.status(500).json({ error: 'We could not prepare your form copy. Please try again.' });
  }
  const pdfName = `KSS-Credit-Policy-Acceptance-${ref}.pdf`;
  const pdfB64 = pdf.toString('base64');

  const from = process.env.FROM_EMAIL || 'KSS Credit Form <no-reply@ksstissue.com>';
  const owner = process.env.TO_EMAIL || 'info@ksstissue.com';

  // 1. Approval request mail -> owner. If this fails the whole submission fails, so the customer can retry.
  try {
    const m = approvalRequestMail(d);
    await sendMail({
      from,
      to: [owner],
      reply_to: email,
      subject: m.subject,
      html: m.html,
      attachments: [
        { filename: gstFilename, content: buf.toString('base64') },
        { filename: pdfName, content: pdfB64 },
      ],
    });
  } catch (e) {
    await store.release(id);
    return res.status(502).json({ error: 'We could not send your form.' });
  }

  // 2. Confirmation mail -> customer. Best effort: the owner already has the request.
  let confirmationSent = true;
  try {
    await sleep(600);
    const m = confirmationMail(d);
    await sendMail({
      from,
      to: [email],
      reply_to: owner,
      subject: m.subject,
      html: m.html,
      attachments: [{ filename: pdfName, content: pdfB64 }],
    });
  } catch (e) {
    confirmationSent = false;
  }

  await store.finalize(id, { ref, when });

  return res.status(200).json({ ok: true, ref, when, confirmationSent, pdf: { filename: pdfName, data: pdfB64 } });
};
