import { cameraGeometry, isIdentity } from '@shared/geometry';
import type { Sidecar } from '@shared/sidecar';
import { host } from '../host/client';

/** Check once per source, so resetting a camera crop to the full sensor is permanent. */
export async function initialCameraCrop(path: string, edit: Sidecar): Promise<Sidecar> {
  const ext = path.split('.').at(-1)?.toLowerCase();
  if (edit.decode.exposurePair || (ext !== '3fr' && ext !== 'dng')) return edit;
  const read = Number(edit.raw.cameraCropReadVersion ?? (edit.raw.cameraCropRead ? 1 : 0));
  if (read >= (ext === '3fr' ? 2 : 1)) return edit;
  let geometry = edit.geometry;
  const untouched = [geometry,edit.printCrop].every(g=>isIdentity(g) && g.aspect === 'free' && !g.intendedSize && !g.lockedRatio);
  if (untouched && !edit.params.filmEdge.active) {
    const probe = await host().probe(path);
    if (!probe.metadata || !('camera_crop' in probe.metadata)) return edit;
    if (probe.metadata.camera_crop) geometry = cameraGeometry(probe.metadata.camera_crop,probe);
  }
  return {...edit,geometry,raw:{...edit.raw,cameraCropRead:true,cameraCropReadVersion:2}};
}
