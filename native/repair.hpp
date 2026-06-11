// Port of RepairPass.swift. Solve the harmonic boundary correction in log
// scene light, optionally over a shifted texture patch. Operate before film.
namespace repair {
using RGB = std::array<float,3>;
struct Point { double x, y; };

double distance(Point p, Point a, Point b) {
    double dx=b.x-a.x, dy=b.y-a.y, length=dx*dx+dy*dy;
    double t=length ? std::clamp(((p.x-a.x)*dx+(p.y-a.y)*dy)/length,0.,1.) : 0.;
    return std::hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);
}
void heal(FloatImage& image, const Json& item) {
    const int w=image.width, h=image.height, edge=std::max(w,h);
    const double radius=optional_number(item,"radius",0,0,1,"repair radius")*edge;
    if (radius <= .05) return;
    std::vector<Point> points;
    for(const auto& p:item.at("points").items()) {
        points.push_back({optional_number(p,"x",0,0,1,"repair x")*w,optional_number(p,"y",0,0,1,"repair y")*h});
    }
    if (points.empty()) return;
    const auto& shift=item.at("shift");
    double sx=optional_number(shift,"dx",0,-2,2,"repair shift")*edge, sy=optional_number(shift,"dy",0,-2,2,"repair shift")*edge;
    bool patch=shift.is_object();
    double left=points[0].x,top=points[0].y,right=left,bottom=top;
    for(auto p:points){left=std::min(left,p.x);right=std::max(right,p.x);top=std::min(top,p.y);bottom=std::max(bottom,p.y);}
    int x0=std::max(0,int(std::floor(left-radius-2))), y0=std::max(0,int(std::floor(top-radius-2)));
    int bw=std::min(w,int(std::ceil(right+radius+2))+1)-x0,bh=std::min(h,int(std::ceil(bottom+radius+2))+1)-y0;
    if (bw<1 || bh<1) return;
    // Rasterise segments only across their own bounding boxes, including the
    // antialiased edge. A long thin scratch does not scan all its segments per pixel.
    size_t n=size_t(bw)*bh;
    std::vector<float> alpha(n,0);
    for(size_t j=0;j<std::max<size_t>(1,points.size()-1);j++){
        auto a=points[j], b=points[std::min(j+1,points.size()-1)];
        const int lx=std::max(x0,int(std::floor(std::min(a.x,b.x)-radius-1))), rx=std::min(x0+bw,int(std::ceil(std::max(a.x,b.x)+radius+1)));
        const int ly=std::max(y0,int(std::floor(std::min(a.y,b.y)-radius-1))), ry=std::min(y0+bh,int(std::ceil(std::max(a.y,b.y)+radius+1)));
        for(int y=ly;y<ry;y++)for(int x=lx;x<rx;x++){
            auto& weight=alpha[(y-y0)*bw+x-x0];
            weight=std::max(weight,float(std::clamp(radius+.5-distance({x+.5,y+.5},a,b),0.,1.)));
        }
    }
    std::vector<int> domain, boundary;
    std::vector<unsigned char> state(n);
    auto neighbours=[&](int k,auto visit){
        if(k%bw>0)visit(k-1);
        if(k%bw+1<bw)visit(k+1);
        if(k>=bw)visit(k-bw);
        if(k<int(n)-bw)visit(k+bw);
    };
    for(int k=0;k<int(n);k++){
        if(alpha[k]>0){state[k]=1;domain.push_back(k);}
        else neighbours(k,[&](int j){if(alpha[j]>0)state[k]=2;});
        if(state[k]==2)boundary.push_back(k);
        if(state[k] && patch){
            double x=x0+k%bw+sx,y=y0+k/bw+sy;
            if(x<0 || x>w-1 || y<0 || y>h-1)patch=false;
        }
    }
    if(domain.empty() || boundary.empty())return;
    std::vector<RGB> g(n), offset(n);
    RGB mean{};
    auto sample=[&](double x,double y,int c){
        int i=int(x),j=int(y),i1=std::min(i+1,w-1),j1=std::min(j+1,h-1);
        auto at=[&](int xx,int yy){return image.rgb[(size_t(yy)*w+xx)*3+c];};
        float tx=float(x-i),ty=float(y-j);
        return ((1-tx)*at(i,j)+tx*at(i1,j))*(1-ty)+((1-tx)*at(i,j1)+tx*at(i1,j1))*ty;
    };
    auto enc=[](float v){return std::log(std::max(v,0.f)+1e-4f);};
    for(int k=0;k<int(n);k++)if(state[k]){
        int x=x0+k%bw,y=y0+k/bw;
        for(int c=0;c<3;c++){
            if(patch)g[k][c]=enc(sample(x+sx,y+sy,c));
            if(state[k]==2){
                offset[k][c]=enc(image.rgb[(size_t(y)*w+x)*3+c])-g[k][c];
                mean[c]+=offset[k][c];
            }
        }
    }
    for(auto& v:mean)v/=boundary.size();
    const int dx[]={1,-1,0,0},dy[]={0,0,1,-1};
    for(int k:domain){
        float total=0;
        for(int d=0;d<4;d++){
            for(int step=1;;step++){
                int x=k%bw+step*dx[d],y=k/bw+step*dy[d];
                if(x<0 || x>=bw || y<0 || y>=bh || !state[y*bw+x])break;
                if(state[y*bw+x]==2){
                    for(int c=0;c<3;c++)offset[k][c]+=offset[y*bw+x][c]/step;
                    total+=1.f/step;break;
                }
            }
        }
        for(int c=0;c<3;c++)offset[k][c]=total ? offset[k][c]/total : mean[c];
    }
    double width=2*radius+2;
    float omega=float(2/(1+std::sin(3.141592653589793/(width+1))));
    for(int iteration=0;iteration<std::min(4000,4*int(std::ceil(width))+64);iteration++){
        float largest=0;
        for(int k:domain){
            RGB sum{};int count=0;
            neighbours(k,[&](int j){if(state[j]){for(int c=0;c<3;c++)sum[c]+=offset[j][c];count++;}});
            if(!count)continue;
            for(int c=0;c<3;c++){
                float change=omega*(sum[c]/count-offset[k][c]);
                offset[k][c]+=change; largest=std::max(largest,std::abs(change));
            }
        }
        if(largest<5e-4f)break;
    }
    for(int k:domain)for(int c=0;c<3;c++){
        auto& p=image.rgb[(size_t(y0+k/bw)*w+x0+k%bw)*3+c];
        p=p*(1-alpha[k])+alpha[k]*std::max(0.f,std::exp(g[k][c]+offset[k][c])-1e-4f);
    }
}
}
