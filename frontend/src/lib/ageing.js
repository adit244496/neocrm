/*
 * ageing.js
 * -----------------------------------------------------------------------
 * The Collection Ageing Builder's engine, ported from the standalone
 * collection_ageing_tool_Parameters.html. Pure functions, no DOM, no
 * network: this tool stores nothing server-side by design -- a workbook is
 * read, a report is built, an Excel file is downloaded, and nothing is kept.
 *
 * The method, unchanged:
 *   1. Line items are grouped by UNIT + CUSTOMER, so a resold or cancelled
 *      unit keeps each customer's ledger separate.
 *   2. Every item -- demands positive, receipts negative -- is aged by its
 *      OWN Net Due Date against the as-of date.
 *   3. Where the export carries Document Number and Invoice Reference, a
 *      receipt is aged at its referenced demand's due date, which is exact
 *      SAP matching rather than an approximation.
 *   4. Receipt surpluses settle the NEWEST dues first, so old unpaid
 *      shortfalls (TDS differences and the like) stay in their original
 *      bucket instead of being quietly cleared by a later payment.
 * -----------------------------------------------------------------------
 */

/** Overdue beyond 60 days exceeding Rs 10 lakh. */
export const CRIT_LIMIT = 1000000;

/** Ledgers netting at or below this are not worth listing. */
export const MIN_DUE = 0.5;

export function defaultBuckets() {
  return [
    { type: 'notdue' },
    { type: 'range', min: 0, max: 30 },
    { type: 'range', min: 31, max: 60 },
    { type: 'range', min: 61, max: 90 },
    { type: 'above', min: 91 },
  ];
}

/** The fixed set behind the 91+ KPI and the critical flag.
 *
 * Deliberately separate from the user's buckets: those two indicators have
 * to stay comparable between projects and across sessions, so reshaping the
 * report's columns must not change what counts as critical. */
export const STD_BUCKETS = defaultBuckets();

export function bucketLabel(b) {
  if (b.type === 'notdue') return 'Not due';
  if (b.type === 'range') return `Due ${b.min}-${b.max}`;
  if (b.type === 'above') return `Due ${b.min} and above`;
  return `Due ${b.max} and below`;
}

/** Sort key placing "not due" first and the oldest bucket last. */
function bucketRank(b) {
  if (b.type === 'notdue') return -1e15;
  if (b.type === 'below') return -0.5;
  return b.min;
}

export function bucketMatches(b, days) {
  if (b.type === 'notdue') return days < 0;
  if (days < 0) return false;
  if (b.type === 'range') return days >= b.min && days <= b.max;
  if (b.type === 'above') return days >= b.min;
  return days <= b.max;
}

/** Newest-to-oldest, which is the order the settlement step below relies on. */
export function sortBuckets(buckets) {
  return [...buckets].sort((a, b) => {
    const d = bucketRank(a) - bucketRank(b);
    if (d) return d;
    return (a.max == null ? 1e15 : a.max) - (b.max == null ? 1e15 : b.max);
  });
}

export function bucketsEqual(a, b) {
  return a.type === b.type && a.min === b.min && a.max === b.max;
}

// --------------------------------------------------------------------------
// Reading a workbook
// --------------------------------------------------------------------------

export function toNumber(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = parseFloat(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

/** Parses the date formats these exports actually use, as UTC midnight. */
export function toDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()));
  }
  if (typeof v === 'number') {
    // Excel serial date: days since 1899-12-30.
    const d = new Date(Math.round((v - 25569) * 86400 * 1000));
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (m) {
    let yy = +m[3];
    if (yy < 100) yy += 2000;
    return new Date(Date.UTC(yy, +m[2] - 1, +m[1]));
  }
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const p = new Date(s);
  return Number.isNaN(p.getTime()) ? null : new Date(Date.UTC(p.getFullYear(), p.getMonth(), p.getDate()));
}

function normHeader(v) {
  return String(v == null ? '' : v).toLowerCase().replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim();
}

/*
 * Header recognisers: [score, test]. A higher score is a stronger match, so
 * "Amount in local currency" beats a bare "Amount" when both are present.
 */
const ROLES = {
  assign: {
    label: 'Unit / Assignment',
    required: true,
    tests: [
      [3, (h) => h === 'assignment'],
      [2, (h) => h.indexOf('assignment') > -1],
      [2, (h) => /^(unit|flat|apartment|apt)\s*(no|number|code|id)?$/.test(h)],
    ],
  },
  amt: {
    label: 'Amount',
    required: true,
    tests: [
      [3, (h) => h.indexOf('amount') > -1 && (h.indexOf('local') > -1 || h.indexOf('loc cur') > -1 || /\blc\b/.test(h))],
      [2, (h) => (h === 'amount' || h === 'amt' || h.indexOf('amount') > -1 || h.indexOf('amt in') > -1)
        && h.indexOf('doc') === -1 && h.indexOf('tax') === -1],
    ],
  },
  due: {
    label: 'Net Due Date',
    required: true,
    tests: [
      [3, (h) => h.indexOf('net due') > -1 && h.indexOf('symbol') === -1],
      [2, (h) => h.indexOf('due date') > -1 && h.indexOf('symbol') === -1],
      [1, (h) => h.indexOf('baseline') > -1 && h.indexOf('date') > -1],
    ],
  },
  cust: {
    label: 'Customer Name',
    required: false,
    tests: [
      [3, (h) => h.indexOf('customer') > -1 && h.indexOf('no') !== 0],
      [1, (h) => h === 'name' || h.indexOf('name of') > -1 || h.indexOf('party') > -1 || h.indexOf('buyer') > -1],
    ],
  },
  docno: {
    label: 'Document Number',
    required: false,
    tests: [
      [3, (h) => h === 'document number' || h === 'doc number' || h === 'document no' || h === 'doc no'],
      [1, (h) => h.indexOf('document') > -1 && (h.indexOf('number') > -1 || / no$/.test(h))
        && h.indexOf('clearing') === -1 && h.indexOf('type') === -1 && h.indexOf('date') === -1],
    ],
  },
  invref: {
    label: 'Invoice Reference',
    required: false,
    tests: [
      [3, (h) => (h.indexOf('invoice') > -1 && h.indexOf('ref') > -1) || h === 'rebzg'],
      [2, (h) => h === 'inv ref' || h === 'reference document' || h === 'ref document'],
    ],
  },
};

function roleScore(role, h) {
  if (!h) return 0;
  for (const [score, test] of ROLES[role].tests) {
    if (test(h)) return score;
  }
  return 0;
}

function normDoc(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return String(Math.round(v));
  return String(v).trim();
}

/**
 * Finds the data in a workbook whatever its layout.
 *
 * Every sheet is scanned, and the first 30 rows of each are tried as a
 * header row. That is what lets the tool accept an export with a title
 * block, a logo, merged cells or a summary above the table -- which is what
 * SAP exports look like once someone has opened them in Excel. The
 * candidate with the strongest header match AND the most usable data rows
 * underneath wins.
 *
 * @param workbook a SheetJS workbook (read with { cellDates: true })
 * @param sheetToJson a (worksheet) => rows[][] reader, injected so this
 *        module does not import SheetJS itself and stays testable
 */
export function extractRows(workbook, sheetToJson) {
  let best = null;
  let bestPartial = null;
  const sheetsScanned = [];

  workbook.SheetNames.forEach((sheetName) => {
    const ws = workbook.Sheets[sheetName];
    if (!ws || !ws['!ref']) return;
    const grid = sheetToJson(ws);
    if (!grid.length) return;
    sheetsScanned.push(sheetName);

    const scanRows = Math.min(30, grid.length);
    for (let r = 0; r < scanRows; r += 1) {
      const row = grid[r] || [];
      const col = {};
      const score = {};
      const names = {};
      Object.keys(ROLES).forEach((role) => { col[role] = -1; score[role] = 0; });

      for (let c = 0; c < row.length; c += 1) {
        const h = normHeader(row[c]);
        if (!h) continue;
        Object.keys(ROLES).forEach((role) => {
          const s = roleScore(role, h);
          if (s > score[role]) {
            score[role] = s;
            col[role] = c;
            names[role] = String(row[c]).trim();
          }
        });
      }

      const required = score.assign > 0 && score.amt > 0 && score.due > 0;
      if (!required) {
        const partial = (score.assign > 0 ? 1 : 0) + (score.amt > 0 ? 1 : 0) + (score.due > 0 ? 1 : 0);
        if (partial > 0 && (!bestPartial || partial > bestPartial.count)) {
          bestPartial = { count: partial, sheet: sheetName, score, names };
        }
        continue;
      }

      let valid = 0;
      let withDate = 0;
      let dateOk = 0;
      for (let r2 = r + 1; r2 < grid.length; r2 += 1) {
        const g = grid[r2] || [];
        const a = g[col.assign];
        if (a == null || String(a).trim() === '') continue;
        if (/total/i.test(String(a))) continue; // subtotal / grand-total rows
        if (toNumber(g[col.amt]) === null) continue;
        valid += 1;
        if (g[col.due] != null && g[col.due] !== '') {
          withDate += 1;
          if (toDate(g[col.due])) dateOk += 1;
        }
      }
      if (valid === 0) continue;

      // Header strength dominates; row count only breaks ties between
      // equally well-matched candidates.
      const quality = (score.assign + score.amt + score.due + score.cust) * 100000 + valid;
      if (!best || quality > best.quality) {
        best = { quality, sheet: sheetName, headerRow: r, grid, col, score, names, valid, withDate, dateOk };
      }
    }
  });

  if (!best) {
    let msg = 'Auto-scan could not find the required columns in this file.';
    if (bestPartial) {
      const missing = [];
      const found = [];
      ['assign', 'amt', 'due'].forEach((role) => {
        if (bestPartial.score[role] > 0) {
          found.push(`${ROLES[role].label} → "${bestPartial.names[role]}" (sheet "${bestPartial.sheet}")`);
        } else {
          missing.push(ROLES[role].label);
        }
      });
      msg = `Missing required column(s): ${missing.join(', ')}.${found.length ? ` Detected so far: ${found.join('; ')}.` : ''}`;
    } else {
      msg = 'Missing required columns: Unit / Assignment, Amount, Net Due Date.';
    }
    msg += ` Sheets scanned: ${sheetsScanned.join(', ') || 'none'}. The file must contain a unit/assignment `
      + 'column, an amount column and a net due date column (any layout or sheet is fine).';
    throw new Error(msg);
  }

  // Dates were found but mostly unreadable -- better to refuse than to age
  // a whole project against dates that silently became null.
  if (best.withDate > 0 && best.dateOk / best.withDate < 0.7) {
    throw new Error(`Found the due-date column "${best.names.due}" on sheet "${best.sheet}", but most of its values `
      + `could not be read as dates (${best.dateOk} of ${best.withDate} readable). Please check the date format in that column.`);
  }
  if (best.withDate === 0) {
    throw new Error(`The due-date column "${best.names.due}" on sheet "${best.sheet}" is empty — ageing cannot be computed without due dates.`);
  }

  const rows = [];
  const units = {};
  for (let r = best.headerRow + 1; r < best.grid.length; r += 1) {
    const g = best.grid[r] || [];
    let assign = g[best.col.assign];
    if (assign == null || String(assign).trim() === '') continue;
    assign = String(assign).trim();
    if (/total/i.test(assign)) continue;
    const amt = toNumber(g[best.col.amt]);
    if (amt === null) continue;
    rows.push({
      assign,
      cust: best.col.cust > -1 && g[best.col.cust] != null ? String(g[best.col.cust]).trim() : '',
      due: toDate(g[best.col.due]),
      amt,
      docno: best.col.docno > -1 ? normDoc(g[best.col.docno]) : null,
      ref: best.col.invref > -1 ? normDoc(g[best.col.invref]) : null,
    });
    units[assign] = 1;
  }
  if (!rows.length) {
    throw new Error(`Header found on sheet "${best.sheet}" but no usable data rows underneath it.`);
  }

  // The project code is the alphabetic prefix of the first unit, e.g.
  // "URV0302D" -> "URV". That becomes the Excel sheet name.
  const prefix = rows[0].assign.match(/^[A-Za-z]+/);
  return {
    rows,
    units: Object.keys(units).length,
    project: prefix ? prefix[0].toUpperCase() : 'PROJECT',
    mapping: {
      sheet: best.sheet,
      headerRow: best.headerRow + 1,
      names: best.names,
      custFound: best.score.cust > 0,
      refFound: best.score.invref > 0 && best.score.docno > 0,
    },
  };
}

// --------------------------------------------------------------------------
// Ageing
// --------------------------------------------------------------------------

/**
 * Buckets one ledger's items, then settles receipt surpluses.
 *
 * `defs` must be newest-first (sortBuckets guarantees it); the extra slot at
 * the end is "Other", for a day count that matches no bucket the user has
 * defined, and it is treated as the oldest.
 */
export function bucketizePooled(items, defs, refDue, asof) {
  const n = defs.length;
  const arr = new Array(n + 1).fill(0);

  items.forEach((it) => {
    let due = it.due;
    // A receipt with an invoice reference belongs at the age of the demand
    // it paid, not the age of the payment.
    if (it.amt < 0 && it.ref && refDue[it.ref]) due = refDue[it.ref];
    const days = due ? Math.floor((asof.getTime() - due.getTime()) / 86400000) : 1e9;
    let idx = -1;
    for (let i = 0; i < n; i += 1) {
      if (bucketMatches(defs[i], days)) { idx = i; break; } // first match wins
    }
    if (idx < 0) idx = n;
    arr[idx] += it.amt;
  });

  // Receipt surpluses settle the NEWEST dues first, so an old unpaid
  // shortfall is not cancelled by a recent payment that was never meant for
  // it. No column can end up negative, and the total is unaffected.
  let pool = 0;
  for (let i = 0; i <= n; i += 1) {
    if (arr[i] < 0) { pool += -arr[i]; arr[i] = 0; }
  }
  for (let i = 0; i <= n && pool > 0; i += 1) {
    const take = Math.min(arr[i], pool);
    arr[i] -= take;
    pool -= take;
  }
  return arr;
}

/** The ageing report for one project's line items. */
export function compute(rows, asof, buckets) {
  // The customer a unit mostly belongs to, used for line items whose
  // customer cell is blank.
  const counts = {};
  rows.forEach((r) => {
    if (!r.cust) return;
    const c = counts[r.assign] || (counts[r.assign] = {});
    c[r.cust] = (c[r.cust] || 0) + 1;
  });
  const dominant = {};
  Object.keys(counts).forEach((assign) => {
    let best = null;
    Object.keys(counts[assign]).forEach((cust) => {
      if (best === null || counts[assign][cust] > counts[assign][best]) best = cust;
    });
    dominant[assign] = best;
  });

  const byLedger = {};
  rows.forEach((r) => {
    const cust = r.cust || dominant[r.assign] || '';
    const key = `${r.assign}\u0000${cust}`;
    if (!byLedger[key]) byLedger[key] = { assign: r.assign, cust, items: [] };
    byLedger[key].items.push(r);
  });

  const out = [];
  Object.values(byLedger).forEach((group) => {
    const refDue = {};
    group.items.forEach((it) => {
      if (it.amt > 0 && it.docno && it.due) refDue[it.docno] = it.due;
    });
    const b = bucketizePooled(group.items, buckets, refDue, asof);
    const std = bucketizePooled(group.items, STD_BUCKETS, refDue, asof);
    const total = b.reduce((sum, v) => sum + v, 0);
    if (total > MIN_DUE) {
      out.push({ assign: group.assign, cust: group.cust, b, std: { d6190: std[3], d91: std[4] }, total });
    }
  });

  return out.sort((x, y) => y.total - x.total);
}

export function isCritical(row) {
  return (row.std.d6190 + row.std.d91) > CRIT_LIMIT;
}

/** Column headings for the current bucket set, plus "Other" when needed. */
export function visibleLabels(buckets, showOther) {
  const labels = buckets.map(bucketLabel);
  if (showOther) labels.push('Other');
  return labels;
}

/** Totals row for a project's report. */
export function grandTotal(report, bucketCount) {
  const arr = new Array(bucketCount + 1).fill(0);
  const gt = { arr, total: 0, d91: 0, d6190: 0 };
  report.forEach((r) => {
    for (let i = 0; i <= bucketCount; i += 1) arr[i] += r.b[i] || 0;
    gt.total += r.total;
    gt.d91 += r.std.d91;
    gt.d6190 += r.std.d6190;
  });
  return gt;
}

/** True when any ledger has value in the implicit "Other" slot. */
export function needsOtherColumn(reports, bucketCount) {
  return reports.some((report) => report.some((r) => (r.b[bucketCount] || 0) > 0.005));
}

export const remarkKey = (row) => `${row.assign}||${row.cust}`;
