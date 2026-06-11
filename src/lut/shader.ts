// Layer2Kernel.swift, LUT variant. Use explicit trilinear interpolation to retain
// float entries even when the browser does not expose float texture filtering.
export const lutShader = `
uniform bool lLutActive;
uniform highp sampler3D lLut;
uniform int lLutSpace;
uniform vec3 lDomainMin;
uniform vec3 lDomainMax;
uniform float lLutIntensity;

vec3 lutDecode(vec3 v, bool video) {
  vec3 a = abs(v);
  return sign(v) * (video ? pow(a, vec3(2.4)) :
    mix(a / 12.92, pow((a + 0.055) / 1.055, vec3(2.4)), greaterThan(a, vec3(0.04045))));
}
vec3 lutEncode(vec3 v, bool video) {
  vec3 a = abs(v);
  return sign(v) * (video ? pow(a, vec3(1.0 / 2.4)) :
    mix(12.92 * a, 1.055 * pow(a, vec3(1.0 / 2.4)) - 0.055, greaterThan(a, vec3(0.0031308))));
}
vec3 applyLut(vec3 c) {
  bool convert = lLutSpace != 0, video = lLutSpace == 2;
  vec3 encoded = c;
  if (convert) {
    const mat3 into = mat3(1.224940,-0.042057,-0.019638, -0.224940,1.042057,-0.078636, 0.,0.,1.098274);
    encoded = lutEncode(into * lutDecode(c, false), video);
  }
  vec3 k = clamp(encoded, lDomainMin, lDomainMax);
  float top = float(textureSize(lLut, 0).x - 1);
  vec3 pos = clamp((k-lDomainMin) * top / (lDomainMax-lDomainMin), 0.0, top);
  ivec3 i = ivec3(min(floor(pos), vec3(top - 1.0)));
  vec3 f = pos - vec3(i);
  vec3 x00 = mix(texelFetch(lLut,i,0).rgb, texelFetch(lLut,i+ivec3(1,0,0),0).rgb,f.x);
  vec3 x10 = mix(texelFetch(lLut,i+ivec3(0,1,0),0).rgb, texelFetch(lLut,i+ivec3(1,1,0),0).rgb,f.x);
  vec3 x01 = mix(texelFetch(lLut,i+ivec3(0,0,1),0).rgb, texelFetch(lLut,i+ivec3(1,0,1),0).rgb,f.x);
  vec3 x11 = mix(texelFetch(lLut,i+ivec3(0,1,1),0).rgb, texelFetch(lLut,i+ivec3(1,1,1),0).rgb,f.x);
  vec3 o = mix(mix(x00,x10,f.y),mix(x01,x11,f.y),f.z) + (encoded-k);
  if (convert) {
    const mat3 back = mat3(.822462,.033194,.017083, .177538,.966806,.072397, 0.,0.,.910520);
    o = lutEncode(back * lutDecode(o,video), false);
  }
  return mix(c,o,lLutIntensity);
}`;
