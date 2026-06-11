import { tagDensity } from './sheetDensity';
import { saveBlob } from '../host/workspace';
import { baseName } from '../platform';
import { dimensions, type Film, type Table } from './model';
import { readFilm } from './store';
import { tz } from '../i18n';
import { qr } from './tableQR';
export type SheetStyle='layout'|'table'|'poster';
export function rulers(ctx:CanvasRenderingContext2D,w:number,h:number,flat=false,films:readonly Film[]=[]) {
  ctx.save();
  ctx.fillStyle=flat?'white':'#eaeae7';
  ctx.fillRect(0,0,w,h);
  // The pad shader suppresses its ink under every film, including where two
  // transparencies overlap. Clipping once per film keeps their union cut out.
  for(const f of films){
    const paper=new Path2D();
    paper.rect(0,0,w,h);
    const film=new Path2D();
    film.rect(-f.width/2,-f.height/2,f.width,f.height);
    paper.addPath(film,new DOMMatrix().translate(w/2+f.x,h/2-f.y).rotate(-f.angle));
    ctx.clip(paper,'evenodd');
  }
  // Flat paper mixes white with (.33,.335,.35) at .82 coverage in encoded sRGB.
  ctx.globalCompositeOperation='multiply';
  ctx.fillStyle='rgb(45.06% 45.47% 46.7%)';
  ctx.beginPath();
  for(const [horizontal,length] of [[true,w],[false,h]] as const){
    for(let n=1;n<=length-.5;n++){
      const cm=n%10===0, width=cm?.2:.15, depth=cm?4.2:n%5===0?2.8:1.8;
      if(horizontal)ctx.rect(n-width/2,0,width,depth);
      else ctx.rect(0,n-width/2,depth,width);
    }
  }
  ctx.fill();
  // Each centimetre has a 5.7 × 3.8 mm cell. Metal centres the system medium
  // figures by advance width and sizes the zero's actual ink to 60% of the cell.
  const font=' -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
  ctx.font='500 100px'+font;
  const zero=ctx.measureText('0');
  const scale=3.8*.6/(zero.actualBoundingBoxAscent+zero.actualBoundingBoxDescent || 73);
  const baseline=(zero.actualBoundingBoxAscent-zero.actualBoundingBoxDescent)*scale/2;
  ctx.font='500 '+(100*scale)+'px'+font;
  ctx.textAlign='center';ctx.textBaseline='alphabetic';
  for(let n=1;n*10<w-2;n++)ctx.fillText(String(n),n*10,4.35+1.9+baseline);
  for(let n=1;n*10<h-2;n++)ctx.fillText(String(n),3.6+2.85,n*10+baseline);
  ctx.restore();
}

// SHADOW_FRAG on flat paper samples the distance to a rectangle in millimetres.
// Gradients on the sides and circular quadrants on the corners share this profile.
export function contactLine(ctx:CanvasRenderingContext2D,width:number,height:number) {
  const reach=2.8, x=-width/2, y=-height/2;
  function shade(gradient:CanvasGradient) {
    for(let i=0;i<=64;i++){
      const d=reach*i/64;
      gradient.addColorStop(i/64,'rgb(11% 8.5% 6% / '+(.1*Math.exp(-d/.35))+')');
    }
    ctx.fillStyle=gradient;
  }
  for(const sign of [-1,1]){
    const edgeY=sign*height/2,edgeX=sign*width/2;
    shade(ctx.createLinearGradient(0,edgeY,0,edgeY+sign*reach));
    ctx.fillRect(x,edgeY,width,sign*reach);
    shade(ctx.createLinearGradient(edgeX,0,edgeX+sign*reach,0));
    ctx.fillRect(edgeX,y,sign*reach,height);
    for(const sy of [-1,1]){
      const cy=sy*height/2;
      shade(ctx.createRadialGradient(edgeX,cy,0,edgeX,cy,reach));
      ctx.fillRect(edgeX,cy,sign*reach,sy*reach);
    }
  }
}
// The strip shader works on encoded Display P3 values. Its flat setting still
// has .01 gloss, plus warm light through the cut edge that decays over .22 mm.
const gloss=Float64Array.from({length:256},(_,c)=>c+.01*(255-.8*c));
const decodeSRGB=(v:number)=>v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4;
const encodeSRGB=(v:number)=>255*(v<=.0031308 ? v*12.92 : 1.055*v**(1/2.4)-.055);
const [red,green,blue]=[1,.99,.97].map(decodeSRGB) as [number,number,number];
const cutEdge=[.8224621*red+.1775380*green,.0331941*red+.9668058*green,
  .0170827*red+.0723974*green+.9105199*blue].map(encodeSRGB);

export function drawFlatFilm(ctx:CanvasRenderingContext2D,bitmap:CanvasImageSource,width:number,height:number){
  // Work in destination pixels. A rotated film crossing tiles has continuous
  // geometry and sampling; at large export sizes only one small tile is live.
  const m=ctx.getTransform(), inverse=m.inverse(), hw=width/2, hh=height/2;
  const corners=[[-hw,-hh],[-hw,hh],[hw,-hh],[hw,hh]].map(([x,y])=>m.transformPoint({x,y}));
  const x0=Math.max(0,Math.floor(Math.min(...corners.map(p=>p.x))));
  const y0=Math.max(0,Math.floor(Math.min(...corners.map(p=>p.y))));
  const x1=Math.min(ctx.canvas.width,Math.ceil(Math.max(...corners.map(p=>p.x))));
  const y1=Math.min(ctx.canvas.height,Math.ceil(Math.max(...corners.map(p=>p.y))));
  if(x1<=x0 || y1<=y0)return;
  const tile=document.createElement('canvas');
  tile.width=Math.min(1024,x1-x0);tile.height=Math.min(256,y1-y0);
  const buffer=tile.getContext('2d',{colorSpace:'display-p3',willReadFrequently:true});
  if(!buffer)throw Error(tz('The browser cannot draw this sheet.','浏览器无法绘制印样。'));
  ctx.save();ctx.resetTransform();ctx.globalCompositeOperation='multiply';
  try{
    for(let y=y0;y<y1;y+=tile.height)for(let x=x0;x<x1;x+=tile.width){
      const w=Math.min(x1-x,tile.width),h=Math.min(y1-y,tile.height);
      buffer.resetTransform();buffer.clearRect(0,0,w,h);
      buffer.setTransform(m.a,m.b,m.c,m.d,m.e-x,m.f-y);
      buffer.drawImage(bitmap,-hw,-hh,width,height);
      const image=buffer.getImageData(0,0,w,h,{colorSpace:'display-p3'}),data=image.data;
      for(let j=0;j<h;j++){
        let lx=inverse.a*(x+.5)+inverse.c*(y+j+.5)+inverse.e;
        let ly=inverse.b*(x+.5)+inverse.d*(y+j+.5)+inverse.f;
        for(let i=0;i<w;i++,lx+=inverse.a,ly+=inverse.b){
          const index=4*(j*w+i);
          if(!data[index+3])continue;
          const distance=Math.max(Math.abs(lx)-hw,Math.abs(ly)-hh);
          const light=distance < -2 ? 0 : .22*Math.exp(Math.min(0,distance)/.22);
          for(let c=0;c<3;c++){
            const base=gloss[data[index+c]!]!;
            data[index+c]=base+(cutEdge[c]!-base)*light;
          }
        }
      }
      buffer.putImageData(image,0,0);
      ctx.drawImage(tile,0,0,w,h,x,y,w,h);
    }
  }finally{ctx.restore();}
}

export async function exportSheet(table:Table,shortEdge:number,requested:'png'|'jpeg',style:SheetStyle='layout',download=true) {
  const {width:w,height:h}=dimensions(table), rim=style==='layout'?0:2.6, vertical=h>w;
  const unit=Math.max(w,h)/297, tw=w+2*rim, th=h+2*rim, m=14*unit;
  const shadow=20.4, drop=2.7;
  const outerW=style==='poster'?tw+(vertical?28:66)*unit:tw+(style==='table'?2*shadow:0);
  const outerH=style==='poster'?th+(vertical?70:28)*unit:th+(style==='table'?2*shadow:0);
  const k=style==='poster'?2400/Math.max(outerW,outerH):shortEdge/Math.min(tw,th);
  const canvas=document.createElement('canvas');
  canvas.width=Math.round(outerW*k);canvas.height=Math.round(outerH*k);
  const ctx=canvas.getContext('2d',{colorSpace:'display-p3'});
  if(!ctx)throw Error(tz('The browser cannot draw this sheet.','浏览器无法绘制印样。'));
  const ox=style==='poster'?m:style==='table'?shadow:0, oy=style==='poster'?m:style==='table'?shadow-drop:0;
  ctx.scale(k,k);
  if(style==='poster'){ctx.fillStyle='#fafafa';ctx.fillRect(0,0,outerW,outerH);}
  if(rim) {
    ctx.save();ctx.shadowColor='rgba(0,0,0,.32)';ctx.shadowBlur=6*k;ctx.shadowOffsetY=drop*k;
    const g=ctx.createLinearGradient(ox,oy,ox+tw,oy+th);
    g.addColorStop(0,'#b5b7b9');g.addColorStop(.4,'#e6e8e8');g.addColorStop(1,'#95989b');
    ctx.fillStyle=g;ctx.beginPath();ctx.roundRect(ox,oy,tw,th,4.2);ctx.fill();ctx.restore();
  }
  ctx.save();ctx.translate(ox+rim,oy+rim);ctx.beginPath();
  if(rim)ctx.roundRect(0,0,w,h,1.6);else ctx.rect(0,0,w,h);
  ctx.clip();rulers(ctx,w,h,style==='layout',style==='layout'?table.items:[]);
  for(const f of table.items) {
    const blob=await readFilm(f.path);
    if(!blob)throw Error(tz('Missing print: ','缺少冲印结果：')+baseName(f.path));
    const bmp=await createImageBitmap(blob);
    ctx.save();ctx.translate(w/2+f.x,h/2-f.y);ctx.rotate(-f.angle*Math.PI/180);
    if(style==='layout') {
      contactLine(ctx,f.width,f.height);
      drawFlatFilm(ctx,bmp,f.width,f.height);
    }else ctx.drawImage(bmp,-f.width/2,-f.height/2,f.width,f.height);
    ctx.restore();bmp.close();
  }
  ctx.restore();
  if(style==='poster'){
    const x=vertical?m:m+tw+12*unit, y=vertical?m+th+12*unit:m;
    const logo=await fetch('/assets/spektra.png').then(r=>r.blob()).then(createImageBitmap);
    const logoY=vertical?y+7.5*unit:y;ctx.drawImage(logo,x,logoY,15*unit,15*unit);logo.close();
    const tx=vertical?x+19.2*unit:x,ty=vertical?y+14.7*unit:y+23.5*unit;
    ctx.fillStyle='#1d1d1f';ctx.font='600 '+6*unit+'px sans-serif';ctx.fillText('SpektraLab',tx,ty);
    ctx.font=3.5*unit+'px sans-serif';ctx.fillText(tz('Not a filter. A print.','一张冲印照片。'),tx,ty+5.3*unit);
    const side=30*unit,qx=vertical?outerW-m-side:x,qy=vertical?y:m+th-side;
    ctx.fillStyle='white';ctx.fillRect(qx,qy,side,side);
    const cell=Math.floor(side*k/(qr.length+4)),cx=Math.round(qx*k),cy=Math.round(qy*k);
    ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.fillStyle='#1d1d1f';
    qr.forEach((row,j)=>{for(let i=0;i<row.length;i++)if(row[i]==='1')ctx.fillRect(cx+(i+2)*cell,cy+(j+2)*cell,cell,cell);});ctx.restore();
    ctx.fillStyle='#1d1d1f';ctx.font=3.5*unit+'px sans-serif';ctx.textAlign=vertical?'right':'left';
    ctx.fillText('spektralab.app',vertical?qx-4*unit:qx,vertical?qy+side/2:qy-4*unit);
  }
  const format=style==='poster'?'jpeg':style==='table'?'png':requested;
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error(tz('Unable to encode the sheet.','印样编码失败。'))),'image/'+format,style==='poster'?.96:.92));
  const file=new File([await tagDensity(blob,k)],'SpektraWeb-'+table.paper+'-'+(style==='poster'?'poster':'contact-sheet')+'.'+(format==='jpeg'?'jpg':'png'),{type:blob.type});
  if(download)saveBlob(file,file.name);
  return file;
}
