import { useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { tz } from '../i18n';
import { StockPreviews } from './StockPreviews';
import { WorkIcon } from '../windows/WorkbenchIcons';

export interface StockRow {
  id: string;
  name: string;
  shortName?: string;
  header?: boolean;
  cine?: boolean;
  swatch?: string;
  iso?: number;
  kind?: string;
  disabled?: boolean;
  reason?: string | null;
}

export function StockList({ rows, selected, onSelect, testId }: { rows: StockRow[]; selected: string; onSelect: (id: string) => void; testId?: string }) {
  const [compare, setCompare] = useState(false);
  const [open, setOpen] = useState(false);
  const current = rows.find(r => r.id === selected);
  const film = testId === 'film-list';
  const category = current?.kind ?? '';
  const medium = film
    ? category.includes('b&w') ? tz('Black & white negative','黑白负片') : category.includes('slide') ? tz('Reversal film','反转片') : current?.cine ? tz('Cinema negative','电影负片') : tz('Color negative','彩色负片')
    : category.includes('b&w') ? tz('Silver gelatin paper','银盐相纸') : current?.cine ? tz('Print film','电影拷贝片') : tz('Photographic paper','摄影相纸');
  return <><DropdownMenu.Root open={open} onOpenChange={setOpen}>
    <DropdownMenu.Trigger asChild>
      <button className={'stock-choice' + (film ? ' film-choice' : '')} data-testid={testId} aria-label={tz('Choose ', '选择') + (film ? tz('film stock', '胶片') : tz('print stock','相纸'))} disabled={!current}>
        <span className="stock-symbol" style={{ '--stock': current?.swatch ?? 'var(--accent)' } as React.CSSProperties}><WorkIcon name={film ? 'film' : 'paper'} size={24}/></span>
        <span className="stock-choice-name"><strong>{current?.shortName ?? current?.name ?? selected}</strong><small>{current?.id.startsWith('__') ? tz('Output','输出') : medium}{current?.iso ? ' · ISO ' + current.iso : ''}</small></span>
        <WorkIcon name="down" size={13}/>
      </button>
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal><DropdownMenu.Content className="menu stock-menu" sideOffset={5} align="start">
      {rows.map(r => r.header
        ? <DropdownMenu.Label key={r.id} className="menu-label">{r.name}</DropdownMenu.Label>
        : <DropdownMenu.Item key={r.id} className={'menu-item stock-option' + (r.id === selected ? ' chosen' : '')} data-stock={r.id} disabled={r.disabled} title={r.reason ?? r.name} onSelect={() => onSelect(r.id)}>
          <span className="stock-swatch" style={{ background: r.swatch ?? 'var(--dim)' }} /><span>{r.name}</span>{r.id === selected && <span className="stock-tick">✓</span>}
        </DropdownMenu.Item>)}
    </DropdownMenu.Content></DropdownMenu.Portal>
  </DropdownMenu.Root>
    <button className="btn stock-preview-open" onClick={()=>setCompare(true)}>{film?tz('Compare films','比较胶片'):tz('Compare papers','比较相纸')}</button>
    {compare && <StockPreviews film={film} rows={rows} selected={selected} close={()=>setCompare(false)} pick={onSelect}/>}
  </>;
}
