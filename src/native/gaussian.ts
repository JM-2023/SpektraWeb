import type { Size } from '@shared/geometry';

// Convolve each row with the same finite Gaussian used by MaskBaker. At full
// resolution a wide feather has thousands of taps. The discrete Fourier
// transform computes the same clamped convolution without visiting every tap.
function blurAxis(src: Float32Array, dst: Float32Array, width: number, height: number,
  vertical: boolean, kernel: Float64Array) {
  const radius = (kernel.length-1)/2;
  const length = vertical ? height : width;
  const count = vertical ? width : height;
  const stride = vertical ? width : 1;
  let n=1;
  while (n < length+2*radius) n*=2;
  const rev=new Uint32Array(n), cos=new Float64Array(n/2), sin=new Float64Array(n/2);
  for (let i=1;i<n;i++) rev[i]=(rev[i>>1]!>>1)+(i%2 ? n/2 : 0);
  for (let i=0;i<n/2;i++) {cos[i]=Math.cos(2*Math.PI*i/n);sin[i]=Math.sin(2*Math.PI*i/n);}
  function transform(real:Float64Array,imag:Float64Array,inverse:boolean) {
    for(let i=0;i<n;i++) {
      const j=rev[i]!;
      if(i<j) {
        const a=real[i]!,b=imag[i]!;
        real[i]=real[j]!;imag[i]=imag[j]!;real[j]=a;imag[j]=b;
      }
    }
    for(let step=2;step<=n;step*=2) {
      const half=step/2;
      for(let base=0;base<n;base+=step) for(let k=0;k<half;k++) {
        const a=base+k,b=a+half,index=k*(n/step);
        const wr=cos[index]!,wi=inverse ? sin[index]! : -sin[index]!;
        const tr=wr*real[b]!-wi*imag[b]!,ti=wr*imag[b]!+wi*real[b]!;
        real[b]=real[a]!-tr;imag[b]=imag[a]!-ti;real[a]=real[a]!+tr;imag[a]=imag[a]!+ti;
      }
    }
  }
  const response=new Float64Array(n), imaginary=new Float64Array(n);
  for(let off=-radius;off<=radius;off++)response[(off+n)%n]=kernel[off+radius]!;
  transform(response,imaginary,false);
  const real=new Float64Array(n),imag=new Float64Array(n);
  for(let line=0;line<count;line++) {
    const start=vertical ? line : line*width;
    for(let i=0;i<length;i++)real[i]=src[start+i*stride]!;
    real.fill(real[length-1]!,length,length+radius);
    real.fill(0,length+radius,n-radius);
    real.fill(real[0]!,n-radius);
    imag.fill(0);
    transform(real,imag,false);
    // The centred kernel is symmetric, so its imaginary response is zero.
    for(let i=0;i<n;i++){real[i]=real[i]!*response[i]!;imag[i]=imag[i]!*response[i]!;}
    transform(real,imag,true);
    for(let i=0;i<length;i++)dst[start+i*stride]=real[i]!/n;
  }
}

export function gaussian(plane:Float32Array,size:Size,sigma:number) {
  const {width:w,height:h}=size, radius=Math.min(Math.max(w,h),Math.ceil(3*sigma));
  const weights=Float64Array.from({length:radius*2+1},(_,i)=>Math.exp(-.5*((i-radius)/sigma)**2));
  const sum=weights.reduce((a,b)=>a+b,0);
  const temp=new Float32Array(w*h);
  for(let i=0;i<weights.length;i++)weights[i]=weights[i]!/sum;
  for(const vertical of [false,true]){
    const src=vertical ? temp : plane, dst=vertical ? plane : temp;
    if(radius>=64 && (vertical ? h : w)>=64){blurAxis(src,dst,w,h,vertical,weights);continue;}
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      let v=0;
      for(let off=-radius;off<=radius;off++){
        const i=vertical ? Math.min(h-1,Math.max(0,y+off))*w+x : y*w+Math.min(w-1,Math.max(0,x+off));
        v+=src[i]!*weights[off+radius]!;
      }
      dst[y*w+x]=v;
    }
  }
}
