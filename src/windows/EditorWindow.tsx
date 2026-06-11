import { useEffect, useState } from 'react';
import { Canvas } from '../canvas/Canvas';
import { LeftRail } from '../panels/LeftRail';
import { RightRail } from '../panels/RightRail';
import { settingsStore, useSettings } from '../state/settings';
import { setTool, useSession } from '../state/session';
import {useWatermarkSelection} from '../state/watermarkSelection';
import { Filmstrip } from './Filmstrip';
import { TopBar } from './TopBar';
import { AboutDialog, HostFailure, SettingsDialog } from './Dialogs';
import { ExportPage } from '../export/ExportPage';
import { WorkbenchHeader, type WorkspaceMode } from './WorkbenchHeader';
import { SampleStage, samples, type Sample } from './Samples';
import { WorkIcon } from './WorkbenchIcons';
import { LightTable } from '../lighttable/LightTable';
import { Library } from './Library';
import { useI18n } from '../i18n';
import { baseName } from '../platform';
import '../styles/workbench.css';

type MobilePanel = 'viewer' | 'materials' | 'controls';
export function EditorWindow() {
  const {tz} = useI18n();
  const left = useSettings(s=>s.leftCollapsed), right = useSettings(s=>s.rightCollapsed), strip = useSettings(s=>s.filmstripCollapsed);
  const tab = useSettings(s=>s.parametersTab), batch = useSession(s=>s.batchExporting), selection = useSession(s=>s.selection);
  const status = useSession(s=>s.status), native = useSession(s=>s.nativeSize), developing = useSession(s=>s.developing);
  const params = useSession(s=>s.sidecar.params), catalog = useSession(s=>s.catalog), badge = useSession(s=>s.badge);
  const filmOff = useSession(s=>!!s.sidecar.filmOff);
  const exportOpen = useSession(s=>s.exportOpen);
  const [page,setPage] = useState<'library'|'table'|'editor'>('editor');
  const [sample,setSample] = useState<Sample>(samples[0]);
  const [mobile,setMobile] = useState<MobilePanel>('viewer');
  useEffect(()=>useWatermarkSelection.subscribe((pick,prior)=>{
    if(pick.editing && (!prior.editing || prior.id!==pick.id))setMobile('viewer');
  }),[]);
  useEffect(()=>{
    const show=()=>setMobile('viewer');
    window.addEventListener('spektra-photo-tool',show);
    return ()=>window.removeEventListener('spektra-photo-tool',show);
  },[]);
  const [dragging,setDragging] = useState(false);
  useEffect(() => {
    let depth=0;
    const enter=(e:DragEvent)=>{if(e.dataTransfer?.types.includes('Files')){e.preventDefault();depth++;setDragging(true);}};
    const leave=()=>{depth=Math.max(0,depth-1);if(!depth)setDragging(false);};
    const drop=()=>{depth=0;setDragging(false);};
    window.addEventListener('dragenter',enter);window.addEventListener('dragleave',leave);window.addEventListener('drop',drop);
    return ()=>{window.removeEventListener('dragenter',enter);window.removeEventListener('dragleave',leave);window.removeEventListener('drop',drop);};
  },[]);
  function changeMode(mode:WorkspaceMode) {
    if (mode !== tab) setTool('select');
    setPage(mode==='library'||mode==='table'?mode:'editor');
    if(mode==='preDev'||mode==='postDev'){ settingsStore.getState().set('parametersTab',mode); setMobile(mode==='postDev'?'controls':'viewer'); }
  }
  const size=native ?? (!selection?sample:null);
  return <div className="app-shell">
    <WorkbenchHeader mode={page==='editor'?tab:page} onMode={changeMode}/>
    {page==='table' ? <LightTable onDevelop={()=>changeMode('preDev')}/> : page==='library' ? <Library onDevelop={()=>changeMode('preDev')} onSample={s=>{setSample(s);changeMode('preDev');}}/> : <>
      <div className={'studio-grid '+(left?'left-hidden ':'')+(right?'right-hidden ':'')+'mobile-'+mobile} style={{pointerEvents:batch?'none':undefined}} data-testid="editor">
        <LeftRail />
        <main className="centre">
          <div className="stage-heading"><span><WorkIcon name="photos"/>{tz('Viewer','看片窗')}</span><small>{selection?baseName(selection):sample.file}</small></div>
          <TopBar />
          {selection ? <Canvas/> : <SampleStage sample={sample}/>}
          <div className="photo-status"><span role="status" data-testid="status" className={developing?'busy':''}><i/>{selection ? status || (developing?tz('Developing…','冲洗中…'):badge==='full'?tz('Full resolution','全分辨率'):tz('Preview','预览')) : tz('Sample original','样片原图')}</span>
            {size && <small>{size.width} × {size.height}<span> px</span></small>}
          </div>
          {!strip && <Filmstrip sample={sample} onSample={setSample}/>}
          {selection && <HostFailure/>}
        </main>
        <RightRail sample={selection ? undefined : sample}/>
      </div>
      <nav className="mobile-tabs" aria-label={tz('Workspace panels','工作区面板')}>
        {(['viewer','materials','controls'] as const).map((v,i)=><button key={v} className={v===mobile?'on':''} onClick={()=>setMobile(v)}><WorkIcon name={(['photos','layers','edit'] as const)[i]!}/>{[tz('Viewer','看片窗'),tz('Materials','胶片与相纸'),tz('Controls','参数')][i]}</button>)}
      </nav></>}
    <footer className="work-footer"><span><i/>{tz('SpektraLab engine','SpektraLab 引擎')}</span><span>{filmOff ? tz('No film simulation','未应用胶片模拟') : <>{catalog.stock(params.filmStock)?.name ?? 'Kodak Portra 400'}<b> / </b>{params.scanFilm?tz('Film scan','胶片扫描'):catalog.stock(params.printStock)?.shortName ?? 'Portra Endura'}</>}</span></footer>
    {dragging && <div className="drop-screen"><span><WorkIcon name="photos" size={32}/>{tz('Drop to import photographs','松开即可导入照片')}</span></div>}
    {page !== 'editor' && selection && exportOpen && <Canvas proofOnly/>}
    <SettingsDialog openLibrary={()=>changeMode('library')}/><AboutDialog/><ExportPage/>
  </div>;
}
