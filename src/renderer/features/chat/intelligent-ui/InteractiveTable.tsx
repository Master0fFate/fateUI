import { SkinGlyph } from '../../../skins/SkinProvider';
import { ChartColumn } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { AnswerChart } from './AnswerChart';
import { AnswerTable, quantities, type AnswerTableProps } from './AnswerTable';

// Offer a plot only when the table supplies one unambiguous series. This
// path also works for old Markdown answers and never evaluates cell text.
function barSeries({ headers, rows }: AnswerTableProps) {
  if (headers.length !== 2 || rows.length < 2 || rows.length > 64) return;
  const [x, key] = headers;
  if (!x || !key || x === key || rows.some(([name]) => typeof name !== 'string' || !name.trim())) return;
  const amounts = quantities(rows, 1);
  if (!amounts || !['', '$', '%'].includes(amounts.unit)) return;
  if (!Number.isFinite(Math.max(...amounts.values) - Math.min(...amounts.values))) return;
  const format = amounts.unit === '$' ? 'currency' : amounts.unit === '%' ? 'percent' : 'number';
  return { x, series: key, format, data: rows.map(([name], i) => ({ [x]: name, [key]: amounts.values[i] })) };
}

export function InteractiveTable(props: AnswerTableProps) {
  const [plot, setPlot] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const changing = useRef(false);
  const series = barSeries(props);
  const visible = Boolean(series && plot);
  const toggle = () => {
    changing.current = true;
    setPlot(!visible);
  };
  useLayoutEffect(() => {
    if (!changing.current) return;
    changing.current = false;
    root.current?.querySelector<HTMLButtonElement>(visible ? 'figcaption button' : 'th .iui-icon')?.focus();
  }, [visible]);

  if (!series) return <AnswerTable {...props} />;
  return <div ref={root} className="iui-table-views">
    <div hidden={visible}>
      <AnswerTable {...props} headerControl={
        <button type="button" className="iui-icon" aria-label="Show bar chart" title="Show bar chart"
          disabled={props.disabled} onClick={toggle}><SkinGlyph text="bar"><ChartColumn aria-hidden="true" size={15} /></SkinGlyph></button>
      } />
    </div>
    {visible && <AnswerChart type="bar" {...series} label={props.caption} disabled={props.disabled} onShowTable={toggle} />}
  </div>;
}
