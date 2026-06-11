"""Compare the LCP host pass against an analytic sensor-coordinate reference."""
from array import array
from io import BytesIO
from math import floor, hypot

from verify_native import linear_tiff


def model(curves, center, hide=False):
    return {"name":"Verification lens", "cx":center[0], "cy":center[1], "hide":hide,
            "table":[value for i in range(1024) for value in curves(i*1.6/1023)]}


def gradient(x,y):
    return 3000+400*x+45*y, 6000+40*x+480*y, 8000+280*x+85*y


def reference(width,height,curves,center):
    """Evaluate the continuous functions directly before applying EXIF orientation."""
    cx,cy=center[0]*width,center[1]*height
    norm=max(hypot(cx-x,cy-y) for x in (0,width) for y in (0,height))
    def pixel(x,y):
        dx,dy=x+.5-cx,y+.5-cy
        radius=hypot(dx,dy)/norm
        green,red,blue,_=curves(radius)
        result=[]
        for channel,factor in enumerate((green*red,green,green*blue)):
            sx,sy=cx+dx*factor,cy+dy*factor
            if not (0<=sx<=width and 0<=sy<=height):
                return (0,0,0)
            x0,y0=floor(sx-.5),floor(sy-.5)
            sample=0
            for ix in (x0,x0+1):
                for iy in (y0,y0+1):
                    if 0<=ix<width and 0<=iy<height:
                        weight=(1-abs(ix+.5-sx))*(1-abs(iy+.5-sy))
                        sample+=gradient(ix,iy)[channel]*weight
            gain=curves(radius*green)[3]
            result.append(round(sample*gain))
        return result
    return pixel


def linear_error(actual,expected):
    assert len(actual)==len(expected) and actual
    def linear(v):
        u=v/65535
        return u/16 if u<16/512 else u**1.8
    a=memoryview(actual).cast('H')
    b=memoryview(expected).cast('H')
    return max(abs(linear(x)-linear(y))*65535 for x,y in zip(a,b))


def verify_lcp(ws,send,raw,settings):
    def upload(name,width,height,fn,orientation=1):
        values=array('H',(v for y in range(height) for x in range(width) for v in fn(x,y)))
        tiff=linear_tiff(width,height,values.tobytes(),orientation)
        return ws.upload(name,None,None,BytesIO(tiff),len(tiff))['path']
    def photo(path,options):
        opened,_=send('open',{'path':path,'params':settings,'decode':options})
        try:
            _,pixels=send('render',{'session':opened['session'],'tier':'full','format':'rgba16','display':'prophoto'})
            return opened,pixels
        finally:
            send('close',{'session':opened['session']})
    def radial(r):
        return 1+.16*r,1+.025*r,1-.03*r,2**(.7*r)

    w,h=64,44
    center=(.32,.61)
    lens={'lcp':model(radial,center),'lens_correction':False}
    warp=reference(w,h,radial,center)
    worst=0
    for orientation in range(1,9):
        source=upload('sensor%d.tif'%orientation,w,h,gradient,orientation)
        target=upload('reference%d.tif'%orientation,w,h,warp,orientation)
        opened,actual=photo(source,lens)
        assert opened['lens_correction']['source']=='LCP'
        _,expected=photo(target,{})
        error=linear_error(actual,expected)
        assert error<3,(orientation,error)
        worst=max(worst,error)
    _,plain=photo(source,{})
    assert linear_error(plain,actual)>5000

    # A constant optical enlargement has a closed-form fit-to-all-channels zoom.
    zoomed,pixels=photo(source,{'lcp':model(lambda _: (1.15,1.06,.97,1),(.5,.5),True)})
    zoom=zoomed['lens_correction']['zoom']
    assert abs(zoom-1.15*1.06)<1e-6 and min(memoryview(pixels).cast('H'))>500

    # The other exposure uses its own profile even when the first has none.
    composition_errors=[]
    for kind in ('double','pair'):
        layout={'second':source,'second_decode':lens,'first_placement':{},'second_placement':{}}
        _,actual=photo(source,{kind:layout})
        _,expected=photo(source,{kind:{**layout,'second':target,'second_decode':{}}})
        error=linear_error(actual,expected)
        assert error<4,(kind,error)
        _,off=photo(source,{kind:{**layout,'second_decode':{}}})
        assert linear_error(actual,off)>1000
        composition_errors.append(round(error,3))

    # The same model processes the real LibRaw decode in both supported ranges.
    for mode in ('headroom','compatible16'):
        _,actual=photo(raw,{**lens,'raw_mode':mode})
        _,off=photo(raw,{'raw_mode':mode})
        assert linear_error(actual,off)>1000, mode

    # Repair finding takes canonical corrected coordinates. The inverse of a
    # constant green scale gives the expected new defect centre independently.
    width,height,px,py=256,180,88,68
    def dust(x,y):
        base=.38+x*.0002+y*.0001
        spot=1-.8*max(0,min(1,3-hypot(x-px,y-py)))
        return [round(65535*base*spot)]*3
    source=upload('dust.tif',width,height,dust)
    frame,_=send('open',{'path':source,'params':settings})
    try:
        moved=[]
        for d in (1.,.75):
            decode={'lcp':model(lambda r:(d,1,1,1),(.5,.5))} if d!=1 else {}
            result,_=send('find_repairs',{'session':frame['session'],'kind':'dust','sensitivity':50,'decode':decode})
            points=[item['points'][0] for item in result['items']]
            expected=(.5+(px+.5-width*.5)/(width*d),.5+(py+.5-height*.5)/(height*d))
            assert any(hypot((p['x']-expected[0])*width,(p['y']-expected[1])*height)<1.1 for p in points),(points,expected)
            moved.append((round(expected[0]*width-.5,1),round(expected[1]*height-.5,1)))
    finally:
        send('close',{'session':frame['session']})
    print(f'LCP: all eight EXIF orientations within {worst:.3f}/65535 linear, zoom {zoom:.6f}; '
          f'double/pair errors {composition_errors}, two RAW modes, dust centres {moved}.',flush=True)
