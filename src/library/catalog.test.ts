import {describe,expect,it} from 'vitest';
import {splitHistory,moveToStep} from '../state/editHistory';
import {decodeSidecar,encodeSidecar} from '../shared/sidecar';
import {decodeExtras} from '../native/options';
import {tablePlaces} from './macTable';
import {albumOutline,compositionEdit,includeSessionPhotos,joinLayerShelf,mergeMacCatalogue,prepareUpdate,sessionPhotos,withHistory,type Manifest,type Snapshot} from './catalog';

describe('catalog snapshots',()=>{
  it('joins app frame edits with the helper’s effective ratings and retains album membership',()=>{
    const app:Manifest={kind:'spektralab',name:'library.json',warnings:[],albums:[],images:[{
      id:'frame',name:'a.tif',path:'/dcim/a.tif',rating:null,color:null,variants:[
        {id:'frame',frameId:'frame',position:1,rating:null,color:null,edit:{ev:1}},
        {id:'B',frameId:'other',position:2,rating:null,color:null,edit:{ev:2}}]}]};
    const db:Manifest={...app,name:'Roll',albums:[{id:'album',name:'Chosen',images:['photo']}],images:[{
      id:'photo',name:'a.tif',path:'/old/dcim/a.tif',rating:4,color:1,variants:[
        {id:'A',position:1,rating:4,color:1},{id:'b',position:8,rating:3,color:2}]}]};
    const merged=mergeMacCatalogue(app,db);
    expect(merged.images[0]?.variants.map(v=>[v.edit,v.rating,v.frameId])).toEqual([[{ev:1},4,'frame'],[{ev:2},3,'other']]);
    expect(merged.albums[0]?.images).toEqual(['frame']);
    const unrelated={...db,images:['/A/a.tif','/B/a.tif'].map((path,i)=>({...db.images[0]!,path,id:String(i),variants:[]}))};
    expect(mergeMacCatalogue(app,unrelated).images).toHaveLength(3);
  });
  it('joins per-frame repair and watermark shelves before grouping variants',async()=>{
    const lib=new Blob([JSON.stringify({frames:[{id:'a',edit:{params:{}}},{id:'b',edit:{}}]})]);
    const shelf=(name:string,value:object)=>new File([JSON.stringify({frames:{A:value}})],name);
    const fixes=[{id:'speck',version:1}];
    const first=await joinLayerShelf(lib,shelf('repairs.json',fixes));
    const marks=[{id:'mark',stage:'base'}];
    const merged=await joinLayerShelf(first.source,shelf('watermarks.json',marks));
    expect(merged.warnings).toEqual([]);
    expect(JSON.parse(await merged.source.text()).frames.map((f:{edit:unknown})=>f.edit)).toEqual([{params:{},repairs:fixes,watermarks:marks},{}]);
  });
  it('refreshes untouched Capture One labels and preserves edits to local ratings',()=>{
    const path='/imports/'+ 'a'.repeat(64)+'/example.tiff';
    const previous:Snapshot={id:'saved',links:{image:[path]},manifest:{kind:'capture-one',name:'Catalog',warnings:[],albums:[],images:[
      {id:'image',name:'example.tiff',path,rating:5,color:3,variants:[{id:'v',position:1,rating:5,color:3}]},
    ]}};
    const incoming=structuredClone(previous);incoming.id='updated';
    Object.assign(incoming.manifest.images[0]!.variants[0]!,{rating:2,color:7});
    const next=prepareUpdate(previous,incoming,{albums:[],photos:{[path]:{rating:1,color:'yellow'}}});
    expect(next.snapshot.id).toBe(previous.id);expect(next.candidates.get('image')?.path).toBe(path);
    expect(next.notes.photos[path]).toEqual({rating:1,color:'purple'});
  });
});

it('keeps both sides of the Mac undo cursor and their captions',()=>{
  const edit=(exposureCompensationEV:number)=>({schemaVersion:5,params:{exposureCompensationEV}});
  const steps=[-1,0,1,2].map((n,i)=>({seq:10+i,time:1700000000+i,label:{key:'Exposure %@',args:[String(n)]},revision:{edit:edit(n)}}));
  const {history,edit:current}=splitHistory(withHistory(edit(0),{cursor:11,earlier:true,steps}));
  expect(history.undo.map(e=>[e.label,e.edit.params.exposureCompensationEV])).toEqual([['Exposure 0',-1]]);
  expect(history.earlier).toBe(true);
  expect(history.redo.map(e=>e.edit.params.exposureCompensationEV)).toEqual([2,1]);
  expect(moveToStep(history,decodeSidecar(current),3).edit.params.exposureCompensationEV).toBe(2);
});

describe('Mac compositions',()=>{
  const a='/imports/a/photo.tif',b='/imports/b/variants/2/other.tif';
  const sources=new Map([['a',a],['b',b]]);
  const edit={schemaVersion:5,params:{autoExposure:true},filmEdge:{
    active:false,format:'120_6x6',turn:1,framing:{crop:{x:.1,y:.1,width:.8,height:.8}},
  }};
  const left={frame:'A',dated:false},right={frame:'B'};

  it('imports the strip independently of the look and keeps each hole’s date switch',()=>{
    const pair={left,right,turned:true,spacingMM:1.5,onStrip:true};
    const made=compositionEdit({edit,pair},sources)!;
    const saved=decodeSidecar(encodeSidecar(made.sidecar));
    expect(saved.params.filmEdge).toMatchObject({active:true,format:'135_half',turn:0,framing:null});
    expect(saved.decode.exposurePair).toMatchObject({first:a,second:b,mode:'pair',turned:true,spacing:1.5,firstDated:false});
    expect(saved.decode.exposurePair?.secondDated).not.toBe(false);
    const plain=compositionEdit({edit:{...edit,filmEdge:{active:true}},pair:{left:right,right:left}},sources)!;
    expect(plain.sidecar.params.filmEdge.active).toBe(false);
    expect(plain.sidecar.decode.exposurePair?.secondDated).toBe(false);
  });

  it('preserves a single remaining exposure in its own slot, including a short legacy array',()=>{
    const top={frame:'B',exposureEV:-.4,placement:{base:{scale:2},flipped:true}};
    for(const [exposures,empty] of [[[null,top],'first'],[[top,null],'second'],[[top],'second']] as [unknown[],string][]){
      const made=compositionEdit({edit,double:{exposures,origin:'B'}},sources)!;
      expect([made.firstPath,made.secondPath]).toEqual([b,b]);
      const p=decodeSidecar(encodeSidecar(made.sidecar)).decode.exposurePair;
      expect(p).toMatchObject({mode:'double',first:b,second:b,origin:b,empty});
      const active=empty==='first'?'second':'first';
      expect(p?.[active==='first'?'firstPlacement':'secondPlacement']).toMatchObject({scale:2,flipped:true});
      expect(decodeExtras(p).double).toMatchObject({[empty+'_placement']:{hidden:true},[active+'_ev']:-.4});
    }
  });

  it('does not treat missing originals, malformed slots or incomplete half frames as empty exposures',()=>{
    for(const exposures of [[null,null],[{},right],[left,{frame:'missing'}],[null,{frame:'missing'}]]){
      expect(compositionEdit({edit,double:{exposures}},sources)).toBeUndefined();
    }
    expect(compositionEdit({edit,double:{exposures:[left,right],origin:'missing'}},sources)).toBeUndefined();
    expect(compositionEdit({edit,pair:{left,right:null}},sources)).toBeUndefined();
  });

  it('keeps changed sources, the original frame and slot removals across Mac undo and redo',()=>{
    const steps=[[null,right],[left,right],[right,null]].map((exposures,seq)=>({
      seq,time:100+seq,label:{key:'Swap'},revision:{edit,double:{exposures,origin:'B'},sourceDecodes:{B:{temperature:4100+seq}}},
    }));
    const current=compositionEdit(steps[1]!.revision,sources)!;
    expect(current.sidecar.decode.exposurePair).toMatchObject({first:a,second:b,origin:b,secondDecode:{temperature:4101}});
    const {history}=splitHistory(withHistory(encodeSidecar(current.sidecar),{steps,cursor:1,earlier:false},sources));
    expect(history.undo[0]?.edit.decode.exposurePair).toMatchObject({first:b,second:b,origin:b,empty:'first',secondDecode:{temperature:4100}});
    expect(history.redo[0]?.edit.decode).toMatchObject({temperature:4102,exposurePair:{first:b,second:b,origin:b,empty:'second'}});
    expect(()=>withHistory({}, {steps,cursor:1,earlier:false},new Map([['b',b]]))).toThrow(/Locate all originals/);
  });
});

it('links unindexed session photographs to folders and leaves CaptureOne caches out',()=>{
  const file=(relative:string)=>{const f=new File(['x'],relative.split('/').at(-1)!);Object.defineProperty(f,'webkitRelativePath',{value:relative});return f;};
  const db=file('Roll/test.cosessiondb'),files=[db,...['Capture/a.dng','Selects/final/b.jpg','Capture/CaptureOne/Cache/a.jpg','notes.txt'].map(p=>file('Roll/'+p))];
  const manifest:Manifest={kind:'capture-one',warnings:[],name:'Roll',albums:[],images:[{id:'indexed',path:'/old/Capture/a.dng',name:'a.dng',variants:[],rating:3,color:null}]};
  includeSessionPhotos(manifest,sessionPhotos(files,db),db);
  expect(manifest.images.map(i=>i.id)).toEqual(['indexed','file/Selects/final/b.jpg']);
  expect(manifest.albums.map(a=>[a.name,a.parent])).toEqual([['Capture',undefined],['Selects',undefined],['final','directory/Selects/']]);
  const rows=albumOutline(manifest.albums.map(a=>({...a,photos:a.images})));
  expect(rows.map(r=>[r.album.name,r.depth,[...r.photos]])).toEqual([['Capture',0,['indexed']],['Selects',0,['file/Selects/final/b.jpg']],['final',1,['file/Selects/final/b.jpg']]]);
});
it('keeps native on-table frames in stacking order, including tables from schema 1',()=>{
  const places=[{frame:'B',on:true,x:4,y:5,rot:Math.PI/2,z:1},{frame:'A',on:true,x:0,y:-1,rot:0,z:0},{frame:'C',on:false,x:0,y:1,rot:0,z:-1}];
  expect(tablePlaces({schemaVersion:1,portrait:false,places}).map(p=>p.frame)).toEqual(['A','B']);
});
