// The canonical mask is independent of its layer's blend opacity.
export const unit = (value:number) => Math.min(1,Math.max(0,value));
export const coverage = (layer:{on?:boolean;opacity?:number}) => layer.on === false ? 0 : unit(layer.opacity ?? 1);

export function maskView(plane:Uint16Array,alone:boolean,target:Uint8ClampedArray) {
  for(let i=0;i<plane.length;i++) {
    const intensity=plane[i]!/65535, at=i*4, grey=Math.round(255*intensity);
    target[at]=alone?grey:255;
    target[at+1]=alone?grey:59;
    target[at+2]=alone?grey:48;
    target[at+3]=alone?255:Math.round(127.5*intensity);
  }
}

export function duplicateName(name:string,names:(string|undefined)[]) {
  const match=/^(.*\S)\s+(\d+)$/.exec(name);
  const suffix=match?Number(match[2]):NaN;
  const numbered=Number.isSafeInteger(suffix) && suffix<Number.MAX_SAFE_INTEGER-8;
  const stem=numbered?match![1]!:name;
  let n=numbered?suffix+1:2;
  while(names.includes(stem+' '+n)) n++;
  return stem+' '+n;
}
