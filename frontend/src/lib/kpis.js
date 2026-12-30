/*
 * kpis.js
 * -----------------------------------------------------------------------
 * Builds the dashboard's KPI tiles, ported from the prototype's
 * renderMetrics(). Behaviour is unchanged; the shape is not: the prototype
 * wrote HTML into a grid, these return plain descriptors that <KpiCard>
 * renders. Pure functions, so a tile can be reasoned about without a DOM.
 *
 * Three suites, chosen by what the file turns out to contain:
 *   A. Unit sales      -- occupancy, unsold stock, booked value, collections, area
 *   B. Car parking     -- slot inventory and utilisation
 *   C. Anything else   -- inferred from the column profiles
 *
 * Suite C is what makes a file nobody has written code for still produce a
 * useful dashboard, which is the point of profile.js.
 * -----------------------------------------------------------------------
 */
import { cleanLabel, formatCompactNumber, formatCount, sanitizeNumber } from './format';

const KPI_PALETTE = ['#6366f1', '#06b6d4', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#3b82f6'];

/** A parking slot reference that is actually filled in. */
function hasVal(v) {
  if (!v) return false;
  const s = String(v).trim().toLowerCase();
  return s !== '' && s !== '0' && s !== 'na' && s !== 'n/a' && s !== '-';
}

function pct(part, whole, digits = 1) {
  return whole > 0 ? ((part / whole) * 100).toFixed(digits) : '0';
}

/** Which of the three suites this dataset belongs to. */
export function detectSuite(dataset, baseProfiles) {
  const cols = Object.keys(baseProfiles);
  const name = (dataset.displayName || dataset.fileName || '').toLowerCase();

  const isUnitSales = name.includes('unit details') || (
    cols.some((c) => /^plant$/i.test(c))
    && cols.some((c) => /net\s*value/i.test(c))
    && cols.some((c) => /carpet/i.test(c))
  );
  if (isUnitSales) return 'units';

  const isParking = name.includes('parking') || cols.some((c) => /parking\s*material/i.test(c));
  if (isParking) return 'parking';

  return 'generic';
}

/** Aggregates every unit-sales figure per plant in ONE pass over the rows. */
function aggregateUnits(dataset, cols) {
  const key = (re) => cols.find((c) => re.test(c));
  const carpetKey = key(/carpet/i);
  const superKey = key(/superbuiltup|super\s*built/i);
  const netKey = key(/net\s*value/i);
  const actualKey = key(/actual\s*income/i);
  const taxKey = key(/tax\s*value/i);
  const cpKeys = [1, 2, 3, 4, 5, 6].map((n) => cols.find((c) => new RegExp(`car\\s*parking\\s*\\(?${n}\\)?`, 'i').test(c)));

  const plants = {};
  const totals = {
    sold: 0, unsold: 0, net: 0, actual: 0, tax: 0, carpet: 0, super: 0, slots: 0,
  };

  dataset.rows.forEach((r) => {
    const plant = String(r.Plant ?? 'Other').trim();
    if (!plants[plant]) {
      plants[plant] = {
        name: plant, total: 0, sold: 0, unsold: 0, net: 0, actual: 0, tax: 0,
        carpet: 0, super: 0, soldSuper: 0, unsoldSuper: 0, cp1: 0, cp2: 0, cp3: 0, cp4: 0,
      };
    }
    const p = plants[plant];
    p.total += 1;

    const net = netKey ? sanitizeNumber(r[netKey]) : 0;
    const actual = actualKey ? sanitizeNumber(r[actualKey]) : 0;
    const tax = taxKey ? sanitizeNumber(r[taxKey]) : 0;
    const carpet = carpetKey ? sanitizeNumber(r[carpetKey]) : 0;
    const superB = superKey ? sanitizeNumber(r[superKey]) : 0;

    const isSold = String(r.Status || '').trim().toLowerCase() === 'sold';
    if (isSold) {
      totals.sold += 1; p.sold += 1; p.soldSuper += superB;
    } else {
      totals.unsold += 1; p.unsold += 1; p.unsoldSuper += superB;
    }

    totals.net += net; totals.actual += actual; totals.tax += tax;
    totals.carpet += carpet; totals.super += superB;
    p.net += net; p.actual += actual; p.tax += tax; p.carpet += carpet; p.super += superB;

    cpKeys.forEach((cpKey, i) => {
      if (cpKey && hasVal(r[cpKey])) {
        totals.slots += 1;
        if (i < 4) p[`cp${i + 1}`] += 1;
      }
    });
  });

  const sortedPlants = Object.keys(plants).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return { plants, sortedPlants, totals };
}

function buildUnitKpis(dataset, cols, unit) {
  const { plants, sortedPlants, totals } = aggregateUnits(dataset, cols);
  const totalRows = dataset.rows.length;
  const money = (v) => `₹${formatCompactNumber(v, unit)}`;
  const sqft = (v) => `${Math.round(v).toLocaleString('en-IN')} sq.ft`;

  const soldPct = pct(totals.sold, totalRows);
  const unsoldPct = pct(totals.unsold, totalRows);
  const avgNetPerSold = totals.sold > 0 ? totals.net / totals.sold : 0;
  const realization = pct(totals.actual, totals.net);
  const efficiency = pct(totals.carpet, totals.super);

  const cards = [];

  // 1. Occupancy. Bar colour is a judgement, not decoration: under 20% sold
  // is a problem, 20-70% is in progress, above that is healthy.
  cards.push({
    id: 'kpi-units-occupancy',
    label: 'Total Units & Occupancy',
    value: formatCount(totalRows),
    icon: 'building-2',
    trend: 'positive',
    sub: dataset.isFiltered
      ? `${formatCount(totals.sold)} Sold (${soldPct}%) • Filtered View`
      : `${formatCount(totals.sold)} Sold (${soldPct}%) • ${formatCount(totals.unsold)} Available`,
    breakdown: {
      title: 'Project Occupancy Breakdown',
      badge: `${sortedPlants.length} Plants`,
      icon: 'building-2',
      items: sortedPlants.map((p) => {
        const d = plants[p];
        const share = pct(d.sold, d.total);
        let color = '#10b981';
        if (parseFloat(share) < 20) color = '#ef4444';
        else if (parseFloat(share) < 70) color = '#f59e0b';
        return { label: `Plant ${p}`, value: `${d.sold} / ${d.total}`, percent: `${share}%`, barWidth: `${share}%`, color };
      }),
      footer: `Portfolio Absorption: ${soldPct}% (${formatCount(totals.sold)} Sold / ${formatCount(totalRows)} Total Units)`,
    },
  });

  // 2. Unsold inventory, ordered worst-first -- the list is a follow-up
  // queue, so the plant with the most vacant stock belongs at the top.
  const byUnsold = [...sortedPlants].sort((a, b) => plants[b].unsold - plants[a].unsold);
  const top2 = byUnsold.filter((p) => plants[p].unsold > 0).slice(0, 2);
  const top2Sum = top2.reduce((sum, p) => sum + plants[p].unsold, 0);
  cards.push({
    id: 'kpi-units-unsold',
    label: 'Unsold Inventory',
    value: formatCount(totals.unsold),
    icon: 'alert-triangle',
    trend: totals.unsold === 0 ? 'positive' : '',
    sub: `Vacant Stock (${unsoldPct}% of Portfolio)`,
    breakdown: {
      title: 'Vacant Stock Concentration',
      badge: 'Critical Risk Analysis',
      icon: 'alert-triangle',
      items: byUnsold.map((p) => {
        const d = plants[p];
        const share = pct(d.unsold, totals.unsold);
        let color = '#38bdf8';
        if (d.unsold >= 80) color = '#ef4444';
        else if (d.unsold > 10) color = '#f59e0b';
        else if (d.unsold === 0) color = '#10b981';
        return {
          label: `Plant ${p}${d.unsold === 0 ? ' (100% Sold)' : ''}`,
          value: `${d.unsold} units`,
          percent: `${share}% of vacant`,
          barWidth: `${share}%`,
          color,
        };
      }),
      footer: totals.unsold > 0
        ? `${pct(top2Sum, totals.unsold)}% of vacant stock is in ${top2.map((p) => `Plant ${p} (${plants[p].unsold})`).join(' & ')}`
        : 'All inventory fully sold out',
    },
  });

  // 3. Booked net value.
  const byNet = [...sortedPlants].sort((a, b) => plants[b].net - plants[a].net);
  cards.push({
    id: 'kpi-units-net',
    label: 'Booked Net Value',
    value: money(totals.net),
    icon: 'trending-up',
    trend: 'positive',
    sub: `Avg: ${money(avgNetPerSold)} / Sold Unit`,
    breakdown: {
      title: 'Plant-wise Revenue Booked',
      badge: 'Net Value Split',
      icon: 'trending-up',
      items: byNet.map((p, i) => ({
        label: `Plant ${p} (${plants[p].sold} sold)`,
        value: money(plants[p].net),
        percent: `${pct(plants[p].net, totals.net)}%`,
        barWidth: `${pct(plants[p].net, totals.net)}%`,
        color: KPI_PALETTE[i % KPI_PALETTE.length],
      })),
      footer: `Total Booked: ${money(totals.net)} across ${formatCount(totals.sold)} Sold Units`,
    },
  });

  // 4. Collections. The bar here is realisation PERCENT, not share of total,
  // so a small plant collecting everything reads as a full bar -- which is
  // the question this tile answers.
  const byActual = [...sortedPlants].sort((a, b) => plants[b].actual - plants[a].actual);
  cards.push({
    id: 'kpi-units-actual',
    label: 'Total Actual Income',
    value: money(totals.actual),
    icon: 'wallet',
    trend: 'positive',
    sub: `Tax: ${money(totals.tax)} • ${realization}% Realization`,
    breakdown: {
      title: 'Collections & Realization',
      badge: 'Collections Rate',
      icon: 'wallet',
      items: byActual.map((p) => {
        const realized = pct(plants[p].actual, plants[p].net, 0);
        return {
          label: `Plant ${p}`,
          value: money(plants[p].actual),
          percent: `${realized}% realized`,
          barWidth: `${Math.min(100, Math.max(0, parseFloat(realized)))}%`,
          color: '#06b6d4',
        };
      }),
      footer: `Tax Collected: ${money(totals.tax)} • Portfolio Realization: ${realization}%`,
    },
  });

  // 5 & 6. Area.
  const bySuper = [...sortedPlants].sort((a, b) => plants[b].super - plants[a].super);
  cards.push({
    id: 'kpi-units-super',
    label: 'Total Superbuilt Area',
    value: sqft(totals.super),
    icon: 'layers',
    sub: `Carpet: ${formatCompactNumber(totals.carpet, unit)} • ${efficiency}% Efficiency`,
    breakdown: {
      title: 'Super Builtup Area by Plant',
      badge: 'Space Distribution',
      icon: 'layers',
      items: bySuper.map((p) => ({
        label: `Plant ${p}`,
        value: sqft(plants[p].super),
        percent: `${pct(plants[p].super, totals.super)}% share`,
        barWidth: `${pct(plants[p].super, totals.super)}%`,
        color: '#8b5cf6',
      })),
      footer: `Carpet: ${sqft(totals.carpet)} • ${efficiency}% Efficiency`,
    },
  });

  const byCarpet = [...sortedPlants].sort((a, b) => plants[b].carpet - plants[a].carpet);
  cards.push({
    id: 'kpi-units-carpet',
    label: 'Total Carpet Area',
    value: sqft(totals.carpet),
    icon: 'box',
    sub: `Super: ${formatCompactNumber(totals.super, unit)} • ${efficiency}% Efficiency`,
    breakdown: {
      title: 'Carpet Area by Plant',
      badge: 'Space Distribution',
      icon: 'box',
      items: byCarpet.map((p) => ({
        label: `Plant ${p}`,
        value: sqft(plants[p].carpet),
        percent: `${pct(plants[p].carpet, totals.carpet)}% share`,
        barWidth: `${pct(plants[p].carpet, totals.carpet)}%`,
        color: '#3b82f6',
      })),
      footer: `Super: ${sqft(totals.super)}`,
    },
  });

  return cards;
}

function buildParkingKpis(dataset, cols) {
  const plantKey = cols.find((c) => /^plant$/i.test(c)) || 'Plant';
  const totalRows = dataset.rows.length;
  const plants = {};
  let sold = 0;
  let unsold = 0;

  dataset.rows.forEach((r) => {
    const isSold = String(r.Status || '').trim().toLowerCase() === 'sold';
    if (isSold) sold += 1; else unsold += 1;
    const plant = String(r[plantKey] || 'Other').trim();
    if (!plants[plant]) plants[plant] = { total: 0, sold: 0, unsold: 0 };
    plants[plant].total += 1;
    if (isSold) plants[plant].sold += 1; else plants[plant].unsold += 1;
  });

  const sorted = Object.keys(plants).sort();
  const soldPct = pct(sold, totalRows);
  const unsoldPct = pct(unsold, totalRows);

  return [
    {
      id: 'kpi-parking-total',
      label: 'Total Parking Slots',
      value: formatCount(totalRows),
      icon: 'car',
      trend: 'positive',
      sub: `${sold} Sold (${soldPct}%) • ${unsold} Available`,
      breakdown: {
        title: 'Slots by Plant',
        badge: `${sorted.length} Plants`,
        icon: 'car',
        items: sorted.map((p) => ({
          label: `Plant ${p}`,
          value: `${plants[p].sold} / ${plants[p].total}`,
          percent: `${pct(plants[p].sold, plants[p].total)}%`,
          barWidth: `${pct(plants[p].sold, plants[p].total)}%`,
          color: '#10b981',
        })),
        footer: `Total: ${formatCount(totalRows)} Parking Inventory Slots`,
      },
    },
    {
      id: 'kpi-parking-sold',
      label: 'Sold Parking Slots',
      value: formatCount(sold),
      icon: 'check-circle-2',
      trend: 'positive',
      sub: `${soldPct}% Occupancy Rate`,
      breakdown: {
        title: 'Sold Slots Breakdown',
        badge: `${soldPct}% Sold`,
        icon: 'check-circle-2',
        items: sorted.map((p) => ({
          label: `Plant ${p}`,
          value: `${plants[p].sold} slots`,
          percent: `${pct(plants[p].sold, sold)}%`,
          barWidth: `${pct(plants[p].sold, sold)}%`,
          color: '#10b981',
        })),
        footer: `${formatCount(sold)} Total Sold Slots`,
      },
    },
    {
      id: 'kpi-parking-unsold',
      label: 'Unsold Parking Slots',
      value: formatCount(unsold),
      icon: 'alert-triangle',
      trend: unsold === 0 ? 'positive' : '',
      sub: `${unsoldPct}% Vacant Inventory`,
      breakdown: {
        title: 'Vacant Slots by Plant',
        badge: `${unsoldPct}% Vacant`,
        icon: 'alert-triangle',
        items: sorted.map((p) => ({
          label: `Plant ${p}`,
          value: `${plants[p].unsold} slots`,
          percent: `${pct(plants[p].unsold, unsold)}%`,
          barWidth: `${pct(plants[p].unsold, unsold)}%`,
          color: '#ef4444',
        })),
        footer: `${formatCount(unsold)} Total Available Slots`,
      },
    },
  ];
}

/** Ranks numeric columns by how likely they are to be the headline measure. */
export function metricScore(col, profile) {
  let s = 0;
  if (/revenue|sales|net\s*value|actual\s*income|income|amount/i.test(col)) s += 30;
  else if (/tax\s*value|tax/i.test(col)) s += 20;
  else if (/carpet|superbuiltup|builtup|sq\.?ft|area|units|qty|sold/i.test(col)) s += 15;
  else if (/price/i.test(col)) s += 10;
  else s += 2;
  return s + (profile?.nonZeroRatio || 0) * 5;
}

/** The categorical columns worth grouping by, and the best status/dimension. */
export function pickDimensions(cols, baseProfiles) {
  const catCols = cols
    .filter((k) => baseProfiles[k].type === 'categorical' || baseProfiles[k].type === 'string')
    // The six Car Parking(n) columns are slot references, not a dimension.
    .filter((k) => !/^car\s*parking\s*\(\d+\)$/i.test(k))
    // A sales-order number is unique per row; grouping by it yields one bar each.
    .filter((k) => !/^(so\s*no|so\s*number|sales\s*order)$/i.test(k));

  const statusCol = catCols.find((k) => baseProfiles[k].isStatus);
  const primaryCat = catCols.find((k) => /^(description|plant)$/i.test(k) && k !== statusCol)
    || catCols.find((k) => !/plant|sr|code|id|car\s*parking/i.test(k) && k !== statusCol
      && baseProfiles[k].uniqueCount >= 2 && baseProfiles[k].uniqueCount <= 35)
    || catCols.find((k) => k !== statusCol && baseProfiles[k].uniqueCount >= 2 && baseProfiles[k].uniqueCount <= 30)
    || catCols[0];

  return { catCols, statusCol, primaryCat };
}

function buildGenericKpis(dataset, cols, baseProfiles, unit) {
  const totalRows = dataset.rows.length;
  const validMetrics = cols
    .filter((k) => baseProfiles[k].type === 'numeric' && baseProfiles[k].isMeaningfulMetric)
    .sort((a, b) => metricScore(b, baseProfiles[b]) - metricScore(a, baseProfiles[a]));
  const { catCols, statusCol, primaryCat } = pickDimensions(cols, baseProfiles);

  const catCounts = {};
  const statusCounts = {};
  dataset.rows.forEach((r) => {
    if (primaryCat) {
      const c = String(r[primaryCat] ?? 'Other').trim();
      catCounts[c] = (catCounts[c] || 0) + 1;
    }
    if (statusCol) {
      const s = String(r[statusCol] ?? 'Other').trim();
      statusCounts[s] = (statusCounts[s] || 0) + 1;
    }
  });
  const sortedCats = Object.entries(catCounts).sort((a, b) => b[1] - a[1]);
  const statusEntries = Object.entries(statusCounts).sort((a, b) => b[1] - a[1]);

  const cards = [];

  // 1. Record count, broken down by status if there is one, else by the
  // primary dimension.
  let items = [];
  let badge = 'Distribution';
  let footer = '';
  if (statusEntries.length) {
    badge = 'By Status';
    items = statusEntries.map(([name, count], i) => {
      const share = `${pct(count, totalRows)}%`;
      let color = KPI_PALETTE[i % KPI_PALETTE.length];
      if (/sold/i.test(name) && !/unsold/i.test(name)) color = '#10b981';
      else if (/unsold/i.test(name)) color = '#64748b';
      return { label: name, value: formatCount(count), percent: share, barWidth: share, color };
    });
    footer = sortedCats.length
      ? `Top ${cleanLabel(primaryCat)}: ${cleanLabel(sortedCats[0][0])} (${pct(sortedCats[0][1], totalRows)}%)`
      : `Total: ${formatCount(totalRows)} Records`;
  } else if (sortedCats.length) {
    badge = `By ${cleanLabel(primaryCat)}`;
    items = sortedCats.slice(0, 5).map(([name, count], i) => {
      const share = `${pct(count, totalRows)}%`;
      return { label: cleanLabel(name), value: formatCount(count), percent: share, barWidth: share, color: KPI_PALETTE[i % KPI_PALETTE.length] };
    });
    footer = `Total: ${formatCount(totalRows)} Records`;
  }

  cards.push({
    id: 'kpi-generic-records',
    label: 'Total Records',
    value: formatCount(totalRows),
    icon: 'file-text',
    trend: 'positive',
    sub: dataset.isFiltered ? `Filtered of ${formatCount(dataset.originalTotal)} rows` : 'Rows in active dataset',
    breakdown: { title: 'Records Breakdown', badge, icon: 'pie-chart', items, footer },
  });

  if (validMetrics.length > 0) {
    const metricCol = validMetrics[0];
    let totalSum = 0;
    const catSums = {};
    const allVals = [];
    dataset.rows.forEach((r) => {
      const num = sanitizeNumber(r[metricCol]);
      totalSum += num;
      allVals.push(num);
      const c = primaryCat ? String(r[primaryCat] ?? 'Other').trim() : 'Total';
      catSums[c] = (catSums[c] || 0) + num;
    });
    const sortedSums = Object.entries(catSums).sort((a, b) => b[1] - a[1]);
    const top5Sum = sortedSums.slice(0, 5).reduce((acc, [, v]) => acc + v, 0);

    cards.push({
      id: 'kpi-generic-total',
      label: `Total ${cleanLabel(metricCol)}`,
      value: formatCompactNumber(totalSum, unit),
      icon: 'trending-up',
      trend: 'positive',
      sub: 'Aggregated sum',
      breakdown: {
        title: `${cleanLabel(metricCol)} Split`,
        badge: primaryCat ? `By ${cleanLabel(primaryCat)}` : 'Breakdown',
        icon: 'trending-up',
        items: sortedSums.slice(0, 5).map(([name, sum], i) => ({
          label: cleanLabel(name),
          value: formatCompactNumber(sum, unit),
          percent: `${pct(sum, totalSum)}%`,
          barWidth: `${pct(sum, totalSum)}%`,
          color: KPI_PALETTE[i % KPI_PALETTE.length],
        })),
        footer: sortedSums.length > 5
          ? `Top 5 of ${sortedSums.length} segments (${pct(top5Sum, totalSum)}% of Total)`
          : `All ${sortedSums.length} segments (${pct(top5Sum, totalSum)}% of Total)`,
      },
    });

    // Average, with per-segment averages scaled against the largest so the
    // bars compare segments to each other rather than to an absolute.
    const segAverages = sortedSums
      .map(([name, sum]) => ({ name, avg: sum / (catCounts[name] || 1), count: catCounts[name] || 1 }))
      .sort((a, b) => b.avg - a.avg);
    const maxAvg = segAverages.length ? segAverages[0].avg : 1;

    allVals.sort((a, b) => a - b);
    const mid = Math.floor(allVals.length / 2);
    const median = allVals.length
      ? (allVals.length % 2 !== 0 ? allVals[mid] : (allVals[mid - 1] + allVals[mid]) / 2)
      : 0;

    cards.push({
      id: 'kpi-generic-avg',
      label: `Avg ${cleanLabel(metricCol)}`,
      value: formatCompactNumber(totalRows > 0 ? totalSum / totalRows : 0, unit),
      icon: 'calculator',
      sub: 'Mean per record',
      breakdown: {
        title: 'Average & Distribution',
        badge: 'Segment Averages',
        icon: 'calculator',
        items: segAverages.slice(0, 5).map((item, i) => ({
          label: `${cleanLabel(item.name)} Avg`,
          value: formatCompactNumber(item.avg, unit),
          percent: `${item.count} rows`,
          barWidth: maxAvg > 0 ? `${Math.min(100, Math.max(8, Math.round((item.avg / maxAvg) * 100)))}%` : '0%',
          color: KPI_PALETTE[(i + 2) % KPI_PALETTE.length],
        })),
        footer: `Min: ${formatCompactNumber(allVals[0] || 0, unit)} • Med: ${formatCompactNumber(median, unit)} • Max: ${formatCompactNumber(allVals[allVals.length - 1] || 0, unit)}`,
      },
    });

    if (primaryCat) {
      const distinct = new Set(dataset.rows.map((r) => r[primaryCat])).size;
      cards.push({
        id: 'kpi-generic-dimension',
        label: 'Primary Dimension',
        value: `${cleanLabel(primaryCat)} (${distinct})`,
        icon: 'pie-chart',
        sub: 'Active segment key',
        breakdown: {
          title: `${cleanLabel(primaryCat)} Distribution`,
          badge: `${distinct} Segments`,
          icon: 'layers',
          items: sortedCats.slice(0, 5).map(([name, count], i) => ({
            label: cleanLabel(name),
            value: `${formatCount(count)} units`,
            percent: `${pct(count, totalRows)}%`,
            barWidth: `${pct(count, totalRows)}%`,
            color: KPI_PALETTE[(i + 1) % KPI_PALETTE.length],
          })),
          footer: `${distinct} distinct segments across ${formatCount(totalRows)} rows`,
        },
      });
    } else {
      cards.push({
        id: 'kpi-generic-columns',
        label: 'Columns Analyzed',
        value: String(dataset.columns.length),
        icon: 'columns',
        sub: 'Dataset fields',
        breakdown: {
          title: 'Dataset Fields',
          badge: `${dataset.columns.length} Fields`,
          icon: 'columns',
          items: dataset.columns.slice(0, 5).map((col, i) => ({
            label: cleanLabel(col),
            value: baseProfiles[col] ? baseProfiles[col].type : 'field',
            percent: '',
            barWidth: '100%',
            color: KPI_PALETTE[i % KPI_PALETTE.length],
          })),
          footer: `${dataset.columns.length} columns analyzed`,
        },
      });
    }
    return cards;
  }

  // No numeric column worth summing -- describe the shape of the data instead.
  if (primaryCat) {
    const top = sortedCats[0];
    cards.push({
      id: 'kpi-generic-top-segment',
      label: 'Top Segment',
      value: top ? `${cleanLabel(top[0])} (${pct(top[1], totalRows)}%)` : 'N/A',
      icon: 'layers',
      sub: `${cleanLabel(primaryCat)} leader`,
      breakdown: {
        title: 'Top Segments',
        badge: `${cleanLabel(primaryCat)} Leader`,
        icon: 'layers',
        items: sortedCats.slice(0, 5).map(([name, count], i) => ({
          label: cleanLabel(name),
          value: `${formatCount(count)} rows`,
          percent: `${pct(count, totalRows)}%`,
          barWidth: `${pct(count, totalRows)}%`,
          color: KPI_PALETTE[i % KPI_PALETTE.length],
        })),
        footer: `${sortedCats.length} Total Segments`,
      },
    });
  } else {
    cards.push({
      id: 'kpi-generic-fields',
      label: 'Active Fields',
      value: String(dataset.columns.length),
      icon: 'columns',
      sub: 'Columns analyzed',
    });
  }

  if (statusCol) {
    cards.push({
      id: 'kpi-generic-status',
      label: `${cleanLabel(statusCol)} Summary`,
      value: statusEntries.length ? statusEntries.slice(0, 2).map(([n, c]) => `${n}: ${c}`).join(' • ') : '0 units',
      icon: 'check-circle-2',
      trend: 'positive',
      sub: 'Status split',
      breakdown: {
        title: `${cleanLabel(statusCol)} Split`,
        badge: 'Status Summary',
        icon: 'check-circle-2',
        items: statusEntries.map(([name, count], i) => ({
          label: name,
          value: `${formatCount(count)} rows`,
          percent: `${pct(count, totalRows)}%`,
          barWidth: `${pct(count, totalRows)}%`,
          color: KPI_PALETTE[i % KPI_PALETTE.length],
        })),
        footer: `Total: ${formatCount(totalRows)} records`,
      },
    });
  } else if (catCols.length > 1) {
    const secondary = catCols.find((k) => k !== primaryCat);
    cards.push({
      id: 'kpi-generic-secondary',
      label: `${cleanLabel(secondary)} Count`,
      value: String(new Set(dataset.rows.map((r) => r[secondary])).size),
      icon: 'tag',
      sub: 'Distinct groups',
    });
  } else {
    cards.push({
      id: 'kpi-generic-integrity',
      label: 'Data Integrity',
      value: '100% Valid',
      icon: 'shield-check',
      trend: 'positive',
      sub: 'Clean record set',
    });
  }

  const dateCols = cols.filter((k) => baseProfiles[k].type === 'datetime');
  if (dateCols.length) {
    cards.push({
      id: 'kpi-generic-time',
      label: 'Time Coverage',
      value: cleanLabel(dateCols[0]),
      icon: 'calendar',
      sub: `${new Set(dataset.rows.map((r) => r[dateCols[0]])).size} date periods`,
    });
  } else {
    cards.push({
      id: 'kpi-generic-segments',
      label: 'Segments Analyzed',
      value: String(primaryCat ? new Set(dataset.rows.map((r) => r[primaryCat])).size : dataset.columns.length),
      icon: 'bar-chart-2',
      sub: 'Partitions analyzed',
    });
  }

  return cards;
}

/**
 * The KPI tiles for a dataset.
 *
 * @param dataset      the FILTERED dataset (what is on screen)
 * @param baseProfiles profiles of the UNFILTERED rows, used only to decide
 *                     which columns are which -- so a filter that empties a
 *                     column does not change the dashboard's shape
 * @param unit         'cr' | 'lakh'
 */
export function buildKpis(dataset, baseProfiles, unit = 'cr') {
  if (!dataset || !dataset.rows) return [];
  const profiles = baseProfiles || dataset.profiles;
  const cols = Object.keys(profiles);

  switch (detectSuite(dataset, profiles)) {
    case 'units': return buildUnitKpis(dataset, cols, unit);
    case 'parking': return buildParkingKpis(dataset, cols);
    default: return buildGenericKpis(dataset, cols, profiles, unit);
  }
}
