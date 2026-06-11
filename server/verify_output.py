"""Exercise the same native output transforms as a neutral and an adjusted wide-gamut recipe."""
import io
import json
import os
import struct
from array import array
from pathlib import Path


def tiff_pixels(data, depth=16):
    ifd, = struct.unpack_from('<I',data,4)
    count, = struct.unpack_from('<H',data,ifd)
    tags = {}
    for i in range(count):
        tag, kind, size, word = struct.unpack_from('<HHII',data,ifd+2+12*i)
        if tag in (273,279):
            assert kind == 4
            tags[tag] = (word,) if size == 1 else struct.unpack_from('<'+'I'*size,data,word)
    result = array('H' if depth==16 else 'B')
    for offset, size in zip(tags[273],tags[279]):
        result.frombytes(data[offset:offset+size])
    return result


def wide_recipes(ws, send, path, settings, label):
    frame,_ = send('open',{'path':path,'params':settings})
    sid = frame['session']
    try:
        def render(color):
            info,pixels=send('render',{'session':sid,'tier':'full','format':'rgba16','display':color})
            return info['image'],pixels
        info,p3=render('display-p3')
        # The bytes under the ICC profile, after conversion by the same native writer.
        def written(space, source, raster, suffix):
            name='/exports/wide-'+suffix+'.tif'
            got,_=send('write_image',{'path':name,'format':'tiff16','color_space':space,'source_color_space':source,
                       'width':info['width'],'height':info['height'],'overwrite':True},raster)
            return tiff_pixels(ws.outputs[got['path']].read_bytes())
        for space in ('prophoto','adobe-rgb'):
            _,direct=render(space)
            saved=written(space,space,direct,'direct')
            expected=array('H');expected.frombytes(direct)
            # Neutral exports go straight into the recipe space. They retain the exact 16-bit samples.
            assert all(value==expected[(i//3)*4+i%3] for i,value in enumerate(saved))
            via=written(space,'display-p3',p3,'page')
            differences=[abs(x-y) for x,y in zip(saved,via)]
            assert len(via)==len(saved) and max(differences)>0
            print(label,space,'native recipe vs Display P3 path: RGB sample differences',
                  sum(v!=0 for v in differences),'/',len(differences),'max',max(differences),flush=True)
    finally:
        send('close',{'session':sid})


def extended_targets(ws,send):
    # Same 16-bit Display P3 page codes as the Metal run. The edit's black
    # and white points turn these into negative and above-white values.
    ref=json.loads((Path(__file__).parent/'reference/layer2-extended.json').read_text())
    samples=[(v/65535-.2)/.7 for rgb in ref['page'] for v in rgb]
    data=struct.pack('<'+'f'*len(samples),*samples)
    clipped=array('H')
    for start in range(0,len(samples),3):
        clipped.extend([round(65535*max(0,min(1,x))) for x in samples[start:start+3]]+[65535])
    for space in ('display-p3','srgb','adobe-rgb','prophoto'):
        def save(depth, pixels, pixel_format):
            name='/exports/extended-'+str(depth)+'.tif'
            opts={'path':name,'width':len(samples)//3,'height':1,'format':'tiff'+str(depth),
                  'color_space':space,'source_color_space':'display-p3','source_format':pixel_format,'overwrite':True}
            result,_=send('write_image',opts,pixels)
            return tiff_pixels(ws.outputs[result['path']].read_bytes(),depth)
        for depth in (16,8):
            expected=[v for rgb in ref[space] for v in (rgb[:3] if depth==16 else rgb[3:])]
            actual=save(depth,data,'rgbf32')
            assert len(actual)==len(expected)
            delta=[abs(a-b) for a,b in zip(actual,expected)]
            print(space,depth,'Mac Metal max code difference',max(delta),'exact',delta.count(0),'/',len(delta),flush=True)
            assert max(delta)<=(2 if depth==16 else 0), (space,depth,delta,list(actual),expected)
            if depth==16 and space!='display-p3':
                old=save(depth,clipped.tobytes(),'rgba16')
                clipped_float=struct.pack('<'+'f'*len(samples),*(max(0,min(1,v)) for v in samples))
                bounded=save(depth,clipped_float,'rgbf32')
                print(space,'early clamp only:',max(abs(a-b) for a,b in zip(actual,bounded)),
                      'old RGBA16/old transform:',max(abs(a-b) for a,b in zip(actual,old)),flush=True)
                assert max(abs(a-b) for a,b in zip(actual,bounded))>1000


def verify_outputs(ws,send,raster,plain):
    extended_targets(ws,send)
    # The linear target includes high-chroma patches and independent R/G/B gradients.
    wide_recipes(ws,send,raster,{**plain,'film_bypass':True},'Synthetic ramp')
    photo=os.environ.get('SPEKTRA_TEST_PHOTO')
    if photo:
        file=Path(photo);contents=file.read_bytes()
        path=ws.upload(file.name,None,None,io.BytesIO(contents),len(contents))['path']
        wide_recipes(ws,send,path,plain,'Photographic sample')
