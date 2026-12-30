/*
 * ageingExcel.js
 * -----------------------------------------------------------------------
 * Writes the SC Collection workbook, ported from the standalone tool's
 * download handler. The Excel formatting here is the house format the
 * Collections team already works with -- the fonts, fills and column widths
 * are theirs, not the app's design system, so they are intentionally NOT
 * mapped onto the dashboard's theme tokens.
 *
 * The Summary sheet's cells are FORMULAS pointing at the per-project sheets
 * rather than copied numbers. That is what makes the workbook interlinked:
 * correcting a figure on a project sheet updates the summary, and a reader
 * can trace any summary number back to the rows behind it.
 * -----------------------------------------------------------------------
 */
import { remarkKey, visibleLabels } from './ageing';

const CRIT_LIMIT = 1000000;

/** 1-based column index to an Excel column letter (1 -> A, 27 -> AA). */
function colLetter(n) {
  let s = '';
  let num = n;
  while (num > 0) {
    const r = (num - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    num = Math.floor((num - 1) / 26);
  }
  return s;
}

/** Quotes a sheet name for use inside a formula. */
const quoteSheet = (name) => `'${String(name).replace(/'/g, "''")}'`;

/**
 * Builds and downloads the workbook.
 *
 * @param projects [{ label, sheetName, report, remarks }]
 * @param buckets  the active bucket definitions
 * @param showOther whether the implicit "Other" column is in play
 * @param asOfDate the ageing date, as the yyyy-mm-dd string from the input
 * @returns the filename written
 */
export async function downloadAgeingWorkbook(projects, buckets, showOther, asOfDate) {
  // Imported lazily rather than at module scope. ExcelJS is by far the
  // heaviest dependency in the app and it is used by exactly one button, so
  // keeping it out of the initial bundle means the dashboard -- which is what
  // most people open the app for -- does not pay for it.
  const { default: ExcelJS } = await import('exceljs');

  const labels = visibleLabels(buckets, showOther);
  const nb = labels.length;

  const wb = new ExcelJS.Workbook();
  const thin = { style: 'thin', color: { argb: 'FF000000' } };
  const allBorders = { top: thin, left: thin, bottom: thin, right: thin };
  const hdrFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E1F2' } };
  const sumFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDAE9F8' } };
  const whiteFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
  const hdrFont = { name: 'Arial', size: 10, bold: true };
  const dataFont = { name: 'Aptos Narrow', size: 11 };
  const remFont = { name: 'Garamond', size: 10, bold: true };

  // ---------- Sheet 1: Summary, in Rs lakhs, formula-linked ----------
  const sm = wb.addWorksheet('Summary');
  sm.columns = [{ width: 21.5 }, ...labels.map(() => ({ width: 14.5 })), { width: 15.7 }, { width: 11.7 }];

  const headerRow = sm.addRow(['Project/File (Rs in lakhs)', ...labels, 'Total', 'Cancellation ']);
  headerRow.height = 35;
  headerRow.eachCell((c) => {
    c.fill = sumFill;
    c.font = { name: 'Calibri', size: 11, bold: true };
    c.border = allBorders;
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });

  projects.forEach((pr, i) => {
    const gtRow = pr.report.length + 2; // grand total row on the project sheet
    const sref = quoteSheet(pr.sheetName);
    const row = sm.addRow([pr.label.toUpperCase(), ...new Array(nb + 2).fill(null)]);
    row.height = 35;
    // Summary col (2+j) <- project sheet col (4+j): buckets, then Total.
    for (let j = 0; j <= nb; j += 1) {
      sm.getCell(`${colLetter(2 + j)}${i + 2}`).value = {
        formula: `+${sref}!${colLetter(4 + j)}${gtRow}/10^5`,
      };
    }
    row.eachCell({ includeEmpty: true }, (c, colN) => {
      if (colN > nb + 3) return;
      c.border = allBorders;
      c.font = { name: 'Calibri', size: 11 };
      c.fill = whiteFill;
      if (colN === 1) {
        c.alignment = { vertical: 'middle' };
      } else {
        c.numFmt = '0.0';
        c.alignment = { horizontal: 'right', vertical: 'middle' };
      }
    });
  });

  const totalRowNum = projects.length + 2;
  const totalRow = sm.addRow(['Total', ...new Array(nb + 2).fill(null)]);
  totalRow.height = 56;
  for (let j = 2; j <= nb + 3; j += 1) {
    sm.getCell(`${colLetter(j)}${totalRowNum}`).value = {
      formula: `SUM(${colLetter(j)}2:${colLetter(j)}${totalRowNum - 1})`,
    };
  }
  totalRow.eachCell({ includeEmpty: true }, (c, colN) => {
    if (colN > nb + 3) return;
    c.fill = sumFill;
    c.font = { name: 'Calibri', size: 11, bold: true };
    c.border = allBorders;
    if (colN > 1) {
      c.numFmt = '0.0';
      c.alignment = { horizontal: 'right', vertical: 'middle' };
    } else {
      c.alignment = { vertical: 'middle' };
    }
  });

  // ---------- One sheet per project ----------
  projects.forEach((pr) => {
    const ws = wb.addWorksheet(pr.sheetName || 'Project');
    ws.columns = [
      { width: 6.4 }, { width: 11.1 }, { width: 26.9 },
      ...labels.map(() => ({ width: 13.5 })),
      { width: 16.4 }, { width: 32.6 },
    ];

    const hr = ws.addRow(['Sl. No.', 'Assignment', 'Customer Name', ...labels, 'Total Due Amount', 'CSD Remarks (For Due above 0 day)']);
    hr.height = 22;
    hr.eachCell((cell) => {
      cell.fill = hdrFill;
      cell.font = hdrFont;
      cell.border = allBorders;
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    });

    // Blank rather than 0 for an empty bucket: a grid of zeros hides the
    // handful of cells that actually carry a due.
    const cellValue = (x) => (x && Math.abs(x) >= 0.005 ? x : null);
    const critFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFBE4DE' } };
    const critFont = { name: 'Aptos Narrow', size: 11, color: { argb: 'FF8A3226' } };
    const totalCol = 4 + nb;
    const remCol = totalCol + 1;

    pr.report.forEach((r, i) => {
      const crit = (r.std.d6190 + r.std.d91) > CRIT_LIMIT;
      const values = [
        i + 1, r.assign, r.cust,
        ...labels.map((_, bi) => cellValue(r.b[bi])),
        r.total,
        pr.remarks[remarkKey(r)] || null,
      ];
      const row = ws.addRow(values);
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        if (col > remCol) return;
        cell.border = allBorders;
        cell.font = crit ? critFont : dataFont;
        cell.alignment = { vertical: 'top' };
        if (crit) cell.fill = critFill;
        if (col === 1) cell.alignment = { horizontal: 'center', vertical: 'top' };
        if (col >= 4 && col <= totalCol) cell.numFmt = '0';
        if (col === remCol) {
          cell.font = crit
            ? { name: 'Garamond', size: 10, bold: true, color: { argb: 'FF8A3226' } }
            : remFont;
          cell.alignment = { horizontal: 'left', vertical: 'top', wrapText: true };
        }
      });
    });

    const first = 2;
    const last = 1 + pr.report.length;
    const tRow = last + 1;
    const gr = ws.addRow([null, 'Grand Total', ...new Array(nb + 2).fill(null)]);
    for (let c = 4; c <= totalCol; c += 1) {
      ws.getCell(`${colLetter(c)}${tRow}`).value = {
        formula: `SUM(${colLetter(c)}${first}:${colLetter(c)}${last})`,
      };
    }
    gr.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      if (colNumber > remCol) return;
      cell.fill = hdrFill;
      cell.font = hdrFont;
      cell.border = allBorders;
      cell.alignment = { vertical: 'top' };
      if (colNumber >= 4 && colNumber <= totalCol) cell.numFmt = '0';
    });
  });

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const tag = projects.length === 1
    ? projects[0].sheetName.replace(/[^A-Za-z0-9]+/g, '_')
    : `${projects.length}projects`;
  const filename = `SC_Collection_${tag}_${asOfDate}.xlsx`;

  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);

  return filename;
}
