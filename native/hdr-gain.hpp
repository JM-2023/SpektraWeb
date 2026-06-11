// The export uses its own session's film/paper curve and its finished SDR pixels.
// The local-tone and grain measurements follow HDRGrainGain and HDRRendition.
extern "C" int stbi_write_jpg_to_func(void (*)(void*,void*,int),void*,int,int,int,const void*,int);
extern "C" unsigned char* stbi_load(const char*, int*, int*, int*, int);
extern "C" void stbi_image_free(void*);
namespace hdr_gain {
using Plane = std::vector<float>;

Plane kernel(int sigma) {
    const int radius = sigma * 3;
    Plane k(radius * 2 + 1);
    float sum = 0;
    for (int x = -radius; x <= radius; ++x)
        sum += (k[x+radius] = float(std::exp(-double(x*x)/(2*sigma*sigma))));
    for (float& v : k) v /= sum;
    return k;
}

Plane blur_rows(const Plane& p, int w, int h, const Plane& k, bool across) {
    Plane out(size_t(w)*h);
    const int r = int(k.size()/2);
    for (int y=0;y<h;++y) for (int x=0;x<w;++x) {
        float total=0;
        for (int j=-r;j<=r;++j) {
            const int xx=across ? std::clamp(x+j,0,w-1) : x;
            const int yy=across ? y : std::clamp(y+j,0,h-1);
            total += p[size_t(yy)*w+xx] * k[j+r];
        }
        out[size_t(y)*w+x]=total;
    }
    return out;
}

struct Luminance {
    const Request& q;
    const OutputTransform& to_p3;
    const OutputTransform* from_grade;
    int w,h;
    // Each slab is decoded separately so the full-size map never needs full-size float RGB buffers.
    Plane read(int x0,int y0,int width,int height) const {
        std::vector<uint16_t> rgba(size_t(width)*height*4);
        if (from_grade) {
            const auto* first=q.payload.data()+12*(size_t(y0)*w+x0);
            from_grade->pack_rgbf32(first,size_t(w)*12,width,height,true,rgba);
        } else {
            for (int y=0;y<height;++y) {
                const uint8_t* b=q.payload.data()+8*(size_t(y0+y)*w+x0);
                for (size_t i=0;i<size_t(width)*4;++i) rgba[size_t(y)*width*4+i]=uint16_t(b[2*i] | uint16_t(b[2*i+1])<<8);
            }
        }
        Plane linear;
        to_p3.to_linear(rgba.data(),width,height,width,linear);
        Plane p(size_t(width)*height);
        for (size_t i=0;i<p.size();++i)
            p[i]=float(std::log2(std::max(1e-30, .2289746*linear[3*i]+.6917385*linear[3*i+1]+.0792869*linear[3*i+2])));
        return p;
    }
};

int sigma(const Luminance& lum) {
    const int w=std::min(lum.w,256),h=std::min(lum.h,256);
    if (w<32 || h<32) return 2;
    Plane p=lum.read((lum.w-w)/2,(lum.h-h)/2,w,h);
    const auto k=kernel(2);
    auto base=blur_rows(blur_rows(p,w,h,k,true),w,h,k,false);
    for (size_t i=0;i<p.size();++i) p[i]-=base[i];
    std::vector<float> lag[4];
    for (int by=0;by+16<=h;by+=16) for (int bx=0;bx+16<=w;bx+=16) {
        float m=0,bm=0,v=0,bv=0;
        for (int y=0;y<16;++y) for (int x=0;x<16;++x) {const int i=(by+y)*w+bx+x; m+=p[i];bm+=base[i];}
        m/=256;bm/=256;
        for (int y=0;y<16;++y) for (int x=0;x<16;++x) {
            const int i=(by+y)*w+bx+x;v+=(p[i]-m)*(p[i]-m);bv+=(base[i]-bm)*(base[i]-bm);
        }
        if (v<=1e-9 || bv>=v) continue;
        for (int d=1;d<=4;++d) {
            float c=0;
            for (int y=0;y<16;++y) for (int x=0;x+d<16;++x) {const int i=(by+y)*w+bx+x;c+=(p[i]-m)*(p[i+d]-m);}
            for (int y=0;y+d<16;++y) for (int x=0;x<16;++x) {const int i=(by+y)*w+bx+x;c+=(p[i]-m)*(p[i+d*w]-m);}
            lag[d-1].push_back(c/(2*16*(16-d))/(v/256));
        }
    }
    int width=1;
    for (int d=1;d<=4;++d) {
        auto& values=lag[d-1];
        if (values.size()<8) break;
        const auto middle=values.begin()+values.size()/2;
        std::nth_element(values.begin(),middle,values.end());
        if (*middle<.2f) break;
        width=d;
    }
    return 2*width;
}

Json curve(const Request& q) {
    auto session=find_session(q.params);
    const double headroom=optional_number(q.params,"headroom",4,1.01,16,"HDR headroom");
    Json request=Json::object();
    request.set("headroom",number(headroom));
    char* reply=nullptr;
    const spk_status status=spk_session_hdr_curve(session->handle,request.dump().c_str(),&reply);
    if (status!=SPK_OK) {if (reply) spk_string_free(reply);engine_fail(status,"hdr_curve");}
    return take_json(reply);
}

Json encode(const Request& q,std::vector<uint8_t>& codes,int w,int h,double source_top,std::vector<uint8_t>& jpeg) {
    const auto& file_space = engine_space_name(optional_string(q.params, "target_color_space", require_string(q.params, "color_space")));
    const auto mark = finished_marks::read(q.params.at("watermark_patch"), file_space, w, h);
    for (int y = 0; y < mark.h; ++y) for (int x = 0; x < mark.w; ++x) {
        auto& code = codes[size_t(y + mark.y) * w + x + mark.x];
        const unsigned alpha = mark.rgba[(size_t(y) * mark.w + x) * 4 + 3];
        code = uint8_t((unsigned(code) * (65535 - alpha) + 32767) / 65535);
    }

    // The canvas uses the session's log2 codes directly at every peak setting.
    // Only camera-style exports need the Apple transfer and its three-stop cap.
    const bool iso = q.params.at("preview").as_bool(false);
    const double top = iso ? source_top : std::min(3., source_top);
    Json result=Json::object();
    result.set("top", number(top));
    result.set("gain_map_layout", str(iso ? "iso" : "camera"));
    if(q.params.at("histogram").as_bool(false) && q.params.at("source_format").as_string()!="rgbf32") {
        const int bins=std::max(1,int(std::lround(source_top*32)));
        std::vector<std::vector<int>> counts(4,std::vector<int>(256+bins));
        auto linear=[](double v){return v<=.04045?v/12.92:std::pow((v+.055)/1.055,2.4);};
        // HDRHistogram.zone(edr:) holds numerical noise at SDR white and
        // uses a 4096-step linear-to-encoded lookup below it.
        static const auto sdr_codes = [] {
            std::array<int,4097> codes{};
            for (size_t i=0; i<codes.size(); ++i) {
                const double v = i / 4096.;
                codes[i] = int(std::lround(255*(v<=.0031308?12.92*v:1.055*std::pow(v,1/2.4)-.055)));
            }
            return codes;
        }();
        auto bin=[&](double v){
            if (v > 1.0001) return 256+std::min(bins-1,int(std::log2(v)*bins/source_top));
            return sdr_codes[std::lround(std::clamp(v,0.,1.)*4096)];
        };
        const int step=std::max(1,(std::max(w,h)+639)/640);
        for(int y=0;y<h;y+=step)for(int x=0;x<w;x+=step){
            const size_t i=size_t(y)*w+x;
            const auto* px=q.payload.data()+8*i;
            const double gain=std::exp2(codes[i]*source_top/255);
            double rgb[3];
            for(int c=0;c<3;++c){
                const uint16_t original = uint16_t(px[2*c] + 256*px[2*c+1]);
                rgb[c] = linear(mark.blend(4*i+c, w, original)/65535.) * gain;
                ++counts[c][bin(rgb[c])];
            }
            ++counts[3][bin(.2289746*rgb[0]+.6917385*rgb[1]+.0792869*rgb[2])];
        }
        Json histogram=Json::array();
        for(const auto& row:counts){
            Json channel=Json::array();
            for(int count:row)channel.push(number(count));
            histogram.push(std::move(channel));
        }
        result.set("histogram",std::move(histogram));result.set("histogram_stops",number(source_top));
    }
    if (!iso) {
        const double headroom = std::exp2(top);
        uint8_t camera[256];
        for (unsigned i = 0; i < 256; ++i) {
            const double gain = std::min(std::exp2(i * source_top / 255), headroom);
            const double v = std::clamp((gain - 1) / (headroom - 1), 0., 1.);
            const double encoded = v <= .0031308 ? 12.92 * v : 1.055 * std::pow(v, 1/2.4) - .055;
            camera[i] = uint8_t(std::lround(255 * encoded));
        }
        for (auto& byte : codes) byte = camera[byte];
    }
    auto append=[](void* opaque,void* data,int length) {
        auto& out=*static_cast<std::vector<uint8_t>*>(opaque);
        const auto bytes=static_cast<uint8_t*>(data);
        out.insert(out.end(),bytes,bytes+length);
    };
    if (!stbi_write_jpg_to_func(append,&jpeg,w,h,1,codes.data(),100)) throw HostError{"io_error","Could not encode the HDR gain plane"};
    return result;
}
    
Json slide_map(const Request& q,int w,int h,std::vector<uint8_t>& jpeg) {
    auto s=find_session(q.params);
    const double headroom=optional_number(q.params,"headroom",4,1.01,16,"slide headroom");
    char* reply=nullptr;
    if (auto status=spk_get_params(s->handle,&reply); status!=SPK_OK) engine_fail(status,"slide parameters");
    const auto params=take_json(reply);
    Json delta=Json::object(), restore=Json::object();
    for (const char* key:{"scan_hdr_stretch","scan_hdr_headroom","scan_hdr_output_scale"})
        restore.set(key,params.at(key));
    delta.set("scan_hdr_stretch",Json(false));delta.set("scan_hdr_headroom",number(headroom));
    delta.set("scan_hdr_output_scale",number(1/headroom));
    auto set=[&](const Json& patch){
        char* changed=nullptr;
        const auto status=spk_set_params(s->handle,patch.dump().c_str(),&changed);
        if (changed) spk_string_free(changed);
        if (status!=SPK_OK) engine_fail(status,"slide rendering parameters");
    };
    Result sdr,hdr;
    if (auto status=spk_render(s->handle,"full",&sdr.r);status!=SPK_OK) engine_fail(status,"slide SDR");
    pair_prints::composite(*s,"full",sdr.r);
    set(delta);
    auto status=spk_render(s->handle,"full",&hdr.r);
    try {
        if (status==SPK_OK) pair_prints::composite(*s,"full",hdr.r);
    } catch (...) {set(restore);throw;}
    set(restore);
    if (status!=SPK_OK) engine_fail(status,"slide HDR");
    if (sdr.r.width!=hdr.r.width || sdr.r.height!=hdr.r.height) throw HostError{"engine_error","Slide renditions differ in size"};
    int sw=int(sdr.r.width),sh=int(sdr.r.height);
    const auto& to_romm=transform(s->output_space,"ProPhoto RGB");
    Plane gains(size_t(sw)*sh);
    double peak=1;
    const int rows=std::clamp(512*1024/sw,1,256);
    for (int y=0;y<sh;y+=rows) {
        const int n=std::min(rows,sh-y);
        auto linear=[&](const spk_result& frame) {
            Plane rgb;
            const size_t stride=frame.row_stride_px ? frame.row_stride_px : frame.width;
            to_romm.to_linear(frame.rgba16+size_t(y)*stride*4,sw,n,uint32_t(stride),rgb);
            return rgb;
        };
        auto base=linear(sdr.r), bright=linear(hdr.r);
        auto luminance=[](const float* v){return .2880402*v[0]+.7118741*v[1]+.0000857*v[2];};
        for (size_t i=0;i<size_t(n)*sw;++i) {
            const double ys=luminance(&base[3*i]);
            double gain=ys>1e-4 ? std::max(1.,headroom*luminance(&bright[3*i])/ys) : 1.;
            gain=std::min(gain,headroom*1.05);
            peak=std::max(peak,gain);gains[size_t(y)*sw+i]=float(std::log2(gain));
        }
    }
    Json result=Json::object();
    if (peak<=1.01) {result.set("why",str("No slide pixel exceeds the SDR knee."));return result;}
    const double top=std::log2(peak);
    if (s->gate_turns) {
        Plane turned;
        film_direction::turn(gains.data(),sw,sh,sw,1,s->gate_turns,turned);
        gains.swap(turned);
        if (s->gate_turns%2) std::swap(sw,sh);
    }
    const auto& g=q.params.at("crop"); const auto& rect=g.at("crop");
    const int turns=int(optional_number(g,"quarterTurns",0,0,3,"slide crop turn"));
    const double cw=optional_number(rect,"width",1,.00001,1,"slide crop width")*sw;
    const double ch=optional_number(rect,"height",1,.00001,1,"slide crop height")*sh;
    const double cx=optional_number(rect,"x",0,0,1,"slide crop x")*sw+cw/2;
    const double cy=optional_number(rect,"y",0,0,1,"slide crop y")*sh+ch/2;
    const double angle=optional_number(g,"angle",0,-45,45,"slide crop angle")*std::acos(-1.)/180;
    const double co=std::cos(angle),si=std::sin(angle);
    const bool flip_x=g.at("flipH").as_bool(false), flip_y=g.at("flipV").as_bool(false);
    std::vector<uint8_t> codes(size_t(w)*h);
    for (int y=0;y<h;++y) for (int x=0;x<w;++x) {
        double u=(x+.5)/w-.5,v=(y+.5)/h-.5;
        if (flip_x) u=-u;
        if (flip_y) v=-v;
        if (turns%2) {std::swap(u,v);v=-v;}
        if (turns>=2) {u=-u;v=-v;}
        const double sx=std::clamp(cx+u*cw*co-v*ch*si-.5,0.,double(sw-1));
        const double sy=std::clamp(cy+u*cw*si+v*ch*co-.5,0.,double(sh-1));
        const int xx=int(sx),yy=int(sy);
        auto row=[&](int y0){const auto i=size_t(y0)*sw;
            return std::lerp(gains[i+xx],gains[i+std::min(xx+1,sw-1)],sx-xx);};
        const double gain=std::lerp(row(yy),row(std::min(yy+1,sh-1)),sy-yy);
        codes[size_t(y)*w+x]=uint8_t(std::lround(255*std::clamp(gain/top,0.,1.)));
    }
    return encode(q,codes,w,h,top,jpeg);
}

Json map(const Request& q,std::vector<uint8_t>& jpeg) {
    const int w=q.params.at("width").as_int(0),h=q.params.at("height").as_int(0);
    const bool extended=q.params.at("source_format").as_string()=="rgbf32";
    if (w<=0 || h<=0 || size_t(w)*h*(extended ? 12 : 8)!=q.payload.size()) throw HostError{"bad_request","Invalid HDR raster dimensions"};
    if (q.params.at("slide").as_bool(false)) return slide_map(q,w,h,jpeg);
    const auto& color=engine_space_name(require_string(q.params,"color_space"));
    if (color.empty()) throw HostError{"bad_request","Unknown HDR source colour space"};
    const auto c=curve(q);
    const auto& ks=c.at("ks").items();const auto& rho=c.at("rho").items();const auto& domain=c.at("domain_log2_y").items();
    if (ks.size()!=256 || rho.size()!=256 || domain.size()!=2) throw HostError{"unsupported","The film/paper session has no HDR curve"};
    const double top=c.at("top").as_double(),lo=domain[0].as_double(),hi=domain[1].as_double();
    const double tau=c.at("detail_clamp").as_double(),kappa=c.at("kappa").as_double(),max_rho=c.at("rho_max").as_double();
    if (!(top>0 && hi>lo)) throw HostError{"unsupported","Invalid HDR curve"};
    const auto file = extended ? engine_space_name(require_string(q.params,"target_color_space")) : color;
    if (file.empty()) throw HostError{"bad_request","Unknown HDR target colour space"};
    const Luminance source{q,transform(file,"Display P3"),extended ? &transform(color,file) : nullptr,w,h};
    const auto k=kernel(sigma(source));const int r=int(k.size()/2);
    std::vector<uint8_t> codes(size_t(w)*h);
    const int rows=std::clamp(1024*1024/w,16,256);
    for (int y=0;y<h;y+=rows) {
        const int end=std::min(y+rows,h),first=std::max(0,y-r),last=std::min(h,end+r);
        const auto tone=source.read(0,first,w,last-first);
        const auto horizontal=blur_rows(tone,w,last-first,k,true);
        for (int yy=y;yy<end;++yy) for (int x=0;x<w;++x) {
            double local=0;
            for (int d=-r;d<=r;++d) local+=horizontal[size_t(std::clamp(yy+d,0,h-1)-first)*w+x]*k[d+r];
            const double value=tone[size_t(yy-first)*w+x], base=value-std::clamp(value-local,-tau,tau);
            const double u=std::clamp((base-lo)/(hi-lo),0.,1.)*255;
            const int i=std::min(254,int(u));
            auto lookup=[&](const auto& t){return std::lerp(t[i].as_double(),t[i+1].as_double(),u-i);};
            const double gain=lookup(ks)+kappa*std::clamp(lookup(rho),0.,max_rho)*(value-base);
            const uint8_t code=uint8_t(std::lround(255*std::clamp(gain/top,0.,1.)));
            codes[size_t(yy)*w+x]=code;
        }
    }
    auto result = encode(q,codes,w,h,top,jpeg);
    if (q.params.at("histogram").as_bool(false)) {
        // HDRLook.sdrWhiteCrossing on a flat field. Local tone equals the
        // pixel's tone, so its detail term is zero. Match the histogram's
        // full-gain weight even on an SDR screen.
        auto over = [&](double log_y) {
            const double u = std::clamp((log_y-lo)/(hi-lo), 0., 1.) * 255;
            const int i = std::min(254, int(u));
            const double gain = std::lerp(ks[i].as_double(), ks[i+1].as_double(), u-i);
            return log_y + std::clamp(gain, 0., top);
        };
        double low = -12, high = -.0001;
        if (over(low) < 0 && over(high) > 0) {
            for (int step = 0; step < 40; ++step) {
                const double mid = (low + high) / 2;
                if (over(mid) > 0) high = mid;
                else low = mid;
            }
            const double y = std::exp2((low + high) / 2);
            const double encoded = y <= .0031308 ? 12.92*y : 1.055*std::pow(y,1/2.4)-.055;
            result.set("sdr_white_crossing", number(encoded));
        }
    }
    return result;
}
} // namespace hdr_gain
