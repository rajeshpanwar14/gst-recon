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
  taxable: ['taxable value', 'taxable value (₹)', 'taxable amount', 'taxable', 'assessable value', 'txval', 'value'],
  igst: ['integrated tax', 'integrated tax(₹)', 'integrated tax (₹)', 'igst', 'igst amount'],
  cgst: ['central tax', 'central tax(₹)', 'central tax (₹)', 'cgst', 'cgst amount'],
  sgst: ['state/ut tax', 'state/ut tax(₹)', 'state/ut tax (₹)', 'sgst', 'sgst/utgst', 'sgst amount', 'utgst'],
  cess: ['cess', 'cess(₹)', 'cess (₹)', 'cess amount'],
  total: ['invoice value', 'invoice value(₹)', 'invoice value (₹)', 'total', 'bill amount', 'invoice amount', 'gross total', 'val'],
  rcm: ['supply attract reverse charge', 'supply attracts reverse charge', 'reverse charge', 'rcm', 'rev'],
  itc: ['itc availability', 'itc available', 'itcavl'],
  reason: ['reason', 'rsn'],
};
// Accounting exports often have one column per tax ledger ("Input CGST 9%", "Input CGST 14%"): add them up.
const TAX_WORDS = { igst: /\b(igst|integrated tax)\b/, cgst: /\b(cgst|central tax)\b/, sgst: /\b(sgst|utgst|state\/ut tax)\b/, cess: /\bcess\b/ };
const RATE_COL = /\brate\b|(gst|cess|tax)\s*\(?%\)?$/;
const clean = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/[*]/g, '').trim();

function mapHeader(hdr) {
  const map = {};
  for (const [key, names] of Object.entries(ALIASES)) {
    let idx = hdr.findIndex((h, i) => names.includes(h) && !Object.values(map).includes(i));
    if (idx < 0) idx = hdr.findIndex((h, i) => h && names.some((n) => n.length > 3 && h.startsWith(n)) && !Object.values(map).includes(i));
    if (idx >= 0) map[key] = idx;
    if (TAX_WORDS[key] && !(idx >= 0 && names.includes(hdr[idx]))) {
      const cols = hdr.map((h, i) => (h && TAX_WORDS[key].test(h) && !RATE_COL.test(h) ? i : -1)).filter((i) => i >= 0);
      const totals = cols.filter((i) => /\btotal\b/.test(hdr[i]));
      delete map[key];
      if (cols.length) map[key] = totals.length ? totals.slice(0, 1) : cols;
    }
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
  let s = String(v).replace(/[₹,\s]/g, '').replace(/(dr|cr)\.?$/i, '');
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

/** Invoice key ignoring case, separators and leading zeros. Adjacent numbers stay apart, so 1/23 and 12/3 differ. */
export function normInvoice(inv) {
  const parts = String(inv ?? '').toUpperCase().match(/\d+|[A-Z]+/g) || [];
  return parts.reduce((out, t, i) => out + (/^\d/.test(t) ? (i && /^\d/.test(parts[i - 1]) ? '-' : '') + (t.replace(/^0+(?=\d)/, '')) : t), '');
}
const rawInvoice = (inv) => String(inv ?? '').toUpperCase().replace(/\s+/g, '');
/** Core invoice key: also removes financial-year fragments (2024-25, 24-25, FY2425) and common prefixes. */
export function coreInvoice(inv) {
  let s = String(inv ?? '').toUpperCase();
  s = s.replace(/(FY)?\s*20\d{2}\s*[-/]\s*(20)?\d{2}/g, ' ').replace(/\b\d{2}\s*[-/]\s*\d{2}\b(?=\D*\d)/g, ' ');
  s = s.replace(/\b(INV|INVOICE|BILL|TAX|GST|NO|SI|S)\b/g, ' ');
  const digits = s.match(/\d+/g);
  return digits ? String(Number(digits[digits.length - 1])) : normInvoice(inv);
}

/**
 * Turn raw rows into invoice records. Returns { records, skipped }: skipped rows look like invoices
 * but have no GSTIN or invoice number, so they can't be matched and must be shown to the user.
 */
export function toRecords(rows, det, source) {
  const { dataStart, map } = det;
  const get = (r, k) => (map[k] === undefined ? '' : r[map[k]]);
  const tax = (r, k) => round2([].concat(map[k] ?? []).reduce((t, i) => t + num(r[i]), 0));
  const out = [], skipped = [];
  for (let i = dataStart; i < rows.length; i++) {
    const r = rows[i] || [];
    const gstin = normGstin(get(r, 'gstin'));
    const invoice = String(get(r, 'invoice') ?? '').trim();
    const igst = tax(r, 'igst'), cgst = tax(r, 'cgst'), sgst = tax(r, 'sgst'), cess = tax(r, 'cess');
    const rec = {
      source, line: i + 1, gstin, name: String(get(r, 'name') ?? '').trim(), invoice,
      date: parseDate(get(r, 'date')), taxable: num(get(r, 'taxable')),
      igst, cgst, sgst, cess, tax: round2(igst + cgst + sgst + cess), total: num(get(r, 'total')),
      validGstin: isValidGstinShape(gstin),
      rcm: /^y/i.test(String(get(r, 'rcm') ?? '').trim()),
      itcNo: /^n/i.test(String(get(r, 'itc') ?? '').trim()),
      reason: String(get(r, 'reason') ?? '').trim(),
    };
    if (gstin && invoice) out.push(rec);
    else if ((rec.taxable || rec.tax || rec.total) && (gstin || invoice || rec.date) && !/\btotal\b/i.test(rec.name)) skipped.push(rec);
  }
  return { records: mergeDuplicates(out), skipped };
}

// Line-item exports repeat an invoice once per tax rate; sum them into one invoice.
// Only the same number as written, on the same date, counts as one invoice.
function mergeDuplicates(recs) {
  const byKey = new Map();
  for (const r of recs) {
    const k = [r.gstin, rawInvoice(r.invoice), r.date].join('|');
    const prev = byKey.get(k);
    if (!prev) { byKey.set(k, { ...r }); continue; }
    for (const f of ['taxable', 'igst', 'cgst', 'sgst', 'cess', 'tax']) prev[f] = round2(prev[f] + r[f]);
    prev.total = Math.max(prev.total, r.total);
    prev.rcm ||= r.rcm; prev.itcNo ||= r.itcNo; prev.reason ||= r.reason;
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
  ITC_NO: 'ITC not available per 2B',
  RCM: 'Reverse charge',
  UNCHECKED: 'Not checked — GSTIN or invoice no. missing',
  CREDIT: 'Credit note or return — not matched',
};
export const ACTION = {
  [STATUS.MATCHED]: 'Claim ITC if otherwise eligible',
  [STATUS.MATCHED_FORMAT]: 'Claim ITC if otherwise eligible; align invoice number in books',
  [STATUS.PROBABLE]: 'Verify invoice copy, then claim',
  [STATUS.AMOUNT]: 'Ask supplier to amend, or correct books',
  [STATUS.ONLY_BOOKS]: 'Follow up supplier to file GSTR-1; defer ITC',
  [STATUS.ONLY_2B]: 'Book the invoice, or reject it in IMS if not yours',
  [STATUS.ITC_NO]: 'Do not claim: GSTR-2B marks ITC as not available',
  [STATUS.RCM]: 'Pay the tax under reverse charge, then claim ITC if eligible',
  [STATUS.UNCHECKED]: 'Add the missing GSTIN or invoice number, or check by hand',
  [STATUS.CREDIT]: 'Check by hand against the credit note sheet (B2B-CDNR) in GSTR-2B',
};

/**
 * Reconcile. Passes, all within one GSTIN: (0) invoice no. as written; (1) normalised invoice no.;
 * (2) core invoice no., only with a close date or equal amounts; (3) equal amounts + date within `dateDays`.
 * Whatever the match, a 2B row marked "ITC not available" or "reverse charge" is never counted as matched ITC.
 */
export function reconcile(books, gstr2b, { tolerance = 1, dateDays = 5, skipped = [] } = {}) {
  const results = [];
  const isCredit = (r) => r.taxable < 0 || r.tax < 0;
  const credits = [...books, ...skipped].filter(isCredit), credits2b = gstr2b.filter(isCredit);
  [books, gstr2b, skipped] = [books, gstr2b, skipped].map((l) => l.filter((r) => !isCredit(r)));
  const used2b = new Set();
  const amountsOk = (a, b) => Math.abs(a.taxable - b.taxable) <= tolerance + 1e-6 && Math.abs(a.tax - b.tax) <= tolerance + 1e-6;
  const dateOk = (a, b) => dayDiff(a.date, b.date) <= dateDays;
  const push = (b, g, base) => {
    let status = base, action = ACTION[base];
    const flag = g?.itcNo ? STATUS.ITC_NO : g?.rcm ? STATUS.RCM : null;
    if (flag) {
      status = flag;
      action = ACTION[flag] + (g.itcNo && g.reason ? ` (${g.reason})` : '');
      if (base === STATUS.ONLY_2B) action += '. Not in books';
      if (base === STATUS.PROBABLE) action += '. Probable match only: check the invoice copy';
      if (base === STATUS.AMOUNT && !g.rcm) action += '. Amounts also differ';
    }
    results.push({
      status, action, gstin: (b || g).gstin, name: (b && b.name) || (g && g.name) || '',
      booksInvoice: b?.invoice ?? '', gstr2bInvoice: g?.invoice ?? '', booksDate: b?.date ?? '', gstr2bDate: g?.date ?? '',
      booksTaxable: b?.taxable ?? 0, gstr2bTaxable: g?.taxable ?? 0, booksTax: b?.tax ?? 0, gstr2bTax: g?.tax ?? 0,
      diffTax: round2((g?.tax ?? 0) - (b?.tax ?? 0)), booksLine: b?.line ?? '', gstr2bLine: g?.line ?? '',
    });
  };

  // Each pass pairs books rows with unused 2B rows sharing a key, best candidate first.
  const pass = (rows, keyOf, statusOf) => {
    const idx = new Map();
    gstr2b.forEach((g, i) => { const k = keyOf(g); if (!idx.has(k)) idx.set(k, []); idx.get(k).push(i); });
    const left = [];
    for (const b of rows) {
      const cands = (idx.get(keyOf(b)) || []).filter((i) => !used2b.has(i))
        .map((i) => ({ i, status: statusOf(b, gstr2b[i]), amt: amountsOk(b, gstr2b[i]) ? 0 : 1, d: dayDiff(b.date, gstr2b[i].date) }))
        .filter((c) => c.status)
        .sort((x, y) => x.amt - y.amt || (x.d === y.d ? 0 : x.d - y.d));
      if (!cands.length) { left.push(b); continue; }
      const [best, next] = cands;
      used2b.add(best.i);
      const tie = next && next.amt === best.amt && next.d === best.d;
      push(b, gstr2b[best.i], tie && best.status === STATUS.MATCHED_FORMAT ? STATUS.PROBABLE : best.status);
    }
    return left;
  };
  const byNumber = (b, g) => (amountsOk(b, g) ? STATUS.MATCHED : STATUS.AMOUNT);
  let left = pass(books, (r) => r.gstin + '|' + rawInvoice(r.invoice), byNumber);
  left = pass(left, (r) => r.gstin + '|' + normInvoice(r.invoice), byNumber);
  left = pass(left, (r) => r.gstin + '|' + coreInvoice(r.invoice), (b, g) => {
    if (amountsOk(b, g)) return dateOk(b, g) ? STATUS.MATCHED_FORMAT : STATUS.PROBABLE;
    return dateOk(b, g) ? STATUS.AMOUNT : null;
  });
  left = pass(left, (r) => r.gstin, (b, g) => (amountsOk(b, g) && dateOk(b, g) ? STATUS.PROBABLE : null));
  for (const b of left) push(b, null, STATUS.ONLY_BOOKS);
  gstr2b.forEach((g, i) => { if (!used2b.has(i)) push(null, g, STATUS.ONLY_2B); });
  for (const b of skipped) push(b, null, STATUS.UNCHECKED);
  for (const b of credits) push(b, null, STATUS.CREDIT);
  for (const g of credits2b) push(null, { ...g, itcNo: false, rcm: false }, STATUS.CREDIT);
  return { results, summary: summarize(results) };
}

export function summarize(results) {
  const s = {};
  for (const st of Object.values(STATUS)) s[st] = { count: 0, booksTax: 0, gstr2bTax: 0 };
  for (const r of results) { const x = s[r.status]; x.count++; x.booksTax = round2(x.booksTax + r.booksTax); x.gstr2bTax = round2(x.gstr2bTax + r.gstr2bTax); }
  const matchedItc = round2([STATUS.MATCHED, STATUS.MATCHED_FORMAT].reduce((t, k) => t + s[k].gstr2bTax, 0));
  const atRisk = round2(s[STATUS.ONLY_BOOKS].booksTax + s[STATUS.AMOUNT].booksTax + s[STATUS.PROBABLE].booksTax + s[STATUS.ITC_NO].booksTax + s[STATUS.UNCHECKED].booksTax);
  return { byStatus: s, matchedItc, atRisk, total: results.length };
}

const csvCell = (v) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };
/** Export results as CSV (formula-injection safe). */
export function toCsv(results) {
  const cols = ['status', 'action', 'gstin', 'name', 'booksInvoice', 'gstr2bInvoice', 'booksDate', 'gstr2bDate', 'booksTaxable', 'gstr2bTaxable', 'booksTax', 'gstr2bTax', 'diffTax', 'booksLine', 'gstr2bLine'];
  const esc = (v) => { const s = csvCell(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(','), ...results.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
}

/** CSV text → records only. */
export function loadCsv(text, source) {
  return loadTable(parseCsv(text), source).records;
}

/** Rows → { records, skipped, warnings }. Throws a readable error if required columns can't be found. */
export function loadTable(rows, source) {
  const det = detectColumns(rows);
  if (!det) throw new Error(`Couldn't find GSTIN and Invoice number columns in the ${source} file. Check that it has a header row.`);
  return fromDetected(rows, det, source);
}

function fromDetected(rows, det, source) {
  const { map } = det;
  if (['igst', 'cgst', 'sgst'].every((k) => map[k] === undefined)) throw new Error(`Couldn't find IGST, CGST or SGST columns in the ${source} file.`);
  if (map.taxable === undefined) throw new Error(`Couldn't find a Taxable value column in the ${source} file.`);
  const warnings = [];
  if (is2b(source)) {
    if (map.itc === undefined) warnings.push('No "ITC Availability" column found in the GSTR-2B file, so invoices with ITC not available can\'t be flagged. Check them on the portal.');
    if (map.rcm === undefined) warnings.push('No "Reverse Charge" column found in the GSTR-2B file, so reverse-charge invoices can\'t be flagged.');
  }
  const { records, skipped } = toRecords(rows, det, source);
  if (is2b(source) && skipped.length) warnings.push(`${skipped.length} GSTR-2B row(s) have no GSTIN or invoice number and were left out.`);
  const neg = records.concat(skipped).filter((r) => r.taxable < 0 || r.tax < 0).length;
  if (neg) warnings.push(`${neg} row(s) in the ${source} are negative (credit notes or returns). Credit notes are not matched yet: check them by hand.`);
  return { records, skipped, warnings };
}
const is2b = (source) => /2b/i.test(source);

/**
 * Pick the sheet to use from a workbook: "B2B" if present (GSTR-2B download), otherwise the first
 * sheet with a usable header. Credit-note, amendment and rejected sheets are never used as invoices;
 * a warning says how many rows they hold. Returns { sheet, records, skipped, warnings }.
 */
export function loadSheets(sheets, source) {
  const usable = sheets.filter((sh) => !NOT_INVOICES.test(sh.name)).sort((a, b) => rank(a.name) - rank(b.name));
  const others = sheets.filter((sh) => NOT_INVOICES.test(sh.name))
    .map((sh) => ({ name: sh.name, n: sh.rows.filter((r) => (r || []).some((c) => isValidGstinShape(normGstin(c)))).length })).filter((o) => o.n);
  let firstError;
  for (const sh of usable) {
    const det = detectColumns(sh.rows);
    if (!det) continue;
    try {
      const t = fromDetected(sh.rows, det, source);
      if (!t.records.length && !t.skipped.length && clean(sh.name) !== 'b2b') continue;
      if (others.length) t.warnings.push(`Not included, check by hand: ${others.map((o) => `${o.name} (${o.n} rows)`).join(', ')}.`);
      return { sheet: sh.name, ...t };
    } catch (e) { firstError ??= e; }
  }
  throw firstError ?? new Error(`Couldn't find a sheet with GSTIN and Invoice number columns in the ${source} workbook.`);
}
const NOT_INVOICES = /b2ba|cdn|reject|isd|impg|ecom/i;
const rank = (name) => { const n = clean(name); return n === 'b2b' ? 0 : n.includes('b2b') ? 1 : 5; };
