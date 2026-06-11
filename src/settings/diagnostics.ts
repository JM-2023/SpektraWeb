import {host} from '../host/client';
import {saveBlob} from '../host/workspace';
import {renderLog} from '../platform/browser';
import {sessionStore} from '../state/session';

// Small ZIP with uncompressed entries. The browser log is capped at 300 lines.
export function logZip(files:Record<string,string>) {
  const enc=new TextEncoder(),chunks:Uint8Array<ArrayBuffer>[]=[], directory:Uint8Array<ArrayBuffer>[]=[];
  let offset=0, length=0;
  for(const [name,text] of Object.entries(files)){
    const filename=enc.encode(name),data=enc.encode(text);
    let crc=-1;for(const byte of data){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
    crc=~crc;
    const local=new Uint8Array(30+filename.length),l=new DataView(local.buffer);
    l.setUint32(0,0x04034b50,true);l.setUint16(4,20,true);l.setUint32(14,crc,true);l.setUint32(18,data.length,true);l.setUint32(22,data.length,true);l.setUint16(26,filename.length,true);local.set(filename,30);
    const central=new Uint8Array(46+filename.length),c=new DataView(central.buffer);
    c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);c.setUint32(16,crc,true);c.setUint32(20,data.length,true);c.setUint32(24,data.length,true);c.setUint16(28,filename.length,true);c.setUint32(42,offset,true);central.set(filename,46);
    chunks.push(local,data);directory.push(central);offset+=local.length+data.length;length+=central.length;
  }
  const end=new Uint8Array(22),e=new DataView(end.buffer);
  e.setUint32(0,0x06054b50,true);e.setUint16(8,directory.length,true);e.setUint16(10,directory.length,true);e.setUint32(12,length,true);e.setUint32(16,offset,true);
  return new Blob([...chunks,...directory,end],{type:'application/zip'});
}
export async function exportLogZip(){
  const s=sessionStore.getState(),status=await host().diagnostics();
  saveBlob(logZip({'render.log':renderLog(),'engine.json':JSON.stringify({build:s.hello?.build_info,status},null,2)}),'SpektraWeb-diagnostics.zip');
}
