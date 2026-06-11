import {aspectRatio,constrained,isIdentity,type Geometry,type Size} from '@shared/geometry';
import type { ExportRecipe } from './recipes';

export const papers = {
  A5:[148,210], A4:[210,297], A3:[297,420], 'A3+':[329,483],
  Letter:[215.9,279.4], Legal:[215.9,355.6], Tabloid:[279.4,431.8],
  '4×6 in':[101.6,152.4], '5×7 in':[127,177.8], '8×10 in':[203.2,254],
  '11×14 in':[279.4,355.6], '13×19 in':[330.2,482.6],
} as const;
type Rect = Size & { x:number; y:number };
export interface PrintLayout {
  paper: keyof typeof papers | 'custom';
  widthMM:number; heightMM:number;
  unit?: 'mm'|'cm'|'in';
  linked?:boolean;
  orientation:'auto'|'portrait'|'landscape';
  margins: { top:number; right:number; bottom:number; left:number };
  border:number;
  placement:'fit'|'fill';
  position:number;
}
export const DEFAULT_LAYOUT: PrintLayout = {
  paper:'A4', widthMM:210, heightMM:297, orientation:'auto',
  unit:'mm', linked:true, margins:{top:10,right:10,bottom:10,left:10}, border:0, placement:'fit', position:4,
};
export interface SheetPlan { size: Size; placed: Rect; visible: Rect; effectivePPI?:number }
// DevicePolicy.current: (6144 - 1536) MiB / 40 bytes per pixel, rounded down in 4 MP steps.
export const DEVELOP_PIXELS = 120_000_000;
export const HOST_PIXELS = 14204*10652;
export function sheetPlan(layout: PrintLayout, picture: Size, ppi=300, limit=DEVELOP_PIXELS): SheetPlan {
  const mm=layout.paper==='custom' ? [layout.widthMM,layout.heightMM] : papers[layout.paper];
  const landscape=layout.orientation==='landscape' || (layout.orientation==='auto' && picture.width>picture.height);
  const short=Math.min(...mm), long=Math.max(...mm);
  const width=landscape?long:short, height=landscape?short:long;
  const {margins:m,border}=layout;
  const area={x:m.left+border,y:m.top+border,width:width-m.left-m.right-2*border,height:height-m.top-m.bottom-2*border};
  if (!(area.width>0 && area.height>0)) throw Error('The margins and border leave no room for the photograph.');
  const px=(v:number)=>Math.sign(v)*Math.round(Math.abs(v)*ppi/25.4);
  const size={width:px(width),height:px(height)};
  const pixelLimit=Math.min(DEVELOP_PIXELS,limit);
  if (size.width * size.height > pixelLimit) throw Error('The paper exceeds the renderer’s pixel limit at this resolution.');
  const scale=(layout.placement==='fill'?Math.max:Math.min)(area.width/picture.width,area.height/picture.height);
  const w=picture.width*scale,h=picture.height*scale;
  const x=area.x+(area.width-w)*(layout.position%3)/2;
  const y=area.y+(area.height-h)*Math.floor(layout.position/3)/2;
  const rect=(l:number,t:number,r:number,b:number):Rect=>({x:px(l),y:px(t),width:px(r)-px(l),height:px(b)-px(t)});
  const visible=rect(Math.max(x,area.x),Math.max(y,area.y),Math.min(x+w,area.x+area.width),Math.min(y+h,area.y+area.height));
  if (visible.width<1 || visible.height<1) throw Error('The photograph occupies less than one pixel on the sheet.');
  const placed=rect(x,y,x+w,y+h);
  if ((placed.width!==visible.width || placed.height!==visible.height) && placed.width*placed.height>pixelLimit)
    throw Error('The photograph exceeds the renderer’s pixel limit when scaled to fill the sheet.');
  const fraction=Math.min(picture.width/placed.width,picture.height/placed.height);
  return {size,placed,visible,...(fraction<1 ? {effectivePPI:Math.max(1,Math.floor(ppi*fraction+1e-9))} : {})};
}

export const modeOfSize=(r:ExportRecipe)=>r.sizeMode ?? (r.longEdge ? 'long' : 'full');
export const DEFAULT_SIZE={long:2048,short:1080,mp:12} as const;
export type EdgeLimits={long:number;short:number};
export function largestEdges(frames:readonly Size[]):EdgeLimits {
  if(!frames.length)return {long:99999,short:99999};
  let long=16,short=16;
  for(const {width,height} of frames){
    long=Math.max(long,width,height);
    short=Math.max(short,Math.min(width,height));
  }
  return {long:Math.min(99999,long),short:Math.min(99999,short)};
}

type PrintUnit=NonNullable<ExportRecipe['printUnit']>;
export function localPrintUnit(locale=Intl.DateTimeFormat().resolvedOptions().locale):PrintUnit {
  const region=new Intl.Locale(locale).maximize().region;
  return region==='US'||region==='LR'||region==='MM'?'in':'cm';
}
function unitMM(unit:PrintUnit){return unit==='in'?25.4:unit==='cm'?10:1;}
export function measureText(mm:number,unit:PrintUnit,optional=false):string {
  if(optional && !mm)return '';
  return String(Number((mm/unitMM(unit)).toFixed(unit==='mm'?1:2)));
}
// Preserve the stored millimetres on a focus change or unit switch. A cleared
// print dimension is stored as zero, distinct from an unset recipe default.
export function typedMeasure(text:string,kept:number,unit:PrintUnit,min:number,max:number,optional=false):number {
  const t=text.trim();
  if(t===measureText(kept,unit,optional))return kept;
  if(!t)return optional?0:kept;
  const value=Number(t.replace('−','-').replace(',','.'));
  if(!Number.isFinite(value))return kept;
  if(optional && value<=0)return 0;
  return Math.max(min,Math.min(max,value*unitMM(unit)));
}

export function finishedCut(g:Geometry,size:Size) {
  const ratio=aspectRatio(g.aspect,size.width/size.height);
  if(isIdentity(g) || !ratio || Math.abs(g.crop.width*size.width/(g.crop.height*size.height)/ratio-1)<=.005)return g;
  return constrained(g,size);
}

export function scaledDecode(source:Size,edge:number):Size {
  const ratio=Math.min(1,edge/Math.max(source.width,source.height));
  return {width:Math.max(1,Math.round(source.width*ratio)),height:Math.max(1,Math.round(source.height*ratio))};
}

function evenEdge(edge:number,source:Size) {
  let a=source.width,b=source.height;
  while(b){const rest=a%b;a=b;b=rest;}
  const unit=2*Math.max(source.width,source.height)/a;
  return unit<=64 && edge>=unit ? Math.floor(edge/unit)*unit : edge;
}

export function planImage(r:ExportRecipe,full:Size,previewLongEdge:number,source:Size=full,canvas:Size=full,hostLimit=HOST_PIXELS,
  laid?:(decode:Size)=>Size) {
  const {width,height}=full, ppi=r.ppi??300,long=Math.max(source.width,source.height);
  const largest=Math.max(source.width*source.height,canvas.width*canvas.height);
  // A camera's nominal 120 MP may be up to 2% larger. The engine's absolute
  // frame limit is strict even inside that allowance.
  const cap=Math.min(1,Math.sqrt(hostLimit/largest),
    largest>DEVELOP_PIXELS*1.02 ? Math.sqrt(DEVELOP_PIXELS/largest) : 1);
  const mode=modeOfSize(r);
  let scale=1,edgeTarget=0,side:((s:Size)=>number)|undefined;
  let w=r.printWidthMM??254,h=r.printHeightMM??203.2;
  let wpx=Infinity,hpx=Infinity;
  switch(mode){
    case 'preview':scale=previewLongEdge>0 ? previewLongEdge/long : 1;break;
    case 'mp':{
      const target=(r.megapixels??DEFAULT_SIZE.mp)*1e6;
      if(target>0 && width*height>target*1.02)scale=Math.sqrt(target/(width*height));break;
    }
    case 'print':{
      if(w>0 && h>0)[w,h]=width>=height?[Math.max(w,h),Math.min(w,h)]:[Math.min(w,h),Math.max(w,h)];
      if(!(w>0 || h>0))throw Error('Enter a print width or height.');
      if(w>0)wpx=Math.max(1,Math.round(w*ppi/25.4));
      if(h>0)hpx=Math.max(1,Math.round(h*ppi/25.4));
      const byWidth=wpx/width<=hpx/height;
      const length=byWidth?width:height,other=byWidth?height:width;
      edgeTarget=Math.max(length>=other?Math.ceil(16*length/other):16,byWidth?wpx:hpx);
      side=s=>byWidth?s.width:s.height;break;
    }
    case 'long':edgeTarget=r.longEdge||DEFAULT_SIZE.long;side=s=>Math.max(s.width,s.height);break;
    case 'short':edgeTarget=r.shortEdge??DEFAULT_SIZE.short;side=s=>Math.min(s.width,s.height);break;
  }
  if(side && edgeTarget>0)scale=edgeTarget/side(full);
  const capped=cap<1 && cap<=scale;
  scale=Math.min(1,cap,scale);
  let edge=Math.max(1,Math.round(long*scale));
  if(capped)edge=evenEdge(edge,source);
  else if(mode==='mp' && scale<1){
    const target=(r.megapixels??DEFAULT_SIZE.mp)*1e6,pixels=width*height;
    const whole=[2,3,4,5,6,7,8].find(k=>source.width%k===0 && source.height%k===0 && pixels/k**2>=target/1.02 && pixels/k**2<=target*1.02);
    edge=whole?long/whole:evenEdge(edge,source);
  }
  if(capped)while(edge>1 && Math.round(source.width*edge/long)*Math.round(source.height*edge/long)>hostLimit)edge--;
  const estimate=laid ?? ((decode:Size)=>scaledDecode(full,Math.max(width,height)*Math.max(decode.width,decode.height)/long));
  let size=estimate(scaledDecode(source,edge));
  if(laid && side && !capped && scale<1){
    for(let i=0;i<4 && edge<long && side(size)<edgeTarget;i++){
      const next=laid(scaledDecode(source,edge+1));
      if(side(next)>edgeTarget)break;
      edge++;size=next;
    }
  }
  function resolutionFor(size:Size){
    if(mode!=='print')return r.tagResolution?ppi:undefined;
    const fits=size.width<=wpx+1 && size.height<=hpx+1,meets=size.width>=wpx-1 || size.height>=hpx-1;
    return fits && meets ? ppi : Math.max(1,Math.ceil(Math.max(w>0?size.width*25.4/w:0,h>0?size.height*25.4/h:0)-1e-9));
  }
  return {size,resolution:resolutionFor(size),resolutionFor,capped,decodeLongEdge:edge<long ? edge : undefined,side,edgeTarget};
}
export function imagePlan(r:ExportRecipe,original:Size,previewLongEdge:number,source:Size=original) {
  const {size,resolution}=planImage(r,original,previewLongEdge,source);
  return {size,resolution};
}
