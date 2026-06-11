import * as Menu from '@radix-ui/react-dropdown-menu';
import { useState } from 'react';
import { BeforeAfter, Crop, Cursor, SidebarLeft, SidebarRight, ZoomIn, ZoomOut } from '../controls/icons';
import { useI18n } from '../i18n';
import { historyClick, type UndoEntry } from '../state/editHistory';
import { clearHistory, goToStep, currentFitZoom, redo, setOriginal, setTool, solveNow, toggleCompare, undo, useSession, zoomStep, zoomTo, zoomToFit } from '../state/session';
import { settingsStore, useSettings } from '../state/settings';
import { WorkIcon } from './WorkbenchIcons';
import './HistoryMenu.css';

function HistoryEntries() {
  const {tz}=useI18n();
  const past=useSession(s=>s.undo),future=useSession(s=>s.redo),earlier=useSession(s=>s.earlier);
  const locked=useSession(s=>s.batchExporting || !s.selection);
  const [choice,setChoice]=useState<{past:UndoEntry[];future:UndoEntry[];index:number;time:number}|null>(null);
  // Discard a pending selection if the timeline changes while the menu is open.
  const previous=choice?.past===past && choice.future===future ? choice : null;
  const current=past.length,selected=previous?.index??current;
  function row(index:number,label:string) {
    return <Menu.RadioItem key={index} className="menu-item" value={String(index)}
      aria-current={index===current?'step':undefined} onSelect={event=>{
        const next=historyClick(previous,index,performance.now());
        if(next.go && index!==current && !locked){goToStep(index);return;}
        event.preventDefault();
        setChoice({past,future,index,time:next.time});
      }}>
      {index===current && <span className="check">●</span>}{label}
    </Menu.RadioItem>;
  }
  return <>
    <Menu.RadioGroup className="history-steps" value={String(selected)}>
      {[...past,...future.slice().reverse()].map((entry,i)=>row(i+1,new Date(entry.time).toLocaleTimeString()+' · '+entry.label)).reverse()}
      {row(0,earlier?tz('Earlier edits','较早的编辑'):tz('Original','初始状态'))}
    </Menu.RadioGroup>
    <Menu.Separator className="hairline"/>
    <Menu.Item className="menu-item" disabled={locked || selected===current} onSelect={()=>goToStep(selected)}>
      {tz('Go to This Step','转到此步骤')}
    </Menu.Item>
    <Menu.Item className="menu-item" disabled={locked || !past.length&&!future.length}
      onSelect={()=>{if(window.confirm(tz('Clear this photo’s history and keep its current edit?','清除此照片的编辑历史，保留当前调整？')))clearHistory();}}>
      {tz('Clear history…','清除历史…')}
    </Menu.Item>
  </>;
}

export function TopBar() {
  const {t,tz} = useI18n();
  const left = useSettings(s => s.leftCollapsed), right = useSettings(s => s.rightCollapsed);
  const engine = useSession(s => s.engineSession), original = useSession(s => s.showingOriginal), comparing = useSession(s => s.comparing);
  const selection = useSession(s => s.selection), busy = useSession(s => s.developing), tool = useSession(s => s.tool);
  const canUndo = useSession(s => s.undo.length > 0), canRedo = useSession(s => s.redo.length > 0);
  const view = useSession(s => s.view), fit = useSession(s => s.fitZoom);
  return <div className="topbar stage-tools" data-testid="topbar" aria-label={tz('Viewer tools','查看工具')}>
    <div className="tool-group desk-only"><button className="icon-btn" aria-pressed={!left} title={left ? t('helpDevelopRailShow') : t('helpDevelopRailHide')} onClick={() => settingsStore.getState().set('leftCollapsed',!left)}><SidebarLeft/></button></div>
    <div className="tool-group">
      <button className={'icon-btn '+ (tool==='select' ? 'active':'')} disabled={!selection} title={t('helpSelect')+' (V)'} onClick={() => setTool('select')}><Cursor/></button>
      <button className={'icon-btn '+ (tool==='crop' ? 'active':'')} disabled={!selection} aria-pressed={tool==='crop'} title={tz('Crop (C)','裁剪（C）')} onClick={() => setTool(tool==='crop' ? 'select' : 'crop')} data-testid="crop-tool"><Crop/></button>
    </div>
    <div className="tool-group"><button className="icon-btn" title={tz('Undo','撤销')} disabled={!canUndo || !selection} onClick={undo}><WorkIcon name="undo"/></button><button className="icon-btn" title={tz('Redo','重做')} disabled={!canRedo || !selection} onClick={redo}><WorkIcon name="redo"/></button>
      <Menu.Root><Menu.Trigger className="icon-btn" title={tz('Edit history','编辑历史')} aria-label={tz('Edit history','编辑历史')} disabled={!selection}>◷</Menu.Trigger>
        <Menu.Portal><Menu.Content className="menu" sideOffset={5}>
          <HistoryEntries key={selection}/>
        </Menu.Content></Menu.Portal></Menu.Root></div>
    <span className="tools-space"/>
    <button className="process-tool" disabled={!engine || busy} onClick={() => void solveNow()} title={tz('Solve exposure and the enlarger filter pack','计算曝光与放大机滤色')} data-testid="process">{t('actionSolve')}</button>
    <div className="tool-group"><button className={'plain-tool' + (original ? ' active' : '')} disabled={!selection} onClick={() => setOriginal(!original)} aria-pressed={original}>{t('actionOriginal')}</button>
    <button className={'icon-btn' + (comparing ? ' active' : '')} disabled={!selection} title={t('helpBeforeAfter')+' (Y)'} aria-pressed={comparing} onClick={toggleCompare}><BeforeAfter size={18}/></button></div>
    <div className="tool-group zoom-group"><button className="icon-btn" disabled={!selection || tool === 'crop'} title={t('helpZoomOut')} onClick={() => zoomStep(-1,currentFitZoom)}><ZoomOut/></button>
    <Menu.Root><Menu.Trigger className="zoom-pill" disabled={!selection || tool==='crop'} title={t('helpFit')} data-testid="zoom-pill">{!selection || view.fit ? tz('Fit','适合') : Math.round((view.fit ? fit : view.zoom)*100)+'%'}</Menu.Trigger><Menu.Portal><Menu.Content className="menu" sideOffset={4}>
      <Menu.Item className="menu-item" onSelect={zoomToFit}>{t('helpFit')}</Menu.Item>{[0.25,0.5,1,2,4].map(z => <Menu.Item key={z} className="menu-item" onSelect={() => zoomTo(z)}>{z*100}%</Menu.Item>)}
    </Menu.Content></Menu.Portal></Menu.Root>
    <button className="icon-btn" disabled={!selection || tool==='crop'} title={t('helpZoomIn')} onClick={() => zoomStep(1,currentFitZoom)}><ZoomIn/></button></div>
    <div className="tool-group desk-only"><button className="icon-btn" title={right ? t('helpEditRailShow') : t('helpEditRailHide')} aria-pressed={!right} onClick={() => settingsStore.getState().set('rightCollapsed',!right)}><SidebarRight/></button></div>
  </div>;
}
