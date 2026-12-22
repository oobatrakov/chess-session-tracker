// График рейтинга: чистый SVG без библиотек.
// Точки стоят на равных интервалах по номеру партии, а не по времени:
// паузы между игровыми днями не растягивают график.

import { getLocale, outcomeLabel, t } from './i18n.js';

export const CLASS_COLORS = {
  bullet: '#F2C14E',
  blitz: '#B6F26A',
  rapid: '#8FB8FF',
  classical: '#92A2B6',
  daily: '#64758A',
  unknown: '#64758A',
};

const PAD = { top: 16, right: 14, bottom: 26, left: 46 };

const escapeXml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
  })[char]);

const formatDate = (unixSeconds) =>
  new Date(unixSeconds * 1000).toLocaleDateString(getLocale(), { day: '2-digit', month: '2-digit' });

const formatTime = (unixSeconds) =>
  new Date(unixSeconds * 1000).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });

const formatTooltipDate = (unixSeconds) =>
  new Date(unixSeconds * 1000).toLocaleString(getLocale(), {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

const sameDay = (first, second) =>
  new Date(first * 1000).toDateString() === new Date(second * 1000).toDateString();

/**
 * @param {Array} input либо массив точек [{value,endTime,outcome}], либо массив серий
 *   [{label, color, points:[{value,endTime,outcome}]}]
 * @param {{width?:number,height?:number,showOutcomes?:boolean}} options
 */
export function buildRatingChart(input, options = {}) {
  const { width = 820, height = 250, showOutcomes = true } = options;

  let series = Array.isArray(input) ? input : [];
  if (series.length && series[0]?.value !== undefined) {
    series = [{ label: t('chart.series'), color: CLASS_COLORS.blitz, points: series }];
  }
  series = series.filter((item) => Array.isArray(item?.points) && item.points.length);
  if (!series.length) return '';

  // Общий порядок партий по времени — от него считаем равномерные позиции по X.
  const ordered = [];
  for (const item of series) {
    for (const point of item.points) ordered.push(point);
  }
  ordered.sort((a, b) => (a.endTime ?? 0) - (b.endTime ?? 0));
  const position = new Map(ordered.map((point, index) => [point, index]));

  const values = ordered.map((point) => point.value);
  const minTime = ordered[0].endTime ?? 0;
  const maxTime = ordered[ordered.length - 1].endTime ?? 0;

  const innerWidth = width - PAD.left - PAD.right;
  const innerHeight = height - PAD.top - PAD.bottom;

  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 20;
  const yMin = min - span * 0.15;
  const yMax = max + span * 0.15;

  const xAt = (point) => {
    if (ordered.length === 1) return PAD.left + innerWidth / 2;
    return PAD.left + (position.get(point) / (ordered.length - 1)) * innerWidth;
  };
  const yAt = (value) => PAD.top + (1 - (value - yMin) / (yMax - yMin)) * innerHeight;

  const gridRows = 4;
  const grid = Array.from({ length: gridRows + 1 }, (_, index) => {
    const value = Math.round(yMin + ((yMax - yMin) * index) / gridRows);
    const y = yAt(value).toFixed(1);
    return (
      `<line class="chart-gridline" x1="${PAD.left}" x2="${width - PAD.right}" y1="${y}" y2="${y}"/>` +
      `<text class="chart-label" x="${PAD.left - 10}" y="${y}" text-anchor="end" dominant-baseline="middle">${value}</text>`
    );
  }).join('');

  const multi = series.length > 1;
  const radius = ordered.length > 140 ? 2.2 : ordered.length > 60 ? 3.2 : 4.2;

  const areaPath = !multi
    ? (() => {
        const points = series[0].points;
        if (points.length < 2) return '';
        const line = points
          .map((point, index) => `${index === 0 ? 'M' : 'L'}${xAt(point).toFixed(1)},${yAt(point.value).toFixed(1)}`)
          .join(' ');
        const bottom = (height - PAD.bottom).toFixed(1);
        return `<path class="chart-area" d="${line} L${xAt(points[points.length - 1]).toFixed(1)},${bottom} L${xAt(points[0]).toFixed(1)},${bottom} Z"/>`;
      })()
    : '';

  const pointKind = (point) => point.kind ?? (point.outcome ? 'game' : 'month');
  const pointAttrs = (point, item) => {
    const attrs = [
      `data-rating="${point.value}"`,
      `data-time="${point.endTime ?? 0}"`,
      `data-kind="${pointKind(point)}"`,
    ];
    if (item?.label) attrs.push(`data-series="${escapeXml(item.label)}"`);
    if (point.timeClass) attrs.push(`data-time-class="${escapeXml(point.timeClass)}"`);
    if (point.outcome) attrs.push(`data-outcome="${escapeXml(point.outcome)}"`);
    if (point.color) attrs.push(`data-color="${escapeXml(point.color)}"`);
    if (point.opponent) attrs.push(`data-opponent="${escapeXml(point.opponent)}"`);
    if (point.opponentRating != null) attrs.push(`data-opponent-rating="${point.opponentRating}"`);
    if (point.ratingDiff != null) attrs.push(`data-diff="${point.ratingDiff}"`);
    return attrs.join(' ');
  };

  const paths = series
    .map((item) => {
      const line = item.points
        .map((point, index) => `${index === 0 ? 'M' : 'L'}${xAt(point).toFixed(1)},${yAt(point.value).toFixed(1)}`)
        .join(' ');
      const color = item.color ?? CLASS_COLORS[item.timeClass] ?? CLASS_COLORS.unknown;
      const stroke = multi ? color : 'var(--chart-line, var(--muted))';
      return `<path class="chart-line" style="stroke:${stroke}" d="${line}"/>`;
    })
    .join('');

  const dots = showOutcomes && !multi
    ? series[0].points
        .map((point) => {
          const diff =
            point.ratingDiff == null ? '' : ` · ${point.ratingDiff > 0 ? '+' : ''}${point.ratingDiff}`;
          const tip = `${formatTooltipDate(point.endTime)} · ${outcomeLabel(point.outcome)} · ${point.opponent ?? ''}${diff} · ${t('chart.rating', { value: point.value })}`;
          return `<circle class="chart-point ${point.outcome}" cx="${xAt(point).toFixed(1)}" cy="${yAt(point.value).toFixed(1)}" r="${radius}"><title>${escapeXml(tip)}</title></circle>`;
        })
        .join('')
    : series
        .filter((item) => item.points.length === 1)
        .map((item) => {
          const point = item.points[0];
          const color = item.color ?? CLASS_COLORS.unknown;
          return `<circle cx="${xAt(point).toFixed(1)}" cy="${yAt(point.value).toFixed(1)}" r="5" fill="${color}"/>`;
        })
        .join('');

  const hits = series
    .flatMap((item) =>
      item.points.map(
        (point) =>
          `<circle class="chart-hit" cx="${xAt(point).toFixed(1)}" cy="${yAt(point.value).toFixed(1)}" r="11" ${pointAttrs(point, item)}/>`,
      ),
    )
    .join('');

  const axisFormat = sameDay(minTime, maxTime) ? formatTime : formatDate;
  const last = series[0].points[series[0].points.length - 1];
  const summary = multi
    ? t('chart.summaryMulti', { series: series.length, points: ordered.length })
    : t('chart.summarySingle', { points: ordered.length, first: series[0].points[0].value, last: last.value });

  return `<svg class="chart-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet" role="img"
      aria-label="${escapeXml(t('chart.aria', { summary }))}">
    <g class="chart-grid">${grid}</g>
    ${areaPath}
    ${paths}
    ${dots}
    ${hits}
    <circle class="chart-focus" r="7" fill="none" hidden/>
    <text class="chart-axis" x="${PAD.left}" y="${height - 8}" text-anchor="start">${axisFormat(minTime)}</text>
    <text class="chart-axis" x="${width - PAD.right}" y="${height - 8}" text-anchor="end">${axisFormat(maxTime)}</text>
  </svg>`;
}
