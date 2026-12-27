import { parseCsv, loadTable, loadSheets, reconcile, toCsv, STATUS } from './recon.js';
import { readXlsx } from './xlsx.js';

const $ = (id) => document.getElementById(id);
const state = { books: null, g2b: null, booksText: '', g2bText: '', results: [], filter: 'Needs action' };
const STATUS_LIST = Object.values(STATUS);
const dmy = (d) => (d ? d.split('-').reverse().join('-') : '');
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

function wireDrop(dropId, inputId, key, labelId) {
  const drop = $(dropId), input = $(inputId);
  const load = async (file) => {
    if (!file) return;
    $('err').textContent = '';
    try {
      if (/\.xls$/i.test(file.name)) throw new Error('Old .xls files are not supported. In Excel choose File → Save As → Excel Workbook (.xlsx), or CSV.');
      state[key] = /\.xlsx$/i.test(file.name) ? { sheets: await readXlsx(await file.arrayBuffer()) } : await file.text();
    } catch (e) { $('err').textContent = e.message; return; }
    $(labelId).textContent = file.name;
    drop.classList.add('ready');
    $('run').disabled = !(state.booksText && state.g2bText);
  };
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => load(input.files[0]));
  drop.addEventListener('dragover', (e) => e.preventDefault());
  drop.addEventListener('drop', (e) => { e.preventDefault(); load(e.dataTransfer.files[0]); });
}
wireDrop('dropBooks', 'inBooks', 'booksText', 'fileBooks');
wireDrop('drop2b', 'in2b', 'g2bText', 'file2b');

function run() {
  $('err').textContent = '';
  try {
    const load = (v, label) => (typeof v === 'string' ? loadTable(parseCsv(v), label) : loadSheets(v.sheets, label));
    const books = load(state.booksText, 'purchase register');
    const g2b = load(state.g2bText, 'GSTR-2B');
    const { results, summary } = reconcile(books.records, g2b.records, { skipped: books.skipped, tolerance: Number($('tol').value) || 0, dateDays: Number($('days').value) || 0 });
    state.results = results;
    $('kSafe').textContent = inr(summary.matchedItc);
    $('warn').replaceChildren(...[...books.warnings, ...g2b.warnings].map((w) => { const li = document.createElement('li'); li.textContent = w; return li; }));
    $('kRisk').textContent = inr(summary.atRisk);
    const matched = summary.byStatus[STATUS.MATCHED].count + summary.byStatus[STATUS.MATCHED_FORMAT].count;
    $('kMatched').textContent = `${matched} / ${summary.total}`;
    $('kAction').textContent = String(summary.total - matched);
    renderTabs(summary);
    render();
    $('out').hidden = false;
  } catch (e) {
    $('out').hidden = true;
    $('err').textContent = e.message;
  }
}

function renderTabs(summary) {
  const tabs = $('tabs');
  tabs.replaceChildren();
  const needs = summary.total - summary.byStatus[STATUS.MATCHED].count - summary.byStatus[STATUS.MATCHED_FORMAT].count;
  for (const [label, count] of [['Needs action', needs], ['All', summary.total], ...STATUS_LIST.map((s) => [s, summary.byStatus[s].count])]) {
    const b = document.createElement('button');
    b.textContent = `${label} (${count})`;
    b.className = state.filter === label ? 'on' : '';
    b.addEventListener('click', () => { state.filter = label; renderTabs(summary); render(); });
    tabs.append(b);
  }
}

function td(text, cls) { const c = document.createElement('td'); c.textContent = text; if (cls) c.className = cls; return c; }
function render() {
  const ok = new Set([STATUS.MATCHED, STATUS.MATCHED_FORMAT]);
  const rows = state.results.filter((r) => state.filter === 'All' || (state.filter === 'Needs action' ? !ok.has(r.status) : r.status === state.filter));
  const body = $('rows');
  body.replaceChildren(...rows.map((r) => {
    const tr = document.createElement('tr');
    const pill = document.createElement('span');
    pill.className = 'pill s' + STATUS_LIST.indexOf(r.status);
    pill.textContent = r.status;
    const st = document.createElement('td'); st.append(pill);
    tr.append(st, td(`${r.name}\n${r.gstin}`), td([r.booksInvoice, r.gstr2bInvoice].filter(Boolean).join(' / ')),
      td(dmy(r.booksDate || r.gstr2bDate)), td(inr(r.booksTax), 'n'), td(inr(r.gstr2bTax), 'n'), td(inr(r.diffTax), 'n'), td(r.action));
    tr.children[1].style.whiteSpace = 'pre-line';
    return tr;
  }));
}

$('run').addEventListener('click', run);
$('export').addEventListener('click', () => {
  const blob = new Blob(['﻿' + toCsv(state.results)], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'gst-recon-action-list.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('demo').addEventListener('click', async () => {
  state.booksText = { sheets: await readXlsx(await (await fetch('./purchase-register-tally.xlsx')).arrayBuffer()) };
  state.g2bText = { sheets: await readXlsx(await (await fetch('./gstr2b-sample.xlsx')).arrayBuffer()) };
  $('fileBooks').textContent = 'sample purchase-register-tally.xlsx';
  $('file2b').textContent = 'sample gstr2b-sample.xlsx';
  $('dropBooks').classList.add('ready'); $('drop2b').classList.add('ready');
  $('run').disabled = false;
  run();
});
