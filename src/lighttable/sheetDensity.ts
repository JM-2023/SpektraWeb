// Browser canvas encoders may omit the physical dimensions or assume 96 dpi.
export async function tagDensity(blob:Blob, pixelsPerMM:number):Promise<Blob> {
  const bytes=new Uint8Array(await blob.arrayBuffer());
  const view=new DataView(bytes.buffer);
  if(blob.type==='image/png'){
    const phys=new Uint8Array(21), data=new DataView(phys.buffer);
    data.setUint32(0,9);phys.set([112,72,89,115],4);
    const ppm=Math.round(pixelsPerMM*1000);
    data.setUint32(8,ppm);data.setUint32(12,ppm);phys[16]=1;
    let crc=0xffffffff;
    for(const byte of phys.subarray(4,17)){
      crc^=byte;
      for(let i=0;i<8;i++)crc=(crc>>>1)^(crc&1?0xedb88320:0);
    }
    data.setUint32(17,~crc);
    const parts:BlobPart[]=[blob.slice(0,8)];
    for(let at=8;at+12<=bytes.length;){
      const end=at+12+view.getUint32(at);
      const type=view.getUint32(at+4);
      if(end>bytes.length)throw Error('Incomplete PNG chunk');
      if(type!==0x70485973)parts.push(blob.slice(at,end));
      if(type===0x49484452)parts.push(phys);
      at=end;
    }
    return new Blob(parts,{type:blob.type});
  }
  // JFIF density is integral. EXIF stores the original paper scale as a rational.
  const dpi=Math.round(pixelsPerMM*25.4);
  for(let at=2;bytes[at]===255 && bytes[at+1]!==218 && bytes[at+1]!==217;){
    const length=view.getUint16(at+2);
    if(length<2 || at+2+length>bytes.length)throw Error('Incomplete JPEG segment');
    if(bytes[at+1]===224 && length>=16 && view.getUint32(at+4)===0x4a464946){
      bytes[at+11]=1;view.setUint16(at+12,dpi);view.setUint16(at+14,dpi);
    }
    at+=2+length;
  }
  const exif=new Uint8Array(76), dir=new DataView(exif.buffer);
  exif.set([255,225,0,74,69,120,105,102,0,0,77,77,0,42,0,0,0,8,0,3]);
  const entry=(i:number,tag:number,type:number,value:number)=>{
    const at=20+i*12;dir.setUint16(at,tag);dir.setUint16(at+2,type);dir.setUint32(at+4,1);
    dir.setUint32(at+8,value);
  };
  entry(0,282,5,50);entry(1,283,5,58);entry(2,296,3,2<<16);
  for(const at of [60,68]){dir.setUint32(at,Math.round(pixelsPerMM*25.4*10000));dir.setUint32(at+4,10000);}
  return new Blob([bytes.subarray(0,2),exif,bytes.subarray(2)],{type:blob.type});
}
