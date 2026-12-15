import { SkinGlyph } from '../../../skins/SkinProvider';
import { ChartNoAxesCombined, Table2 } from 'lucide-react';
import { Fragment, useState } from 'react';
import { AnswerTable } from './AnswerTable';

interface ChartProps {
  type: 'bar' | 'line' | 'area' | 'donut';
  data: Record<string, unknown>[];
  x: string;
  series: string[] | string;
  format?: string | undefined;
  label?: string | undefined;
  disabled: boolean;
  onShowTable?: () => void;
}

interface ChartData {
  labels: string[];
  keys: string[];
  values: number[][];
  format: (value: number, compact?: boolean) => string;
  min: number;
  max: number;
}

const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
const percent = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 });
const scientific = new Intl.NumberFormat('en-US', { notation: 'scientific', maximumSignificantDigits: 4 });

function chartLabel(value: number, format: string | undefined, compact = false) {
  const magnitude = Math.abs(value);
  const suffix = format === 'percent' ? '%' : '';
  // Keep tiny measurements distinct from zero and fit totals inside the ring.
  if ((magnitude > 0 && magnitude < 0.001) || magnitude >= 1e15 || (compact && magnitude >= 1000)) {
    const formatter = magnitude < 0.001 || magnitude >= 1e15 ? scientific : compactNumber;
    return (value < 0 ? '-' : '') + (format === 'currency' ? '$' : '') + formatter.format(magnitude) + suffix;
  }
  if (format === 'currency') return currency.format(value);
  return (suffix && magnitude >= 1 ? percent : decimal).format(value) + suffix;
}

function chartNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  // Models also emit JSON numbers as strings. Never turn absent data into zero.
  return typeof value === 'string' && /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu.test(value) ? Number(value) : NaN;
}

function cellText(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '—';
}

// Keep the full numeric values available for copying and sorting. Switching
// views must not turn a percentage into an ambiguous unitless number.
function columnLabel(key: string, format: string | undefined) {
  if (format === 'percent' && !key.includes('%')) return `${key} (%)`;
  if (format === 'currency' && !/\$|\bUSD\b/iu.test(key)) return `${key} (USD)`;
  return key;
}

function Bars({ labels, keys, values, min, max, format }: ChartData) {
  const span = max - min;
  return <div className="iui-bars">
    {values.map((row, i) => <Fragment key={i}>
      <span className="iui-bar-label" style={{ gridRow: `span ${keys.length}` }}>{labels[i]}</span>
      {row.map((value, j) => <Fragment key={j}>
        <span className="iui-bar-track">
          <span className={`iui-chart-color-${j}`} style={{
            marginLeft: `${(Math.min(0, value) - min) / span * 100}%`,
            width: `${Math.abs(value) / span * 100}%`,
          }} />
        </span>
        <span className="iui-bar-value" aria-label={`${keys[j]} ${format(value)}`}>{format(value)}</span>
      </Fragment>)}
    </Fragment>)}
  </div>;
}

function Trend({ labels, keys, values, min, max, format, area, disabled }: ChartData & { area: boolean; disabled: boolean }) {
  const [cursor, setCursor] = useState<number>();
  const last = values.length - 1;
  const current = Math.min(cursor ?? last, last);
  const x = (index: number) => last ? index / last * 100 : 50;
  const y = (value: number) => 100 * ((max - value) / (max - min));
  const midpoint = min + (max - min) / 2;
  const ticks = last < 2 || (last <= 5 && labels.every((label) => label.length <= 12))
    ? labels : [labels[0], labels[last]];
  const readout = keys.map((key, j) => `${key} ${format(values[current]![j]!)}`).join(', ');
  return <>
    <div className="iui-trend">
      <div className="iui-scale"><span>{format(max)}</span><span>{format(midpoint)}</span><span>{format(min)}</span></div>
      <div className="iui-plot" onPointerMove={(event) => {
        if (disabled || event.pointerType === 'touch') return;
        const { left, width } = event.currentTarget.getBoundingClientRect();
        if (width > 0) setCursor(Math.max(0, Math.min(last, Math.round((event.clientX - left) / width * last))));
      }}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {midpoint !== 0 && <line x1="0" x2="100" y1="50" y2="50" className="iui-chart-grid" vectorEffect="non-scaling-stroke" />}
          <line x1="0" x2="100" y1={y(0)} y2={y(0)} className="iui-chart-axis" vectorEffect="non-scaling-stroke" />
          {keys.map((key, j) => {
            const points = values.map((row, i) => `${x(i)},${y(row[j]!)}`).join(' ');
            return <g key={key} className={`iui-line-series-${j}`}>
              {area && last > 0 && <polygon points={`0,${y(0)} ${points} 100,${y(0)}`} fill="currentColor" opacity=".1" />}
              <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            </g>;
          })}
        </svg>
        {last > 0 && last <= 8 && values.map((row, i) => row.map((value, j) => i !== current && (
          <i key={i + '-' + j} aria-hidden="true" className={`iui-plot-point iui-chart-color-${j}`}
            style={{ left: `${x(i)}%`, top: `${y(value)}%` }} />
        )))}
        <span className="iui-crosshair" style={{ left: `${x(current)}%` }} aria-hidden="true">
          {values[current]!.map((n, j) => <i key={j} className={`iui-chart-color-${j}`} style={{ top: `${y(n)}%` }} />)}
        </span>
        {last > 0 && <input type="range" min={0} max={last} step={1} value={current} disabled={disabled}
          aria-label="Inspect data point" aria-valuetext={`${labels[current]}, ${readout}`}
          onChange={(event) => setCursor(Number(event.target.value))} />}
      </div>
      <div className="iui-axis-labels">
        {ticks.map((tick, i) => <span key={i} title={tick}>{tick}</span>)}
      </div>
    </div>
    <div className="iui-chart-legend">
      <strong>{labels[current]}</strong>
      {keys.map((key, j) => <span key={key}><i className={`iui-chart-color-${j}`} />{key} <b>{format(values[current]![j]!)}</b></span>)}
    </div>
  </>;
}

function Donut({ labels, values, format }: ChartData) {
  const total = values.reduce((sum, row) => sum + row[0]!, 0);
  let angle = 0;
  const stops = values.map(([value], i) => {
    const start = angle;
    angle += total ? value! / total * 360 : 0;
    return `var(--iui-chart-${i % 4}) ${start}deg ${angle}deg`;
  });
  return <div className="iui-donut-layout">
    <div className="iui-donut" style={{ background: total ? `conic-gradient(${stops.join(',')})` : 'var(--theme-border)' }}>
      <span title={format(total)} aria-label={format(total)}>{format(total, true)}</span>
    </div>
    <div className="iui-chart-legend iui-chart-legend-vertical">
      {labels.map((label, i) => <span key={i}><i className={`iui-chart-color-${i % 4}`} />{label}<b>{format(values[i]![0]!)}</b></span>)}
    </div>
  </div>;
}

export function AnswerChart({ type, data, x, series, format, label, disabled, onShowTable }: ChartProps) {
  const [table, setTable] = useState(false);
  const records = Array.isArray(data) ? data.slice(0, 512) : [];
  const rows = records.slice(0, 64);
  const requested = typeof series === 'string' ? [series] : Array.isArray(series) ? series : [];
  if (!rows.length) return disabled ? null : <span className="iui-caption">No chart data</span>;
  if (records.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
    return disabled ? null : <span className="iui-caption">Expected a list of chart records</span>;
  }
  const labels = rows.map((row) => cellText(row[x]));
  // Some models supply the ordered categories followed by the value field
  // instead of the series field list. Accept that spelling only on exact evidence.
  const categorySeries = format && !['number', 'currency', 'percent'].includes(format)
    && requested.length === rows.length && format !== x
    && rows.every((row, i) => row && Object.hasOwn(row, x) && labels[i] === requested[i]
      && Object.hasOwn(row, format) && Number.isFinite(chartNumber(row[format])));
  const keys = format && categorySeries ? [format] : [...new Set(requested.slice(0, 5))];
  const values = rows.map((row) => keys.map((key) => chartNumber(row?.[key])));
  const all = values.flat();
  const min = Math.min(0, ...all);
  const max = Math.max(0, ...all) || (min < 0 ? 0 : 1);
  const canPlot = records.length <= 64 && keys.length > 0 && keys.length <= 4
    && rows.every((row) => Object.hasOwn(row, x) && (typeof row[x] === 'string' || typeof row[x] === 'number'))
    && (!format || categorySeries || ['number', 'currency', 'percent'].includes(format))
    && Number.isFinite(max - min)
    && (type !== 'donut' || (keys.length === 1 && min >= 0 && Number.isFinite(all.reduce((sum, value) => sum + value, 0))));
  if (!canPlot) {
    // Preserve the supplied records if the fields don't identify a valid plot.
    const headers = [...new Set(records.flatMap((row) => Object.keys(row)))].slice(0, 16);
    return disabled ? null : <AnswerTable headers={headers} caption={label} disabled={disabled}
      rows={records.map((row) => headers.map((key) => row[key]))} renderCell={cellText} />;
  }
  const title = label || `${keys.join(', ')} by ${x}`;
  const chart: ChartData = {
    labels, keys, values, min, max,
    format: (n, compact) => chartLabel(n, format, compact),
  };
  const button = table ? 'Show chart' : 'Show data table';
  const Icon = table ? ChartNoAxesCombined : Table2;
  return <figure className="iui-chart" aria-label={title}>
    <figcaption>{title}
      <button className="iui-icon" type="button" aria-label={button} title={button} disabled={disabled}
        onClick={onShowTable ?? (() => setTable(!table))}><SkinGlyph text={table ? 'plot' : 'data'}><Icon aria-hidden="true" size={15} /></SkinGlyph></button>
    </figcaption>
    {table ? (
      <AnswerTable headers={[x, ...keys.map((key) => columnLabel(key, format))]} disabled={disabled}
        rows={values.map((row, i) => [labels[i], ...row])}
        renderCell={cellText} />
    ) : type === 'bar' ? <>
      <Bars {...chart} />
      {keys.length > 1 && <div className="iui-chart-legend">{keys.map((key, i) => <span key={key}><i className={`iui-chart-color-${i}`} />{key}</span>)}</div>}
    </> : type === 'donut' ? <Donut {...chart} /> : <Trend {...chart} area={type === 'area'} disabled={disabled} />}
  </figure>;
}
