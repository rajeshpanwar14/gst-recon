// GST Recon engine — matches a GSTR-2B export against a purchase register.
// Pure functions, no dependencies, runs in the browser and in Node. No data leaves the machine.

/** Parse CSV (RFC 4180: quotes, escaped quotes, embedded newlines). Auto-detects , ; or tab. */
export function parseCsv(text) {
  text = String(text).replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const delim = [',', ';', '\t'].reduce((best, d) =>
    firstLine.split(d).length > firstLine.split(best).length ? d : best, ',');
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

// Header aliases seen in GST portal exports and common accounting exports (Tally, Busy, Zoho, Excel).
const ALIASES = {
  gstin: ['gstin of supplier', 'supplier gstin', 'gstin/uin of supplier', 'gstin', 'ctin', 'party gstin', 'gstin/uin', 'vendor gstin'],
  name: ['trade/legal name', 'trade name', 'legal name', 'supplier name', 'party name', 'vendor name', 'name of supplier', 'party', 'particulars', 'trdnm'],
  invoice: ['invoice number', 'invoice no', 'invoice no.', 'inv no', 'bill no', 'bill no.', 'supplier invoice no', 'document number', 'doc no', 'voucher ref', 'reference no', 'inum'],
  date: ['invoice date', 'inv date', 'bill date', 'document date', 'date', 'dt'],
  taxable: ['taxable value', 'taxable value (₹)', 'taxable amount', 'taxable', 'assessable value', 'txval'],
  igst: ['integrated tax', 'integrated tax(₹)', 'integrated tax (₹)', 'igst', 'igst amount'],
  cgst: ['central tax', 'central tax(₹)', 'central tax (₹)', 'cgst', 'cgst amount'],
  sgst: ['state/ut tax', 'state/ut tax(₹)', 'state/ut tax (₹)', 'sgst', 'sgst/utgst', 'sgst amount', 'utgst'],
  cess: ['cess', 'cess(₹)', 'cess (₹)', 'cess amount'],
  total: ['invoice value', 'invoice value(₹)', 'invoice value (₹)', 'total', 'bill amount', 'invoice amount', 'gross total', 'val'],
};
const clean = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/[*]/g, '').trim();

function mapHeader(hdr) {
  const map = {};
  for (const [key, names] of Object.entries(ALIASES)) {
    let idx = hdr.findIndex((h, i) => names.includes(h) && !Object.values(map).includes(i));
    if (idx < 0) idx = hdr.findIndex((h, i) => h && names.some((n) => n.length > 3 && h.startsWith(n)) && !Object.values(map).includes(i));
    if (idx >= 0) map[key] = idx;
  }
  return map;
}

/**
 * Find the header (first row, or pair of rows for grouped headers like "Invoice details" over
 * "Invoice number | Invoice Date"), skipping title rows. Returns { headerRow, dataStart, map } or null.
 */
export function detectColumns(rows) {
  const limit = Math.min(rows.length, 30);
  for (let r = 0; r < limit; r++) {
    const top = (rows[r] || []).map(clean);
    const map = mapHeader(top);
    if (map.gstin !== undefined && map.invoice !== undefined) return { headerRow: r, dataStart: r + 1, map };
    if (r + 1 < rows.length && top.some((h) => h)) {
      const sub = (rows[r + 1] || []).map(clean);
      const width = Math.max(top.length, sub.length);
      const merged = Array.from({ length: width }, (_, i) => sub[i] || top[i] || '');
      const m2 = mapHeader(merged);
      if (m2.gstin !== undefined && m2.invoice !== undefined) return { headerRow: r + 1, dataStart: r + 2, map: m2 };
    }
  }
  return null;
}

export const num = (v) => {
  if (v === undefined || v === null) return 0;
  let s = String(v).replace(/[₹,\s]/g, '');
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  const n = Number(s);
  return Number.isFinite(n) ? (neg ? -n : n) : 0;
};

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** Parse Indian-style dates (dd-mm-yyyy, dd/mm/yy, dd-Mon-yyyy, yyyy-mm-dd, Excel serial). Returns 'YYYY-MM-DD' or ''. */
export function parseDate(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  let d, m, y, x;
  if ((x = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) [, y, m, d] = x;
  else if ((x = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/))) [, d, m, y] = x;
  else if ((x = s.match(/^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/,]+(\d{2,4})$/))) { d = x[1]; m = MONTHS[x[2].toLowerCase()]; y = x[3]; }
  else if (/^\d{5}(\.\d+)?$/.test(s)) { const t = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 864e5); return t.toISOString().slice(0, 10); }
  if (!m) return '';
  y = Number(y); if (y < 100) y += 2000;
  const mm = Number(m), dd = Number(d);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return '';
  return `${y}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

export const normGstin = (g) => String(g ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
export const isValidGstinShape = (g) => /^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(g);

/** Exact-ish invoice key: uppercase alphanumerics, leading zeros of numeric runs dropped. */
export function normInvoice(inv) {
  return String(inv ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/\d+/g, (n) => String(Number(n)));
}
/** Core invoice key: also removes financial-year fragments (2024-25, 24-25, FY2425) and common prefixes. */
export function coreInvoice(inv) {
  let s = String(inv ?? '').toUpperCase();
  s = s.replace(/(FY)?\s*20\d{2}\s*[-/]\s*(20)?\d{2}/g, ' ').replace(/\b\d{2}\s*[-/]\s*\d{2}\b(?=\D*\d)/g, ' ');
  s = s.replace(/\b(INV|INVOICE|BILL|TAX|GST|NO|SI|S)\b/g, ' ');
  const digits = s.match(/\d+/g);
  return digits ? String(Number(digits[digits.length - 1])) : normInvoice(inv);
}

/** Turn raw rows into invoice records using a column map. */
export function toRecords(rows, det, source) {
  const { dataStart, map } = det;
  const get = (r, k) => (map[k] === undefined ? '' : r[map[k]]);
  const out = [];
  for (let i = dataStart; i < rows.length; i++) {
    const r = rows[i] || [];
    const gstin = normGstin(get(r, 'gstin'));
    const invoice = String(get(r, 'invoice') ?? '').trim();
    if (!gstin || !invoice) continue;
    const igst = num(get(r, 'igst')), cgst = num(get(r, 'cgst')), sgst = num(get(r, 'sgst')), cess = num(get(r, 'cess'));
    out.push({
      source, line: i + 1, gstin, name: String(get(r, 'name') ?? '').trim(), invoice,
      date: parseDate(get(r, 'date')), taxable: num(get(r, 'taxable')),
      igst, cgst, sgst, cess, tax: round2(igst + cgst + sgst + cess), total: num(get(r, 'total')),
      validGstin: isValidGstinShape(gstin),
    });
  }
  return mergeDuplicates(out);
}

// Line-item exports repeat an invoice once per tax rate; sum them into one invoice.
function mergeDuplicates(recs) {
  const byKey = new Map();
  for (const r of recs) {
    const k = r.gstin + '|' + normInvoice(r.invoice);
    const prev = byKey.get(k);
    if (!prev) { byKey.set(k, { ...r }); continue; }
    for (const f of ['taxable', 'igst', 'cgst', 'sgst', 'cess', 'tax']) prev[f] = round2(prev[f] + r[f]);
    prev.total = Math.max(prev.total, r.total);
  }
  return [...byKey.values()];
}

const round2 = (n) => Math.round(n * 100) / 100;
const dayDiff = (a, b) => (a && b ? Math.abs(Date.parse(a) - Date.parse(b)) / 864e5 : Infinity);

export const STATUS = {
  MATCHED: 'Matched',
  MATCHED_FORMAT: 'Matched (invoice no. written differently)',
  PROBABLE: 'Probable match — check',
  AMOUNT: 'Amount mismatch',
  ONLY_BOOKS: 'In books, not in 2B',
  ONLY_2B: 'In 2B, not in books',
};
export const ACTION = {
  [STATUS.MATCHED]: 'Claim ITC',
  [STATUS.MATCHED_FORMAT]: 'Claim ITC; align invoice number in books',
  [STATUS.PROBABLE]: 'Verify invoice copy, then claim',
  [STATUS.AMOUNT]: 'Ask supplier to amend, or correct books',
  [STATUS.ONLY_BOOKS]: 'Follow up supplier to file GSTR-1; defer ITC',
  [STATUS.ONLY_2B]: 'Book the invoice, or reject it in IMS if not yours',
};

/**
 * Reconcile. Passes: (1) GSTIN + normalised invoice no.; (2) GSTIN + core invoice no.;
 * (3) GSTIN + taxable value within tolerance + date within `dateDays`. Amounts compared on taxable and total tax.
 */
export function reconcile(books, gstr2b, { tolerance = 1, dateDays = 5 } = {}) {
  const results = [];
  const used2b = new Set();
  const left = [];
  const idx = (fn) => { const m = new Map(); gstr2b.forEach((r, i) => { const k = fn(r); if (!m.has(k)) m.set(k, []); m.get(k).push(i); }); return m; };
  const take = (m, k) => { const list = m.get(k) || []; const i = list.find((j) => !used2b.has(j)); return i; };
  const amountsOk = (a, b) => Math.abs(a.taxable - b.taxable) <= tolerance && Math.abs(a.tax - b.tax) <= tolerance;
  const push = (b, g, status) => results.push({
    status, action: ACTION[status], gstin: (b || g).gstin, name: (b && b.name) || (g && g.name) || '',
    booksInvoice: b?.invoice ?? '', gstr2bInvoice: g?.invoice ?? '', booksDate: b?.date ?? '', gstr2bDate: g?.date ?? '',
    booksTaxable: b?.taxable ?? 0, gstr2bTaxable: g?.taxable ?? 0, booksTax: b?.tax ?? 0, gstr2bTax: g?.tax ?? 0,
    diffTax: round2((g?.tax ?? 0) - (b?.tax ?? 0)), booksLine: b?.line ?? '', gstr2bLine: g?.line ?? '',
  });

  const exact = idx((r) => r.gstin + '|' + normInvoice(r.invoice));
  for (const b of books) {
    const i = take(exact, b.gstin + '|' + normInvoice(b.invoice));
    if (i === undefined) { left.push(b); continue; }
    used2b.add(i);
    push(b, gstr2b[i], amountsOk(b, gstr2b[i]) ? STATUS.MATCHED : STATUS.AMOUNT);
  }
  const core = idx((r) => r.gstin + '|' + coreInvoice(r.invoice));
  const left2 = [];
  for (const b of left) {
    const i = take(core, b.gstin + '|' + coreInvoice(b.invoice));
    if (i === undefined) { left2.push(b); continue; }
    used2b.add(i);
    push(b, gstr2b[i], amountsOk(b, gstr2b[i]) ? STATUS.MATCHED_FORMAT : STATUS.AMOUNT);
  }
  for (const b of left2) {
    let best, bestD = Infinity;
    gstr2b.forEach((g, i) => {
      if (used2b.has(i) || g.gstin !== b.gstin || !amountsOk(b, g)) return;
      const d = dayDiff(b.date, g.date);
      if (d <= dateDays && d < bestD) { best = i; bestD = d; }
    });
    if (best === undefined) { push(b, null, STATUS.ONLY_BOOKS); continue; }
    used2b.add(best);
    push(b, gstr2b[best], STATUS.PROBABLE);
  }
  gstr2b.forEach((g, i) => { if (!used2b.has(i)) push(null, g, STATUS.ONLY_2B); });
  return { results, summary: summarize(results) };
}

export function summarize(results) {
  const s = {};
  for (const st of Object.values(STATUS)) s[st] = { count: 0, booksTax: 0, gstr2bTax: 0 };
  for (const r of results) { const x = s[r.status]; x.count++; x.booksTax = round2(x.booksTax + r.booksTax); x.gstr2bTax = round2(x.gstr2bTax + r.gstr2bTax); }
  const safeItc = round2([STATUS.MATCHED, STATUS.MATCHED_FORMAT].reduce((t, k) => t + s[k].gstr2bTax, 0));
  const atRisk = round2(s[STATUS.ONLY_BOOKS].booksTax + s[STATUS.AMOUNT].booksTax + s[STATUS.PROBABLE].booksTax);
  return { byStatus: s, safeItc, atRisk, total: results.length };
}

const csvCell = (v) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };
/** Export results as CSV (formula-injection safe). */
export function toCsv(results) {
  const cols = ['status', 'action', 'gstin', 'name', 'booksInvoice', 'gstr2bInvoice', 'booksDate', 'gstr2bDate', 'booksTaxable', 'gstr2bTaxable', 'booksTax', 'gstr2bTax', 'diffTax', 'booksLine', 'gstr2bLine'];
  const esc = (v) => { const s = csvCell(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(','), ...results.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}

/** Convenience: CSV text → records. Throws a readable error if columns can't be found. */
export function loadCsv(text, source) {
  return loadRows(parseCsv(text), source);
}

export function loadRows(rows, source) {
  const det = detectColumns(rows);
  if (!det) throw new Error(`Couldn't find GSTIN and Invoice number columns in the ${source} file. Check that it has a header row.`);
  return toRecords(rows, det, source);
}

/**
 * Pick the sheet to use from a workbook: an exact "B2B" sheet if present (GSTR-2B download),
 * otherwise the first sheet whose header can be detected. Returns { sheet, records }.
 */
export function loadSheets(sheets, source) {
  const order = [...sheets].sort((a, b) => rank(a.name) - rank(b.name));
  for (const sh of order) {
    const det = detectColumns(sh.rows);
    if (det) { const records = toRecords(sh.rows, det, source); if (records.length) return { sheet: sh.name, records }; }
  }
  throw new Error(`Couldn't find a sheet with GSTIN and Invoice number columns in the ${source} workbook.`);
}
const rank = (name) => { const n = clean(name); return n === 'b2b' ? 0 : n.includes('b2b') && !n.includes('b2ba') ? 1 : n.includes('b2ba') || n.includes('cdnr') ? 9 : 5; };
