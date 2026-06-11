import type {OutputImage} from '../canvas/output';

// The renderer applied the selected recipe's CAM16 proof to these pixels.
export function proofImage(output:OutputImage) {
  return new ImageData(new Uint8ClampedArray(output.p3??output.data),output.width,output.height,{colorSpace:output.p3?'display-p3':'srgb'});
}
