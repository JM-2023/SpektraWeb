import {afterEach,expect,it,vi} from 'vitest';
import {api,saveBlob} from '../host/workspace';
import {closeShareDirectory,exportedFile,isShareOutput,shareDirectory,shareFiles} from './shareFiles';
vi.mock('../host/workspace',()=>({saveBlob:vi.fn(),api:vi.fn()}));
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();});
const file=new File(['jpeg'],'sample.jpg',{type:'image/jpeg'});
it('intercepts only an active share batch, leaving similarly named user folders downloadable',()=>{
  const dir=shareDirectory(),path=dir+'/image.jpg';
  expect(isShareOutput(path)).toBe(true);expect(isShareOutput('/exports/.share-vacation/image.jpg')).toBe(false);
  closeShareDirectory(dir);expect(isShareOutput(path)).toBe(false);
});
it('gives the prepared file to the OS and preserves it if the picker is cancelled',async()=>{
  const share=vi.fn().mockRejectedValue(new DOMException('Dismissed','AbortError'));
  vi.stubGlobal('navigator',{canShare:()=>true,share});
  expect(await shareFiles([file])).toBe('cancelled');
  expect(share).toHaveBeenCalledWith({files:[file]});
  expect(saveBlob).not.toHaveBeenCalled();
});
it('downloads each actual file if the platform cannot share the batch',async()=>{
  const other=new File(['tiff'],'second.tif',{type:'image/tiff'}),share=vi.fn();
  vi.stubGlobal('navigator',{canShare:()=>false,share});
  expect(await shareFiles([file,other])).toBe('downloaded');
  expect(share).not.toHaveBeenCalled();expect(vi.mocked(saveBlob).mock.calls).toEqual([[file,file.name],[other,other.name]]);
});
it('shares the encoded bytes with their image MIME type and final filename',async()=>{
  vi.mocked(api).mockResolvedValue(new Response(new Uint8Array([255,216,255,217])));
  const result=await exportedFile('/exports/.share-uuid/image-2.jpg');
  expect(result.name).toBe('image-2.jpg');expect(result.type).toBe('image/jpeg');
  expect([...new Uint8Array(await result.arrayBuffer())]).toEqual([255,216,255,217]);
});
