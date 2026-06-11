// Radial model resolved from the photographer's LCP, applied to the linear
// upright decode. The centre comes from raw sensor coordinates (EXIF orientation).
namespace local_lens {
struct Knot { double green,red,blue,log_gain; };
struct Model {
    double cx,cy;
    bool hide;
    std::string name;
    std::vector<Knot> table;
};
struct Point {double x,y;};

std::shared_ptr<const Model> read(const Json& value) {
    if (value.is_null()) return {};
    const auto& raw=value.at("table");
    if (!value.is_object() || !raw.is_array() || raw.items().size()!=4096 || !value.at("hide").is_bool())
        throw HostError{"bad_request","Invalid LCP radial model"};
    auto model=std::make_shared<Model>();
    model->cx=optional_number(value,"cx",.5,0,1,"LCP optical centre");
    model->cy=optional_number(value,"cy",.5,0,1,"LCP optical centre");
    model->hide=value.at("hide").as_bool();
    model->name=require_string(value,"name");
    model->table.reserve(1024);
    const auto& values=raw.items();
    for(size_t i=0;i<4096;i+=4) {
        for(size_t j=0;j<4;++j) if(!values[i+j].is_number() || !std::isfinite(values[i+j].as_double()) || std::abs(values[i+j].as_double())>256)
            throw HostError{"bad_request","Invalid LCP radial knot"};
        if(values[i+3].as_double()<=0) throw HostError{"bad_request","Invalid LCP vignette gain"};
        model->table.push_back({values[i].as_double(),values[i+1].as_double(),values[i+2].as_double(),std::log2(values[i+3].as_double())});
    }
    return model;
}

Point upright(Point p,int orientation) {
    switch(orientation) {
        case 2:return {1-p.x,p.y};
        case 3:return {1-p.x,1-p.y};
        case 4:return {p.x,1-p.y};
        case 5:return {p.y,p.x};
        case 6:return {1-p.y,p.x};
        case 7:return {1-p.y,1-p.x};
        case 8:return {p.y,1-p.x};
        default:return p;
    }
}

struct TableIndex {size_t low; double fraction;};
TableIndex index(double radius) {
    const double u=std::clamp(radius*(1023./1.6),0.,1023.);
    const auto i=std::min<size_t>(size_t(u),1022);
    return {i,u-i};
}

struct Geometry {
    const Model& model;
    double w,h,cx,cy,norm;
    Geometry(const Model& model_,const FloatImage& image,int orientation):model(model_),w(image.width),h(image.height) {
        auto p=upright({model.cx,model.cy},orientation);
        cx=p.x*w;cy=p.y*h;
        norm=std::hypot(std::max(cx,w-cx),std::max(cy,h-cy));
    }
    struct Sources {Point rgb[3];double raw_radius;};
    Sources sources(double x,double y,double zoom) const {
        const double dx=(x-cx)/zoom,dy=(y-cy)/zoom,r=std::hypot(dx,dy)/norm;
        const auto [i,t]=index(r);
        const auto& a=model.table[i];const auto& b=model.table[i+1];
        const double g=std::lerp(a.green,b.green,t);
        auto point=[&](double scale){return Point{cx+dx*scale,cy+dy*scale};};
        return {{point(g*std::lerp(a.red,b.red,t)),point(g),point(g*std::lerp(a.blue,b.blue,t))},r*g};
    }
    bool inside(double zoom) const {
        auto safe=[&](double x,double y){
            for (auto p:sources(x,y,zoom).rgb)
                if (p.x<.5-1e-6 || p.y<.5-1e-6 || p.x>w-.5+1e-6 || p.y>h-.5+1e-6) return false;
            return true;
        };
        for(int i=0;i<=256;++i){
            const double t=double(i)/256,x=.5+t*(w-1),y=.5+t*(h-1);
            if(!safe(x,.5)||!safe(x,h-.5)||!safe(.5,y)||!safe(w-.5,y)) return false;
        }
        return true;
    }
    double hide_zoom() const {
        if(!model.hide || inside(1)) return 1;
        double lo=1,hi=1.5;
        while(!inside(hi) && hi<4) hi*=1.25;
        for(int n=0;n<40;++n) {const double mid=(lo+hi)/2;if(inside(mid))hi=mid;else lo=mid;}
        return hi;
    }
};

float sample(const FloatImage& image,Point p,int channel) {
    const double x=p.x-.5,y=p.y-.5;
    const int ix=int(std::floor(x)),iy=int(std::floor(y));
    auto at=[&](int xx,int yy)->double {
        if(xx<0 || yy<0 || xx>=int(image.width) || yy>=int(image.height)) return 0;
        return image.rgb[(size_t(yy)*image.width+xx)*3+channel];
    };
    return float(std::lerp(std::lerp(at(ix,iy),at(ix+1,iy),x-ix),
                           std::lerp(at(ix,iy+1),at(ix+1,iy+1),x-ix),y-iy));
}

double apply(FloatImage& image,const Model& model,int orientation) {
    if(image.width<2 || image.height<2) return 1;
    const Geometry geo(model,image,orientation);
    const double zoom=geo.hide_zoom();
    std::vector<float> out(image.rgb.size());
    for(uint32_t y=0;y<image.height;++y) for(uint32_t x=0;x<image.width;++x) {
        const auto src=geo.sources(x+.5,y+.5,zoom);
        bool outside=false;
        for(auto p:src.rgb) outside|=p.x<0 || p.y<0 || p.x>geo.w || p.y>geo.h;
        if(outside) continue;
        const auto [i,t]=index(src.raw_radius);
        const double gain=std::exp2(std::lerp(model.table[i].log_gain,model.table[i+1].log_gain,t));
        const size_t pos=(size_t(y)*image.width+x)*3;
        for(int c=0;c<3;++c) out[pos+c]=float(sample(image,src.rgb[c],c)*gain);
    }
    image.rgb.swap(out);
    return zoom;
}
} // namespace local_lens
