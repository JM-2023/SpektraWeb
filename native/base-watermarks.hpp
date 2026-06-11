// The clean decode is metered before the mark. The film sees one linear ProPhoto
// scene containing the mark and is developed at that original meter reading.
namespace base_marks {
struct Meter {
    bool automatic = false;
    double user_ev = 0, total_ev = 0;
    void apply(Json& params) const {
        params.set("auto_exposure",Json(false));
        params.set("exposure_compensation_ev",number(total_ev));
    }
    void restore(Json& params) const {
        params.set("auto_exposure",Json(automatic));
        params.set("exposure_compensation_ev",number(user_ev));
    }
};
struct Point {double x,y;};
using Marks = std::optional<Meter>;
static double held(const Json& obj,const char* key,double fallback,double lo,double hi) {
    const double n=obj.at(key).as_double(fallback);
    if(!std::isfinite(n)) throw HostError{"bad_request","Nonfinite watermark coordinate"};
    return std::clamp(n,lo,hi);
}

static Marks draw(FloatImage& image,const Json& base) {
    if(!base.is_object())return {};
    const Json& items=base.at("items");
    if(!items.is_array() || items.items().size()>4)throw HostError{"bad_request","Invalid watermark list"};
    if(items.items().empty())return {};
    const Json& geometry=base.at("geometry"), crop=geometry.at("crop");
    const double cw=held(crop,"width",1,.00001,1)*image.width, ch=held(crop,"height",1,.00001,1)*image.height;
    const double cx=held(crop,"x",0,0,1)*image.width+cw*.5, cy=held(crop,"y",0,0,1)*image.height+ch*.5;
    const double angle=held(geometry,"angle",0,-45,45)*std::acos(-1.)/180.;
    const int turns=(int(held(geometry,"quarterTurns",0,0,3))+int(held(base,"turns",0,0,3)))%4;
    const double cs=std::cos(angle), sn=std::sin(angle);
    const bool flipx=geometry.at("flipH").as_bool(false), flipy=geometry.at("flipV").as_bool(false);
    const double w=turns%2 ? ch : cw, h=turns%2 ? cw : ch, short_side=std::min(w,h), long_side=std::max(w,h);
    auto toSource=[&](Point point) {
        double u=point.x/w-.5,v=point.y/h-.5;
        if(flipx)u=-u;
        if(flipy)v=-v;
        if(turns%2){std::swap(u,v);v=-v;}
        if(turns>=2){u=-u;v=-v;}
        return Point{cx+u*cw*cs-v*ch*sn,cy+u*cw*sn+v*ch*cs};
    };

    Meter meter;
    meter.automatic=base.at("auto").as_bool(false);
    meter.user_ev=held(base,"exposure",0,-8,8);
    meter.total_ev=meter.user_ev;
    if(meter.automatic) {
        const std::string method=optional_string(base,"method","balanced");
        const bool cropped=cw!=image.width || ch!=image.height || angle!=0;
        const double gain = cropped ? hole_gain(gate_geometry(image,geometry),method,meter.user_ev) : hole_gain(image,method,meter.user_ev);
        meter.total_ev=std::clamp(std::log2(gain),-8.,8.);
    }
    const double white=.184*std::exp2((base.at("di").as_bool(false)?4.5:3)-meter.total_ev);
    std::array<double,256> linear{};
    for(unsigned i=0;i<256;++i){const double t=i/255.;linear[i]=t<=.04045?t/12.92:std::pow((t+.055)/1.055,2.4);}
    // Bradford-adapted D65 sRGB to D50 ProPhoto (the matrix in WatermarkBase.swift).
    const double pro[3][3]={{.5293459,.3300728,.1405813},{.0983743,.8734610,.0281647},{.0168832,.1176725,.8654443}};
    for(const Json& p:items.items()){
        const std::string path=require_string(p,"path");
        int pw,ph,channels;
        if(!stbi_info(path.c_str(),&pw,&ph,&channels) || pw<1 || ph<1 || pw>8192 || ph>8192)
            throw HostError{"bad_request","Invalid watermark PNG"};
        std::unique_ptr<stbi_uc,decltype(&stbi_image_free)> pixels(stbi_load(path.c_str(),&pw,&ph,&channels,4),stbi_image_free);
        if(!pixels)throw HostError{"decode_failed","Cannot decode watermark PNG"};
        const double aspect=double(pw)/ph, mw=short_side*held(p,"size",.3,.02,std::max(.02,long_side*std::min(1.,aspect)/short_side)), mh=mw/aspect;
        const std::string anchor=optional_string(p,"anchor","br");
        const double dx=held(p,"dx",.5,-1e5,1e5)*short_side,dy=held(p,"dy",.5,-1e5,1e5)*short_side;
        const Point c={std::clamp(anchor=="br"||anchor=="tr"?w-dx:dx,0.,w),std::clamp(anchor=="br"||anchor=="bl"?h-dy:dy,0.,h)};
        const double rotation=held(p,"rotation",0,-1e6,1e6),cc=std::cos(rotation),ss=std::sin(rotation),opacity=held(p,"opacity",1,0,1);
        const Point origin=toSource(c),x1=toSource({c.x+mw*cc,c.y+mw*ss}),y1=toSource({c.x-mh*ss,c.y+mh*cc});
        const Point u={x1.x-origin.x,x1.y-origin.y},v={y1.x-origin.x,y1.y-origin.y};
        const double det=u.x*v.y-u.y*v.x;
        if(std::abs(det)<1e-12)continue;
        const int bx=int(std::ceil((std::abs(u.x)+std::abs(v.x))*.5))+1, by=int(std::ceil((std::abs(u.y)+std::abs(v.y))*.5))+1;
        unsigned int fill[3]={};const std::string color=p.at("fill").as_string();
        const bool filled=color.size()==7 && color[0]=='#' && std::sscanf(color.c_str()+1,"%2x%2x%2x",&fill[0],&fill[1],&fill[2])==3;
        for(int y=std::max(0,int(origin.y)-by);y<std::min(int(image.height),int(origin.y)+by+1);++y)
            for(int x=std::max(0,int(origin.x)-bx);x<std::min(int(image.width),int(origin.x)+bx+1);++x){
                const double xx=x+.5-origin.x, yy=y+.5-origin.y;
                const double px=((xx*v.y-yy*v.x)/det+.5)*pw-.5, py=((yy*u.x-xx*u.y)/det+.5)*ph-.5;
                if(px< -1 || py< -1 || px>=pw || py>=ph)continue;
                const int x0=int(std::floor(px)),y0=int(std::floor(py));
                double rgb[3]={},alpha=0;
                for(int j=0;j<2;++j)for(int i=0;i<2;++i){
                    const int sx=x0+i,sy=y0+j;if(sx<0 || sx>=pw || sy<0 || sy>=ph)continue;
                    const auto* tex=pixels.get()+4*(size_t(sy)*pw+sx);
                    const double weight=(1-std::abs(px-sx))*(1-std::abs(py-sy))*opacity*tex[3]/255.;
                    alpha+=weight;for(int k=0;k<3;++k)rgb[k]+=weight*linear[filled?fill[k]:tex[k]];
                }
                float* dst=image.rgb.data()+3*(size_t(y)*image.width+x);
                for(int k=0;k<3;++k)dst[k]=float((1-alpha)*dst[k]+white*(pro[k][0]*rgb[0]+pro[k][1]*rgb[1]+pro[k][2]*rgb[2]));
            }
    }
    return meter;
}
} // namespace base_marks

namespace finished_marks {
struct Patch {
    int x=0,y=0,w=0,h=0;
    std::vector<uint16_t> rgba;
    uint16_t blend(size_t at,int image_width,uint16_t original) const {
        if(rgba.empty() || at%4==3)return original;
        const size_t point=at/4;
        const int u=int(point%image_width)-x,v=int(point/image_width)-y;
        if(u<0 || v<0 || u>=w || v>=h)return original;
        const auto* p=rgba.data()+4*(size_t(v)*w+u);
        return uint16_t((uint64_t(p[at%4])*p[3]+uint64_t(original)*(65535-p[3])+32767)/65535);
    }
};
// PNG colours are tagged sRGB. Logos are laid over the encoded final picture
// after its photographic gamut mapping, matching WatermarkComposite.full.
static Patch read(const Json& mark,const std::string& space,int width,int height){
    Patch out;
    if(!mark.is_object())return out;
    out.x=mark.at("x").as_int(-1);out.y=mark.at("y").as_int(-1);
    out.w=mark.at("width").as_int(0);out.h=mark.at("height").as_int(0);
    if(out.x<0 || out.y<0 || out.w<=0 || out.h<=0 || out.w>width-out.x || out.h>height-out.y)
        throw HostError{"bad_request","Invalid output watermark rectangle"};
    const std::string path=require_string(mark,"path");
    int w,h,channels;
    if(!stbi_info(path.c_str(),&w,&h,&channels) || w!=out.w || h!=out.h)
        throw HostError{"bad_request","Invalid output watermark PNG dimensions"};
    std::unique_ptr<stbi_uc,decltype(&stbi_image_free)> bytes(stbi_load(path.c_str(),&w,&h,&channels,4),stbi_image_free);
    if(!bytes)throw HostError{"decode_failed","Cannot decode the output watermark PNG"};
    const double p3[]={.82246197,.17753803,0,.03319420,.96680580,0,.01708263,.07239744,.91051993};
    const double pro[]={.5293459,.3300728,.1405813,.0983743,.8734610,.0281647,.0168832,.1176725,.8654443};
    const double adobe[]={.7151256,.2848744,0,0,1,0,0,.0411619,.9588381};
    const bool isPro=space=="ProPhoto RGB",isP3=space=="Display P3";
    const double* matrix=isP3?p3:isPro?pro:adobe;
    double lin[256];for(int i=0;i<256;++i){const double s=i/255.;lin[i]=s<=.04045?s/12.92:std::pow((s+.055)/1.055,2.4);}
    out.rgba.resize(size_t(w)*h*4);
    for(size_t i=0;i<out.rgba.size();i+=4){
        const auto* p=bytes.get()+i;out.rgba[i+3]=uint16_t(p[3])*257;
        if(!p[3])continue;
        for(int c=0;c<3;++c){
            if(space=="sRGB"){out.rgba[i+c]=uint16_t(p[c])*257;continue;}
            const double v=std::clamp(matrix[3*c]*lin[p[0]]+matrix[3*c+1]*lin[p[1]]+matrix[3*c+2]*lin[p[2]],0.,1.);
            const double e=isP3 ? (v<=.0031308?12.92*v:1.055*std::pow(v,1./2.4)-.055) :
                isPro ? (v<1./512?16*v:std::pow(v,1./1.8)) : std::pow(v,256./563);
            out.rgba[i+c]=uint16_t(std::lround(65535*std::clamp(e,0.,1.)));
        }
    }
    return out;
}
} // namespace finished_marks
