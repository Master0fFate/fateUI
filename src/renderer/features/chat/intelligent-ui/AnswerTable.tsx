import { SkinGlyph } from '../../../skins/SkinProvider';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';

export interface AnswerTableProps {
  headers: string[];
  rows: unknown[][];
  caption?: string | undefined;
  renderCell: (value: unknown) => ReactNode;
  disabled: boolean;
  headerControl?: ReactNode;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const rowLimit = 128;

// Sort a whole column by quantity only when the units agree. Leave
// versions, IDs and mixed currencies to the locale-aware string sort.
export function quantities(rows: unknown[][], column: number) {
  if (!rows.length) return null;
  let unit: string | undefined;
  const values: number[] = [];
  for (const row of rows) {
    const cell = row[column];
    let value: number;
    let suffix = '';
    if (typeof cell === 'number') value = cell;
    else if (typeof cell === 'string') {
      const match = /^([+-]?)([$€£¥]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(%|[A-Za-z]{1,6})?$/u.exec(cell.trim());
      if (!match) return null;
      value = Number(match[1]! + match[3]!.replaceAll(',', '') + (match[4] ?? ''));
      suffix = match[2]! + (match[5] ?? '');
    } else return null;
    if (!Number.isFinite(value) || (unit !== undefined && unit !== suffix)) return null;
    unit = suffix;
    values.push(value);
  }
  return { values, unit: unit ?? '' };
}

export function AnswerTable({ headers, rows, caption, renderCell, disabled, headerControl }: AnswerTableProps) {
  const [sort, setSort] = useState<{ column: number; ascending: boolean } | null>(null);
  const sortable = headers.map((_, column) => rows.length > 1 && rows.every((row) =>
    typeof row[column] === 'string' || typeof row[column] === 'number'));
  const numeric = headers.map((_, column) => quantities(rows, column));
  const active = sort && sortable[sort.column] ? sort : null;
  const indexed = rows.map((row, index) => ({ row, index }));
  if (active) {
    const { column, ascending } = active;
    const values = numeric[column]?.values;
    indexed.sort((a, b) => {
      const order = values ? values[a.index]! - values[b.index]!
        : collator.compare(String(a.row[column]), String(b.row[column]));
      return ascending ? order : -order;
    });
  }

  return <div className="iui-table-scroll" tabIndex={0} role="region" aria-label={caption || 'Data table'}>
    <table className="iui-table">
      {caption ? <caption>{caption}</caption> : null}
      <thead><tr>{headers.map((header, column) => {
        const sorted = active?.column === column;
        const direction = sorted ? (active.ascending ? 'ascending' : 'descending') : undefined;
        const Icon = sorted ? (active.ascending ? ArrowUp : ArrowDown) : ArrowUpDown;
        return <th key={column} scope="col" data-numeric={Boolean(numeric[column])} aria-sort={direction}>
          {sortable[column] && header ? (
            <button type="button" disabled={disabled} onClick={() => setSort(
              sorted && !active.ascending ? null : { column, ascending: !sorted },
            )}>
              {header}<SkinGlyph text={sorted ? active.ascending ? '^' : 'v' : ''}><Icon size={12} aria-hidden="true" /></SkinGlyph>
            </button>
          ) : header}
          {column === 0 && headerControl}
        </th>;
      })}</tr></thead>
      <tbody>{indexed.slice(0, rowLimit).map(({ row, index }) => (
        <tr key={index}>{headers.map((_, column) => {
          const value = row[column];
          return <td key={column} data-numeric={Boolean(numeric[column])}>
            {typeof value === 'boolean' ? String(value) : renderCell(value)}
          </td>;
        })}</tr>
      ))}</tbody>
    </table>
    {!rows.length ? <p className="iui-caption">No matching rows</p> : null}
    {rows.length > rowLimit ? <p className="iui-caption">Showing {rowLimit} of {rows.length} rows</p> : null}
  </div>;
}
