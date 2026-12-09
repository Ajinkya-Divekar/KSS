// Tiny storage helper for one-time credit form links, using Upstash Redis over its REST API.
// No npm packages needed.
//
// Keys:
//   credit:link:<id>  the invitation (exists while the link is open and not expired)
//   credit:used:<id>  exists once the form has been submitted (kept permanently)
//
// Environment variables (added automatically when you connect Upstash Redis to the Vercel project):
//   UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN   (or the older KV_REST_API_URL + KV_REST_API_TOKEN)
// And one you create yourself:
//   CREDIT_LINK_SECRET   long random string used by the WhatsApp bot to create links
'use strict';

const crypto = require('crypto');

const PERIODS = ['Immediate Payment \u2013 Upon Delivery', '7 Days', '15 Days', '30 Days'];
const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const LINK = 'credit:link:';
const USED = 'credit:used:';

async function cmd(args) {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) throw new Error('store-not-configured');
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args.map(String)),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    console.error('Redis error', r.status, j.error || '');
    throw new Error('store-error');
  }
  return j.result;
}

const isValidId = (id) => typeof id === 'string' && ID_RE.test(id);
const newId = () => crypto.randomBytes(16).toString('base64url'); // 128 bits, 22 characters

function authorized(req) {
  const secret = process.env.CREDIT_LINK_SECRET || '';
  if (secret.length < 16) return false;
  const given = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}

async function createLink(opts) {
  opts = opts || {};
  const id = newId();
  const days = Math.min(Math.max(parseInt(opts.days, 10) || 7, 1), 30);
  const prefill = {};
  const name = String(opts.name || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120);
  if (name) prefill.name = name;
  let phone = String(opts.phone || '').replace(/\D/g, '');
  if (phone.length === 12 && phone.startsWith('91')) phone = phone.slice(2);
  if (/^[6-9]\d{9}$/.test(phone)) prefill.phone = phone;
  if (PERIODS.includes(opts.period)) prefill.period = opts.period;
  await cmd(['SET', LINK + id, JSON.stringify({ created: Date.now(), prefill }), 'EX', days * 86400]);
  return { id, expiresAt: new Date(Date.now() + days * 86400000).toISOString() };
}

// Read-only: opening a link never uses it up.
async function getStatus(id) {
  if (!isValidId(id)) return { status: 'invalid' };
  const [used, link] = await cmd(['MGET', USED + id, LINK + id]);
  if (used) return { status: 'used' };
  if (!link) return { status: 'invalid' };
  let prefill = {};
  try { prefill = JSON.parse(link).prefill || {}; } catch (e) { /* ignore */ }
  return { status: 'open', prefill };
}

// Atomically marks the link as used. Only one caller can win, even with simultaneous submits.
async function claim(id) {
  const s = await getStatus(id);
  if (s.status !== 'open') return s.status; // 'used' | 'invalid'
  const r = await cmd(['SET', USED + id, JSON.stringify({ at: Date.now(), state: 'sending' }), 'NX']);
  return r === 'OK' ? 'ok' : 'used';
}

// If sending failed, give the link back so the customer can try again.
async function release(id) {
  try { await cmd(['DEL', USED + id]); } catch (e) { console.error('release failed', id); }
}

async function finalize(id, info) {
  try { await cmd(['SET', USED + id, JSON.stringify({ at: Date.now(), state: 'done', ...info }), 'XX']); } catch (e) { /* best effort */ }
}

module.exports = { PERIODS, isValidId, authorized, createLink, getStatus, claim, release, finalize };
