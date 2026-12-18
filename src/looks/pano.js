/* Drambay 360 room (v28 test link, 07-12-2026).
   A room is a full 360 x 180 render of a modelled room (equirect). The floor is laid live with the real tile face:
   face x the room's own light on that spot, plus the room's mirror image softened by the tile's finish.
   The viewer turns all the way round; drag, pinch, or move the phone. */
import { Engine } from './engine.js';

const FINP = {   // finish: f0, grazing gain, max, blur (mip levels); lip = tile-to-tile tilt, hb = highlight bloom
  hg:    { f0: .06, fg: .42, fmax: .3, lod: 1.6,  lip: .0012, hb: .12 },   // 07-12 Bhavya: never so glossy that the face is hard to read
  gloss: { f0: .045, fg: .36, fmax: .22, lod: 2.5, lip: .0022, hb: .06 },
  matt:  { f0: 0,   fg: 0,   fmax: 0,   lod: 0,   lip: 0,     hb: 0 },   // Bhavya 07-12: matt takes sunlight but mirrors nothing, no props, no walls
};
// Grout in the 360 rooms is matched to the tile, the way a fitter would pick it: a shade deeper on a light tile, a shade lighter on a dark one.
// (The older contrast rule drew near-black lines on white tiles: Bhavya 08-12.) A design with its own grout colour keeps it.
const groutOf = (S) => { if (S.design && S.design.grout) return S.grout; const a = S.avg || S.grout, l = (a[0] + a[1] + a[2])/3;
  return a.map(v => l > 128 ? v*.8 : v + (255 - v)*.2); };
const toLin = v => { v /= 255; return v <= .04045 ? v/12.92 : Math.pow((v+.055)/1.055, 2.4); };

const VS = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p,0.,1.); }`;
const FS = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray;
out vec4 o;
uniform vec2 uRes; uniform float uYaw, uPitch, uFoc;
uniform vec3 uCam; uniform vec4 uRoom; uniform float uEV, uS, uGlare, uWP, uEven, uLmed;
uniform sampler2D uBase, uMask, uLight, uRefl; uniform vec2 uReflSz, uBaseSz;
uniform sampler2DArray uT0; uniform vec2 uTsz; uniform int uTn, uSw, uTlay; uniform float uTj; uniform vec3 uTg;
uniform vec4 uTfin; uniform vec2 uTlh, uOff; uniform int uHas;
const float PI = 3.14159265;
vec3 dirAt(vec2 px){
  vec3 c = vec3((px.x - uRes.x*.5)/uFoc, -(px.y - uRes.y*.5)/uFoc, 1.);
  float cp = cos(uPitch), sp = sin(uPitch);
  vec3 f = vec3(c.x, c.y*cp + c.z*sp, -c.y*sp + c.z*cp);
  vec3 F = vec3(cos(uYaw), sin(uYaw), 0.), R = vec3(sin(uYaw), -cos(uYaw), 0.);
  return normalize(F*f.z + R*f.x + vec3(0., 0., f.y));
}
vec2 eq(vec3 d){ return vec2(.5 - atan(d.y, d.x)/(2.*PI), .5 - asin(clamp(d.z, -1., 1.))/PI); }
float h21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
vec3 tone(vec3 x){ x *= exp2(uEV); x = x*(1. + x/(uWP*uWP))/(1. + x); return pow(clamp(x, 0., 1.), vec3(1./2.2)); }
vec3 dec(vec3 e){ return e*e*uS; }
// the tile itself is shown at its true colour: face x light, measured against the room's middle floor light, with only a soft roll-off near white.
// (The room picture's own curve lifts dark tones, which made deep tiles look grey and flat: Bhavya 07-12.)
vec3 sRGB(vec3 c){ return mix(c*12.92, 1.055*pow(max(c, vec3(1e-6)), vec3(1./2.4)) - .055, step(vec3(.0031308), c)); }
vec3 tileTone(vec3 x){ float xl = dot(x, vec3(.2126, .7152, .0722)); x = max(mix(vec3(xl), x, 1.1), 0.);   // a touch of richness (CAL-13 allows a modest margin)
  vec3 sr = sRGB(x/(uLmed*1.04)); const float kn = .82; return clamp(mix(sr, kn + (1. - kn)*tanh((sr - kn)/(1. - kn)), step(vec3(kn), sr)), 0., 1.); }
float cellOf(vec2 uv, vec2 w, out vec2 c, out vec2 st){
  vec2 tw = uSw == 1 ? uTsz.yx : uTsz.xy; float j = uTj; vec2 cw = tw + j;
  c = floor(uv/cw); vec2 f = uv - c*cw; vec2 d = min(f, cw - f);
  vec2 ww = max(w, vec2(1e-3));
  vec2 cov = clamp((min(d + ww*.5, vec2(j*.5)) - max(d - ww*.5, vec2(-j*.5))) / ww, 0., 1.);
  st = clamp((f - j*.5)/tw, 0., 1.);
  return 1. - (1. - cov.x)*(1. - cov.y);
}
vec3 tileAlbedo(vec2 uv, vec2 dx, vec2 dy, out float g, out vec2 c){
  vec2 st; g = cellOf(uv, abs(dx) + abs(dy), c, st);
  bool sw = uSw == 1; vec2 tw = sw ? uTsz.yx : uTsz.xy;
  int n = uTn; float hsh = h21(c + 17.);
  int ci = int(c.x), cj = int(c.y);
  int idx = n <= 1 ? 0 : (n == 2 ? (ci + cj) : (ci + 2*cj)); idx = ((idx % n) + n) % n;
  int lo = uTlay & 7;
  vec2 flip = lo == 1 ? mod(c, 2.) : (lo == 3 || lo == 5) ? vec2(0.) : vec2(step(.5, hsh));
  vec2 q = mix(st, 1. - st, flip); vec2 sg = mix(vec2(1.), vec2(-1.), flip);
  vec2 gx = dx/tw*sg, gy = dy/tw*sg;
  if (lo == 5){ int r = int(floor(hsh*4.)); for (int i = 0; i < 3; i++) if (i < r){ q = vec2(1. - q.y, q.x); gx = vec2(-gx.y, gx.x); gy = vec2(-gy.y, gy.x); } }
  if (n <= 1 && lo == 0){ const float jit = .12; vec2 off = vec2(h21(c + 31.7), h21(c*1.9 + 77.1))*jit; q = off + q*(1. - jit); gx *= 1. - jit; gy *= 1. - jit; }
  if (sw){ q = q.yx; gx = gx.yx; gy = gy.yx; }
  vec3 a = textureGrad(uT0, vec3(q, float(idx)), gx, gy).rgb;
  a *= 1. + (h21(c*1.7 + 9.1) - .5)*.03;
  vec3 gr = uTg * (1. + (h21(vec2(c.x*.37, c.y*.61) + 5.) - .5)*.09);
  return mix(a, gr, g);
}
void main(){
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec3 d = dirAt(px);
  vec2 uv = eq(d);
  vec2 gx = dFdx(uv), gy = dFdy(uv); gx.x -= round(gx.x); gy.x -= round(gy.x);
  vec3 col = textureGrad(uBase, uv, gx, gy).rgb;
  if (uHas == 1 && d.z < -.002){
    vec2 ul = vec2(uv.x, (uv.y - .5)*2.); vec2 lgx = vec2(gx.x, gx.y*2.), lgy = vec2(gy.x, gy.y*2.);
    float m = textureGrad(uMask, ul, lgx, lgy).r;
    if (m > .002){
      float t = uCam.z / -d.z; vec2 P = uCam.xy + d.xy*t;
      vec2 tuv = P - uRoom.xz + uOff;
      vec2 dx = dFdx(tuv), dy = dFdy(tuv);
      float g; vec2 c; vec3 a = tileAlbedo(tuv, dx, dy, g, c);
      vec3 L = dec(texture(uLight, ul).rgb);
      // the floor reads as one evenly lit surface: sun patches and shadows stay, but pulled toward the room's middle light (Bhavya 07-12)
      float ll = max(dot(L, vec3(.2126, .7152, .0722)), 1e-4);
      vec3 Le = mix(L, vec3(ll), .6) * pow(ll/uLmed, uEven - 1.);   // the light's own warmth is mostly taken out, so a white tile stays white
      vec3 lin = a*Le;
      if (uTfin.z > 0.){
        float a1 = (h21(c + 11.3) - .5)*2., a2 = (h21(c*1.3 + 4.7) - .5)*2.;
        vec2 tilt = vec2(a1/(2.*PI), a2*2./PI) * uTlh.x * 3.2;
        vec2 ur = ul + vec2(tilt.x, tilt.y*2.);
        float k1 = exp2(uTfin.w), k2 = exp2(uTfin.w + 1.7);
        vec3 rf = .6*dec(textureGrad(uRefl, ur, lgx*k1 + vec2(k1/uReflSz.x, 0.), lgy*k1 + vec2(0., k1/uReflSz.y)).rgb)
                + .4*dec(textureGrad(uRefl, ur, lgx*k2 + vec2(k2/uReflSz.x, 0.), lgy*k2 + vec2(0., k2/uReflSz.y)).rgb);
        if (uGlare > 0.){ float lm = max(rf.r, max(rf.g, rf.b)); float kn = .35*uS/8.; if (lm > kn) rf *= (kn + (lm - kn)*(1. - uGlare)) / lm; }
        float cosv = clamp(-d.z, 0., 1.);
        float F = min(uTfin.x + uTfin.y*pow(1. - cosv, 2.5), uTfin.z) * (1. - g);
        lin = lin*(1. - F) + rf*F + max(rf - .5, 0.)*uTlh.y*(1. - g)*.5;
      }
      col = clamp(col + m*(tileTone(lin) - tone(L*.8)), 0., 1.);
    }
  }
  o = vec4(col, 1.);
}`;

// A room whose walls are tiled too (bathroom): floor, walls and one highlighter wall each take their own tile, and the mirror shows the tiled room.
const FS2 = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray;
out vec4 o;
uniform vec2 uRes; uniform float uYaw, uPitch, uFoc;
uniform vec3 uCam; uniform vec4 uRoom; uniform float uRH, uEV, uS, uGlare, uWP; uniform vec4 uMir;
uniform vec2 uEvenA, uLmedA;                       // [floor, walls]
uniform sampler2D uBase, uMask, uLight, uRefl, uWrefl, uGrefl; uniform vec2 uReflSz, uWreflSz; uniform int uHasG; uniform vec3 uTavg[3]; uniform float uGB, uShd;
uniform sampler2DArray uT0, uT1, uT2, uT3;         // floor, walls, highlighter wall, and in a wall-tile set the dark tile
uniform vec3 uSetR;                                // a wall-tile set: on, how many dark rows stand on the floor, which row is the highlighter
uniform vec4 uLay;                                 // a concept look (base + decor pair): mode 1 band (one decor row on every wall), 2 strip (one decor column on one wall), 3 one whole wall in decor; y = row or column, z = wall
uniform vec2 uTsz[4]; uniform int uTn[4], uTlay[4]; uniform float uTj[4], uWg[4]; uniform vec3 uTg[4]; uniform vec4 uTfin[4]; uniform vec2 uTlh[4];
uniform vec2 uOffF; uniform vec4 uOffW; uniform int uSwF, uFeat, uHas; uniform vec4 uShw; uniform float uTime; uniform vec4 uWin; uniform float uWinX; uniform vec4 uStm; uniform float uPhoto; uniform vec2 uTc; uniform float uWl;
const float PI = 3.14159265;
vec3 dirAt(vec2 px){
  vec3 c = vec3((px.x - uRes.x*.5)/uFoc, -(px.y - uRes.y*.5)/uFoc, 1.);
  float cp = cos(uPitch), sp = sin(uPitch);
  vec3 f = vec3(c.x, c.y*cp + c.z*sp, -c.y*sp + c.z*cp);
  vec3 F = vec3(cos(uYaw), sin(uYaw), 0.), R = vec3(sin(uYaw), -cos(uYaw), 0.);
  return normalize(F*f.z + R*f.x + vec3(0., 0., f.y));
}
vec2 eq(vec3 d){ return vec2(.5 - atan(d.y, d.x)/(2.*PI), .5 - asin(clamp(d.z, -1., 1.))/PI); }
float h21(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3. - 2.*f); return mix(mix(h21(i), h21(i + vec2(1., 0.)), f.x), mix(h21(i + vec2(0., 1.)), h21(i + vec2(1., 1.)), f.x), f.y); }
float fbm(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 4; i++){ s += a*vn(p); p = p*2.03 + 7.1; a *= .5; } return s; }
vec3 tone(vec3 x){ x *= exp2(uEV); x = x*(1. + x/(uWP*uWP))/(1. + x); return pow(clamp(x, 0., 1.), vec3(1./2.2)); }
vec3 dec(vec3 e){ return e*e*uS; }
vec3 untone(vec3 y){ y = pow(y, vec3(2.2)); float w = uWP*uWP; vec3 b = 1. - y; return (-b + sqrt(b*b + 4.*y/w))*w*.5/exp2(uEV); }
vec3 sRGB(vec3 c){ return mix(c*12.92, 1.055*pow(max(c, vec3(1e-6)), vec3(1./2.4)) - .055, step(vec3(.0031308), c)); }
vec3 tileTone(vec3 x, float lmed){ float xl = dot(x, vec3(.2126, .7152, .0722)); x = max(mix(vec3(xl), x, 1.1), 0.);
  vec3 sr = sRGB(x/(lmed*1.04)); const float kn = .82; return clamp(mix(sr, kn + (1. - kn)*tanh((sr - kn)/(1. - kn)), step(vec3(kn), sr)), 0., 1.); }
vec3 face(int s, vec3 q, vec2 gx, vec2 gy){ return s == 0 ? textureGrad(uT0, q, gx, gy).rgb : s == 1 ? textureGrad(uT1, q, gx, gy).rgb : s == 2 ? textureGrad(uT2, q, gx, gy).rgb : textureGrad(uT3, q, gx, gy).rgb; }
vec3 tileAlbedo(int s, bool sw, vec2 uv, vec2 dx, vec2 dy, out float g, out vec2 c){
  vec2 tw = sw ? uTsz[s].yx : uTsz[s].xy; float j = uTj[s]; vec2 cw = tw + j;
  c = floor(uv/cw); vec2 f = uv - c*cw; vec2 dd = min(f, cw - f);
  vec2 ww = max(abs(dx) + abs(dy), vec2(1e-3));
  vec2 cov = clamp((min(dd + ww*.5, vec2(j*.5)) - max(dd - ww*.5, vec2(-j*.5))) / ww, 0., 1.);
  vec2 st = clamp((f - j*.5)/tw, 0., 1.);
  g = 1. - (1. - cov.x)*(1. - cov.y);
  int n = uTn[s]; float hsh = h21(c + 17.);
  int ci = int(c.x), cj = int(c.y);
  int idx = n <= 1 ? 0 : (n == 2 ? (ci + cj) : (ci + 2*cj)); idx = ((idx % n) + n) % n;
  int lo = uTlay[s] & 7;
  vec2 flip = lo == 1 ? mod(c, 2.) : (lo == 3 || lo == 5) ? vec2(0.) : vec2(step(.5, hsh));
  vec2 q = mix(st, 1. - st, flip); vec2 sg = mix(vec2(1.), vec2(-1.), flip);
  vec2 gx = dx/tw*sg, gy = dy/tw*sg;
  if (lo == 5){ int r = int(floor(hsh*4.)); for (int i = 0; i < 3; i++) if (i < r){ q = vec2(1. - q.y, q.x); gx = vec2(-gx.y, gx.x); gy = vec2(-gy.y, gy.x); } }
  if (n <= 1 && lo == 0){ const float jit = .12; vec2 off = vec2(h21(c + 31.7), h21(c*1.9 + 77.1))*jit; q = off + q*(1. - jit); gx *= 1. - jit; gy *= 1. - jit; }
  if (sw){ q = q.yx; gx = gx.yx; gy = gy.yx; }
  vec3 a = face(s, vec3(q, float(idx)), gx, gy);
  a *= 1. + (h21(c*1.7 + 9.1) - .5)*.03;
  vec3 gr = uTg[s] * (1. + (h21(vec2(c.x*.37, c.y*.61) + 5.) - .5)*.09);
  return mix(a, gr, g);
}
// which face of the room a ray ends on: 0 floor, 1 wall -x, 2 wall +x, 3 wall -y, 4 wall +y, 5 ceiling
int hitId(vec3 p, vec3 d){
  float tx = d.x > 0. ? (uRoom.y - p.x)/d.x : d.x < 0. ? (uRoom.x - p.x)/d.x : 1e12;
  float ty = d.y > 0. ? (uRoom.w - p.y)/d.y : d.y < 0. ? (uRoom.z - p.y)/d.y : 1e12;
  float tz = d.z < 0. ? -p.z/d.z : d.z > 0. ? (uRH - p.z)/d.z : 1e12;
  if (tz <= tx && tz <= ty) return d.z < 0. ? 0 : 5;
  if (tx <= ty) return d.x < 0. ? 1 : 2;
  return d.y < 0. ? 3 : 4;
}
vec2 uvOn(int id, vec3 p, vec3 d){
  if (id == 0){ float t = -p.z/d.z; return p.xy + d.xy*t - uRoom.xz + uOffF; }
  if (id <= 2){ float t = ((id == 1 ? uRoom.x : uRoom.y) - p.x)/d.x; vec3 P = p + d*t; return vec2(P.y - uRoom.z + (id == 1 ? uOffW.x : uOffW.y), P.z); }
  float t = ((id == 3 ? uRoom.z : uRoom.w) - p.y)/d.y; vec3 P = p + d*t; return vec2(P.x - uRoom.x + (id == 3 ? uOffW.z : uOffW.w), P.z);
}
bool inMirror(vec3 d){
  if (uMir.w <= 0. || d.x >= 0.) return false;
  float t = (uMir.x - uCam.x)/d.x; vec3 P = uCam + d*t; return length(P.yz - uMir.yz) < uMir.w;
}
void main(){
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec3 d = dirAt(px);
  vec2 uv = eq(d);
  vec2 gx = dFdx(uv), gy = dFdy(uv); gx.x -= round(gx.x); gy.x -= round(gy.x);
  vec3 col = textureGrad(uBase, uv, gx, gy).rgb;
  float m = uHas == 1 ? textureGrad(uMask, uv, gx, gy).r : 0.;
  if (m > .002){
    vec3 d1 = dirAt(px + vec2(1., 0.)), d2 = dirAt(px + vec2(0., 1.));
    bool mir = inMirror(d);
    vec3 p0 = uCam, e = d;
    if (mir){ p0.x = 2.*uMir.x - p0.x; e.x = -e.x; d1.x = -d1.x; d2.x = -d2.x; }   // the mirror: the same room seen from behind the glass
    int id = hitId(p0, e);
    if (id < 5){
      vec2 tuv = uvOn(id, p0, e), dx = uvOn(id, p0, d1) - tuv, dy = uvOn(id, p0, d2) - tuv;
      int s = id == 0 ? 0 : (id - 1 == uFeat ? 2 : 1); int k = id == 0 ? 0 : 1;
      if (uSetR.x > .5 && id > 0){ float row = floor(tuv.y/(uTsz[1].y + uTj[1])); s = row < uSetR.y ? 3 : (row == uSetR.z ? 2 : 1); }   // a set: dark rows against the floor, one highlighter row, light above
      bool rot = false;
      if (uLay.x > .5 && id > 0){ s = 1; int w = id - 1;   // a concept look: base everywhere, the decor only where the layout puts it
        if (uLay.x < 1.5){ if (floor(tuv.y/(uTsz[1].y + uTj[1])) == uLay.y) s = 2; }   // band: one row of decor at the height the layout names, round every wall
        else if (w == int(uLay.z + .5)){
          if (uLay.x > 2.5) s = 2;   // the whole wall in decor
          else { float sw0 = uLay.y - (uTsz[2].y + uTj[2])*.5; if (tuv.x >= sw0 && tuv.x < sw0 + uTsz[2].y + uTj[2]){ s = 2; rot = true; tuv.x -= sw0; } }   // strip: one column of decor stood upright, floor to ceiling
        } }
      float g; vec2 c; vec3 a = tileAlbedo(s, (id == 0 && uSwF == 1) || rot, tuv, dx, dy, g, c);
      vec3 L = dec(textureLod(uLight, uv, 0.).rgb);
      float lmed = uLmedA[k];
      float ll = max(dot(L, vec3(.2126, .7152, .0722)), 1e-4);
      // even out only the broad fall of light across a surface; the close shadows that fittings throw (under the vanity, behind the WC) stay at full depth
      vec3 Lb = dec(textureLod(uLight, uv, 6.3).rgb); float lb = max(dot(Lb, vec3(.2126, .7152, .0722)), 1e-4);
      float dt = ll/lb; float room = dot((uTavg[0] + uTavg[1] + uTavg[2])/3., vec3(.2126, .7152, .0722));   // darker tiles bounce less light back into shadows, so shadows go deeper
      if (dt < 1.) dt = pow(dt, mix(1., 1. + (uShd - 1.)*clamp(1. - room/.8, 0., 1.), smoothstep(.98, .8, dt)));   // only real shadows deepen: faint ripples in the light stay as they are
      vec3 Le = mix(L, vec3(ll), uTc.y > 0. ? uTc.y : .6) / ll * lb * pow(lb/lmed, uEvenA[k] - 1.) * dt;
      if (uTc.x > 0.){ float le = dot(Le, vec3(.2126, .7152, .0722))/lmed; if (le > 1.) Le *= (1. + (le - 1.)*uTc.x)/le; }   // hot light near the mirror and cove rolls off on the tile, so the face colour holds
      vec3 lin = a*Le;
      if (id == 0){
        if (uTfin[0].z > 0. && !mir && d.z < -.002){
          vec2 ul = vec2(uv.x, (uv.y - .5)*2.); vec2 lgx = vec2(gx.x, gx.y*2.), lgy = vec2(gy.x, gy.y*2.);
          float a1 = (h21(c + 11.3) - .5)*2., a2 = (h21(c*1.3 + 4.7) - .5)*2.;
          vec2 tilt = vec2(a1/(2.*PI), a2*2./PI) * uTlh[0].x * 3.2;
          vec2 ur = ul + vec2(tilt.x, tilt.y*2.);
          float k1 = exp2(uTfin[0].w), k2 = exp2(uTfin[0].w + 1.7);
          vec3 rf = .6*dec(textureGrad(uRefl, ur, lgx*k1 + vec2(k1/uReflSz.x, 0.), lgy*k1 + vec2(0., k1/uReflSz.y)).rgb)
                  + .4*dec(textureGrad(uRefl, ur, lgx*k2 + vec2(k2/uReflSz.x, 0.), lgy*k2 + vec2(0., k2/uReflSz.y)).rgb);
          if (uGlare > 0.){ float lm = max(rf.r, max(rf.g, rf.b)); float kn = .35*uS/8.; if (lm > kn) rf *= (kn + (lm - kn)*(1. - uGlare)) / lm; }
          float cosv = clamp(-d.z, 0., 1.);
          float F = min(uTfin[0].x + uTfin[0].y*pow(1. - cosv, 2.5), uTfin[0].z) * (1. - g);
          lin = lin*(1. - F) + rf*F + max(rf - .5, 0.)*uTlh[0].y*(1. - g)*.5;
        }
      } else if (uWg[s] > 0.){
        // a glossy wall: the room's own soft reflection, as the render saw it on a polished coat. It breaks a little at every joint.
        float k1 = exp2(uTfin[s].w - .2 - uWl);   // uWl: a room may ask for crisper wall reflections
        vec2 jt = (vec2(h21(c + 11.3), h21(c*1.3 + 4.7)) - .5) * uTlh[s].x * .5;
        vec3 wr = dec(textureGrad(uWrefl, uv + jt, gx*k1 + vec2(k1/uWreflSz.x, 0.), gy*k1 + vec2(0., k1/uWreflSz.y)).rgb);
        if (uGlare > 0.){ float lm = max(wr.r, max(wr.g, wr.b)); float kn = .6*uS/8.; if (lm > kn) wr *= (kn + (lm - kn)*(1. - uGlare*.6)) / lm; }
        lin += wr * uWg[s] * (1. - g);
      }
      col = clamp(col + m*(tileTone(lin, lmed) - tone(L*.8)), 0., 1.);
    }
  }
  if (uHasG == 1 && uHas == 1){   // fittings, ceiling and door were rendered in a white room: swap the white they picked up (mirror-like on chrome, soft on ceramic and paint) for the chosen tiles
    vec3 gf = textureGrad(uGrefl, uv, gx, gy).rgb;
    if (gf.r + gf.g + gf.b > .014){
      vec3 dl = gf.r*(uTavg[0] - uGB)*uLmedA.x + (gf.g*(uTavg[1] - uGB) + gf.b*(uTavg[2] - uGB))*uLmedA.y;
      vec3 li = untone(col); const vec3 LW = vec3(.2126, .7152, .0722); float l0 = max(dot(li, LW), 1e-4), gsum = gf.r + gf.g + gf.b;
      vec3 hue = (gf.r*uTavg[0] + gf.g*uTavg[1] + gf.b*uTavg[2])/gsum; hue /= max(dot(hue, LW), .02);
      float f = clamp(1. + dot(dl, LW)/l0, .3, 2.6);   // how much of this pixel's light survives the swap
      col = tone(li*f*mix(vec3(1.), clamp(hue, .6, 1.5), clamp(1. - f, 0., 1.)*.5));
    }
  }
  if (uShw.w > 0.){   // the shower runs: fine falling threads of water under the rain head, three rings deep
    vec2 oc = uCam.xy - uShw.xy; float qa = dot(d.xy, d.xy), qb = dot(oc, d.xy); float acc = 0.;
    for (int r = 0; r < 3; r++){
      float rad = uShw.w*(1. - float(r)*.3), disc = qb*qb - qa*(dot(oc, oc) - rad*rad);
      if (disc <= 0. || qa < 1e-6) continue; float sq = sqrt(disc);
      for (int i = 0; i < 2; i++){
        float t = (-qb + (i == 0 ? -sq : sq))/qa; if (t <= 0.) continue; vec3 P = uCam + d*t; if (P.z < 0. || P.z > uShw.z) continue;
        float n = 26. - float(r)*7., an = atan(P.y - uShw.y, P.x - uShw.x)/(2.*PI)*n, id = floor(an) + float(r)*31. + float(i)*57.;
        float fx = abs(fract(an) - .5), wpx = max(fwidth(an), 1e-4);
        float wd = .07; float line = smoothstep(wd + wpx, wd - wpx*.5 - .015, fx + h21(vec2(id, 3.))*.28) * clamp(t/1400., .45, 1.);   // threads close to the eye are fainter, never a bright band
        float ph = P.z/420. + uTime*(2.6 + h21(vec2(id, 9.))*.9) + h21(vec2(id, 1.))*9.;
        float dash = smoothstep(.0, .25, fract(ph)) * smoothstep(1., .55, fract(ph));
        acc += line*dash*(.5 + .5*h21(vec2(id, 5.)));
      }
    }
    float sp = 0.;   // a soft splash haze where the water lands
    if (d.z < -.01){ float t = uCam.z/-d.z; vec2 P = uCam.xy + d.xy*t; float rr = length(P - uShw.xy)/uShw.w; sp = smoothstep(1.9, .2, rr)*(.5 + .5*h21(floor(P/9.) + floor(uTime*14.))); }
    col = clamp(col + vec3(.86, .92, 1.)*(min(acc, 1.4)*.12 + sp*.05), 0., 1.);
  }
  if (uStm.y > uStm.x){   // warm steam drifting up inside the shower: faint, slow, thickest under the ceiling
    vec3 lo = vec3(uStm.x, uStm.z, 900.), hi = vec3(uStm.y, uStm.w, uRH - 150.);
    vec3 dd = d + vec3(equal(d, vec3(0.)))*1e-6; vec3 t0 = (lo - uCam)/dd, t1 = (hi - uCam)/dd;
    float tn = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), min(t0.z, t1.z)), tf = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
    if (tf > max(tn, 0.)){ float dn = 0.; tn = max(tn, 0.);
      for (int i = 0; i < 6; i++){ vec3 P = uCam + d*mix(tn, tf, (float(i) + .5)/6.);
        float hgt = smoothstep(1300., uRH - 250., P.z);
        dn += hgt*smoothstep(.45, .8, fbm(vec2(P.x + P.y*.6, P.z - uTime*70.)/520. + vec2(uTime*.02, 0.))); }
      col = mix(col, vec3(.96, .95, .93), clamp(dn/6.*(tf - tn)/900., 0., 1.)*.16); }
  }
  if (uWinX > 0. && d.x > .01){   // the frosted window: soft shadows of leaves outside, moving in a light breeze
    float t = (uWinX - uCam.x)/d.x; vec3 P = uCam + d*t;
    if (P.y > uWin.x && P.y < uWin.y && P.z > uWin.z && P.z < uWin.w){
      vec2 q = vec2(P.y, P.z)/1000.; float up = (P.z - uWin.z)/(uWin.w - uWin.z);
      float sw = sin(uTime*.6)*.03 + sin(uTime*1.37 + 1.7)*.012 + sin(uTime*2.9)*.004;
      float n = fbm((q + vec2(sw*(.5 + up), sw*.3))*9.);
      float edge = smoothstep(0., .08, (P.y - uWin.x)/1000.)*smoothstep(0., .08, (uWin.y - P.y)/1000.);
      col *= 1. - smoothstep(.55, .75, n)*.12*edge;
    }
  }
  if (uPhoto > 0.){   // a photographic finish: highlights roll off instead of clipping, a gentle lens fall-off, fine sensor grain
    col = mix(col, .82 + (col - .82)*.55, step(.82, col)*uPhoto);
    vec2 vq = (px - uRes*.5)/max(uRes.x, uRes.y); col *= 1. - .22*uPhoto*dot(vq, vq)*2.2;
    col += (h21(floor(px)) - .5)*.022*uPhoto;
  }
  o = vec4(col, 1.);
}`;

async function bitmap(url){
  const r = await fetch(url, { mode: 'cors' }); if (!r.ok) throw new Error(url + ' ' + r.status);
  const b = await r.blob();
  try { return await createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); } catch (e) { return await createImageBitmap(b); }
}

export class Pano {
  constructor(host, opts = {}){
    this.eng = opts.engine || new Engine(); const gl = this.gl = this.eng.gl;
    this.canvas = this.eng.canvas; this.off = !host;
    if (host){ host.appendChild(this.canvas); this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;display:block'; }
    this.prog = this.eng._prog(VS, FS); this.prog2 = null; this.sets = {}; this._tok = {}; this._want = {}; this.lite = !!opts.lite; this.eng.maxSets = Math.max(this.eng.maxSets || 7, 9);
    this.eng.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; if (this.onLost) this.onLost(); });
    this.yaw = 0; this.pitch = -.45; this.hfov = 1.25; this.vy = 0; this.vp = 0;
    this.room = null; this.set = null; this.dirty = true; this.auto = opts.auto !== false; this.t0 = performance.now();
    if (this.off) return;   // no screen of its own: only still() pictures, drawn on the engine's canvas (the hall's bay covers)
    this._input(); this._resize(); new ResizeObserver(() => this._resize()).observe(host); this.host = host;
    const loop = () => { this._frame(); requestAnimationFrame(loop); }; requestAnimationFrame(loop);
  }
  _tex(bmp, { mip = false, wrap = false, fmt } = {}){
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    if (fmt === gl.R8) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, bmp);   // a one-channel picture: a quarter of the memory
    else gl.texImage2D(gl.TEXTURE_2D, 0, fmt || gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    if (mip) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (mip && this.eng.aniso) gl.texParameterf(gl.TEXTURE_2D, this.eng.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    return t;
  }
  async loadRoom(dir, at = (p) => p, data = null){   // at: where a picture lives (Wix Media on drambay.com); data: lists packed into assets.js there
    const j = (data && data[dir + 'room.json']) || await (await fetch(at(dir + 'room.json'))).json();
    const big = !this.lite && j.baseHD && this.eng.maxTex >= j.baseHD[1] && !(navigator.connection && navigator.connection.saveData);   // the sharp picture where the device can hold it
    const [base, mask, light, refl, wrefl, grefl] = await Promise.all([big ? j.baseHD[0] : 'base.jpg', 'mask.png', 'light.jpg', 'refl.jpg'].concat(j.walls ? ['wrefl.jpg'] : []).concat(j.walls && j.grefl ? ['grefl.jpg'] : []).map(f => bitmap(at(dir + f))));
    const room = { j, base: this._tex(base, { mip: true, wrap: true }), mask: this._tex(mask, { mip: true, wrap: true, fmt: this.gl.R8 }), light: this._tex(light, { wrap: true, mip: !!j.walls }),
      refl: this._tex(refl, { mip: true, wrap: true }), rsz: [refl.width, refl.height] };
    if (wrefl){ room.wrefl = this._tex(wrefl, { mip: true, wrap: true }); room.wsz = [wrefl.width, wrefl.height]; if (!this.prog2) this.prog2 = this.eng._prog(VS, FS2); }
    if (grefl) room.grefl = this._tex(grefl, { mip: true, wrap: true });
    [base, mask, light, refl, wrefl, grefl].forEach(b => b && b.close && b.close());
    this.room = room;
    if (this.firstRoom !== false){ if (j.hfov) this.hfov = j.hfov; this.yaw = (j.yaw || 0)*Math.PI/180; this.pitch = (j.pitch || -25)*Math.PI/180; this.firstRoom = false; }
    this.dirty = true; return room;
  }
  // The engine keeps only a few tile pictures in memory and drops the oldest. The ones on show are moved to the front of that queue first,
  // so a long run of changes never drops a tile that is still on a wall (that drew black walls: stress test 08-12).
  _keep(){ const m = this.eng.sets, ks = [...Object.values(this.sets).map(S => S && S.design.code), ...Object.values(this._want)];   // on show, or chosen and still loading
    for (const k of ks) if (k && m.has(k)){ const v = m.get(k); m.delete(k); m.set(k, v); } }
  async setDesign(design, urlOf, slot = 'floor'){
    const my = this._tok[slot] = (this._tok[slot] || 0) + 1; this._want[slot] = design.code; this._urlOf = urlOf;
    this._keep(); let S = await this.eng.loadSet(design, urlOf);
    if (!this.gl.isTexture(S.tex)){ this.eng.sets.delete(design.code); this._keep(); S = await this.eng.loadSet(design, urlOf); }
    if (my !== this._tok[slot]) return null;   // a newer choice for this slot was made while this one loaded: the newest one wins
    this.sets[slot] = S; if (slot === 'floor') this.set = S; this.dirty = true; return S;
  }
  _resize(){
    const r = this.host ? this.host.getBoundingClientRect() : this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.round(r.width*dpr)), h = Math.max(2, Math.round(r.height*dpr));
    if (this.canvas.width !== w || this.canvas.height !== h){ this.canvas.width = w; this.canvas.height = h; this.dirty = true; }
  }
  _input(){
    const c = this.canvas, pts = new Map(); let last = 0, pinch = 0, f0 = 0, tap = null;
    const stop = () => { this.auto = false; };
    c.addEventListener('pointerdown', (e) => { tap = pts.size ? null : { x: e.clientX, y: e.clientY, t: performance.now() }; c.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); stop(); this.vy = this.vp = 0; last = performance.now();
      if (pts.size === 2){ const [a, b] = [...pts.values()]; pinch = Math.hypot(a[0]-b[0], a[1]-b[1]); f0 = this.hfov; } });
    c.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return; const p = pts.get(e.pointerId); const dx = e.clientX - p[0], dy = e.clientY - p[1]; pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 2){ const [a, b] = [...pts.values()]; const d = Math.hypot(a[0]-b[0], a[1]-b[1]); if (pinch > 0) this.hfov = Math.min(1.9, Math.max(.6, f0*pinch/d)); this.dirty = true; return; }
      const k = (this.hfov / this.canvas.clientWidth) * 1.0, now = performance.now(), dt = Math.max(1, now - last); last = now;
      this.yaw += dx*k; this.pitch += dy*k; this.vy = dx*k/dt; this.vp = dy*k/dt; this._clamp(); this.dirty = true;
    });
    const up = (e) => { pts.delete(e.pointerId); if (performance.now() - last > 80) this.vy = this.vp = 0; pinch = 0;
      if (e.type === 'pointerup' && tap && performance.now() - tap.t < 350 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 8 && this.onTap) this.onTap(); tap = null; };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => { e.preventDefault(); stop(); this.hfov = Math.min(1.9, Math.max(.6, this.hfov*Math.exp(e.deltaY*.001))); this.dirty = true; }, { passive: false });
  }
  gyro(on){
    if (!on){ if (this._go) window.removeEventListener('deviceorientation', this._go); this._go = null; return; }
    let ref = null;
    this._go = (e) => { if (e.alpha == null) return; this.auto = false;
      const a = e.alpha*Math.PI/180, b = e.beta*Math.PI/180;
      if (!ref) ref = { a, y: this.yaw };
      let da = a - ref.a; da = Math.atan2(Math.sin(da), Math.cos(da));
      this.yaw = ref.y + da; this.pitch = b - Math.PI/2; this._clamp(); this.dirty = true; };
    window.addEventListener('deviceorientation', this._go);
  }
  _clamp(){ this.pitch = Math.max(-1.45, Math.min(.75, this.pitch)); }
  _frame(){
    const now = performance.now(), dt = Math.min(50, now - (this._t || now)); this._t = now;
    if (this.auto && this.room && (this.set || this.sets.wall) && now - this.t0 > 900){ this.yaw += dt*.00009; this.dirty = true; }   // a slow look round until the first touch
    if (Math.abs(this.vy) + Math.abs(this.vp) > 1e-5){ this.yaw += this.vy*dt; this.pitch += this.vp*dt; const k = Math.pow(.94, dt/16); this.vy *= k; this.vp *= k; this._clamp(); this.dirty = true; }
    if (this.room && (this.room.j.shower || this.room.j.window) && this.shower !== false && this.sets.wall) this.dirty = true;   // running water
    if (!this.dirty || !this.room || this.lost) return; this.dirty = false;
    for (const k in this.sets){ const S = this.sets[k]; if (S && !this.gl.isTexture(S.tex) && this._urlOf && !this._heal){ this._heal = true; this.eng.sets.delete(S.design.code); this.setDesign(S.design, this._urlOf, k).finally(() => { this._heal = false; }); return; } }   // a tile picture went missing: fetch it again before drawing
    this.draw();
  }
  // one still picture of a room, w x h px, looking along yaw/pitch (degrees). Returns the engine's canvas: copy it before the next draw.
  still(room, sets, w, h, yaw, pitch){
    this.room = room; this.sets = sets; this.set = sets.floor; this.canvas.width = w; this.canvas.height = h;
    this.yaw = yaw*Math.PI/180; this.pitch = pitch*Math.PI/180; this.still_ = true; this.draw(); return this.canvas;
  }
  drawWalls(){
    const gl = this.gl, P = this.prog2, u = P.u, r = this.room, j = r.j, T = this.sets;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(P); gl.bindVertexArray(this.eng.vao);
    const w = this.canvas.width, h = this.canvas.height, foc = (w*.5) / Math.tan(this.hfov*(w >= h ? 1.25 : .85)*.5);
    gl.uniform2f(u.uRes, w, h); gl.uniform1f(u.uYaw, this.yaw); gl.uniform1f(u.uPitch, this.pitch); gl.uniform1f(u.uFoc, foc);
    gl.uniform3f(u.uCam, j.cam[0], j.cam[1], j.cam[2]); gl.uniform4f(u.uRoom, j.room[0], j.room[1], j.room[2], j.room[3]); gl.uniform1f(u.uRH, j.height);
    const mi = j.mirror || [0, 0, 0, 0]; gl.uniform4f(u.uMir, mi[0], mi[1], mi[2], mi[3]);
    const sh = (this.shower !== false && j.shower) || [0, 0, 0, 0]; gl.uniform4f(u.uShw, sh[0], sh[1], sh[2], sh[3]); const wn = j.window || [0, 0, 0, 0, 0], st = (this.shower !== false && j.steam) || [0, 0, 0, 0]; gl.uniform4f(u.uWin, wn[1], wn[2], wn[3], wn[4]); gl.uniform1f(u.uWinX, wn[0]); gl.uniform4f(u.uStm, st[0], st[1], st[2], st[3]); if (u.uPhoto) gl.uniform1f(u.uPhoto, j.photo || 0); if (u.uTc) gl.uniform2f(u.uTc, j.tcomp || 0, j.tneut || 0); if (u.uWl) gl.uniform1f(u.uWl, j.wsharp || 0); gl.uniform1f(u.uTime, this.still_ ? 1.7 : (performance.now() - this.t0)/1000);
    gl.uniform1f(u.uEV, j.ev); gl.uniform1f(u.uWP, j.wp || 8); gl.uniform1f(u.uS, j.S); gl.uniform1f(u.uGlare, j.glare || 0);
    gl.uniform2f(u.uEvenA, j.even || 1, j.evenW || j.even || 1); gl.uniform2f(u.uLmedA, j.lmed || .3, j.lmedW || j.lmed || .3);
    gl.uniform2f(u.uReflSz, r.rsz[0], r.rsz[1]); gl.uniform2f(u.uWreflSz, r.wsz[0], r.wsz[1]);
    const bind = (unit, target, tex, name) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target, tex); gl.uniform1i(u[name], unit); };
    bind(0, gl.TEXTURE_2D, r.base, 'uBase'); bind(1, gl.TEXTURE_2D, r.mask, 'uMask'); bind(2, gl.TEXTURE_2D, r.light, 'uLight'); bind(3, gl.TEXTURE_2D, r.refl, 'uRefl'); bind(4, gl.TEXTURE_2D, r.wrefl, 'uWrefl');
    if (!this.dummy){ this.dummy = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.dummy); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 1, 1, 1); }
    const sr = this.setRows || j.setRows, set = sr && T.dark && T.feature ? sr : null;   // a wall-tile set is laid in rows
    const S = [T.floor, T.wall, T.feature || T.wall, T.dark || T.wall], has = !!(S[0] && S[1]);
    gl.uniform3f(u.uSetR, set ? 1 : 0, set ? set[0] : 0, set ? set[1] : 0);
    const lay = this.layout && T.feature ? this.layout : null; gl.uniform4f(u.uLay, lay ? lay[0] : 0, lay ? lay[1] : 0, lay ? lay[2] : 0, 0);
    gl.uniform1i(u.uHas, has ? 1 : 0);
    bind(9, gl.TEXTURE_2D, r.grefl || r.light, 'uGrefl'); gl.uniform1i(u.uHasG, r.grefl ? 1 : 0); gl.uniform1f(u.uGB, j.gbase || .8); gl.uniform1f(u.uShd, j.shadow || 1);
    S.forEach((x, i) => bind(5 + i, gl.TEXTURE_2D_ARRAY, has ? x.tex : this.dummy, 'uT' + i));
    if (has){
      const fl = S[0], sw = j.long === 'x' ? 0 : 1, tw = sw ? fl.short : fl.long, th = sw ? fl.long : fl.short;
      const X = j.room[1] - j.room[0], Y = j.room[3] - j.room[2], so = Engine.startOff, feat = j.feature == null ? 2 : j.feature;
      const wl = (i) => { const x = i === feat ? S[2] : S[1]; return so(i < 2 ? Y : X, x.long, x.joint); };   // wall tiles lie long side across, every wall centred on itself
      gl.uniform2f(u.uOffF, so(X, tw, fl.joint), so(Y, th, fl.joint)); gl.uniform4f(u.uOffW, wl(0), wl(1), wl(2), wl(3));
      gl.uniform1i(u.uSwF, sw); gl.uniform1i(u.uFeat, feat);
      const fp = S.map(x => FINP[x.fin] || FINP.matt), WG = { hg: 1.15, gloss: .9, matt: 0 };
      gl.uniform2fv(u.uTsz, S.flatMap(x => [x.long, x.short])); gl.uniform1iv(u.uTn, S.map(x => x.n)); gl.uniform1iv(u.uTlay, S.map(x => (x.lay | 0) & 7));
      gl.uniform1fv(u.uTj, S.map(x => x.joint)); gl.uniform3fv(u.uTg, S.flatMap(x => groutOf(x).map(toLin))); { const av = S.map(x => (x.avg || x.grout).map(toLin)); let A = av.slice(0, 3);
        if (set){ const rows = Math.max(1, Math.round(j.height/(S[1].short + S[1].joint))), nd = set[0], w = av[1].map((v, i) => (v*(rows - nd - 1) + av[3][i]*nd + av[2][i])/rows); A = [av[0], w, w]; }   // what the fittings mirror: the wall as a whole
        gl.uniform3fv(u.uTavg, A.flat()); }
      const fgn = j.fgain || 1; gl.uniform4fv(u.uTfin, fp.flatMap(f => [f.f0*fgn, f.fg*fgn, f.fmax*fgn, f.lod - (fgn > 1 ? .5 : 0)]));   /* fgain: a room may ask for a stronger floor shine (bathroom, Bhavya 08-12) */ gl.uniform2fv(u.uTlh, fp.flatMap(f => [f.lip, f.hb])); gl.uniform1fv(u.uWg, S.map(x => { const a = x.avg || [.5, .5, .5], l = Math.min(1, Math.max(0, (a[0] + a[1] + a[2])/3)); return (WG[x.fin] || 0)*(j.wgain || 1)*(1 + (j.wlite || 0)*Math.max(0, l - .5)*2); }));   /* wlite: light polished tiles hide their reflections, a room may lift them so cream still reads polished */
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  draw(){
    if (this.room.j.walls) return this.drawWalls();
    const gl = this.gl, P = this.prog, u = P.u, r = this.room, j = r.j, S = this.set;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(P); gl.bindVertexArray(this.eng.vao);
    const w = this.canvas.width, h = this.canvas.height;
    const foc = (w*.5) / Math.tan(this.hfov*(w >= h ? 1.25 : .85)*.5);   // across the width: about 90 deg on a laptop, 60 deg on an upright phone (the height then shows about 105 deg)
    gl.uniform2f(u.uRes, w, h); gl.uniform1f(u.uYaw, this.yaw); gl.uniform1f(u.uPitch, this.pitch); gl.uniform1f(u.uFoc, foc);
    gl.uniform3f(u.uCam, j.cam[0], j.cam[1], j.cam[2]); gl.uniform4f(u.uRoom, j.room[0], j.room[1], j.room[2], j.room[3]);
    gl.uniform1f(u.uEV, j.ev); gl.uniform1f(u.uEven, j.even || 1); gl.uniform1f(u.uLmed, j.lmed || .3); gl.uniform1f(u.uWP, j.wp || 8); gl.uniform1f(u.uS, j.S); gl.uniform1f(u.uGlare, j.glare || 0); gl.uniform2f(u.uReflSz, r.rsz[0], r.rsz[1]);
    const bind = (unit, target, tex, name) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(target, tex); gl.uniform1i(u[name], unit); };
    bind(0, gl.TEXTURE_2D, r.base, 'uBase'); bind(1, gl.TEXTURE_2D, r.mask, 'uMask'); bind(2, gl.TEXTURE_2D, r.light, 'uLight'); bind(3, gl.TEXTURE_2D, r.refl, 'uRefl');
    gl.uniform1i(u.uHas, S ? 1 : 0);
    if (!this.dummy){ this.dummy = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.dummy); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 1, 1, 1); }
    bind(4, gl.TEXTURE_2D_ARRAY, S ? S.tex : this.dummy, 'uT0');
    if (S){
      const sw = j.long === 'x' ? 0 : 1; const tw = sw ? S.short : S.long, th = sw ? S.long : S.short;
      const off = [Engine.startOff(j.room[1] - j.room[0], tw, S.joint), Engine.startOff(j.room[3] - j.room[2], th, S.joint)];
      gl.uniform2f(u.uTsz, S.long, S.short); gl.uniform1i(u.uTn, S.n); gl.uniform1i(u.uSw, sw); gl.uniform1i(u.uTlay, (S.lay | 0) & 7);
      gl.uniform1f(u.uTj, S.joint); gl.uniform3f(u.uTg, ...groutOf(S).map(toLin)); gl.uniform2f(u.uOff, off[0], off[1]);
      const f = FINP[S.fin] || FINP.matt; gl.uniform4f(u.uTfin, f.f0, f.fg, f.fmax, f.lod); gl.uniform2f(u.uTlh, f.lip, f.hb);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
