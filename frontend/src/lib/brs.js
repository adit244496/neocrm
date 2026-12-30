import * as XLSX from 'xlsx';

/*
 * BRS Automation -- the browser half of the Bank <-> SAP reconciliation,
 * ported from the single-file tool's "core" script.
 *
 * What stays in the browser: reading the two workbooks, turning them into
 * the row-numbered text extract the model reads, independent control totals,
 * and -- once the model has answered -- every total, the cross-checks and the
 * Excel report. The model only supplies rows; nothing it says about totals
 * is trusted.
 *
 * What moved to the server: the system prompt, the output schema and the AI
 * call itself (backend/app/brs_engine.py), so the API keys stay there.
 */

// ------------------------------------------------------------------
// Reading spreadsheets
// ------------------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0');
// Vite bundles xlsx.mjs, which exports SSF by name; the CommonJS build (what
// Node loads, e.g. in a test) only has it on the default export.
const SSF = XLSX.SSF || XLSX.default?.SSF;

function cellValue(c) {
  if (!c || c.v === undefined || c.v === null) return '';
  if (c.t === 'n' && c.z && SSF.is_date(c.z)) {
    const d = SSF.parse_date_code(c.v);
    if (d) return `${pad(d.d)}-${pad(d.m)}-${d.y}`;
  }
  if (c.t === 'd' && c.v instanceof Date) {
    const d = c.v;
    return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}`;
  }
  if (c.t === 'n') return c.v;
  if (c.t === 'b') return c.v ? 'TRUE' : 'FALSE';
  return String(c.v).replace(/[\t\r\n|]+/g, ' ').trim();
}

/** [{name, rows:[{r, cells:[...]}]}] with the full used range of each sheet. */
export function readWorkbook(arrayBuffer) {
  const wb = XLSX.read(arrayBuffer, { type: 'array', cellNF: true, cellDates: false });
  return wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    if (!ws || !ws['!ref']) return { name, rows: [] };
    const range = XLSX.utils.decode_range(ws['!ref']);
    const rows = [];
    for (let R = range.s.r; R <= range.e.r; R++) {
      const cells = [];
      for (let C = range.s.c; C <= range.e.c; C++) cells.push(cellValue(ws[XLSX.utils.encode_cell({ r: R, c: C })]));
      rows.push({ r: R + 1, cells });
    }
    return { name, rows };
  });
}

export const isBlank = (v) => v === '' || v === null || v === undefined;

/** Text extract for the prompt: drops empty rows and columns, keeps Excel row numbers. */
export function sheetsToText(sheets) {
  const out = [];
  for (const s of sheets) {
    const rows = s.rows.filter((r) => r.cells.some((v) => !isBlank(v)));
    if (!rows.length) continue;
    const width = Math.max(...rows.map((r) => r.cells.length));
    const keep = [];
    for (let c = 0; c < width; c++) if (rows.some((r) => !isBlank(r.cells[c]))) keep.push(c);
    out.push(`Sheet "${s.name}":`);
    for (const r of rows) {
      const vals = keep.map((c) => (isBlank(r.cells[c]) ? '' : String(r.cells[c])));
      while (vals.length && vals[vals.length - 1] === '') vals.pop();
      out.push(`R${r.r} | ${vals.join(' | ')}`);
    }
  }
  return out.join('\n');
}

const norm = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;

function toNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.replace(/[₹,\s]/g, '').replace(/^INR/i, '');
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/^-?\d+(\.\d+)?$/.test(s)) return (neg ? -1 : 1) * parseFloat(s);
  return null;
}

function findColumn(sheets, names) {
  const wanted = names.map(norm);
  for (const s of sheets) {
    for (let i = 0; i < s.rows.length; i++) {
      const { cells } = s.rows[i];
      for (const w of wanted) {
        const c = cells.findIndex((v) => typeof v === 'string' && norm(v) === w);
        if (c >= 0) return { sheet: s, headerIdx: i, col: c, header: cells };
      }
    }
  }
  return null;
}

/** Independent control totals computed in the browser, used to check the model's output. */
export function controlTotals(sheets, kind) {
  const isBank = kind === 'bank';
  const loc = findColumn(sheets, isBank ? ['Deposit Amt', 'Deposit Amount', 'Deposit'] : ['Amount']);
  if (!loc) return null;
  const docCol = isBank ? -1 : loc.header.findIndex((v) => typeof v === 'string' && norm(v) === 'documentnumber');
  let count = 0;
  let amount = 0;
  for (let i = loc.headerIdx + 1; i < loc.sheet.rows.length; i++) {
    const { cells } = loc.sheet.rows[i];
    const v = toNum(cells[loc.col]);
    if (v === null || v === 0) continue;
    if (docCol >= 0 && isBlank(cells[docCol])) continue; // SAP total row
    const first = cells.find((x) => !isBlank(x));
    if (typeof first === 'string' && /total|summary|balance/i.test(first)) continue;
    count++;
    amount += v;
  }
  return { count, amount: r2(amount), column: loc.header[loc.col] };
}

// ------------------------------------------------------------------
// Report model (all totals computed here, not by the model)
// ------------------------------------------------------------------
const sum = (arr, f) => r2(arr.reduce((s, x) => s + (Number(x[f]) || 0), 0));
const dateKey = (s) => {
  const m = /^(\d{1,2})-(\d{1,2})-(\d{4})/.exec(String(s || ''));
  return m ? +m[3] * 10000 + +m[2] * 100 + +m[1] : 99999999;
};
const byDate = (f) => (a, b) => dateKey(a[f]) - dateKey(b[f]);
const byStr = (f) => (a, b) => String(a[f]).localeCompare(String(b[f]), undefined, { numeric: true });

export function buildModel(res, meta) {
  const matched = (res.matched || []).map((m) => ({ ...m, difference: r2(m.sap_amount - m.bank_deposit) }))
    .sort((a, b) => byDate('bank_txn_date')(a, b) || byStr('ref_no')(a, b));
  const agree = matched.filter((m) => Math.abs(m.difference) < 0.005);
  const differ = matched.filter((m) => Math.abs(m.difference) >= 0.005);
  const onlyA = [...(res.only_in_sap || [])].sort(byStr('doc_no'));
  const onlyB = [...(res.only_in_bank || [])].sort(byDate('txn_date'));
  const lines = [...(res.sap_line_detail || [])].sort(byStr('doc_no'));
  const debits = res.bank_debits || { count: 0, amount: 0, description: '' };

  const totalA = sum(lines, 'amount');
  const totalB = r2(sum(matched, 'bank_deposit') + sum(onlyB, 'deposit'));
  const onlyASum = sum(onlyA, 'amount');
  const onlyBSum = sum(onlyB, 'deposit');
  const diffSum = sum(matched, 'difference');
  const overall = r2(totalA - totalB);
  const unexplained = r2(overall - onlyASum + onlyBSum - diffSum);
  const refs = new Set([...matched.map((m) => `${m.ref_type}|${m.ref_no}|${m.sap_assignment}`),
    ...onlyA.map((o) => `${o.ref_type}|${o.ref_no}|${o.assignment}`)]);

  const summary = [
    { type: 'section', label: 'Records' },
    { label: 'File A - SAP receipt lines', count: lines.length, amount: totalA },
    { label: 'File A - unique payment references', count: refs.size, amount: r2(sum(matched, 'sap_amount') + onlyASum) },
    { label: 'File B - bank credit (deposit) entries', count: matched.reduce((n, m) => n + Math.max(1, String(m.bank_details).split(' + ').length), 0) + onlyB.length, amount: totalB },
    { label: `File B - bank debit entries (${debits.description || 'not compared'})`, count: debits.count, amount: r2(debits.amount) },
    { type: 'section', label: 'Reconciliation (by payment reference)' },
    { label: 'Matched - amounts agree', count: agree.length, amount: sum(agree, 'bank_deposit') },
    { label: 'Matched - amounts differ', count: differ.length, amount: sum(differ, 'bank_deposit') },
    { label: 'Only in File A (not in bank statement)', count: onlyA.length, amount: onlyASum },
    { label: 'Only in File B (not in SAP)', count: onlyB.length, amount: onlyBSum },
    { type: 'section', label: 'Totals' },
    { label: 'Total Amount - File A', amount: totalA },
    { label: 'Total Deposit Amt - File B', amount: totalB },
    { label: 'Overall difference (A - B)', amount: overall },
    { label: 'Explained by: only-in-A items', amount: onlyASum },
    { label: 'Explained by: only-in-B items', amount: r2(-onlyBSum) },
    { label: 'Explained by: amount differences on matched items', amount: diffSum },
    { label: 'Unexplained balance', amount: unexplained },
  ];

  return {
    title: res.title || 'Collection Reconciliation',
    subtitle: res.subtitle || '',
    sapShortName: meta.sapShortName || 'SAP',
    sapFileName: meta.sapFileName || '',
    bankFileName: meta.bankFileName || '',
    agree, differ, onlyA, onlyB, lines, debits, summary,
    logic: res.matching_logic || [],
    totals: { totalA, totalB, overall, onlyASum, onlyBSum, diffSum, unexplained },
  };
}

export function formatINR(n) {
  const v = Number(n) || 0;
  return (v < 0 ? '-' : '') + Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const close = (a, b) => Math.abs(a - b) < 0.01;

/** Cross-checks between the model's rows and the independently computed control totals. */
export function validate(model, ctrlSap, ctrlBank) {
  const out = [];
  const t = model.totals;
  const fmt = formatINR;
  if (ctrlSap) {
    const ok = close(ctrlSap.amount, t.totalA) && ctrlSap.count === model.lines.length;
    out.push({ ok, text: ok
      ? `SAP control total agrees: ${ctrlSap.count} lines, ${fmt(ctrlSap.amount)} (column "${ctrlSap.column}").`
      : `SAP control total mismatch: file has ${ctrlSap.count} lines / ${fmt(ctrlSap.amount)}, report has ${model.lines.length} lines / ${fmt(t.totalA)}. Some SAP lines may be missing or duplicated — review before use.` });
  } else out.push({ ok: false, text: 'Couldn\'t find an "Amount" column in the SAP file to compute a control total.' });
  if (ctrlBank) {
    const ok = close(ctrlBank.amount, t.totalB);
    out.push({ ok, text: ok
      ? `Bank control total agrees: ${ctrlBank.count} credits, ${fmt(ctrlBank.amount)} (column "${ctrlBank.column}").`
      : `Bank control total mismatch: statement credits total ${fmt(ctrlBank.amount)} (${ctrlBank.count} entries), report has ${fmt(t.totalB)}. Some bank credits may be missing or duplicated — review before use.` });
  } else out.push({ ok: false, text: 'Couldn\'t find a "Deposit Amt" column in the bank file to compute a control total.' });

  const groupSum = r2(model.agree.concat(model.differ).reduce((s, m) => s + m.sap_amount, 0) + t.onlyASum);
  if (!close(groupSum, t.totalA)) {
    out.push({ ok: false, text: `Internal check: matched SAP amounts + only-in-A (${fmt(groupSum)}) don't equal the SAP line detail total (${fmt(t.totalA)}).` });
  }
  if (Math.abs(t.unexplained) >= 0.01) {
    out.push({ ok: false, text: `Unexplained balance of ${fmt(t.unexplained)} — review the detail sheets.` });
  }
  const docs = model.lines.map((l) => String(l.doc_no));
  const dup = docs.filter((d, i) => d && docs.indexOf(d) !== i);
  if (dup.length) out.push({ ok: false, text: `SAP document(s) listed more than once in line detail: ${[...new Set(dup)].join(', ')}.` });
  return out;
}

// ------------------------------------------------------------------
// Sheet definitions (shared by the on-screen preview and the Excel writer)
// t: text | num | date | int | ref | wrap
// ------------------------------------------------------------------
const MATCHED_COLS = [
  { h: 'Ref Type', k: 'ref_type', w: 9 },
  { h: 'Ref No. (normalised)', k: 'ref_no', w: 12, t: 'ref' },
  { h: 'SAP Assignment', k: 'sap_assignment', w: 16 },
  { h: 'SAP Document No(s)', k: 'sap_doc_nos', w: 26 },
  { h: 'SAP Lines', k: 'sap_lines', w: 7, t: 'int' },
  { h: 'SAP Posting Date(s)', k: 'sap_posting_dates', w: 14 },
  { h: 'SAP Bank (Text)', k: 'sap_bank_text', w: 22 },
  { h: 'SAP Customer / Offset A/c', k: 'sap_customer', w: 18 },
  { h: 'SAP Amount (File A)', k: 'sap_amount', w: 17, t: 'num', total: true },
  { h: 'Bank Txn Date', k: 'bank_txn_date', w: 12, t: 'date' },
  { h: 'Bank Transaction Details', k: 'bank_details', w: 52 },
  { h: 'Deposit Amt (File B)', k: 'bank_deposit', w: 17, t: 'num', total: true },
  { h: 'Difference (A - B)', k: 'difference', w: 15, t: 'num', total: true },
  { h: 'Date Check', k: 'date_check', w: 36 },
  { h: 'Observation', k: 'observation', w: 60, t: 'wrap' },
];

export function sheetDefs(model) {
  const short = model.sapShortName;
  const bankShort = model.bankFileName || 'Bank statement';
  const sheetA = `Only in ${short} (A)`.slice(0, 31);
  return [
    { id: 'summary', name: 'Summary', summary: true },
    { id: 'agree', name: 'Matched - Amount Agree', title: 'Matched records - amounts agree',
      sub: 'One row per bank credit; SAP lines with the same reference are combined.', cols: MATCHED_COLS, rows: model.agree, totals: true },
    { id: 'differ', name: 'Matched - Amount Differ', title: 'Matched records - amounts differ',
      sub: 'Same payment reference in both files but different amounts. See Observation for the cause and the entry needed.', cols: MATCHED_COLS, rows: model.differ, totals: true },
    { id: 'onlyA', name: sheetA, title: `Records only in ${model.sapFileName || short} (File A)`,
      sub: 'SAP receipts with no matching deposit in the bank statement.', totals: true, rows: model.onlyA, cols: [
        { h: 'SAP Document No', k: 'doc_no', w: 16 },
        { h: 'Document Type', k: 'doc_type', w: 10 },
        { h: 'Document Date', k: 'doc_date', w: 13, t: 'date' },
        { h: 'Posting Date', k: 'posting_date', w: 13, t: 'date' },
        { h: 'Assignment', k: 'assignment', w: 16 },
        { h: 'Ref Type', k: 'ref_type', w: 9 },
        { h: 'Ref No.', k: 'ref_no', w: 10, t: 'ref' },
        { h: 'SAP Bank (Text)', k: 'sap_bank_text', w: 20 },
        { h: 'Customer / Offset A/c', k: 'customer', w: 18 },
        { h: 'Amount (File A)', k: 'amount', w: 16, t: 'num', total: true },
        { h: 'Observation', k: 'observation', w: 80, t: 'wrap' },
      ] },
    { id: 'onlyB', name: 'Only in Bank Stmt (B)', title: `Records only in ${bankShort} (File B)`,
      sub: 'Bank credits with no matching SAP receipt.', totals: true, rows: model.onlyB, cols: [
        { h: 'Bank Txn Date', k: 'txn_date', w: 13, t: 'date' },
        { h: 'Transaction Details', k: 'details', w: 55 },
        { h: 'Ref Type', k: 'ref_type', w: 9 },
        { h: 'Ref No.', k: 'ref_no', w: 12, t: 'ref' },
        { h: 'Deposit Amt (File B)', k: 'deposit', w: 18, t: 'num', total: true },
        { h: 'Observation', k: 'observation', w: 70, t: 'wrap' },
      ] },
    { id: 'lines', name: 'SAP Line Detail', title: 'All SAP lines (File A) with matched bank entry',
      sub: 'Shows how split SAP lines roll up to a single bank credit.', totals: true, rows: model.lines, cols: [
        { h: 'SAP Document No', k: 'doc_no', w: 16 },
        { h: 'Posting Date', k: 'posting_date', w: 13, t: 'date' },
        { h: 'Assignment', k: 'assignment', w: 16 },
        { h: 'SAP Bank (Text)', k: 'sap_bank_text', w: 22 },
        { h: 'Amount (File A)', k: 'amount', w: 16, t: 'num', total: true },
        { h: 'Bank Txn Date', k: 'bank_txn_date', w: 13, t: 'date' },
        { h: 'Bank Transaction Details', k: 'bank_details', w: 52 },
        { h: 'Bank Deposit Amt (whole credit)', k: 'bank_deposit_whole', w: 18, t: 'num', blankZero: true },
        { h: 'Status', k: 'status', w: 24 },
      ] },
  ];
}

export const columnTotal = (rows, key) => sum(rows, key);

// ------------------------------------------------------------------
// Excel writer -- keeps the accounts team's Reconciliation_Report.xlsx
// styling, not the app's theme, exactly as the original tool did.
// ------------------------------------------------------------------
const NAVY = 'FF1F4E78';
const GREY = 'FF595959';
const LIGHT = 'FFDDEBF7';
const NUM_FMT = '#,##,##0.00;[Red]-#,##,##0.00';
const thin = { style: 'thin', color: { argb: 'FFBFBFBF' } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };

function toExcelDate(s) {
  const m = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(String(s || '').trim());
  return m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])) : null;
}

function cellOut(v, col) {
  const { t } = col;
  if (t === 'num') { if (col.blankZero && !Number(v)) return null; return r2(v); }
  if (t === 'int') return Number(v) || 0;
  if (t === 'date') { if (isBlank(v)) return null; return toExcelDate(v) || String(v); }
  if (t === 'ref') { const s = String(v ?? ''); return /^\d{1,15}$/.test(s) ? Number(s) : s; }
  return isBlank(v) ? '' : String(v);
}

function headerBlock(ws, title, sub) {
  ws.getCell('A1').value = title;
  ws.getCell('A1').font = { bold: true, size: 14, color: { argb: NAVY } };
  ws.getCell('A2').value = sub;
  ws.getCell('A2').font = { color: { argb: GREY } };
}

function addTableSheet(wb, def) {
  const ws = wb.addWorksheet(def.name, { views: [{ state: 'frozen', ySplit: 4 }] });
  def.cols.forEach((c, i) => { ws.getColumn(i + 1).width = c.w; });
  headerBlock(ws, def.title, def.sub);
  const hr = ws.getRow(4);
  def.cols.forEach((c, i) => {
    const cell = hr.getCell(i + 1);
    cell.value = c.h;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = BORDER;
  });
  if (!def.rows.length) { ws.getCell('A5').value = 'No records'; return; }
  def.rows.forEach((row, ri) => {
    const xr = ws.getRow(5 + ri);
    def.cols.forEach((c, i) => {
      const cell = xr.getCell(i + 1);
      cell.value = cellOut(row[c.k], c);
      cell.border = BORDER;
      cell.alignment = { vertical: 'top', wrapText: c.t === 'wrap' };
      if (c.t === 'num') cell.numFmt = NUM_FMT;
      if (c.t === 'date' && cell.value instanceof Date) cell.numFmt = 'DD-MM-YYYY';
    });
  });
  if (def.totals) {
    const tr = ws.getRow(5 + def.rows.length);
    def.cols.forEach((c, i) => {
      const cell = tr.getCell(i + 1);
      if (i === 0) cell.value = 'Total';
      if (c.total) { cell.value = sum(def.rows, c.k); cell.numFmt = NUM_FMT; }
      cell.font = { bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: LIGHT } };
      cell.border = BORDER;
    });
  }
}

function addSummarySheet(wb, model) {
  const ws = wb.addWorksheet('Summary');
  ws.getColumn(1).width = 58;
  ws.getColumn(2).width = 10;
  ws.getColumn(3).width = 20;
  headerBlock(ws, model.title, model.subtitle);
  const hr = ws.getRow(4);
  ['Item', 'Count', 'Amount (INR)'].forEach((h, i) => {
    const c = hr.getCell(i + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    c.border = BORDER;
  });
  let r = 5;
  for (const s of model.summary) {
    const row = ws.getRow(r++);
    if (s.type === 'section') {
      row.getCell(1).value = s.label;
      row.getCell(1).font = { bold: true, color: { argb: NAVY } };
      continue;
    }
    row.getCell(1).value = s.label;
    if (s.count !== undefined) row.getCell(2).value = s.count;
    row.getCell(3).value = s.amount;
    row.getCell(3).numFmt = NUM_FMT;
    [1, 2, 3].forEach((i) => { row.getCell(i).border = BORDER; });
    if (s.label === 'Unexplained balance') [1, 2, 3].forEach((i) => { row.getCell(i).font = { bold: true }; });
  }
  r++;
  ws.getRow(r++).getCell(1).value = 'Matching logic';
  ws.getRow(r - 1).getCell(1).font = { bold: true, color: { argb: NAVY } };
  model.logic.forEach((l, i) => { ws.getRow(r++).getCell(1).value = `${i + 1}. ${l}`; });
}

export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** Builds and downloads Reconciliation_Report_<name>_<date>.xlsx. */
export async function downloadReconciliationWorkbook(model) {
  // Imported lazily, as in ageingExcel.js: ExcelJS is large and only needed here.
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'NEO CRM · BRS Automation';
  wb.created = new Date();
  for (const def of sheetDefs(model)) {
    if (def.summary) addSummarySheet(wb, model); else addTableSheet(wb, def);
  }
  const buf = await wb.xlsx.writeBuffer();
  const safe = model.sapShortName.replace(/[^\w\- ]+/g, '').trim() || 'Report';
  downloadBlob(
    new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `Reconciliation_Report_${safe}_${new Date().toISOString().slice(0, 10)}.xlsx`,
  );
}

// ------------------------------------------------------------------
// Prompt helpers shared by the Reconcile page and the Prompt Library
// ------------------------------------------------------------------
export const ALL = '__all__';
export const LAST_PROMPT_KEY = 'brs.lastPrompt';

export const uniqueValues = (prompts, field) => [...new Set(prompts.map((p) => p[field]).filter(Boolean))].sort();

export const matchPrompt = (p, q, project, bank) =>
  (project === ALL || p.project === project) && (bank === ALL || p.bank === bank)
  && (!q || [p.name, p.project, p.bank, p.description, p.text].join(' ').toLowerCase().includes(q));

/** Picks the prompt whose project / bank best matches the uploaded files. */
export function bestPromptFor(prompts, files) {
  const names = [files.bank?.name, files.sap?.name].filter(Boolean).join(' ').toLowerCase().replace(/[_\-.]+/g, ' ');
  const text = `${names} ${files.bank ? sheetsToText(files.bank.sheets).slice(0, 3000).toLowerCase() : ''}`;
  let best = null;
  let bestScore = 0;
  for (const p of prompts) {
    let s = 0;
    const pj = (p.project || '').toLowerCase().replace(/^the\s+/, '');
    const bk = (p.bank || '').toLowerCase().replace(/\s*bank\s*/, ' ').trim();
    if (pj && pj !== 'all projects' && names.includes(pj)) s += 2;
    if (bk && bk !== 'any' && new RegExp(`\\b${bk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text)) s += 1;
    if (s > bestScore) { best = p; bestScore = s; }
  }
  return best;
}
