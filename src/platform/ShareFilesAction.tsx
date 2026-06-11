import {useState} from 'react';
import {tz} from '../i18n';
import {canShareFiles,downloadFiles,shareFiles} from './shareFiles';

export function ShareFilesAction({files}:{files:File[]}) {
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  if(!files.length)return null;
  const supported=canShareFiles(files);
  return <div className="catalog-actions" role="group" aria-label={tz('Prepared files','已准备好的文件')}>
    <button className="btn primary" disabled={busy} onClick={async()=>{
      setError('');setBusy(true);
      try{await shareFiles(files);}catch(e){setError((e as Error).message);}finally{setBusy(false);}
    }}>{supported?tz('Share files…','分享文件…'):tz('Download files','下载文件')}</button>
    {supported && <button className="btn" onClick={()=>downloadFiles(files)}>{tz('Download files','下载文件')}</button>}
    {error && <small role="alert">{error}</small>}
  </div>;
}
