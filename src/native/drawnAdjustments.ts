import type {Adjustments} from '@shared/adjustments';
import type {Sidecar} from '@shared/sidecar';
import {settingsStore} from '../state/settings';

/** FrameEdit.drawn: keep the saved LUT, omitting it from an HDR film picture on every surface. */
export function drawnAdjustments(a:Adjustments,edit?:Pick<Sidecar,'hdr'|'filmOff'>,defaultHDR=settingsStore.getState().hdrByDefault):Adjustments {
  if (!(edit?.hdr ?? defaultHDR) || edit?.filmOff || !a.lut) return a;
  const {lut:_,...withoutLUT}=a;
  return withoutLUT;
}
