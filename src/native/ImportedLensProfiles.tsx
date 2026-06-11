import {useEffect,useState} from 'react';
import {tz} from '../i18n';
import {importLensFile,lensFiles,lensKey,removeLensFile,watchLensFiles,type LensFile} from './lcp';
export function useLensFiles(){
  const [files,setFiles]=useState<LensFile[]>([]);
  useEffect(()=>{let live=true;const read=()=>void lensFiles().then(v=>{if(live)setFiles(v);}).catch(()=>{});
    read();const off=watchLensFiles(read);return ()=>{live=false;off();};},[]);return files;
}
export function ImportedLensProfiles(){
  const files=useLensFiles(),[message,setMessage]=useState('');
  return <div><label>{tz('Import lens profiles','导入镜头配置')} <input aria-label={tz('Lens profile files','镜头配置文件')} type="file" accept=".lcp" multiple onChange={async e=>{
    const items=Array.from(e.currentTarget.files??[]);e.currentTarget.value='';const errors:string[]=[];
    for(const f of items)try{await importLensFile(f);}catch(err){errors.push(f.name+' · '+String(err));}
    setMessage(errors.join(' · '));
  }}/></label>{files.map(f=><div className="row" key={f.file}><span>{f.file} · {[...new Set(f.variants.map(lensKey))].join(', ')}</span>
    <button className="btn" onClick={()=>void removeLensFile(f.file)}>{tz('Remove','移除')}</button></div>)}
    {message && <p role="alert">{message}</p>}</div>;
}
