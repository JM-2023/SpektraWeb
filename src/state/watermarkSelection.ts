import {create} from 'zustand';

// The panel's picked row survives a click on the empty canvas, which hides its handles.
export const useWatermarkSelection=create<{
  path:string|null;
  id:string|null;
  editing:boolean;
  handles:boolean;
}>(()=>({path:null,id:null,editing:false,handles:false}));

export function pickWatermark(path:string,id:string) {
  useWatermarkSelection.setState({path,id,editing:true,handles:true});
}

export function leaveWatermarks(path:string|null) {
  if(useWatermarkSelection.getState().path===path)useWatermarkSelection.setState({editing:false,handles:false});
}
