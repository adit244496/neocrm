/*
 * charts.js
 * -----------------------------------------------------------------------
 * Chart.js config builders + the on-canvas value-label plugin, ported from
 * the prototype's generateSmartCharts(), getStandardChartOptions() and
 * customChartDataLabelsPlugin.
 *
 * These are pure builders: they return plain Chart.js config objects, and
 * <ChartCard> owns the instance lifecycle (create on mount, destroy on
 * unmount, rebuild when the config changes) -- the same split as
 * asset-management-it's ChartCard/lib/charts.js.
 *
 * One structural change from the prototype, which keyed its label
 * formatting off the canvas's DOM id (`chart.canvas.id.includes('area')`
 * and similar): the intent is now passed explicitly as
 * `options.plugins.customChartDataLabels.valueFormat`. Same output, but a
 * chart no longer has to be named a particular way to be formatted
 * correctly, and renaming one cannot silently change its numbers.
 * -----------------------------------------------------------------------
 */
import Chart from 'chart.js/auto';
import { cleanLabel, formatCompactNumber, getPlantChartLabel, sanitizeNumber } from './format';
import { metricScore, pickDimensions } from './kpis';

export { Chart };

Chart.defaults.font.family = "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif";

export const PALETTE = [
  { main: '#6366f1', glow: 'rgba(99, 102, 241, 0.25)', bg: 'rgba(99, 102, 241, 0.65)' },
  { main: '#06b6d4', glow: 'rgba(6, 182, 212, 0.25)', bg: 'rgba(6, 182, 212, 0.65)' },
  { main: '#10b981', glow: 'rgba(16, 185, 129, 0.25)', bg: 'rgba(16, 185, 129, 0.65)' },
  { main: '#f59e0b', glow: 'rgba(245, 158, 11, 0.25)', bg: 'rgba(245, 158, 11, 0.65)' },
  { main: '#f43f5e', glow: 'rgba(244, 63, 94, 0.25)', bg: 'rgba(244, 63, 94, 0.65)' },
  { main: '#8b5cf6', glow: 'rgba(139, 92, 246, 0.25)', bg: 'rgba(139, 92, 246, 0.65)' },
  { main: '#38bdf8', glow: 'rgba(56, 189, 248, 0.25)', bg: 'rgba(56, 189, 248, 0.65)' },
  { main: '#ec4899', glow: 'rgba(236, 72, 153, 0.25)', bg: 'rgba(236, 72, 153, 0.65)' },
];

export const CHART_TYPE_LABELS = {
  bar: 'Bar Chart',
  horizontalBar: 'Horizontal Bar',
  line: 'Line Chart',
  area: 'Area Chart',
  doughnut: 'Doughnut Chart',
  pie: 'Pie Chart',
  radar: 'Radar Graph',
  polarArea: 'Polar Area',
};

// --------------------------------------------------------------------------
// On-canvas value labels
// --------------------------------------------------------------------------

/*
 * Draws the value on every bar, slice and point. Chart.js has no built-in
 * for this and the datalabels plugin does not handle the two cases that
 * matter here: a vertical bar label rotated to fit a narrow column, and the
 * running total in a doughnut's hole.
 */
const valueLabelsPlugin = {
  id: 'customChartDataLabels',
  afterDatasetsDraw(chart, args, pluginOptions) {
    const opts = pluginOptions || {};
    if (opts.display === false) return;

    const { ctx } = chart;
    const type = chart.config.type;
    const isHorizontal = type === 'bar' && chart.options.indexAxis === 'y';
    const scales = chart.options.scales || {};
    const isStacked = Boolean(scales.x?.stacked || scales.y?.stacked);
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const isExpanded = Boolean(opts.expanded);
    const unit = opts.unit || 'cr';
    const format = opts.valueFormat || 'currency';

    const label = (raw) => {
      let val = raw;
      if (val && typeof val === 'object') val = val.y !== undefined ? val.y : val.v;
      const num = typeof val === 'number' ? val : parseFloat(val);
      if (val === null || val === undefined || Number.isNaN(num) || num === 0) return '';
      // Counts and areas are whole things -- rendering "3.53" slots or
      // "0.12" sq.ft in crore notation is worse than useless.
      if (format === 'count' || format === 'area') return Math.round(num).toLocaleString('en-IN');
      return formatCompactNumber(num, unit);
    };

    ctx.save();

    // 1. Doughnut hole: the total, so the chart answers "how much in all?"
    // without the reader adding up the legend.
    if (type === 'doughnut') {
      const meta = chart.getDatasetMeta(0);
      const arc = meta?.data?.[0];
      if (arc && arc.innerRadius >= 24) {
        const total = (chart.data.datasets[0]?.data || []).reduce((sum, v) => {
          let num = v;
          if (num && typeof num === 'object') num = num.y !== undefined ? num.y : num.v;
          const n = typeof num === 'number' ? num : parseFloat(num);
          return Number.isNaN(n) ? sum : sum + n;
        }, 0);

        const valueSize = isExpanded
          ? Math.min(30, Math.max(20, Math.round(arc.innerRadius * 0.22)))
          : Math.min(21, Math.max(15, Math.round(arc.innerRadius * 0.18)));
        const labelSize = isExpanded
          ? Math.min(16, Math.max(13, Math.round(arc.innerRadius * 0.12)))
          : Math.min(12.5, Math.max(11, Math.round(arc.innerRadius * 0.10)));

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const isValueMetric = format === 'currency' && Math.abs(total) >= 1e5;
        ctx.font = `500 ${labelSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
        ctx.fillStyle = isLight ? '#736b60' : '#94a3b8';
        ctx.fillText(isValueMetric ? 'Total Value' : 'Total Units', arc.x, arc.y - Math.round(valueSize * 0.58));

        ctx.font = `700 ${valueSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
        ctx.fillStyle = isLight ? '#1f1b16' : '#ffffff';
        const totalStr = format === 'currency' ? formatCompactNumber(total, unit) : Math.round(total).toLocaleString('en-IN');
        ctx.fillText(totalStr, arc.x, arc.y + Math.round(labelSize * 0.7));
      }
    }

    // 2. Per-element values.
    chart.data.datasets.forEach((dataset, datasetIndex) => {
      const meta = chart.getDatasetMeta(datasetIndex);
      if (!meta || meta.hidden) return;

      meta.data.forEach((element, index) => {
        const text = label(Array.isArray(dataset.data) ? dataset.data[index] : null);
        if (!text) return;

        if (type === 'doughnut' || type === 'pie' || type === 'polarArea') {
          const angle = Math.abs(element.endAngle - element.startAngle);
          // Below ~4.5% of the circle there is no room; the legend and
          // tooltip still carry the value.
          if (angle < (type === 'polarArea' ? 0.15 : 0.28)) return;
          const mid = (element.startAngle + element.endAngle) / 2;
          const radius = type === 'doughnut'
            ? (element.innerRadius + element.outerRadius) / 2
            : element.outerRadius * 0.62;
          ctx.save();
          ctx.font = `700 ${isExpanded ? 17 : 13.5}px "Plus Jakarta Sans", system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
          ctx.shadowBlur = isExpanded ? 4 : 3;
          ctx.fillStyle = '#ffffff';
          ctx.fillText(text, element.x + Math.cos(mid) * radius, element.y + Math.sin(mid) * radius);
          ctx.restore();
          return;
        }

        if (isHorizontal) {
          const barWidth = Math.abs(element.x - element.base);
          const nearRight = element.x > chart.chartArea.right - 35;
          ctx.save();
          let posX = element.x + (isExpanded ? 8 : 6);
          let align = 'left';
          let color = isLight ? '#1f1b16' : '#ffffff';
          // A label that would run off the right edge goes inside the bar.
          if (nearRight && barWidth > 40) {
            posX = element.x - (isExpanded ? 8 : 6);
            align = 'right';
            color = '#ffffff';
            ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
            ctx.shadowBlur = 3;
          }
          ctx.font = isExpanded
            ? '700 16px "Plus Jakarta Sans", system-ui, sans-serif'
            : '600 13px "Plus Jakarta Sans", system-ui, sans-serif';
          ctx.textAlign = align;
          ctx.textBaseline = 'middle';
          ctx.fillStyle = color;
          ctx.fillText(text, posX, element.y);
          ctx.restore();
          return;
        }

        if (type === 'bar') {
          if (isStacked) {
            const barHeight = Math.abs(element.base - element.y);
            if (barHeight < 14) return; // no room inside the segment
            ctx.save();
            ctx.font = `700 ${isExpanded ? 16 : 13}px "Plus Jakarta Sans", system-ui, sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = '#ffffff';
            ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
            ctx.shadowBlur = 3;
            ctx.fillText(text, element.x, (element.y + element.base) / 2);
            ctx.restore();
            return;
          }

          // Vertical bars: the label is rotated 90deg because these charts
          // have one bar per plant and the values are long ("13,224.88").
          // Written flat they overlap their neighbours at any useful width.
          ctx.save();
          ctx.font = `700 ${isExpanded ? 17 : 13.5}px "Plus Jakarta Sans", system-ui, sans-serif`;
          const textWidth = ctx.measureText(text).width;
          const barHeight = Math.abs(element.base - element.y);
          const chartTop = chart.chartArea ? chart.chartArea.top : 20;
          const fitsAbove = (element.y - textWidth - 8) >= chartTop;

          if (!fitsAbove && barHeight >= textWidth + 14) {
            // Tall bar, no headroom: write inside the top of the bar.
            ctx.translate(element.x, element.y + (isExpanded ? 8 : 6));
            ctx.rotate(-Math.PI / 2);
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = '#ffffff';
            ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
            ctx.shadowBlur = 3;
            ctx.fillText(text, 0, 0);
          } else {
            ctx.translate(element.x, element.y - (isExpanded ? 6 : 4));
            ctx.rotate(-Math.PI / 2);
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = isLight ? '#1f1b16' : '#ffffff';
            ctx.shadowColor = isLight ? 'rgba(252, 251, 248, 0.95)' : 'rgba(0, 0, 0, 0.9)';
            ctx.shadowBlur = isExpanded ? 3.5 : 2.5;
            ctx.fillText(text, 2, 0);
          }
          ctx.restore();
          return;
        }

        if (type === 'line') {
          // Thinning: past ~16 points every label would collide, so only
          // every nth is drawn (the last always is, so the series ends on a
          // readable figure).
          const total = meta.data.length;
          const step = total > 24 ? Math.ceil(total / 12) : (total > 16 ? 2 : 1);
          if (index % step !== 0 && index !== total - 1) return;
          let posY = element.y - (isExpanded ? 8 : 6);
          if (posY < chart.chartArea.top + 10) posY = element.y + (isExpanded ? 14 : 11);
          ctx.save();
          ctx.font = isExpanded
            ? '700 15.5px "Plus Jakarta Sans", system-ui, sans-serif'
            : '600 13px "Plus Jakarta Sans", system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillStyle = isLight ? '#3f3a33' : '#f8fafc';
          ctx.fillText(text, element.x, posY);
          ctx.restore();
          return;
        }

        if (type === 'radar' && meta.data.length <= 12) {
          ctx.save();
          ctx.font = isExpanded
            ? '700 15.5px "Plus Jakarta Sans", system-ui, sans-serif'
            : '600 13px "Plus Jakarta Sans", system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillStyle = isLight ? '#3f3a33' : '#f8fafc';
          ctx.fillText(text, element.x, element.y - 6);
          ctx.restore();
        }
      });
    });

    ctx.restore();
  },
};

/*
 * Space between a top legend and the plot. Chart.js has no option for it,
 * and the rotated value labels above vertical bars rise out of the plot area
 * -- straight into the legend. `plugins.legendGap.gap` (px) extends the
 * legend's box downwards, which lifts the legend clear of those labels.
 */
const legendGapPlugin = {
  id: 'legendGap',
  beforeInit(chart) {
    const { legend } = chart;
    if (!legend) return;
    const fit = legend.fit;
    legend.fit = function fitWithGap() {
      fit.call(this);
      const gap = chart.options.plugins?.legendGap?.gap || 0;
      if (gap && this.options.display && this.isHorizontal()) this.height += gap;
    };
  },
};

Chart.register(valueLabelsPlugin, legendGapPlugin);

// --------------------------------------------------------------------------
// Option builders
// --------------------------------------------------------------------------

const truncate = (v, at = 14, to = 12) => (typeof v === 'string' && v.length > at ? `${v.substring(0, to)}..` : v);

/** The themed Chart.js options for a chart type, ported unchanged. */
export function standardOptions(type, { isStacked = false, isDark = true, unit = 'cr' } = {}) {
  const axisColor = isDark ? '#94a3b8' : '#736b60';
  const gridColor = isDark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(74, 56, 28, 0.08)';
  const legendLabels = { boxWidth: 8, padding: 6, font: { size: 11.5 }, color: axisColor };

  if (type === 'doughnut' || type === 'pie') {
    return {
      responsive: true,
      maintainAspectRatio: false,
      cutout: type === 'doughnut' ? '64%' : 0,
      layout: { padding: { top: 6, bottom: 6, left: 6, right: 6 } },
      plugins: {
        legend: { position: 'bottom', labels: { ...legendLabels, padding: 6, font: { size: 11.5 } } },
      },
    };
  }

  if (type === 'polarArea') {
    return {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: legendLabels } },
      scales: {
        r: {
          grid: { color: gridColor },
          ticks: {
            font: { size: 10.5 }, color: axisColor, backdropColor: 'transparent',
            callback: (val) => formatCompactNumber(val, unit),
          },
        },
      },
    };
  }

  if (type === 'radar') {
    return {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: true, position: 'top', labels: legendLabels } },
      scales: {
        r: {
          angleLines: { color: gridColor },
          grid: { color: gridColor },
          pointLabels: { font: { size: 11.5 }, color: axisColor, callback: (v) => truncate(v, 12, 10) },
          ticks: {
            font: { size: 10.5 }, color: axisColor, backdropColor: 'transparent',
            callback: (val) => formatCompactNumber(val, unit),
          },
        },
      },
    };
  }

  if (type === 'horizontalBar') {
    return {
      responsive: true,
      maintainAspectRatio: false,
      indexAxis: 'y',
      layout: { padding: { top: 6, right: 30, left: 6, bottom: 6 } },
      plugins: { legend: { display: isStacked, position: 'top', labels: legendLabels } },
      scales: {
        x: {
          stacked: isStacked,
          grid: { display: false },
          beginAtZero: true,
          grace: '8%',
          ticks: { font: { size: 11.5 }, color: axisColor, callback: (val) => formatCompactNumber(val, unit) },
        },
        y: {
          stacked: isStacked,
          grid: { display: false },
          ticks: {
            font: { size: 11.5 },
            color: axisColor,
            callback(val) { return truncate(this.getLabelForValue(val)); },
          },
        },
      },
    };
  }

  // Vertical bar / line / area. The generous top padding and 25% grace are
  // there to leave room for the rotated value labels above each bar.
  return {
    responsive: true,
    maintainAspectRatio: false,
    layout: { padding: { top: 34, right: 28, left: 6, bottom: 20 } },
    plugins: { legend: { display: isStacked, position: 'top', labels: legendLabels } },
    scales: {
      x: {
        stacked: isStacked,
        grid: { display: false },
        ticks: {
          maxRotation: 35,
          minRotation: 0,
          font: { size: 11.5 },
          color: axisColor,
          callback(val) {
            const raw = this.getLabelForValue(val);
            return Array.isArray(raw) ? raw.map((l) => truncate(l)) : truncate(raw);
          },
        },
      },
      y: {
        stacked: isStacked,
        // No gridlines: every bar and point carries its value label, so the
        // lines only added noise. The axis line itself (border) stays.
        grid: { display: false },
        beginAtZero: true,
        grace: '25%',
        ticks: { font: { size: 11.5 }, color: axisColor, callback: (val) => formatCompactNumber(val, unit) },
      },
    },
  };
}

/** Multi-series bars need a visible legend and more headroom than one series. */
function multiSeriesOptions(ctx, { valueFormat = 'currency', right = 34 } = {}) {
  const options = standardOptions('bar', { isDark: ctx.isDark, unit: ctx.unit });
  options.scales.y.grace = '35%';
  // Headroom for the rotated value labels sits between the legend and the
  // plot (legendGap), not above the legend where it protected nothing.
  options.layout = { padding: { top: 4, right, left: 6, bottom: 22 } };
  options.plugins.legend = {
    display: true,
    position: 'top',
    labels: { boxWidth: 10, padding: 10, font: { size: 11.5, weight: '600' }, color: ctx.isDark ? '#94a3b8' : '#736b60' },
  };
  options.plugins.legendGap = { gap: 44 };
  if (valueFormat === 'area') {
    options.scales.y.ticks.callback = (val) => Math.round(val).toLocaleString('en-IN');
  }
  return options;
}

/** Attaches the label-plugin settings a chart needs. */
function withLabels(options, ctx, valueFormat) {
  return {
    ...options,
    plugins: {
      ...(options.plugins || {}),
      customChartDataLabels: { unit: ctx.unit, valueFormat, expanded: Boolean(ctx.expanded) },
    },
  };
}

// --------------------------------------------------------------------------
// Chart suites
// --------------------------------------------------------------------------

function unitCharts(dataset, cols, ctx) {
  const key = (re) => cols.find((c) => re.test(c));
  const netKey = key(/net\s*value/i);
  const taxKey = key(/tax\s*value/i);
  const actualKey = key(/actual\s*income/i);
  const superKey = key(/superbuiltup|super\s*built/i);

  const plants = {};
  let sold = 0;
  let unsold = 0;

  dataset.rows.forEach((r) => {
    const plant = String(r.Plant ?? 'Other').trim();
    if (!plants[plant]) {
      plants[plant] = { net: 0, tax: 0, actual: 0, sold: 0, unsold: 0, soldSuper: 0, unsoldSuper: 0 };
    }
    const p = plants[plant];
    const area = superKey ? sanitizeNumber(r[superKey]) : 0;
    if (String(r.Status || '').trim().toLowerCase() === 'sold') {
      sold += 1; p.sold += 1; p.soldSuper += area;
    } else {
      unsold += 1; p.unsold += 1; p.unsoldSuper += area;
    }
    if (netKey) p.net += sanitizeNumber(r[netKey]);
    if (taxKey) p.tax += sanitizeNumber(r[taxKey]);
    if (actualKey) p.actual += sanitizeNumber(r[actualKey]);
  });

  const sorted = Object.keys(plants).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const axisLabels = sorted.map((p) => getPlantChartLabel(p, ctx.plantTowerMap, ctx.plantProjectMap));
  const sliceLabels = sorted.map((p) => `Plant ${p}`);
  const bar = (label, data, rgba, solid) => ({
    label, data, backgroundColor: rgba, borderColor: solid, borderWidth: 1.5, borderRadius: 4,
  });
  const sliceColors = (n) => ({
    backgroundColor: Array.from({ length: n }, (_, i) => PALETTE[i % PALETTE.length].bg),
    borderColor: Array.from({ length: n }, (_, i) => PALETTE[i % PALETTE.length].main),
    borderWidth: 2,
  });
  const totalUnits = sold + unsold;

  // Order is the page layout: `wide` charts take a full row of the two-column
  // grid, so this reads income (wide), the two distributions, the portfolio
  // ratio (wide), then the two inventory-health bars.
  return [
    {
      id: 'chart-net-vs-actual-income',
      title: 'Net Value vs Actual Income',
      badge: 'Financial Comparison',
      subtitle: 'Sum of Net Value, Tax Value & Actual Income across Plants',
      wide: true,
      type: 'bar',
      valueFormat: 'currency',
      data: {
        labels: axisLabels,
        datasets: [
          bar('Sum of Net Value', sorted.map((p) => plants[p].net), 'rgba(239, 68, 68, 0.82)', '#ef4444'),
          bar('Sum of Tax Value', sorted.map((p) => plants[p].tax), 'rgba(16, 185, 129, 0.82)', '#10b981'),
          bar('Sum of Actual Income', sorted.map((p) => plants[p].actual), 'rgba(6, 182, 212, 0.82)', '#06b6d4'),
        ],
      },
      options: multiSeriesOptions(ctx),
    },
    {
      id: 'chart-revenue-share-plant',
      title: 'Plant-wise Booked Revenue Distribution',
      badge: 'Revenue Contribution',
      subtitle: 'Percentage contribution of each Plant to total booked Net Value',
      type: 'doughnut',
      valueFormat: 'currency',
      data: { labels: sliceLabels, datasets: [{ data: sorted.map((p) => plants[p].net), ...sliceColors(sorted.length) }] },
      options: standardOptions('doughnut', { isDark: ctx.isDark, unit: ctx.unit }),
    },
    {
      id: 'chart-actual-income-distribution',
      title: 'Plant-wise Actual Income Distribution',
      badge: 'Revenue Contribution',
      subtitle: 'Percentage contribution of each Plant to total Actual Income',
      type: 'doughnut',
      valueFormat: 'currency',
      data: { labels: sliceLabels, datasets: [{ data: sorted.map((p) => plants[p].actual), ...sliceColors(sorted.length) }] },
      options: standardOptions('doughnut', { isDark: ctx.isDark, unit: ctx.unit }),
    },
    {
      id: 'chart-portfolio-sales-ratio',
      title: 'Overall Portfolio Sales Ratio',
      badge: 'Absorption Rate',
      subtitle: `Sold units (${totalUnits ? ((sold / totalUnits) * 100).toFixed(1) : '0'}%) vs available unsold inventory (${totalUnits ? ((unsold / totalUnits) * 100).toFixed(1) : '0'}%)`,
      wide: true,
      type: 'doughnut',
      valueFormat: 'count',
      data: {
        labels: ['Sold Units', 'Unsold Units'],
        datasets: [{
          data: [sold, unsold],
          backgroundColor: ['rgba(16, 185, 129, 0.85)', 'rgba(245, 158, 11, 0.85)'],
          borderColor: ['#10b981', '#f59e0b'],
          borderWidth: 2,
        }],
      },
      options: standardOptions('doughnut', { isDark: ctx.isDark, unit: ctx.unit }),
    },
    {
      id: 'chart-sales-status-by-plant',
      title: 'Unit Sales Status by Plant',
      badge: 'Inventory Health',
      subtitle: 'Sold units vs available unsold inventory per Plant',
      type: 'bar',
      valueFormat: 'count',
      data: {
        labels: axisLabels,
        datasets: [
          bar('Sold Units', sorted.map((p) => plants[p].sold), 'rgba(16, 185, 129, 0.82)', '#10b981'),
          bar('Unsold Units', sorted.map((p) => plants[p].unsold), 'rgba(245, 158, 11, 0.82)', '#f59e0b'),
        ],
      },
      options: multiSeriesOptions(ctx, { valueFormat: 'count', right: 30 }),
    },
    {
      id: 'chart-area-status-by-plant',
      title: 'Super Builtup Area Status by Plant',
      badge: 'Inventory Health',
      subtitle: 'Sold vs unsold Super Builtup Area (Sq.ft) per Plant',
      type: 'bar',
      valueFormat: 'area',
      data: {
        labels: axisLabels,
        datasets: [
          bar('Sold Area (Sq.ft)', sorted.map((p) => plants[p].soldSuper), 'rgba(16, 185, 129, 0.82)', '#10b981'),
          bar('Unsold Area (Sq.ft)', sorted.map((p) => plants[p].unsoldSuper), 'rgba(245, 158, 11, 0.82)', '#f59e0b'),
        ],
      },
      options: multiSeriesOptions(ctx, { valueFormat: 'area', right: 30 }),
    },
  ];
}

function parkingCharts(dataset, cols, ctx) {
  const plantKey = cols.find((c) => /^plant$/i.test(c)) || 'Plant';
  const plants = {};
  let sold = 0;
  let unsold = 0;

  dataset.rows.forEach((r) => {
    const isSold = String(r.Status || '').trim().toLowerCase() === 'sold';
    if (isSold) sold += 1; else unsold += 1;
    const plant = String(r[plantKey] || 'Other').trim();
    if (!plants[plant]) plants[plant] = { sold: 0, unsold: 0 };
    if (isSold) plants[plant].sold += 1; else plants[plant].unsold += 1;
  });

  const sorted = Object.keys(plants).sort();
  const capacityOptions = standardOptions('bar', { isDark: ctx.isDark, unit: ctx.unit });
  capacityOptions.scales.y.grace = '18%';
  capacityOptions.layout.padding.top = 4;
  capacityOptions.plugins.legendGap = { gap: 40 };
  capacityOptions.scales.y.ticks.callback = (val) => Math.round(val).toLocaleString('en-IN');
  capacityOptions.plugins.legend = {
    display: true, position: 'top',
    labels: { boxWidth: 10, padding: 8, color: ctx.isDark ? '#94a3b8' : '#736b60' },
  };

  return [
    {
      id: 'chart-parking-plant-capacity',
      title: 'Parking Slot Capacity by Plant',
      badge: 'Capacity Distribution',
      subtitle: 'Sold vs unsold parking slots allocated across Plants',
      type: 'bar',
      valueFormat: 'count',
      data: {
        labels: sorted.map((p) => getPlantChartLabel(p, ctx.plantTowerMap, ctx.plantProjectMap)),
        datasets: [
          { label: 'Sold Slots', data: sorted.map((p) => plants[p].sold), backgroundColor: 'rgba(16, 185, 129, 0.82)', borderColor: '#10b981', borderWidth: 1.5, borderRadius: 4 },
          { label: 'Unsold Slots', data: sorted.map((p) => plants[p].unsold), backgroundColor: 'rgba(239, 68, 68, 0.82)', borderColor: '#ef4444', borderWidth: 1.5, borderRadius: 4 },
        ],
      },
      options: capacityOptions,
    },
    {
      id: 'chart-parking-utilization-pie',
      title: 'Overall Parking Utilization',
      badge: 'Allotment Share',
      subtitle: `Sold slots (${((sold / (sold + unsold || 1)) * 100).toFixed(1)}%) vs available inventory`,
      type: 'doughnut',
      valueFormat: 'count',
      data: {
        labels: ['Sold Parking', 'Unsold Parking'],
        datasets: [{
          data: [sold, unsold],
          backgroundColor: ['rgba(16, 185, 129, 0.85)', 'rgba(239, 68, 68, 0.85)'],
          borderColor: ['#10b981', '#ef4444'],
          borderWidth: 2,
        }],
      },
      options: standardOptions('doughnut', { isDark: ctx.isDark, unit: ctx.unit }),
    },
  ];
}

function genericCharts(dataset, cols, baseProfiles, ctx) {
  const charts = [];
  const rowCount = dataset.rows.length;
  const dateCols = cols.filter((k) => baseProfiles[k].type === 'datetime');

  const catCols = cols
    .filter((k) => baseProfiles[k].type === 'categorical' || baseProfiles[k].type === 'string')
    .filter((k) => baseProfiles[k].uniqueCount >= 2
      && baseProfiles[k].uniqueCount <= Math.max(30, (dataset.originalTotal || rowCount) * 0.7))
    .filter((k) => !/^car\s*parking\s*\(\d+\)$/i.test(k))
    .filter((k) => !/^(so\s*no|so\s*number|sales\s*order)$/i.test(k));

  const validMetrics = cols
    .filter((k) => baseProfiles[k].type === 'numeric' && baseProfiles[k].isMeaningfulMetric)
    .sort((a, b) => metricScore(b, baseProfiles[b]) - metricScore(a, baseProfiles[a]));

  const statusCol = catCols.find((k) => baseProfiles[k].isStatus)
    || catCols.find((k) => baseProfiles[k].uniqueCount >= 2 && baseProfiles[k].uniqueCount <= 4);
  const { primaryCat } = pickDimensions(cols, baseProfiles);
  const dimCol = primaryCat && catCols.includes(primaryCat) ? primaryCat : catCols[0];
  const secCatCol = catCols.find((k) => k !== statusCol && k !== dimCol);

  const sliceColors = (n) => ({
    backgroundColor: Array.from({ length: n }, (_, i) => PALETTE[i % PALETTE.length].bg),
    borderColor: Array.from({ length: n }, (_, i) => PALETTE[i % PALETTE.length].main),
    borderWidth: 2,
  });

  if (validMetrics.length > 0) {
    const metricCol = validMetrics[0];

    if (dateCols.length > 0) {
      const dateCol = dateCols[0];
      const byDate = new Map();
      dataset.rows.forEach((r) => {
        if (!r[dateCol]) return;
        const day = String(r[dateCol]).split('T')[0];
        byDate.set(day, (byDate.get(day) || 0) + sanitizeNumber(r[metricCol]));
      });
      // Labels come from the UNFILTERED profile so the x-axis holds still
      // when a filter removes a date entirely.
      const baseDates = Array.from(baseProfiles[dateCol].valueFrequency.keys())
        .map((d) => String(d).split('T')[0]).sort();
      const labels = baseDates.length ? baseDates : Array.from(byDate.keys()).sort();

      charts.push({
        id: 'chart-timeseries',
        title: `${cleanLabel(metricCol)} Over Time`,
        badge: 'Time Series',
        subtitle: `Chronological trend by ${cleanLabel(dateCol)}`,
        type: 'line',
        valueFormat: 'currency',
        data: {
          labels,
          datasets: [{
            label: cleanLabel(metricCol),
            data: labels.map((d) => byDate.get(d) || 0),
            borderColor: PALETTE[0].main,
            backgroundColor: PALETTE[0].glow,
            fill: true,
            tension: 0.35,
            borderWidth: 2.5,
            pointRadius: labels.length > 30 ? 0 : 4,
            pointHoverRadius: 6,
            pointBackgroundColor: PALETTE[0].main,
          }],
        },
        options: standardOptions('line', { isDark: ctx.isDark, unit: ctx.unit }),
      });
    }

    if (dimCol) {
      const labels = Array.from(baseProfiles[dimCol].valueFrequency.entries())
        .sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name]) => name);
      const sums = new Map();
      dataset.rows.forEach((r) => {
        const c = r[dimCol] || 'Other';
        sums.set(c, (sums.get(c) || 0) + sanitizeNumber(r[metricCol]));
      });
      const isPlantDim = /plant/i.test(dimCol);

      charts.push({
        id: 'chart-category-bar',
        title: `${cleanLabel(metricCol)} by ${cleanLabel(dimCol)}`,
        badge: 'Category Breakdown',
        subtitle: `Total distribution across top ${labels.length} categories`,
        type: 'bar',
        valueFormat: 'currency',
        data: {
          labels: isPlantDim ? labels.map((l) => getPlantChartLabel(l, ctx.plantTowerMap, ctx.plantProjectMap)) : labels,
          datasets: [{
            label: cleanLabel(metricCol),
            data: labels.map((l) => sums.get(l) || 0),
            ...sliceColors(labels.length),
            borderWidth: 1.5,
            borderRadius: 6,
          }],
        },
        options: standardOptions('bar', { isDark: ctx.isDark, unit: ctx.unit }),
      });
    }

    const pieCat = statusCol || secCatCol || dimCol;
    if (pieCat) {
      const slices = Array.from(baseProfiles[pieCat].valueFrequency.entries()).sort((a, b) => b[1] - a[1]);
      const top5 = slices.slice(0, 5).map(([name]) => name);
      const hasOther = slices.length > 5;
      const top5Set = new Set(top5);

      const sums = new Map();
      let otherSum = 0;
      dataset.rows.forEach((r) => {
        const c = r[pieCat] || 'Other';
        const v = sanitizeNumber(r[metricCol]);
        sums.set(c, (sums.get(c) || 0) + v);
        if (hasOther && !top5Set.has(c)) otherSum += v;
      });

      const labels = hasOther ? [...top5, 'Other'] : [...top5];
      const values = top5.map((l) => sums.get(l) || 0);
      if (hasOther) values.push(otherSum);

      charts.push({
        id: 'chart-distribution-pie',
        title: `${cleanLabel(pieCat)} Share`,
        badge: 'Composition',
        subtitle: `Value contribution of ${cleanLabel(metricCol)}`,
        type: 'doughnut',
        valueFormat: 'currency',
        data: { labels, datasets: [{ data: values, ...sliceColors(labels.length) }] },
        options: standardOptions('doughnut', { isDark: ctx.isDark, unit: ctx.unit }),
      });
    }

    return charts;
  }

  // No metric worth summing -- fall back to counting rows.
  if (dimCol) {
    const labels = Array.from(baseProfiles[dimCol].valueFrequency.entries())
      .sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name]) => name);
    const freq = new Map();
    dataset.rows.forEach((r) => {
      const c = r[dimCol] || 'Other';
      freq.set(c, (freq.get(c) || 0) + 1);
    });
    const countOptions = standardOptions('bar', { isDark: ctx.isDark, unit: ctx.unit });
    countOptions.scales.y.ticks.callback = (val) => Math.round(val).toLocaleString('en-IN');

    charts.push({
      id: 'chart-volume-freq',
      title: `Capacity Volume by ${cleanLabel(dimCol)}`,
      badge: 'Inventory Volume',
      subtitle: `Total unit frequency across top ${labels.length} categories`,
      type: 'bar',
      valueFormat: 'count',
      data: {
        labels,
        datasets: [{
          label: 'Total Units',
          data: labels.map((l) => freq.get(l) || 0),
          ...sliceColors(labels.length),
          borderWidth: 1.5,
          borderRadius: 6,
        }],
      },
      options: countOptions,
    });
  }

  if (statusCol && dimCol) {
    const statusVals = Array.from(baseProfiles[statusCol].valueFrequency.keys()).slice(0, 4);
    const topDims = Array.from(baseProfiles[dimCol].valueFrequency.entries())
      .sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name]) => name);

    const matrix = new Map();
    topDims.forEach((d) => {
      const row = {};
      statusVals.forEach((s) => { row[s] = 0; });
      matrix.set(d, row);
    });
    dataset.rows.forEach((r) => {
      const cell = matrix.get(r[dimCol]);
      if (cell && cell[r[statusCol]] !== undefined) cell[r[statusCol]] += 1;
    });

    const stackedOptions = standardOptions('bar', { isStacked: true, isDark: ctx.isDark, unit: ctx.unit });
    stackedOptions.scales.y.ticks.callback = (val) => Math.round(val).toLocaleString('en-IN');

    charts.push({
      id: 'chart-cross-correlation',
      title: `${cleanLabel(statusCol)} by ${cleanLabel(dimCol)}`,
      badge: 'Correlation Analysis',
      subtitle: 'Cross-segment correlation breakdown',
      type: 'bar',
      valueFormat: 'count',
      data: {
        labels: topDims,
        datasets: statusVals.map((s, i) => ({
          label: cleanLabel(String(s)),
          data: topDims.map((d) => matrix.get(d)[s] || 0),
          backgroundColor: PALETTE[i % PALETTE.length].bg,
          borderColor: PALETTE[i % PALETTE.length].main,
          borderWidth: 1.5,
          borderRadius: 4,
        })),
      },
      options: stackedOptions,
    });
  }

  const compositionCol = statusCol || dimCol;
  if (compositionCol) {
    const slices = Array.from(baseProfiles[compositionCol].valueFrequency.entries()).sort((a, b) => b[1] - a[1]);
    const top5 = slices.slice(0, 5).map(([name]) => name);
    const hasOther = slices.length > 5;
    const top5Set = new Set(top5);

    const counts = new Map();
    let otherCount = 0;
    dataset.rows.forEach((r) => {
      const c = r[compositionCol] || 'Other';
      counts.set(c, (counts.get(c) || 0) + 1);
      if (hasOther && !top5Set.has(c)) otherCount += 1;
    });

    const labels = hasOther ? [...top5, 'Other'] : [...top5];
    const values = top5.map((s) => counts.get(s) || 0);
    if (hasOther) values.push(otherCount);

    charts.push({
      id: 'chart-status-pie',
      title: `${cleanLabel(compositionCol)} Distribution`,
      badge: 'Overall Composition',
      subtitle: `Share of total ${rowCount.toLocaleString('en-IN')} records`,
      type: 'doughnut',
      valueFormat: 'count',
      data: { labels, datasets: [{ data: values, ...sliceColors(labels.length) }] },
      options: standardOptions('doughnut', { isDark: ctx.isDark, unit: ctx.unit }),
    });
  }

  return charts;
}

/**
 * Every chart for a dataset, as descriptors ready for <ChartCard>.
 *
 * @param dataset      the FILTERED dataset
 * @param baseProfiles profiles of the UNFILTERED rows -- axis categories are
 *                     taken from these so a filter changes bar HEIGHTS, not
 *                     which bars exist
 * @param ctx          { unit, isDark, plantTowerMap, plantProjectMap }
 */
export function buildCharts(dataset, baseProfiles, ctx = {}) {
  if (!dataset || !dataset.rows) return [];
  const profiles = baseProfiles || dataset.profiles;
  const cols = Object.keys(profiles);
  const context = { unit: 'cr', isDark: true, ...ctx };

  const name = (dataset.displayName || dataset.fileName || '').toLowerCase();
  const isUnitSales = name.includes('unit details') || (
    cols.some((c) => /^plant$/i.test(c))
    && cols.some((c) => /net\s*value/i.test(c))
    && cols.some((c) => /carpet/i.test(c))
  );
  const isParking = !isUnitSales && (name.includes('parking') || cols.some((c) => /parking\s*material/i.test(c)));

  let specs;
  if (isUnitSales) specs = unitCharts(dataset, cols, context);
  else if (isParking) specs = parkingCharts(dataset, cols, context);
  else specs = genericCharts(dataset, cols, profiles, context);

  return specs.map((spec) => ({
    ...spec,
    config: {
      type: spec.type === 'horizontalBar' || spec.type === 'area' ? (spec.type === 'area' ? 'line' : 'bar') : spec.type,
      data: spec.data,
      options: withLabels(spec.options, context, spec.valueFormat || 'currency'),
    },
  }));
}

/**
 * Rebuilds one chart's config as a different type -- the prototype's
 * convertChartType, which let a bar be switched to a doughnut and back.
 *
 * Only the presentation changes: the same labels and the same numbers are
 * handed to the new type, so a converted chart cannot disagree with the one
 * it replaced.
 */
export function convertChartConfig(spec, targetType, ctx = {}) {
  const context = { unit: 'cr', isDark: true, ...ctx };
  const labels = spec.data.labels || [];
  const firstSeries = spec.data.datasets?.[0]?.data || [];
  const perSlice = {
    backgroundColor: labels.map((_, i) => PALETTE[i % PALETTE.length].bg),
    borderColor: labels.map((_, i) => PALETTE[i % PALETTE.length].main),
  };

  if (['doughnut', 'pie', 'polarArea'].includes(targetType)) {
    return {
      type: targetType === 'polarArea' ? 'polarArea' : targetType,
      data: { labels, datasets: [{ data: firstSeries, ...perSlice, borderWidth: 2 }] },
      options: withLabels(standardOptions(targetType, context), context, spec.valueFormat || 'currency'),
    };
  }

  if (targetType === 'radar') {
    return {
      type: 'radar',
      data: {
        labels,
        datasets: spec.data.datasets.map((ds, i) => ({
          ...ds,
          backgroundColor: PALETTE[i % PALETTE.length].glow,
          borderColor: PALETTE[i % PALETTE.length].main,
          borderWidth: 2,
          fill: true,
        })),
      },
      options: withLabels(standardOptions('radar', context), context, spec.valueFormat || 'currency'),
    };
  }

  if (targetType === 'line' || targetType === 'area') {
    return {
      type: 'line',
      data: {
        labels,
        datasets: spec.data.datasets.map((ds, i) => ({
          ...ds,
          borderColor: PALETTE[i % PALETTE.length].main,
          backgroundColor: PALETTE[i % PALETTE.length].glow,
          fill: targetType === 'area',
          tension: 0.35,
          borderWidth: 2.5,
          pointRadius: labels.length > 30 ? 0 : 4,
        })),
      },
      options: withLabels(standardOptions('line', context), context, spec.valueFormat || 'currency'),
    };
  }

  const isStacked = spec.data.datasets.length > 1;
  return {
    type: 'bar',
    data: {
      labels,
      datasets: spec.data.datasets.map((ds, i) => ({
        ...ds,
        backgroundColor: spec.data.datasets.length === 1 ? perSlice.backgroundColor : PALETTE[i % PALETTE.length].bg,
        borderColor: spec.data.datasets.length === 1 ? perSlice.borderColor : PALETTE[i % PALETTE.length].main,
        borderWidth: 1.5,
        borderRadius: 4,
      })),
    },
    options: withLabels(
      standardOptions(targetType === 'horizontalBar' ? 'horizontalBar' : 'bar', { ...context, isStacked }),
      context,
      spec.valueFormat || 'currency',
    ),
  };
}
