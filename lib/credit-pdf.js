// Dependency-free PDF builder for the KSS credit form acceptance copy.
// Produces a small A4 PDF (Helvetica) containing the customer's details, their
// declaration and the full credit policy text. Used by api/credit.js.
//
// If the credit policy wording changes, update POLICY below AND the policy text in
// credit.html, then bump POLICY_VERSION in credit.html.
'use strict';

const zlib = require('zlib');

// Helvetica glyph widths (1/1000 em) for WinAnsi codes 32..255.
const WR = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 761, 556, 500, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 500, 611, 500, 500, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 944, 500, 500, 667, 278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611, 667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278, 556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500];
const WB = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, 761, 556, 500, 278, 556, 500, 1000, 556, 556, 333, 1000, 667, 333, 1000, 500, 611, 500, 500, 278, 278, 500, 500, 350, 556, 1000, 333, 1000, 556, 333, 944, 500, 500, 667, 278, 333, 556, 556, 556, 556, 280, 556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 611, 556, 278, 333, 333, 365, 556, 834, 834, 834, 611, 722, 722, 722, 722, 722, 722, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556, 556, 556, 889, 556, 556, 556, 556, 556, 278, 278, 278, 278, 611, 611, 611, 611, 611, 611, 611, 584, 611, 611, 611, 611, 611, 556, 611, 556];

const SPECIAL = { 0x2013: 0x96, 0x2014: 0x97, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2026: 0x85, 0x20ac: 0x80 };

function toBytes(str) {
  const out = [];
  for (const ch of String(str)) {
    let c = ch.codePointAt(0);
    if (c === 9 || c === 10 || c === 13) c = 32;
    if (SPECIAL[c]) c = SPECIAL[c];
    else if (c < 32 || (c > 126 && c < 160) || c > 255) c = 63; // unsupported character -> "?"
    out.push(c);
  }
  return out;
}

const cw = (b, bold) => ((bold ? WB : WR)[b - 32] !== undefined ? (bold ? WB : WR)[b - 32] : 500);
const wid = (bytes, size, bold) => (bytes.reduce((s, b) => s + cw(b, bold), 0) * size) / 1000;

function wrap(str, size, bold, maxW) {
  const words = String(str).split(/\s+/).filter(Boolean).map(toBytes);
  const spW = (cw(32, bold) * size) / 1000;
  const lines = [];
  let cur = [];
  let curW = 0;
  for (let wd of words) {
    let ww = wid(wd, size, bold);
    while (ww > maxW) {
      let i = 0;
      let acc = 0;
      while (i < wd.length && acc + (cw(wd[i], bold) * size) / 1000 <= maxW) {
        acc += (cw(wd[i], bold) * size) / 1000;
        i++;
      }
      if (i === 0) i = 1;
      if (cur.length) { lines.push(cur); cur = []; curW = 0; }
      lines.push(wd.slice(0, i));
      wd = wd.slice(i);
      ww = wid(wd, size, bold);
    }
    if (!wd.length) continue;
    if (cur.length && curW + spW + ww > maxW) {
      lines.push(cur);
      cur = wd.slice();
      curW = ww;
    } else {
      if (cur.length) { cur.push(32); curW += spW; }
      cur = cur.concat(wd);
      curW += ww;
    }
  }
  if (cur.length) lines.push(cur);
  return lines;
}

function lit(bytes) {
  let s = '(';
  for (const b of bytes) {
    if (b === 40 || b === 41 || b === 92) s += '\\' + String.fromCharCode(b);
    else if (b < 32 || b > 126) s += '\\' + b.toString(8).padStart(3, '0');
    else s += String.fromCharCode(b);
  }
  return s + ')';
}

const POLICY = [
  { h: '1. Payment Terms', b: [
    { p: 'All customers purchasing goods on credit from Kothadia Services and Supplies (KSS) shall be bound by this Credit Policy. Payments must be made within the approved credit period selected and agreed upon with KSS.' } ] },
  { h: '2. Credit Period', b: [
    { p: 'The applicable credit period shall be as discussed and mutually agreed upon with KSS.' },
    { s: 'Available credit periods:' },
    { ul: ['Immediate Payment \u2013 Upon Delivery', '7 Days', '15 Days', '30 Days'] },
    { p: 'The selected credit period shall be recorded at the time of acceptance and shall apply to the customer\u2019s approved credit facility.' } ] },
  { h: '3. Delayed Payments & Interest', b: [
    { ul: [
      'Customers must clear all outstanding invoices within the agreed credit period.',
      'If payment remains outstanding for more than 30 calendar days after the payment due date, KSS reserves the right to initiate appropriate legal recovery proceedings.',
      'KSS shall be entitled to charge interest at 24% per annum on the overdue outstanding amount, calculated from the original due date until actual payment, where the default continues beyond 30 days.',
      'The customer shall also be liable for reasonable legal and recovery expenses, wherever legally recoverable.' ] } ] },
  { h: '4. Credit Approval & Supply', b: [
    { ul: [
      'All credit facilities are subject to approval by KSS.',
      'KSS reserves the right to revise, reduce, suspend, or withdraw credit facilities depending on payment history and business requirements.',
      'KSS may suspend further supplies if previous outstanding payments remain unpaid.',
      'No additional credit shall be assumed without approval from KSS.' ] } ] },
  { h: '5. GST Documentation', b: [
    { ul: [
      'Customers availing credit facilities must upload a valid GST registration certificate.',
      'The customer is responsible for the authenticity and accuracy of the uploaded document.',
      'Any changes in GST registration status must be communicated to KSS.' ] } ] },
  { h: '6. Material Delivery & Complaints', b: [
    { ul: [
      'Customers must inspect supplied material upon delivery.',
      'Any shortage, visible damage, or discrepancy must be reported to KSS promptly with supporting evidence.',
      'Quality or specification-related complaints must be communicated within a reasonable time.',
      'Acceptance of delivery does not waive any rights available under applicable law.' ] } ] },
  { h: '7. Outstanding Payments & Legal Recovery', b: [
    { ul: [
      'KSS reserves the right to issue payment reminders and formal demand notices.',
      'In case of continued non-payment, KSS may pursue appropriate legal remedies for recovery of outstanding dues, applicable interest, and permissible recovery expenses.',
      'The customer shall remain responsible for all legitimate outstanding dues.' ] } ] },
  { h: '8. Governing Terms', b: [
    { ul: [
      'This Credit Policy shall serve as the primary governing document for credit transactions between KSS and the customer.',
      'The policy shall not depend upon separate written payment-term communication to remain applicable.',
      'Any specific credit period approved for the customer shall be recorded through the website acceptance process.',
      'Any subsequent changes to the agreed credit period must be approved by KSS.' ] } ] },
  { h: '9. Digital Acceptance', b: [
    { p: 'By ticking the acceptance checkbox and submitting this page, the customer confirms that they have read, understood, and agreed to the complete Credit Policy of Kothadia Services and Supplies.' },
    { p: 'The digital acceptance record shall be maintained by KSS for documentation and future reference, subject to applicable law.' } ] },
  { h: '10. Jurisdiction', b: [
    { p: 'Any dispute arising out of credit transactions shall be subject to the jurisdiction of competent courts in Pune, Maharashtra, subject to applicable law.' } ] },
];

const CLOSING = 'This agreement is applied to all further deals between KSS and signatories of this form!';

const DECLARATION =
  'I hereby confirm that I have read, understood, and accepted all the Credit Policy, Payment Terms, Interest Clauses, and Conditions of Kothadia Services and Supplies.';

/**
 * d: { ref, when, name, phone, email, period, policyVersion, gstFile }
 * returns a Buffer containing the PDF
 */
function buildCreditPdf(d) {
  const PW = 595, PH = 842, M = 50, CW = PW - 2 * M, BOTTOM = 62, TOP = PH - 50;
  const COL = {
    ink: '0.118 0.133 0.157',
    muted: '0.357 0.392 0.439',
    brand: '0.812 0.263 0.090',
    line: '0.890 0.902 0.922',
  };
  const pages = [];
  let ops = null;
  let y = 0;

  const newPage = () => { ops = []; pages.push(ops); y = TOP; };
  const ensure = (h) => { if (y - h < BOTTOM) newPage(); };
  const put = (bytes, x, baseline, size, bold, color) =>
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color} rg ${x.toFixed(2)} ${baseline.toFixed(2)} Td ${lit(bytes)} Tj ET`);

  function para(str, o) {
    o = o || {};
    const size = o.size || 10;
    const bold = !!o.bold;
    const x = o.x === undefined ? M : o.x;
    const w = o.w || CW - (x - M);
    const lh = o.lh || size * 1.5;
    const color = o.color || COL.ink;
    for (const l of wrap(str, size, bold, w)) {
      ensure(lh);
      put(l, x, y - size, size, bold, color);
      y -= lh;
    }
    y -= o.gap || 0;
  }

  function rule(gap) {
    ensure(12);
    ops.push(`${COL.line} RG 0.7 w ${M} ${y.toFixed(2)} m ${M + CW} ${y.toFixed(2)} l S`);
    y -= gap === undefined ? 12 : gap;
  }

  // ---- page 1 header
  newPage();
  para('KOTHADIA SERVICES AND SUPPLIES', { size: 10.5, bold: true, color: COL.brand, gap: 4 });
  para('Credit Policy Acceptance Record', { size: 21, bold: true, lh: 28, gap: 2 });
  para('Electronic copy of the credit form submitted on the KSS website.', { size: 10, color: COL.muted, gap: 10 });
  rule(14);

  // ---- details
  para('Submission details', { size: 12, bold: true, gap: 6 });
  const rows = [
    ['Reference', d.ref],
    ['Submitted', d.when],
    ['Name', d.name],
    ['Mobile', d.phone],
    ['Email', d.email],
    ['Credit period requested', d.period],
    ['GST certificate', d.gstFile],
    ['Policy version', d.policyVersion || 'n/a'],
    ['Status', 'Submitted. Credit is subject to approval by KSS.'],
  ];
  for (const [k, v] of rows) {
    const vl = wrap(v, 10.5, true, CW - 160);
    const h = Math.max(vl.length, 1) * 15 + 6;
    ensure(h);
    put(toBytes(k), M, y - 11, 9.5, false, COL.muted);
    vl.forEach((l, i) => put(l, M + 160, y - 11 - i * 15, 10.5, true, COL.ink));
    y -= h;
    ops.push(`${COL.line} RG 0.5 w ${M} ${y.toFixed(2)} m ${M + CW} ${y.toFixed(2)} l S`);
    y -= 2;
  }
  y -= 12;

  // ---- declaration
  ensure(90);
  para('Declaration', { size: 12, bold: true, gap: 6 });
  const dl = wrap(DECLARATION, 10, false, CW - 16);
  const dh = dl.length * 15;
  ensure(dh + 30);
  ops.push(`${COL.brand} rg ${M} ${(y - dh).toFixed(2)} 3 ${dh} re f`);
  dl.forEach((l, i) => put(l, M + 14, y - 10.5 - i * 15, 10, false, COL.ink));
  y -= dh + 8;
  para('Accepted electronically on ' + d.when + ' by ' + d.name + '.', { size: 10, color: COL.muted, gap: 14 });

  // ---- policy
  ensure(120);
  rule(14);
  para('Credit Policy & Terms of Payment', { size: 14, bold: true, lh: 20, gap: 8 });
  for (const sec of POLICY) {
    ensure(48);
    para(sec.h, { size: 11, bold: true, gap: 3 });
    for (const blk of sec.b) {
      if (blk.p) para(blk.p, { size: 9.5, lh: 14, gap: 4 });
      if (blk.s) para(blk.s, { size: 9.5, bold: true, lh: 14, gap: 2 });
      if (blk.ul) {
        for (const it of blk.ul) {
          const ll = wrap(it, 9.5, false, CW - 16);
          ensure(14);
          put(toBytes('\u2022'), M + 3, y - 9.5, 9.5, false, COL.ink);
          ll.forEach((l, i) => { ensure(14); put(l, M + 16, y - 9.5, 9.5, false, COL.ink); y -= 14; });
          y -= 1;
        }
        y -= 1;
      }
    }
    y -= 3;
  }
  ensure(34);
  rule(10);
  para(CLOSING, { size: 10, bold: true, lh: 15 });

  // ---- footers
  const total = pages.length;
  pages.forEach((p, i) => {
    const left = toBytes('Kothadia Services and Supplies  |  Ref ' + d.ref);
    const right = toBytes('Page ' + (i + 1) + ' of ' + total);
    p.push(`${COL.line} RG 0.5 w ${M} 46 m ${M + CW} 46 l S`);
    p.push(`BT /F1 8 Tf ${COL.muted} rg ${M} 32 Td ${lit(left)} Tj ET`);
    p.push(`BT /F1 8 Tf ${COL.muted} rg ${(M + CW - wid(right, 8, false)).toFixed(2)} 32 Td ${lit(right)} Tj ET`);
  });

  // ---- assemble PDF objects
  const chunks = [];
  const offsets = [];
  let pos = 0;
  const push = (buf) => { buf = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'latin1'); chunks.push(buf); pos += buf.length; };
  const obj = (n, body) => { offsets[n] = pos; push(`${n} 0 obj\n`); push(body); push('\nendobj\n'); };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const kids = pages.map((_, i) => `${6 + 2 * i} 0 R`).join(' ');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  obj(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  obj(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const t = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const cdate = `D:${t.getUTCFullYear()}${p2(t.getUTCMonth() + 1)}${p2(t.getUTCDate())}${p2(t.getUTCHours())}${p2(t.getUTCMinutes())}${p2(t.getUTCSeconds())}Z`;
  const safeRef = String(d.ref).replace(/[^A-Za-z0-9-]/g, '');
  obj(5, `<< /Title (KSS Credit Policy Acceptance ${safeRef}) /Author (Kothadia Services and Supplies) /Producer (KSS credit form) /CreationDate (${cdate}) >>`);
  pages.forEach((p, i) => {
    const pn = 6 + 2 * i;
    const cn = pn + 1;
    obj(pn, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${cn} 0 R >>`);
    const data = zlib.deflateSync(Buffer.from(p.join('\n'), 'latin1'));
    offsets[cn] = pos;
    push(`${cn} 0 obj\n<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`);
    push(data);
    push('\nendstream\nendobj\n');
  });
  const count = 6 + 2 * pages.length;
  const xrefPos = pos;
  let xref = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let n = 1; n < count; n++) xref += String(offsets[n]).padStart(10, '0') + ' 00000 n \n';
  push(xref);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

module.exports = { buildCreditPdf };
