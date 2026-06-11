// Automatic dust and scratch detection, ported from RepairDetect.swift (revision 1).
// All coordinates here are in the canonical decode's pixels, with pixel centres at n + 0.5.
namespace repair_find {
using Plane = std::vector<float>;
struct Point { double x, y; };
struct Box { int x0, y0, x1, y1; };
struct Defect { std::vector<Point> points; double radius, strength; bool dark; };
struct Limits { float k, floor, ground; };
constexpr double pi = 3.14159265358979323846;

Plane running(const Plane& input, int w, int h, int radius, bool maximum, bool rows) {
    const int n=rows?w:h, lines=rows?h:w, padded=n+2*radius, block=2*radius+1;
    Plane out(input.size()), prefix(padded), suffix(padded);
    auto pick=[&](float a,float b){return maximum?std::max(a,b):std::min(a,b);};
    for (int line=0;line<lines;line++) {
        auto at=[&](int i){return rows?line*w+i:i*w+line;};
        for(int i=0;i<padded;i++)prefix[i]=suffix[i]=input[at(std::clamp(i-radius,0,n-1))];
        for(int i=0;i<padded;i+=block) {
            const int end=std::min(i+block,padded);
            for(int j=i+1;j<end;j++)prefix[j]=pick(prefix[j-1],prefix[j]);
            for(int j=end-2;j>=i;j--)suffix[j]=pick(suffix[j+1],suffix[j]);
        }
        for(int i=0;i<n;i++)out[at(i)]=pick(suffix[i],prefix[i+2*radius]);
    }
    return out;
}
Plane topHat(const Plane& lum,int w,int h,int radius,bool dark) {
    Plane x=running(lum,w,h,radius,dark,true);
    x=running(x,w,h,radius,dark,false);
    x=running(x,w,h,radius,!dark,true);
    x=running(x,w,h,radius,!dark,false);
    for(size_t i=0;i<x.size();i++)x[i]=std::max(0.f,dark?x[i]-lum[i]:lum[i]-x[i]);
    return x;
}
float median(Plane& v) {
    const auto mid=v.begin()+v.size()/2;
    std::nth_element(v.begin(),mid,v.end());
    return *mid;
}
template<typename Distance>
double standsOut(const Plane& lum,int w,int h,Box box,bool dark,Limits bar,Distance distance,
                 double core,double ringLo,double ringHi) {
    const int pad=int(std::ceil(ringHi))+1;
    Plane inner, outer;
    for(int y=std::max(0,box.y0-pad);y<=std::min(h-1,box.y1+pad);y++)
        for(int x=std::max(0,box.x0-pad);x<=std::min(w-1,box.x1+pad);x++) {
            const double d=distance(x+.5,y+.5);
            if(d<=core)inner.push_back(lum[y*w+x]);
            else if(d>=ringLo && d<=ringHi)outer.push_back(lum[y*w+x]);
        }
    if(inner.empty() || outer.size()<8)return 0;
    const float mi=median(inner), mo=median(outer);
    if(mo<=std::log(.004f))return 0;
    const float contrast=dark?mo-mi:mi-mo;
    size_t uneven=0;
    for(float& v:outer){v=std::abs(v-mo);if(v>.5f*contrast)uneven++;}
    if(float(uneven)>.2f*float(outer.size()))return 0;
    const float mad=median(outer);
    if(1.4826f*mad>bar.ground)return 0;
    return contrast/std::max(bar.floor,bar.k*1.4826f*mad);
}
bool stronger(const Defect& a,const Defect& b){return a.strength>b.strength;}
std::vector<Defect> spots(const Plane& top,const Plane& lum,int w,int h,int radius,bool dark,Limits bar) {
    std::vector<Defect> candidates, kept;
    const int margin=radius+3;
    for(int y=margin;y<h-margin;y++)for(int x=margin;x<w-margin;x++) {
        const float peak=top[y*w+x];
        if(peak<=bar.floor)continue;
        bool isMax=true;
        for(int dy=-2;dy<=2 && isMax;dy++)for(int dx=-2;dx<=2;dx++){
            const float q=top[(y+dy)*w+x+dx];
            if(q>peak || (q==peak && (dy<0 || (!dy && dx<0)))){isMax=false;break;}
        }
        if(!isMax)continue;
        double sx=0,sy=0,sw=0;
        for(int dy=-radius;dy<=radius;dy++)for(int dx=-radius;dx<=radius;dx++){
            const float q=top[(y+dy)*w+x+dx];
            if(q>.5f*peak){sx+=double(dx)*q;sy+=double(dy)*q;sw+=q;}
        }
        const int cx=x+int(std::round(sx/std::max(sw,1e-9))),cy=y+int(std::round(sy/std::max(sw,1e-9)));
        if(cx<margin||cy<margin||cx>=w-margin||cy>=h-margin)continue;
        auto circle=[&](double r,int a,int n){
            const double t=double(a)/n*2*pi;
            return top[(cy+int(std::round(r*std::sin(t))))*w+cx+int(std::round(r*std::cos(t)))];
        };
        double rad=0;
        for(int r=1;r<=radius;r++){
            const int n=std::max(8,int(2*pi*r));float sum=0;
            for(int a=0;a<n;a++)sum+=circle(r,a,n);
            if(sum/n<.5f*peak){rad=r-.5;break;}
        }
        if(rad<=0)continue;
        float lo=INFINITY,hi=0;
        for(int a=0;a<12;a++){float q=circle(std::max(1.,.65*rad),a,12);lo=std::min(lo,q);hi=std::max(hi,q);}
        if(hi<=0 || lo/hi<=.45f)continue;
        double xx=0,yy=0,xy=0,n=0;const int reach=int(std::ceil(2*rad))+1;
        for(int dy=-reach;dy<=reach;dy++)for(int dx=-reach;dx<=reach;dx++){
            const int px=cx+dx,py=cy+dy;
            if(px<0||py<0||px>=w||py>=h||top[py*w+px]<=.5f*peak)continue;
            xx+=dx*dx;yy+=dy*dy;xy+=dx*dy;n++;
        }
        if(n>3){
            xx/=n;yy/=n;xy/=n;
            const double tr=(xx+yy)/2,disc=std::sqrt(std::max(0.,tr*tr-xx*yy+xy*xy));
            if(tr+disc>2.5*std::max(tr-disc,1e-6))continue;
        }
        const int extent=int(rad)+1;
        const Point point{cx+.5,cy+.5};
        const double strength=standsOut(lum,w,h,{cx-extent,cy-extent,cx+extent,cy+extent},dark,bar,
            [&](double px,double py){return std::hypot(px-point.x,py-point.y);},std::max(.8,.6*rad),1.6*rad+2,2.6*rad+4);
        if(strength>1)candidates.push_back({{point},1.5*rad+1.5,strength,dark});
    }
    std::stable_sort(candidates.begin(),candidates.end(),stronger);
    for(auto& d:candidates){
        const Point p=d.points.front();
        const bool overlaps=std::any_of(kept.begin(),kept.end(),[&](const Defect& a){
            const Point q=a.points.front();return std::hypot(p.x-q.x,p.y-q.y)<std::max(d.radius,a.radius);
        });
        if(!overlaps)kept.push_back(std::move(d));
    }
    return kept;
}
Plane thresholds(const Plane& top,int w,int h,float floor) {
    const int tw=(w+63)/64,th=(h+63)/64;
    Plane per(tw*th,floor),sample;
    for(int ty=0;ty<th;ty++)for(int tx=0;tx<tw;tx++) {
        sample.clear();
        for(int y=ty*64;y<std::min(h,(ty+1)*64);y+=2)for(int x=tx*64;x<std::min(w,(tx+1)*64);x+=2)
            sample.push_back(top[y*w+x]);
        if(sample.empty())continue;
        float med=median(sample);
        for(float& v:sample)v=std::abs(v-med);
        per[ty*tw+tx]=std::max(floor,med+3.f*1.4826f*median(sample));
    }
    Plane smooth=per;
    for(int y=0;y<th;y++)for(int x=0;x<tw;x++){
        int i=y*tw+x;float v=per[i];
        if(x>0)v=std::max(v,per[i-1]);
        if(x+1<tw)v=std::max(v,per[i+1]);
        if(y>0)v=std::max(v,per[i-tw]);
        if(y+1<th)v=std::max(v,per[i+tw]);
        smooth[i]=.5f*(v+per[i]);
    }
    return smooth;
}
void classify(const std::vector<int>& region,const Plane& top,const Plane& lum,int w,int h,bool dark,
              Limits bar,std::vector<Defect>& lines) {
    const double n=region.size();if(n<2)return;
    double sx=0,sy=0,sw=0;Box box{w,h,0,0};
    for(int p:region){int x=p%w,y=p/w;double weight=top[p];sx+=weight*(x+.5);sy+=weight*(y+.5);sw+=weight;
        box.x0=std::min(box.x0,x);box.y0=std::min(box.y0,y);box.x1=std::max(box.x1,x);box.y1=std::max(box.y1,y);}
    if(box.x0<=2||box.y0<=2||box.x1>=w-3||box.y1>=h-3)return;
    const double cx=sx/sw,cy=sy/sw;double xx=0,yy=0,xy=0;
    for(int p:region){const double x=p%w+.5-cx,y=p/w+.5-cy;xx+=x*x;yy+=y*y;xy+=x*y;}
    xx/=n;yy/=n;xy/=n;
    const double tr=(xx+yy)/2,disc=std::sqrt(std::max(0.,tr*tr-xx*yy+xy*xy));
    const double l1=tr+disc,l2=std::max(tr-disc,1e-6),length=4*std::sqrt(l1),width=n/std::max(length/1.15,1.);
    if(std::sqrt(l1/l2)<=4 || length<24 || length<6*width || width>6)return;
    const double norm=std::max(1e-9,std::hypot(l1-yy,xy));
    double ux=(l1-yy)/norm,uy=xy/norm;
    if(std::abs(xy)<1e-9){ux=xx>=yy?1:0;uy=xx>=yy?0:1;}
    std::map<int,std::array<double,3>> bins;
    for(int p:region){const double x=p%w+.5,y=p/w+.5;auto& bin=bins[int(std::floor(((x-cx)*ux+(y-cy)*uy)/12))];
        bin[0]+=x;bin[1]+=y;bin[2]++;}
    std::vector<Point> points;
    for(const auto& b:bins)points.push_back({b.second[0]/b.second[2],b.second[1]/b.second[2]});
    if(points.size()<2)return;
    std::vector<double> passed;
    const double half=std::max(width,1.)/2;
    for(size_t i=1;i<points.size();i++){
        const Point a=points[i-1],b=points[i];const double dx=b.x-a.x,dy=b.y-a.y,length2=dx*dx+dy*dy;
        const Box bounds{int(std::min(a.x,b.x))-1,int(std::min(a.y,b.y))-1,int(std::max(a.x,b.x))+1,int(std::max(a.y,b.y))+1};
        const double s=standsOut(lum,w,h,bounds,dark,bar,[&](double x,double y){
            const double t=length2?std::clamp(((x-a.x)*dx+(y-a.y)*dy)/length2,0.,1.):0;
            return std::hypot(x-(a.x+t*dx),y-(a.y+t*dy));
        },std::max(.7,half),half+2,half+6);
        if(s>1)passed.push_back(s);
    }
    if(passed.empty()||passed.size()*2<points.size()-1)return;
    std::sort(passed.begin(),passed.end());
    lines.push_back({std::move(points),1.5*half+1.5,passed[passed.size()/2],dark});
}
std::vector<Defect> scratches(const Plane& top,const Plane& lum,int w,int h,bool dark,Limits bar) {
    Plane tiles=thresholds(top,w,h,bar.floor);const int tw=(w+63)/64;
    auto threshold=[&](int x,int y){return tiles[y/64*tw+x/64];};
    std::vector<unsigned char> seen(lum.size());
    std::vector<int> stack,region;std::vector<Defect> out;
    for(int y=0;y<h;y++)for(int x=0;x<w;x++){
        const int seed=y*w+x;if(seen[seed]||top[seed]<=threshold(x,y))continue;
        seen[seed]=1;stack.clear();stack.push_back(seed);region.clear();
        while(!stack.empty()){
            const int p=stack.back();stack.pop_back();region.push_back(p);
            for(int dy=-1;dy<=1;dy++)for(int dx=-1;dx<=1;dx++){
                const int nx=p%w+dx,ny=p/w+dy;
                if(nx<0||ny<0||nx>=w||ny>=h||(!dx&&!dy))continue;
                const int q=ny*w+nx;
                if(!seen[q] && top[q]>.5f*threshold(nx,ny)){seen[q]=1;stack.push_back(q);}
            }
            if(region.size()>40000)break;
        }
        classify(region,top,lum,w,h,dark,bar,out);
    }
    return out;
}
std::vector<Defect> find(Plane raw,int w,int h,double sensitivity,bool dust) {
    if(w<=32||h<=32 || raw.size()!=size_t(w)*h)return {};
    Plane lum=raw;
    for(int y=1;y<h-1;y++)for(int x=1;x<w-1;x++){
        float sum=0;for(int dy=-1;dy<=1;dy++)for(int dx=-1;dx<=1;dx++)sum+=raw[(y+dy)*w+x+dx];
        lum[y*w+x]=sum/9.f;
    }
    Plane().swap(raw);
    const float s=float(std::clamp(sensitivity,0.,100.)/100.);
    const Limits bar{9-6*s,.22f-.16f*s,.02f+.06f*s};
    const int radius=dust?std::max(3,int(std::round(std::max(w,h)*.006))):4;
    std::vector<Defect> out;
    for(bool dark:{true,false}){
        const Plane top=topHat(lum,w,h,radius,dark);
        auto added=dust?spots(top,lum,w,h,radius,dark,bar):scratches(top,lum,w,h,dark,bar);
        for(auto& d:added)out.push_back(std::move(d));
    }
    std::stable_sort(out.begin(),out.end(),stronger);
    return out;
}
} // namespace repair_find

// RepairPass.chooseShift uses linear sRGB samples on the identity source plane.
namespace repair_find {
Point move(Point a,double dx,double dy){return {a.x+dx,a.y+dy};}
double segmentDistance(double x,double y,Point a,Point b) {
    double dx=b.x-a.x,dy=b.y-a.y,length=dx*dx+dy*dy;
    double t=length?std::clamp(((x-a.x)*dx+(y-a.y)*dy)/length,0.,1.):0;
    return std::hypot(x-a.x-t*dx,y-a.y-t*dy);
}
void occupy(std::vector<unsigned char>& occupied,int w,int h,const std::vector<Point>& arc,double radius){
    if(arc.empty())return;
    for(size_t i=0;i<std::max<size_t>(1,arc.size()-1);i++){
        const Point a=arc[i],b=arc[std::min(i+1,arc.size()-1)];
        const int left=std::max(0,int(std::floor(std::min(a.x,b.x)-radius-2)));
        const int right=std::min(w,int(std::ceil(std::max(a.x,b.x)+radius+2)));
        const int top=std::max(0,int(std::floor(std::min(a.y,b.y)-radius-2)));
        const int bottom=std::min(h,int(std::ceil(std::max(a.y,b.y)+radius+2)));
        for(int y=top;y<bottom;y++)for(int x=left;x<right;x++)if(segmentDistance(x+.5,y+.5,a,b)<=radius+1)occupied[y*w+x]=1;
    }
}
using RGB=std::array<float,3>;
RGB encoded(const Plane& rgb,int w,int h,Point p) {
    const double fx=p.x-.5,fy=p.y-.5;
    const int x=int(std::floor(fx)),y=int(std::floor(fy));const float tx=fx-x,ty=fy-y;
    auto at=[&](int x,int y,int channel){return rgb[(std::clamp(y,0,h-1)*w+std::clamp(x,0,w-1))*3+channel];};
    RGB value{};
    for(int c=0;c<3;c++){
        const float a=at(x,y,c)*(1-tx)+at(x+1,y,c)*tx;
        const float b=at(x,y+1,c)*(1-tx)+at(x+1,y+1,c)*tx;
        value[c]=std::log(std::max(a*(1-ty)+b*ty,0.f)+1e-4f);
    }
    return value;
}
std::optional<Point> chooseShift(const Defect& defect,const Plane& rgb,int w,int h,const std::vector<unsigned char>& occupied) {
    const auto& arc=defect.points;
    if(arc.empty())return {};
    const double R=std::max(.5,defect.radius),ring=std::max(2.,.6*R);
    std::vector<Point> samples,hole=arc;
    const bool spot=arc.size()==1;
    if(spot){
        auto circle=[&](double r,int n,std::vector<Point>& into){
            for(int j=0;j<n;j++){double t=double(j)/n*2*pi;into.push_back(move(arc[0],r*std::cos(t),r*std::sin(t)));}
        };
        for(double r:{R+1,R+1+ring/2,R+1+ring})circle(r,std::clamp(int(std::round(pi*r)),12,48),samples);
        circle(R,16,hole);
    }else{
        for(size_t i=1;i<arc.size();i++){
            const Point a=arc[i-1],b=arc[i];
            const double dx=b.x-a.x,dy=b.y-a.y,len=std::hypot(dx,dy);if(len<=0)continue;
            const double nx=-dy/len,ny=dx/len;
            for(double t=0;t<=len;t+=std::max(1.5,R)){
                const Point p=move(a,dx*t/len,dy*t/len);
                for(double d:{R+1,R+1+ring}){samples.push_back(move(p,nx*d,ny*d));samples.push_back(move(p,-nx*d,-ny*d));}
            }
            for(double t=0;t<=len;t+=std::max(1.,R/2)){
                const Point p=move(a,dx*t/len,dy*t/len);hole.push_back(p);hole.push_back(move(p,nx*R,ny*R));hole.push_back(move(p,-nx*R,-ny*R));
            }
        }
        if(samples.size()>600){
            std::vector<Point> few;for(int i=0;i<600;i++)few.push_back(samples[size_t(i*(samples.size()/600.))]);samples.swap(few);
        }
    }
    auto valid=[&](Point p){return p.x>=1 && p.x<=w-1 && p.y>=1 && p.y<=h-1;};
    auto free=[&](Point p){return valid(p)&&!occupied[int(p.y)*w+int(p.x)];};
    std::vector<Point> inside;for(Point p:samples)if(valid(p))inside.push_back(p);
    if(inside.size()<std::max<size_t>(6,samples.size()/2))return {};
    std::vector<RGB> target,diffs(inside.size());for(Point p:inside)target.push_back(encoded(rgb,w,h,p));
    const double step=std::max(1.,std::round(R/2)),reach=std::max(8*R,12.),near=(spot?2*R:R)+ring+1;
    double best=INFINITY;std::optional<Point> shift;
    for(double dy=-reach;dy<=reach;dy+=step)for(double dx=-reach;dx<=reach;dx+=step){
        const double length=std::hypot(dx,dy);
        if(length<near || length>reach)continue;
        auto clean=[&](Point p){return free(move(p,dx,dy));};
        if(!std::all_of(hole.begin(),hole.end(),clean) || !std::all_of(inside.begin(),inside.end(),clean))continue;
        RGB mean{};
        for(size_t j=0;j<inside.size();j++){
            auto sample=encoded(rgb,w,h,move(inside[j],dx,dy));
            for(int c=0;c<3;c++){diffs[j][c]=sample[c]-target[j][c];mean[c]+=diffs[j][c];}
        }
        for(float& c:mean)c/=inside.size();
        float error=0;
        for(const auto& d:diffs){float residual=0;for(int c=0;c<3;c++){float delta=d[c]-mean[c];residual+=delta*delta;}error+=residual;}
        const double score=error/double(inside.size()*3)+.002*(length/reach)*(length/reach);
        if(score<best){best=score;shift=Point{dx/std::max(w,h),dy/std::max(w,h)};}
    }
    return shift;
}
} // namespace repair_find
