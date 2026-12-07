"use strict";
/* =========================================================================
   ATMOS° — WebGL2 renderer, part 1: shaders, buffers, targets, camera.
   Loaded after weather-scene.js. All methods attach to WeatherScene.prototype.
   ========================================================================= */
(() => {
  const WS = window.WeatherScene;
  if (!WS) return;
  const terrainH = (x, z) => (window.WeatherTerrain ? window.WeatherTerrain.H(x, z) : 0);
  const DBG = new URLSearchParams(location.search);

  const D2R = Math.PI / 180;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const mix = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a || 1e-6), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const norm3 = v => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

  /* --------------------------- matrix helpers ----------------------- */
  function mat4() {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }
  function modelMat(x, y, z, ry) {
    const c = Math.cos(ry), s = Math.sin(ry);
    return new Float32Array([
      c, 0, -s, 0,
      0, 1, 0, 0,
      s, 0, c, 0,
      x, y, z, 1
    ]);
  }
  const M_IDENT = mat4();
  function m4mul(out, a, b) {
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        out[c * 4 + r] =
          a[r] * b[c * 4] +
          a[4 + r] * b[c * 4 + 1] +
          a[8 + r] * b[c * 4 + 2] +
          a[12 + r] * b[c * 4 + 3];
      }
    }
    return out;
  }
  function persp(out, fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    out.fill(0);
    out[0] = f / aspect; out[5] = f;
    out[10] = (far + near) / (near - far); out[11] = -1;
    out[14] = 2 * far * near / (near - far);
    return out;
  }
  function ortho(out, l, r, b, t, n, f) {
    out.fill(0);
    out[0] = 2 / (r - l); out[5] = 2 / (t - b); out[10] = -2 / (f - n);
    out[12] = -(r + l) / (r - l); out[13] = -(t + b) / (t - b); out[14] = -(f + n) / (f - n);
    out[15] = 1; return out;
  }
  function look(out, eye, center, up) {
    const z = norm3(sub3(eye, center));
    const x = norm3(cross3(up, z));
    const y = cross3(z, x);
    out[0] = x[0]; out[1] = y[0]; out[2] = z[0]; out[3] = 0;
    out[4] = x[1]; out[5] = y[1]; out[6] = z[1]; out[7] = 0;
    out[8] = x[2]; out[9] = y[2]; out[10] = z[2]; out[11] = 0;
    out[12] = -dot3(x, eye); out[13] = -dot3(y, eye); out[14] = -dot3(z, eye); out[15] = 1;
    return out;
  }

  /* ----------------------------- shaders ---------------------------- */
  const QUAD_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main(){
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

  const SCENE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
uniform mat4 uVP;
uniform mat4 uModel;
uniform float uTime;
uniform float uWater;
out vec3 vWorld;
out vec3 vN;
out vec3 vC;
void main(){
  vec3 p = aPos;
  if (uWater > 0.5) {
    p.y += sin(p.x * 2.7 + uTime * 1.4) * 0.006 + sin(p.z * 3.1 - uTime * 1.1) * 0.004;
  }
  p = (uModel * vec4(p, 1.0)).xyz;
  vWorld = p;
  vN = normalize(mat3(uModel) * aNormal);
  vC = aColor;
  gl_Position = uVP * vec4(p, 1.0);
}`;

  const SCENE_FS = `#version 300 es
precision highp float;
precision highp sampler2DShadow;
in vec3 vWorld;
in vec3 vN;
in vec3 vC;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyAmb;
uniform vec3 uGroundAmb;
uniform vec3 uFogColor;
uniform vec3 uMoonColor;
uniform float uFogDen;
uniform float uGroundFog;
uniform float uWet;
uniform float uRain;
uniform float uSnow;
uniform float uWater;
uniform float uTime;
uniform float uEmissive;
uniform float uRough;
uniform float uMetal;
uniform float uAlpha;
uniform float uDay;
uniform float uDetail;
uniform float uReflect;
uniform float uWindowTint;
uniform float uLightning;
uniform sampler2D uReflectionTex;
uniform mat4 uReflectionVP;
uniform float uReflectionAvailable;
uniform int uLampCount;
uniform vec3 uLampPos[4];
uniform vec3 uLampColor[4];
uniform float uLampPower[4];
uniform sampler2DShadow uShadow;
uniform mat4 uLightVP;
uniform float uShadowOn;
out vec4 outColor;

float hash21c(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float vnoise2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21c(i);
  float b = hash21c(i + vec2(1.0, 0.0));
  float c = hash21c(i + vec2(0.0, 1.0));
  float d = hash21c(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float shadowAt(vec3 p) {
  vec4 lp = uLightVP * vec4(p, 1.0);
  vec3 proj = lp.xyz / max(lp.w, 0.0001);
  proj = proj * 0.5 + 0.5;
  if (proj.x < 0.0 || proj.x > 1.0 || proj.y < 0.0 || proj.y > 1.0 || proj.z > 1.0 || proj.z < 0.0) return 1.0;
  float bias = max(0.0022 * (1.0 - dot(normalize(vN), uSunDir)), 0.0007);
  vec2 texel = vec2(1.0 / 1024.0);
  float s = 0.0;
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) {
      s += texture(uShadow, vec3(proj.xy + vec2(float(x), float(y)) * texel * 1.6, proj.z - bias));
    }
  }
  return s / 9.0;
}


vec3 environment(vec3 d, float rough) {
  float h = clamp(d.y, 0.0, 1.0);
  vec3 sky = mix(uFogColor * 1.12, uSkyAmb * 1.92, pow(h, 0.42));
  sky = mix(uGroundAmb * 0.42, sky, smoothstep(-0.18, 0.035, d.y));
  float sun = pow(max(dot(d, uSunDir), 0.0), mix(180.0, 14.0, rough));
  return sky + uSunColor * sun * (0.07 + 0.12 * (1.0 - rough));
}

void main() {
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos - vWorld);
  if (uWater > 0.5) {
    float w1 = sin(vWorld.x * 2.4 + uTime * 1.2) * 0.5 + sin(vWorld.z * 3.3 - uTime * 0.8) * 0.5;
    float w2 = cos(vWorld.x * 4.1 - uTime * 0.7) * 0.5 + cos(vWorld.z * 2.2 + uTime * 1.1) * 0.5;
    N = normalize(vec3(w1 * 0.045, 1.0, w2 * 0.035));
  }

  vec3 an = abs(N);
  vec2 fuv = an.y > 0.55 ? vWorld.xz : (an.x > 0.55 ? vWorld.zy : vWorld.xy);
  float grain = vnoise2(fuv * 2.9 + vWorld.y * 0.41);
  vec2 panel = vec2(1.85, 1.0);
  vec2 cell = abs(fract(fuv / panel + 0.5) - 0.5);
  vec2 aa = max(fwidth(fuv) / panel, vec2(0.0015));
  float seam = 1.0 - smoothstep(0.0, 0.045 + max(aa.x, aa.y), min(cell.x, cell.y));
  float detailMask = clamp(uDetail, 0.0, 1.0);
  float wallMask = 1.0 - smoothstep(0.35, 0.75, an.y);
  float streak = vnoise2(vec2(fuv.x * 2.2, fuv.y * 0.22)) * 0.65
               + vnoise2(vec2(fuv.x * 7.0, fuv.y * 0.55)) * 0.35;
  float baseGrime = (1.0 - smoothstep(0.0, 7.0, vWorld.y)) * 0.55;
  float grime = clamp(streak * 0.5 + baseGrime, 0.0, 1.0) * wallMask * detailMask;
  float pj = hash21c(floor(fuv / panel));
  vec3 base = vC * (0.93 + 0.14 * grain) * mix(1.0, 0.94 + 0.10 * pj, detailMask);
  base *= 1.0 - seam * 0.16 * detailMask;
  base *= 1.0 - grime * 0.22;
  base = mix(vec3(dot(base, vec3(0.299, 0.587, 0.114))), base, mix(1.0, 0.88, detailMask));
  if (uWater < 0.5 && detailMask > 0.01) {
    float e = 0.35;
    float n1 = vnoise2(fuv * 6.0 + vec2(e, 0.0)) - vnoise2(fuv * 6.0 - vec2(e, 0.0));
    float n2 = vnoise2(fuv * 6.0 + vec2(0.0, e)) - vnoise2(fuv * 6.0 - vec2(0.0, e));
    vec3 T = normalize(cross(N, vec3(0.0, 1.0, 0.0)) + vec3(0.001, 0.0, 0.001));
    vec3 B = cross(N, T);
    N = normalize(N + (T * n1 + B * n2) * 0.10 * detailMask);
  }
  float winDay = uWindowTint * clamp(uDay, 0.0, 1.0) * (1.0 - smoothstep(0.45, 1.8, uEmissive));
  base = mix(base, vec3(0.19, 0.26, 0.32), winDay * 0.44);
  base *= mix(1.0, 0.78, winDay);

  float upFacing = smoothstep(0.30, 0.82, N.y);
  float wetUp = clamp(uWet * upFacing, 0.0, 1.0);
  float poolNoise = vnoise2(vWorld.xz * 0.31 + vec2(7.2, 2.8)) * 0.72 + vnoise2(vWorld.xz * 1.15) * 0.28;
  float puddle = smoothstep(0.46, 0.69, poolNoise) * wetUp;
  float rough = clamp(mix(uRough, mix(0.28, 0.065, puddle), wetUp), 0.045, 1.0);
  if (uWater > 0.5) rough = 0.055;
  vec3 F0 = mix(vec3(0.04), base, clamp(uMetal, 0.0, 1.0));
  F0 = mix(F0, vec3(0.035), wetUp * 0.82);

  float ndl = max(dot(N, uSunDir), 0.0);
  float sh = uShadowOn > 0.5 ? shadowAt(vWorld + N * 0.035) : 1.0;
  vec3 light = uSunColor * ndl * sh;
  vec3 amb = mix(uGroundAmb, uSkyAmb, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
  amb += vec3(0.32, 0.42, 0.62) * uLightning;
  vec3 col = base * (1.0 - clamp(uMetal, 0.0, 1.0) * 0.82) * (amb + light);
  col += base * vec3(0.20, 0.22, 0.26) * uDay * (0.55 + 0.45 * max(N.y, 0.0));
  col += base * uMoonColor * max(N.y, 0.0) * 0.3;

  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  col += uSkyAmb * fres * 0.055;
  vec3 rimTint = mix(vec3(0.13, 0.18, 0.28), uSkyAmb * 2.2, 0.45);
  col += rimTint * fres * 0.075;
  vec3 reflDir = reflect(-V, N);
  vec3 reflCol = environment(reflDir, rough);
  vec4 reflectionClip = uReflectionVP * vec4(vWorld, 1.0);
  vec2 reflectionUv = reflectionClip.xy / max(reflectionClip.w, 0.0001) * 0.5 + 0.5;
  vec2 rippleDistort = vec2(
    vnoise2(vWorld.xz * 2.8 + uTime * 0.13),
    vnoise2(vWorld.zx * 3.1 - uTime * 0.11)
  ) - 0.5;
  reflectionUv += rippleDistort * (0.002 + uWet * uRain * 0.002) * (0.4 + puddle);
  float reflectionValid = step(0.002, reflectionUv.x) * step(reflectionUv.x, 0.998) * step(0.002, reflectionUv.y) * step(reflectionUv.y, 0.998) * step(0.0, reflectionClip.w);
  vec2 reflectionBlur = vec2(0.0012 + rough * 0.0042);
  vec3 planar = texture(uReflectionTex, reflectionUv).rgb * 0.40;
  planar += texture(uReflectionTex, reflectionUv + vec2(reflectionBlur.x, 0.0)).rgb * 0.15;
  planar += texture(uReflectionTex, reflectionUv - vec2(reflectionBlur.x, 0.0)).rgb * 0.15;
  planar += texture(uReflectionTex, reflectionUv + vec2(0.0, reflectionBlur.y)).rgb * 0.15;
  planar += texture(uReflectionTex, reflectionUv - vec2(0.0, reflectionBlur.y)).rgb * 0.15;
  float planarMix = uReflectionAvailable * reflectionValid * wetUp * (0.48 + 0.42 * puddle);
  reflCol = mix(reflCol, planar * 1.18, clamp(planarMix, 0.0, 0.92));
  float NoV = max(dot(N, V), 0.001);
  vec3 envF = F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(1.0 - NoV, 5.0);
  col += reflCol * envF * (0.22 + uReflect * 1.32 + wetUp * 1.72);
  float planarSurface = uReflectionAvailable * reflectionValid * wetUp * (0.18 + 0.50 * puddle);
  col = mix(col, col * 0.58 + planar * 0.78, clamp(planarSurface, 0.0, 0.68));

  vec3 cityLight = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    if (i >= uLampCount) break;
    vec3 d = uLampPos[i] - vWorld;
    float dd = dot(d, d);
    float att = 1.0 / (1.0 + dd * 0.18);
    float nl = max(dot(N, normalize(d)), 0.0);
    vec3 lampAdd = uLampColor[i] * uLampPower[i] * att * (0.16 + 0.84 * nl);
    col += base * lampAdd;
    vec3 lampH = normalize(normalize(d) + V);
    float lampSpec = pow(max(dot(N, lampH), 0.0), mix(160.0, 20.0, rough));
    col += uLampColor[i] * uLampPower[i] * att * lampSpec * mix(0.018, 0.20, wetUp) * (0.40 + fres);
    cityLight += lampAdd;
  }

  float wetMask = uWet * upFacing;
  float wetWall = uWet * (1.0 - upFacing) * grime * 0.18;
  col *= 1.0 - wetMask * mix(0.12, 0.34, puddle) - wetWall;
  col *= 1.0 - 0.16 * detailMask * wallMask * (1.0 - smoothstep(0.0, 2.4, vWorld.y));

  vec3 H = normalize(V + uSunDir);
  float NoH = max(dot(N, H), 0.0);
  float VoH = max(dot(V, H), 0.0);
  float a = rough * rough;
  float a2 = a * a;
  float dTerm = NoH * NoH * (a2 - 1.0) + 1.0;
  float D = a2 / max(3.14159265 * dTerm * dTerm, 0.0001);
  float gv = clamp((rough + 1.0) * 0.125, 0.0, 1.0);
  float G = (NoV / (NoV * (1.0 - gv) + gv)) * (ndl / (ndl * (1.0 - gv) + gv + 0.0001));
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - VoH, 5.0);
  vec3 spec = min(D * G * F / max(4.0 * NoV * ndl, 0.001), vec3(8.0));
  col += uSunColor * spec * ndl * sh;

  if (uWater > 0.5) {
    float glint = pow(max(dot(reflect(-uSunDir, N), V), 0.0), 90.0);
    col += uSunColor * glint * 0.9 * sh;
    col += uSkyAmb * 0.07;
  }

  float wj = 0.80 + 0.40 * hash21c(floor(vWorld.xz * 1.31) + floor(vWorld.y * 1.7));
  col += base * uEmissive * mix(1.0, wj, uWindowTint);

  if (uSnow > 0.001) {
    float snowMask = smoothstep(0.18, 0.72, N.y);
    float drift = 0.82 + 0.18 * vnoise2(vWorld.xz * 1.6 + vWorld.y * 0.2);
    float sn = clamp(uSnow * snowMask * drift, 0.0, 1.0);
    vec3 snowN = normalize(mix(N, vec3(0.0, 1.0, 0.0), sn * 0.32));
    float snowDirect = max(dot(snowN, uSunDir), 0.0) * sh;
    vec3 snowLit = vec3(0.76, 0.83, 0.91) * (amb * 2.3 + uSunColor * snowDirect * 0.74) + vec3(0.055, 0.068, 0.090) + cityLight * 0.26;
    col = mix(col, snowLit, sn * 0.93);
  }

  float dist = length(uCamPos - vWorld);
  float hfog = exp(-max(vWorld.y, 0.0) * 0.075);
  float fog = 1.0 - exp(-(uFogDen + uGroundFog * hfog * 0.032) * dist);
  vec3 fogCol = uFogColor;
  fogCol += uSunColor * pow(max(dot(normalize(vWorld - uCamPos), uSunDir), 0.0), 3.0) * 0.055;
  col = mix(col, fogCol, clamp(fog, 0.0, 0.90));
  outColor = vec4(col, uAlpha);
}`;

  const SHADOW_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
uniform mat4 uLightVP;
void main(){ gl_Position = uLightVP * vec4(aPos, 1.0); }`;
  const SHADOW_FS = `#version 300 es
precision highp float;
out vec4 o;
void main(){ o = vec4(1.0); }`;

  const SKY_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec3 uCamPos;
uniform vec3 uCamFwd;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uAspect;
uniform float uTanHalf;
uniform float uTime;
uniform float uDay;
uniform float uTwilight;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uSunColor;
uniform vec3 uZenithDay;
uniform vec3 uHorizonDay;
uniform vec3 uZenithNight;
uniform vec3 uHorizonNight;
uniform vec3 uFogColor;
uniform float uUV;
uniform float uOvercast;
uniform float uLightning;
out vec4 outColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
float noise2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1, 0));
  float c = hash21(i + vec2(0, 1)), d = hash21(i + vec2(1, 1));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm2(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += noise2(p) * a; p = p * 2.03 + 17.1; a *= 0.5; }
  return v;
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 dir = normalize(uCamFwd + uCamRight * ndc.x * uAspect * uTanHalf + uCamUp * ndc.y * uTanHalf);
  float y = dir.y;
  vec3 zen = mix(uZenithNight, uZenithDay, uDay);
  vec3 hor = mix(uHorizonNight, uHorizonDay, uDay);
  float band = pow(1.0 - clamp(y, 0.0, 1.0), 3.0);
  vec3 col = mix(zen, hor, band);
  vec3 below = mix(vec3(0.003, 0.005, 0.010), vec3(0.06, 0.08, 0.09), uDay);
  col = mix(col, below, smoothstep(0.02, -0.20, y));

  float sunAmt = max(dot(dir, uSunDir), 0.0);
  float rayPhase = 0.0597 * (1.0 + sunAmt * sunAmt);
  float g = 0.72;
  float miePhase = (1.0 - g * g) / max(0.18, pow(1.0 + g * g - 2.0 * g * sunAmt, 1.5));
  col += uSunColor * (rayPhase * 0.028 + miePhase * 0.010) * (0.25 + 0.75 * uDay) * (1.0 - 0.62 * uOvercast);
  col += vec3(1.0, 0.32, 0.08) * uTwilight * pow(1.0 - max(y, 0.0), 4.0) * 0.22;
  col += uSunColor * pow(sunAmt, 24.0) * 0.16 * smoothstep(-0.08, 0.06, uSunDir.y);

  float sd = dot(dir, uSunDir);
  float sunDisk = smoothstep(0.99985, 0.99995, sd);
  float sunGlow = pow(max(sd, 0.0), 1800.0) * 2.4 + pow(max(sd, 0.0), 70.0) * 0.12;
  col += uSunColor * (sunDisk * 1.9 + sunGlow) * smoothstep(-0.025, 0.02, uSunDir.y);

  float halo = pow(max(sd, 0.0), 9.0);
  col += vec3(0.30, 0.07, 0.55) * halo * uUV * 1.25;
  float uvHaze = exp(-pow((y - 0.12) / 0.22, 2.0));
  col += vec3(0.22, 0.05, 0.38) * uUV * uvHaze * 0.55;

  float md = dot(dir, uMoonDir);
  float moonDisk = smoothstep(0.99958, 0.99984, md);
  float moonGlow = pow(max(md, 0.0), 220.0) * 0.18 + pow(max(md, 0.0), 18.0) * 0.012;
  col += vec3(0.55, 0.68, 0.90) * (moonDisk * 1.55 + moonGlow) * (1.0 - uDay) * (1.0 - 0.55 * uOvercast);

  vec3 sp = dir * 170.0;
  vec3 id = floor(sp);
  vec3 f = fract(sp) - 0.5;
  float h = hash31(id);
  float star = step(0.9962, h);
  float tw = 0.55 + 0.45 * sin(uTime * 1.7 + h * 30.0);
  star *= smoothstep(0.34, 0.0, length(f));
  col += vec3(0.68, 0.78, 1.0) * star * tw * (1.0 - uDay) * 1.15 * (1.0 - 0.92 * uOvercast);

  vec3 overcastCol = mix(vec3(0.018, 0.025, 0.038), vec3(0.29, 0.34, 0.40), uDay);
  col = mix(col, overcastCol, uOvercast * 0.58);

  vec2 cuv = dir.xz / max(0.10, y + 0.16) * 3.1;
  float n = fbm2(cuv + vec2(uTime * 0.0035, uTime * 0.0012));
  float n2 = fbm2(cuv * 2.35 - vec2(uTime * 0.0060, uTime * 0.0021) + 11.3);
  float n3 = fbm2(cuv * 5.10 + vec2(uTime * 0.0090, 0.0) + 31.7);
  float cband = smoothstep(0.01, 0.07, y) * (1.0 - smoothstep(0.36, 0.86, y));
  float nmix = n * 0.58 + n2 * 0.30 + n3 * 0.12;
  float cov = smoothstep(0.57 - 0.22 * uOvercast, 0.85 - 0.16 * uOvercast, nmix) * cband;
  float shade = smoothstep(0.22, 0.78, n2);
  float thickness = smoothstep(0.34, 0.78, nmix);
  vec3 cloudShadow = mix(vec3(0.045, 0.058, 0.082), vec3(0.25, 0.30, 0.36), uDay);
  vec3 cloudLight = mix(vec3(0.15, 0.19, 0.26), vec3(0.80, 0.83, 0.85), uDay);
  cloudLight = mix(cloudLight, uSunColor * 0.24, 0.25 * uDay);
  vec3 cloudCol = mix(cloudLight, cloudShadow, thickness * (0.38 + 0.34 * uOvercast));
  cloudCol *= 0.84 + 0.28 * shade;
  float sunNear = pow(max(dot(dir, uSunDir), 0.0), 10.0);
  float silver = cov * (1.0 - cov) * 4.0;
  cloudCol += uSunColor * (sunNear * 0.11 + silver * pow(sunAmt, 16.0) * 0.20) * uDay;
  col = mix(col, cloudCol, cov * (0.24 + 0.54 * uOvercast) * smoothstep(0.015, 0.10, uOvercast));

  /* high thin cirrus catches the last light above the skyline */
  float cir = smoothstep(0.54, 0.82, fbm2(vec2(cuv.x * 1.4, cuv.y * 4.2) + vec2(uTime * 0.002, 9.0)));
  float cband2 = smoothstep(0.16, 0.30, y) * (1.0 - smoothstep(0.72, 0.98, y));
  vec3 cirCol = mix(vec3(0.45, 0.54, 0.66), vec3(0.93, 0.86, 0.78), uTwilight * 0.55);
  col += cirCol * cir * cband2 * (0.035 + 0.10 * uDay) * (0.15 + 0.85 * uOvercast);

  col = mix(col, uFogColor, smoothstep(0.18, 0.0, abs(y)) * 0.24);
  col += vec3(0.32, 0.43, 0.68) * uLightning * (0.15 + 0.85 * uOvercast);
  outColor = vec4(max(col, 0.0), 1.0);
}`;

  const CLOUD_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aBase;
layout(location=2) in vec4 aParams;
layout(location=3) in float aLayer;
layout(location=4) in vec2 aData;
uniform mat4 uVP;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uLow;
uniform float uMid;
uniform float uHigh;
uniform float uSea;
uniform float uTime;
out vec2 vUv;
out vec3 vWorld;
out float vAlpha;
out float vSeed;
out float vLayer;
void main(){
  float cov = aLayer < 0.5 ? uLow : (aLayer < 1.5 ? uMid : (aLayer < 2.5 ? uHigh : uSea));
  float vis = smoothstep(aData.x - 0.14, aData.x + 0.14, cov);
  vAlpha = vis * aParams.w * mix(0.7, 1.0, cov);
  vec3 center = aBase + vec3(sin(uTime * 0.03 + aParams.z * 8.0) * 0.28, 0.0, cos(uTime * 0.025 + aParams.z * 7.0) * 0.22);
  float rot = aData.y;
  vec2 q = vec2(aCorner.x * cos(rot) - aCorner.y * sin(rot), aCorner.x * sin(rot) + aCorner.y * cos(rot));
  vec3 p = center + uCamRight * q.x * aParams.x + uCamUp * q.y * aParams.y;
  vUv = aCorner * 2.0;
  vWorld = p;
  vSeed = aParams.z;
  vLayer = aLayer;
  gl_Position = uVP * vec4(p, 1.0);
}`;

  const CLOUD_FS = `#version 300 es
precision highp float;
in vec2 vUv;
in vec3 vWorld;
in float vAlpha;
in float vSeed;
in float vLayer;
uniform float uTime;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
uniform vec3 uSunColor;
uniform float uDay;
uniform vec3 uSunDir;
uniform vec3 uFogColor;
uniform float uLightning;
out vec4 outColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1, 0));
  float c = hash21(i + vec2(0, 1)), d = hash21(i + vec2(1, 1));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm2(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += noise2(p) * a; p = p * 2.04 + 9.2; a *= 0.5; }
  return v;
}
void main(){
  float n = fbm2(vUv * 2.35 + vec2(vSeed * 7.3, vSeed * 3.1) + vec2(uTime * 0.008, 0.0));
  float n2 = fbm2(vUv * 5.5 - vec2(vSeed * 2.0, 0.0) - vec2(uTime * 0.006, 0.0));
  vec2 q = vUv + vec2(n2 - 0.5, n - 0.5) * 0.13;
  float r = length(q * vec2(1.0, 1.06));
  float mask = 1.0 - smoothstep(0.20, 1.02, r + (n - 0.5) * 0.72);
  float alpha = mask * (0.34 + 0.56 * n2) * vAlpha;
  if (alpha < 0.008) discard;
  if (vLayer > 2.5) {
    vec3 fc = mix(vec3(0.24, 0.30, 0.38), uFogColor, 0.58);
    fc += uSunColor * 0.022 * (0.15 + 0.85 * uDay);
    outColor = vec4(fc, alpha * 0.62);
    return;
  }
  float top = clamp(vUv.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 nrm = normalize(vec3(vUv.x * 0.60, 0.78, -vUv.y * 0.60));
  float sl = max(dot(nrm, uSunDir), 0.0);
  vec3 col = mix(uCloudShade, uCloudLit, 0.16 + 0.84 * top);
  col = mix(col, uCloudLit * 1.06, smoothstep(-0.18, 0.62, sl) * 0.30);
  col += uSunColor * pow(max(0.0, 1.0 - r), 5.0) * 0.10 * (0.12 + 0.88 * uDay);
  col += vec3(0.18, 0.10, 0.045) * (1.0 - uDay) * pow(max(0.0, 1.0 - r), 2.2) * 0.55;
  col += vec3(0.012, 0.018, 0.030) * pow(top, 1.6);
  float flatBase = 1.0 - smoothstep(-0.86, -0.12, vUv.y);
  col *= 1.0 - flatBase * 0.17;
  col += uSunColor * pow(max(0.0, 1.0 - r), 2.0) * 0.055 * uDay;
  col += vec3(0.36, 0.46, 0.68) * uLightning * (0.25 + 0.75 * n2);
  col *= 0.86 + 0.22 * n;
  outColor = vec4(col, alpha);
}`;

  const RAIN_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec4 aSeed;
layout(location=2) in float aSpeed;
uniform mat4 uVP;
uniform float uTime;
uniform float uRain;
uniform vec2 uWind;
uniform vec3 uCamPos;
uniform vec2 uRes;
uniform float uScale;
out float vAlpha;
out vec2 vUv;
void main(){
  float fall = fract(aSeed.w + uTime * aSpeed * (0.55 + uRain * 0.85));
  float y = uCamPos.y + 24.0 - fall * 64.0;
  vec2 gust = uWind * (0.82 + 0.18 * sin(uTime * 0.73 + aSeed.w * 19.0));
  vec3 p = vec3(uCamPos.x + aSeed.x + gust.x * fall * 7.0, y, uCamPos.z + aSeed.y + gust.y * fall * 7.0);
  vec3 vel = normalize(vec3(gust.x * 0.22, -1.0, gust.y * 0.22));
  float len = (0.20 + 0.25 * clamp(aSpeed, 0.0, 1.6)) * (0.72 + 0.55 * uRain);
  vec4 c1 = uVP * vec4(p, 1.0);
  vec4 c2 = uVP * vec4(p + vel * len, 1.0);
  vec2 s1 = c1.xy / max(c1.w, 0.001);
  vec2 s2 = c2.xy / max(c2.w, 0.001);
  vec2 dir = s2 - s1;
  float dl = length(dir);
  dir = dl > 0.0001 ? dir / dl : vec2(0.0, 1.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float t = aCorner.y * 0.5 + 0.5;
  float dist = length(uCamPos - p);
  float width = clamp(2.0 * uScale / (1.0 + dist * 0.018), 1.0, 2.0) * (1.0 - 0.32 * smoothstep(25.0, 110.0, dist));
  vec4 clip = mix(c1, c2, t);
  clip.xy += nrm * (aCorner.x * width * 2.0 / max(uRes.x, 1.0)) * clip.w;
  vUv = aCorner;
  float edge = min(smoothstep(0.0, 0.07, fall), smoothstep(1.0, 0.90, fall));
  vAlpha = uRain * edge * smoothstep(0.25, 2.6, dist) * (1.0 - smoothstep(90.0, 150.0, dist)) * (0.58 + 0.34 * clamp(aSpeed, 0.0, 1.6));
  gl_Position = clip;
}`;

  const RAIN_FS = `#version 300 es
precision highp float;
in float vAlpha;
in vec2 vUv;
out vec4 outColor;
void main(){
  float across = smoothstep(1.0, 0.08, abs(vUv.x));
  float ends = smoothstep(-1.0, -0.72, vUv.y) * smoothstep(1.0, 0.72, vUv.y);
  float a = across * ends * vAlpha;
  if (a < 0.012) discard;
  vec3 col = mix(vec3(0.22, 0.30, 0.40), vec3(0.42, 0.52, 0.66), across);
  outColor = vec4(col, a * 0.24);
}`;

  const RIPPLE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aCenter;
layout(location=2) in vec2 aData;
uniform mat4 uVP;
uniform float uTime;
uniform float uRain;
out vec2 vUv;
out float vA;
void main(){
  float age = fract(aData.x + uTime * 0.16);
  float rad = 0.035 + age * (0.12 + aData.y * 0.22);
  vec3 p = vec3(aCenter.x + aCorner.x * rad, aCenter.y + 0.012, aCenter.z + aCorner.y * rad);
  vUv = aCorner;
  vA = sin(age * 3.14159265) * (1.0 - age) * uRain;
  gl_Position = uVP * vec4(p, 1.0);
}`;

  const RIPPLE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
in float vA;
out vec4 outColor;
void main(){
  float r = length(vUv);
  float ring = smoothstep(0.98, 0.74, r) * smoothstep(0.42, 0.63, r);
  if (ring < 0.015) discard;
  outColor = vec4(vec3(0.45, 0.62, 0.72), ring * vA * 0.22);
}`;

  const SNOW_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec4 aSeed;
layout(location=2) in float aSize;
uniform mat4 uVP;
uniform float uTime;
uniform float uSnow;
uniform vec2 uWind;
uniform vec3 uCamPos;
uniform vec2 uRes;
out vec2 vUv;
out float vA;
void main(){
  float spd = 0.55 + aSize * 0.90;
  float fall = fract(aSeed.w + uTime * 0.019 * spd);
  float y = aSeed.z - fall * 44.0;
  float sway = sin(uTime * 0.55 + aSeed.w * 31.0) * (1.0 + 2.4 * aSize);
  vec3 p = vec3(uCamPos.x + aSeed.x + sway + uWind.x * fall * 12.0, y, uCamPos.z + aSeed.y + cos(uTime * 0.47 + aSeed.w * 19.0) * 0.8 + uWind.y * fall * 12.0);
  vec4 clip = uVP * vec4(p, 1.0);
  float dist = length(uCamPos - p);
  float size = 0.15 + 0.22 * aSize;
  float px = clamp(size * uRes.y / max(4.0, dist) * 1.7, 1.0, 5.0);
  clip.xy += aCorner * (px / max(uRes.x, 1.0)) * 2.0 * clip.w;
  vUv = aCorner;
  float edge = min(smoothstep(0.0, 0.045, fall), smoothstep(1.0, 0.90, fall));
  vA = uSnow * edge * (0.65 + 0.45 * aSize) * (1.0 - smoothstep(90.0, 150.0, dist)) * 0.42;
  gl_Position = clip;
}`;

  const SNOW_FS = `#version 300 es
precision highp float;
in vec2 vUv;
in float vA;
out vec4 outColor;
void main(){
  float d = length(vUv);
  float a = smoothstep(1.0, 0.06, d) * vA;
  if (a < 0.012) discard;
  vec3 col = mix(vec3(0.60, 0.72, 0.86), vec3(1.0), smoothstep(0.55, 0.0, d));
  outColor = vec4(col, a * 0.55);
}`;

  const BRIGHT_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform float uThreshold;
out vec4 outColor;
void main(){
  vec3 c = texture(uTex, vUv).rgb;
  float l = max(c.r, max(c.g, c.b));
  float k = max(l - uThreshold, 0.0);
  k = k * k / max(4.0 * l, 0.0001);
  outColor = vec4(c * k, 1.0);
}`;

  const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform vec2 uDir;
out vec4 outColor;
void main(){
  vec2 o = uDir * uTexel;
  vec3 c = texture(uTex, vUv).rgb * 0.227027;
  c += texture(uTex, vUv + o * 1.384615).rgb * 0.316216;
  c += texture(uTex, vUv - o * 1.384615).rgb * 0.316216;
  c += texture(uTex, vUv + o * 3.230769).rgb * 0.070270;
  c += texture(uTex, vUv - o * 3.230769).rgb * 0.070270;
  outColor = vec4(c, 1.0);
}`;

  const COMP_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform vec2 uTexel;
uniform float uBloomAmt;
uniform float uExposure;
uniform float uVignette;
uniform float uGrain;
uniform float uTime;
uniform float uSnow;
uniform float uRain;
uniform vec2 uRes;
out vec4 outColor;
vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float snowField(vec2 uv) {
  float acc = 0.0;
  float aspect = uRes.x / max(1.0, uRes.y);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float sc = 7.0 + fi * 9.0;
    vec2 q = uv * vec2(aspect, 1.0) * sc;
    q.y += uTime * (0.24 + 0.16 * fi);
    q.x += uTime * 0.05 + sin(uTime * 0.33 + fi) * 0.40;
    vec2 id = floor(q);
    vec2 f = fract(q) - 0.5;
    float h = hash21(id + fi * 17.13);
    vec2 off = vec2(hash21(id + 3.71), hash21(id + 9.27)) - 0.5;
    float d = length(f - off * 0.62);
    float rad = 0.042 + 0.052 * h;
    acc += smoothstep(rad, rad * 0.12, d) * step(0.50, h) * (0.34 + 0.22 * fi);
  }
  return acc;
}

vec3 rainDrops(vec3 c, vec2 uv) {
  float k = clamp(uRain, 0.0, 1.0);
  if (k < 0.01) return c;
  float aspect = uRes.x / max(1.0, uRes.y);
  for (int L = 0; L < 3; L++) {
    float fl = float(L);
    float scale = L == 0 ? 13.0 : (L == 1 ? 6.5 : 26.0);
    vec2 q = vec2(uv.x * aspect, uv.y) * scale;
    q.y -= uTime * (0.16 + 0.07 * fl) * (L == 2 ? 0.35 : 1.0);
    q.x += sin(uTime * 0.21 + fl * 3.1) * 0.10;
    vec2 id = floor(q);
    vec2 f = fract(q);
    float h = hash21(id + fl * 19.7);
    float prob = L == 2 ? (0.15 + 0.35 * k) : (0.12 + 0.55 * k);
    if (h > prob) continue;
    vec2 off = vec2(hash21(id + 3.13), hash21(id + 7.77)) * 0.52 + 0.24;
    float rad = L == 0 ? 0.060 + h * 0.095 : (L == 1 ? 0.105 + h * 0.135 : 0.018 + h * 0.035);
    vec2 d = f - off;
    float dist = length(d);
    if (dist > rad) continue;
    float body = smoothstep(rad * 1.06, rad * 0.68, dist);
    float rim = smoothstep(rad * 0.52, rad * 1.00, dist);
    vec2 refr = uv - d * 0.105 + vec2(0.0, -0.004);
    vec3 raw = texture(uScene, clamp(refr, 0.001, 0.999)).rgb * uExposure;
    vec3 water = pow(aces(raw), vec3(1.0 / 2.2));
    water = mix(water * 1.05 + vec3(0.010, 0.020, 0.030), water * 0.16, rim * 0.86);
    float spec = smoothstep(0.10, 0.0, length(d - vec2(-rad * 0.30, -rad * 0.34)));
    water += vec3(1.0, 0.97, 0.92) * spec * 0.62;
    water += vec3(0.52, 0.68, 0.84) * smoothstep(rad * 0.80, rad, dist) * smoothstep(0.0, 0.20, d.y) * 0.18;
    float kk = L == 2 ? k * 0.62 : k;
    c = mix(c, water, body * kk * 0.92);
    float ring = smoothstep(rad * 1.04, rad * 0.97, dist) * smoothstep(rad * 0.82, rad * 0.95, dist);
    c = mix(c, c * 0.32, ring * kk * 0.85);
  }
  return c;
}

void main(){
  vec2 ca = (vUv - 0.5) * 0.0035;
  vec3 c;
  c.r = texture(uScene, vUv + ca).r;
  c.g = texture(uScene, vUv).g;
  c.b = texture(uScene, vUv - ca).b;
  vec3 nb = (texture(uScene, vUv + vec2(uTexel.x, 0.0)).rgb +
             texture(uScene, vUv - vec2(uTexel.x, 0.0)).rgb +
             texture(uScene, vUv + vec2(0.0, uTexel.y)).rgb +
             texture(uScene, vUv - vec2(0.0, uTexel.y)).rgb) * 0.25;
  c += (c - nb) * 0.18;
  vec3 b = texture(uBloom, vUv).rgb;
  c += b * uBloomAmt;
  c *= uExposure;
  c = aces(c);
  c = pow(c, vec3(1.0 / 2.2));
  float lum = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(vec3(lum), c, 1.10);
  c = clamp((c - 0.5) * 1.045 + 0.5, 0.0, 1.0);
  float shW = 1.0 - smoothstep(0.0, 0.45, lum);
  float hiW = smoothstep(0.55, 1.0, lum);
  c += vec3(-0.012, 0.004, 0.020) * shW;
  c *= mix(vec3(1.0), vec3(1.035, 1.005, 0.965), hiW);
  float vig = smoothstep(1.30, 0.42, length((vUv - 0.5) * vec2(1.0, 1.12)));
  c *= mix(1.0, vig, uVignette);
  c = rainDrops(c, vUv);
  float sf = snowField(vUv) * uSnow;
  c = mix(c, vec3(0.93, 0.97, 1.0), clamp(sf * 1.15, 0.0, 0.78));
  float g = hash21(vUv * 913.0 + fract(uTime) * 37.0) - 0.5;
  c += g * uGrain;
  outColor = vec4(c, 1.0);
}`;

  /* ------------------------- GL small helpers ----------------------- */
  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      const numbered = src.split("\n").map((l, i) => String(i + 1).padStart(3) + " " + l).join("\n");
      gl.deleteShader(sh);
      throw new Error("Shader compile failed: " + log + "\n\n" + numbered);
    }
    return sh;
  }
  function program(gl, vs, fs) {
    const p = gl.createProgram();
    const v = compile(gl, gl.VERTEX_SHADER, vs);
    const f = compile(gl, gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    gl.linkProgram(p);
    gl.deleteShader(v); gl.deleteShader(f);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(p);
      gl.deleteProgram(p);
      throw new Error("Program link failed: " + log);
    }
    return p;
  }
  function uniformMap(gl, p, names) {
    const o = {};
    for (const n of names) o[n] = gl.getUniformLocation(p, n);
    return o;
  }
  function makeBuf(gl, data, usage = gl.STATIC_DRAW) {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    return b;
  }
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s += 0x6D2B79F5;
      let t = s;
      t = Math.imul(t ^ t >>> 15, t | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  /* --------------------------- initialization ----------------------- */
  WS.prototype._initRenderer = function () {
    const gl = this.canvas.getContext("webgl2", {
      antialias: true,
      alpha: false,
      depth: true,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false
    });
    if (!gl) throw new Error("无法创建 WebGL2 上下文");
    this.gl = gl;
    this.lightVP = mat4();
    this.carModels = [];
    this.carStates = (this.world.cars || []).map(c => ({ travel: c.phase * 64, speed: c.speed }));
        this.signal = this._signalState(0);
    this.reducedMotion = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    this.nextFlash = 8.0;
    this.lightning = 0;
    this.lastVP = this.lastVP || mat4();
    this.hdr = !!gl.getExtension("EXT_color_buffer_float");
    gl.getExtension("OES_texture_float_linear");

    this.P = {
      scene: program(gl, SCENE_VS, SCENE_FS),
      shadow: program(gl, SHADOW_VS, SHADOW_FS),
      sky: program(gl, QUAD_VS, SKY_FS),
      cloud: program(gl, CLOUD_VS, CLOUD_FS),
      rain: program(gl, RAIN_VS, RAIN_FS),
      snow: program(gl, SNOW_VS, SNOW_FS),
      ripple: program(gl, RIPPLE_VS, RIPPLE_FS),
      bright: program(gl, QUAD_VS, BRIGHT_FS),
      blur: program(gl, QUAD_VS, BLUR_FS),
      comp: program(gl, QUAD_VS, COMP_FS)
    };
    this.U = {
      scene: uniformMap(gl, this.P.scene, [
        "uVP", "uModel", "uTime", "uWater", "uCamPos", "uSunDir", "uSunColor", "uSkyAmb", "uGroundAmb",
        "uFogColor", "uMoonColor", "uFogDen", "uGroundFog", "uWet", "uRain", "uSnow", "uEmissive", "uRough", "uMetal", "uAlpha", "uDay", "uDetail", "uReflect", "uWindowTint",
        "uLightning", "uReflectionTex", "uReflectionVP", "uReflectionAvailable", "uLampCount", "uLampPos[0]", "uLampColor[0]", "uLampPower[0]", "uShadow", "uLightVP", "uShadowOn"
      ]),
      shadow: uniformMap(gl, this.P.shadow, ["uLightVP"]),
      sky: uniformMap(gl, this.P.sky, [
        "uCamPos", "uCamFwd", "uCamRight", "uCamUp", "uAspect", "uTanHalf", "uTime", "uDay", "uTwilight",
        "uSunDir", "uMoonDir", "uSunColor", "uZenithDay", "uHorizonDay", "uZenithNight", "uHorizonNight",
        "uFogColor", "uUV", "uOvercast", "uLightning"
      ]),
      cloud: uniformMap(gl, this.P.cloud, ["uVP", "uCamRight", "uCamUp", "uLow", "uMid", "uHigh", "uSea", "uTime", "uCloudLit", "uCloudShade", "uSunColor", "uDay", "uSunDir", "uFogColor", "uLightning"]),
      rain: uniformMap(gl, this.P.rain, ["uVP", "uTime", "uRain", "uWind", "uCamPos", "uRes", "uScale"]),
      snow: uniformMap(gl, this.P.snow, ["uVP", "uTime", "uSnow", "uWind", "uCamPos", "uRes"]),
      ripple: uniformMap(gl, this.P.ripple, ["uVP", "uTime", "uRain"]),
      bright: uniformMap(gl, this.P.bright, ["uTex", "uThreshold"]),
      blur: uniformMap(gl, this.P.blur, ["uTex", "uTexel", "uDir"]),
      comp: uniformMap(gl, this.P.comp, ["uScene", "uBloom", "uBloomAmt", "uExposure", "uVignette", "uGrain", "uTime", "uTexel", "uSnow", "uRain", "uRes"])
    };

    this._initQuad();
    this._makeBatches();
    this._makeClouds();
    this._makeRain();
    this._makeSnow();
    this._makeRipples();
    this._makeShadowTarget();
    this._initEvents();
    this._resize();
    this.ready = true;
  };

  WS.prototype._initQuad = function () {
    const gl = this.gl;
    this.fsVAO = gl.createVertexArray();
    gl.bindVertexArray(this.fsVAO);
    const b = makeBuf(gl, new Float32Array([-1, -1, 3, -1, -1, 3]));
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.quadBuf = b;
  };

  WS.prototype._makeBatches = function () {
    const gl = this.gl;
    this.batches = [];
    for (const b of this.world.batches) {
      const m = b.mesh;
      const count = m.p.length / 3;
      if (!count) continue;
      const data = new Float32Array(count * 9);
      for (let i = 0; i < count; i++) {
        data[i * 9] = m.p[i * 3];
        data[i * 9 + 1] = m.p[i * 3 + 1];
        data[i * 9 + 2] = m.p[i * 3 + 2];
        data[i * 9 + 3] = m.n[i * 3];
        data[i * 9 + 4] = m.n[i * 3 + 1];
        data[i * 9 + 5] = m.n[i * 3 + 2];
        data[i * 9 + 6] = m.c[i * 3];
        data[i * 9 + 7] = m.c[i * 3 + 1];
        data[i * 9 + 8] = m.c[i * 3 + 2];
      }
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const buf = makeBuf(gl, data);
      const stride = 9 * 4;
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 24);
      gl.bindVertexArray(null);
      this.batches.push({
        name: b.name, vao, buf, count, mat: b.mat,
        car: b.car, carLight: b.carLight,
        signal: b.signal, signalDir: b.signalDir, signalColor: b.signalColor,
        hidden: false
      });
    }
  };

  WS.prototype._makeClouds = function () {
    const gl = this.gl;
    const R = rng(20261102);
    const bases = [], params = [], layers = [], datas = [];
    const addLayer = (layer, count, cfg) => {
      for (let i = 0; i < count; i++) {
        const a = R() * Math.PI * 2;
        const rad = mix(cfg.rMin, cfg.rMax, Math.pow(R(), 0.72));
        const y = mix(cfg.yMin, cfg.yMax, R());
        const sx = mix(cfg.sMin, cfg.sMax, R());
        const sy = sx * mix(cfg.aspectMin, cfg.aspectMax, R());
        bases.push(Math.cos(a) * rad, y, Math.sin(a) * rad);
        params.push(sx, sy, R(), mix(cfg.aMin, cfg.aMax, R()));
        layers.push(layer);
        datas.push(mix(cfg.thMin, cfg.thMax, R()), R() * Math.PI * 2);
      }
    };
    addLayer(0, 16, { rMin: 26.0, rMax: 46.0, yMin: 25.0, yMax: 37.0, sMin: 8.0, sMax: 15.0, aspectMin: 0.42, aspectMax: 0.66, aMin: 0.22, aMax: 0.38, thMin: 0.05, thMax: 0.86 });
    addLayer(0, 12, { rMin: 46.0, rMax: 78.0, yMin: 18.0, yMax: 28.0, sMin: 13.0, sMax: 23.0, aspectMin: 0.34, aspectMax: 0.52, aMin: 0.30, aMax: 0.46, thMin: 0.04, thMax: 0.88 });
    addLayer(0, 30, { rMin: 48.0, rMax: 92.0, yMin: 9.0, yMax: 22.0, sMin: 14.0, sMax: 26.0, aspectMin: 0.30, aspectMax: 0.50, aMin: 0.34, aMax: 0.54, thMin: 0.02, thMax: 0.90 });
    addLayer(1, 26, { rMin: 32.0, rMax: 56.0, yMin: 28.0, yMax: 40.0, sMin: 13.0, sMax: 24.0, aspectMin: 0.36, aspectMax: 0.60, aMin: 0.26, aMax: 0.44, thMin: 0.05, thMax: 0.88 });
    addLayer(1, 10, { rMin: 55.0, rMax: 85.0, yMin: 10.0, yMax: 18.0, sMin: 24.0, sMax: 40.0, aspectMin: 0.26, aspectMax: 0.42, aMin: 0.34, aMax: 0.52, thMin: 0.04, thMax: 0.80 });
    addLayer(2, 16, { rMin: 44.0, rMax: 78.0, yMin: 42.0, yMax: 62.0, sMin: 24.0, sMax: 42.0, aspectMin: 0.30, aspectMax: 0.50, aMin: 0.16, aMax: 0.28, thMin: 0.04, thMax: 0.9 });
    addLayer(3, 18, { rMin: 8.0, rMax: 38.0, yMin: 0.6, yMax: 6.5, sMin: 16.0, sMax: 32.0, aspectMin: 0.10, aspectMax: 0.22, aMin: 0.045, aMax: 0.10, thMin: 0.02, thMax: 0.92 });

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const corners = new Float32Array([
      -0.5, -0.5, 0.5, -0.5, 0.5, 0.5,
      -0.5, -0.5, 0.5, 0.5, -0.5, 0.5
    ]);
    makeBuf(gl, corners);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const addInst = (loc, data, size) => {
      makeBuf(gl, new Float32Array(data));
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(loc, 1);
    };
    addInst(1, bases, 3);
    addInst(2, params, 4);
    addInst(3, layers, 1);
    addInst(4, datas, 2);
    gl.bindVertexArray(null);
    this.cloud = { vao, count: layers.length, base: bases, params, layers, datas };
  };

  WS.prototype._makeRain = function () {
    const gl = this.gl;
    const R = rng(77031);
    const N = 4800;
    const seeds = new Float32Array(N * 4);
    const speeds = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = R() * Math.PI * 2;
      const r = Math.sqrt(R()) * 38.0;
      seeds[i * 4] = Math.cos(a) * r;
      seeds[i * 4 + 1] = Math.sin(a) * r;
      seeds[i * 4 + 2] = 42.0 + R() * 2.2;
      seeds[i * 4 + 3] = R();
      speeds[i] = 0.55 + R() * 0.85;
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const qb = makeBuf(gl, new Float32Array([-1,-1, 1,-1, 1,1, -1,-1, 1,1, -1,1]));
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const b1 = makeBuf(gl, seeds);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    const b2 = makeBuf(gl, speeds);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);
    this.rain = { vao, count: N, seeds, speeds, qb, b1, b2 };
  };

  WS.prototype._makeSnow = function () {
    const gl = this.gl;
    const R = rng(61807);
    const N = 2400;
    const seeds = new Float32Array(N * 4);
    const sizes = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = R() * Math.PI * 2;
      const r = Math.sqrt(R()) * 52.0;
      seeds[i * 4] = Math.cos(a) * r;
      seeds[i * 4 + 1] = Math.sin(a) * r;
      seeds[i * 4 + 2] = 34.0 + R() * 12.0;
      seeds[i * 4 + 3] = R();
      sizes[i] = R();
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    makeBuf(gl, new Float32Array([-1,-1, 1,-1, 1,1, -1,-1, 1,1, -1,1]));
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    makeBuf(gl, seeds);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    makeBuf(gl, sizes);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);
    this.snow = { vao, count: N };
  };

  WS.prototype._makeRipples = function () {
    const gl = this.gl;
    const makeMesh = (centers, data) => {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const corners = new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
      makeBuf(gl, corners);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      makeBuf(gl, new Float32Array(centers));
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(1, 1);
      makeBuf(gl, new Float32Array(data));
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(2, 1);
      gl.bindVertexArray(null);
      return { vao, count: data.length / 2 };
    };

    const R = rng(90311);
    const centers = [], data = [];
    const spots = (this.puddles && this.puddles.length) ? this.puddles : [[2.4, 0.022, 1.4, 1.15]];
    for (const p of spots) {
      for (let j = 0; j < 5; j++) {
        const a = R() * Math.PI * 2;
        const r = (0.08 + Math.sqrt(R()) * 0.72) * (p[3] || 1.0);
        centers.push(p[0] + Math.cos(a) * r, 0.030, p[2] + Math.sin(a) * r);
        data.push(R(), 0.20 + R() * 0.58);
      }
    }
    this.ripples = makeMesh(centers, data);

    /* random impacts on the wet lanes read as rain hitting the asphalt */
    const S = rng(52111);
    const sc = [], sd = [];
    for (let i = 0; i < 500; i++) {
      let x, z;
      if (S() < 0.5) {
        x = (S() < 0.5 ? -1 : 1) * (1.1 + S() * 2.9);
        z = (S() * 2 - 1) * 26;
      } else {
        z = (S() < 0.5 ? -1 : 1) * (1.1 + S() * 2.9);
        x = (S() * 2 - 1) * 26;
      }
      sc.push(x, 0.031, z);
      sd.push(S(), 0.12 + S() * 0.35);
    }
    this.splashes = makeMesh(sc, sd);
  };

  WS.prototype._makeShadowTarget = function () {
    const gl = this.gl;
    const size = 1024;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, size, size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) throw new Error("阴影渲染目标创建失败");
    this.shadow = { fbo, tex, size };
  };

  WS.prototype._makeTargets = function () {
    const gl = this.gl;
    if (this.targets) this._destroyTargets();
    const w = this.width, h = this.height;
    const bw = Math.max(1, Math.floor(w / 2)), bh = Math.max(1, Math.floor(h / 2));
    const internal = this.hdr ? gl.RGBA16F : gl.RGBA8;
    const type = this.hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    const makeTex = (ww, hh) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, ww, hh, 0, gl.RGBA, type, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    const makeFBO = (tex) => {
      const f = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return f;
    };
    const sceneTex = makeTex(w, h);
    const sceneFBO = makeFBO(sceneTex);
    const depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("场景帧缓冲创建失败");
    const bloomA = makeTex(bw, bh);
    const bloomB = makeTex(bw, bh);
    const bloomFA = makeFBO(bloomA);
    const bloomFB = makeFBO(bloomB);
    const reflectionScale = this.cssW < 620 ? 0.35 : 0.50;
    const rw = Math.max(2, Math.min(720, Math.floor(w * reflectionScale)));
    const rh = Math.max(2, Math.min(500, Math.floor(h * reflectionScale)));
    const reflectionTex = makeTex(rw, rh);
    const reflectionFBO = makeFBO(reflectionTex);
    const reflectionDepth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, reflectionDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, rw, rh);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, reflectionDepth);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("湿地反射帧缓冲创建失败");
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this.targets = { w, h, bw, bh, sceneTex, sceneFBO, depth, bloomA, bloomB, bloomFA, bloomFB, rw, rh, reflectionTex, reflectionFBO, reflectionDepth };
    this.reflectionReady = false;
  };

  WS.prototype._destroyTargets = function () {
    const gl = this.gl, t = this.targets;
    if (!t) return;
    gl.deleteTexture(t.sceneTex);
    gl.deleteFramebuffer(t.sceneFBO);
    gl.deleteRenderbuffer(t.depth);
    gl.deleteTexture(t.bloomA);
    gl.deleteTexture(t.bloomB);
    gl.deleteFramebuffer(t.bloomFA);
    gl.deleteFramebuffer(t.bloomFB);
    gl.deleteTexture(t.reflectionTex);
    gl.deleteFramebuffer(t.reflectionFBO);
    gl.deleteRenderbuffer(t.reflectionDepth);
    this.targets = null;
  };

  WS.prototype._resize = function () {
    const canvas = this.canvas;
    const cw = Math.max(1, canvas.clientWidth || window.innerWidth);
    const ch = Math.max(1, canvas.clientHeight || window.innerHeight);
    const wasNarrow = this.cssW / Math.max(1, this.cssH) < 0.72;
    const pixelCap = (cw < 620 ? 1450000 : 2600000) * (this.quality.pixelScale || 1);
    const dpr = Math.min(window.devicePixelRatio || 1, cw < 620 ? 1.55 : 1.60, Math.sqrt(pixelCap / (cw * ch)));
    this.cssW = cw;
    this.cssH = ch;
    const isNarrow = cw / Math.max(1, ch) < 0.72;
    if (wasNarrow !== isNarrow && this.ready) setTimeout(() => this.setView(this.view), 0);
    const w = Math.max(1, Math.floor(cw * dpr));
    const h = Math.max(1, Math.floor(ch * dpr));
    if (w === this.width && h === this.height && this.targets) return;
    this.width = w;
    this.height = h;
    canvas.width = w;
    canvas.height = h;
    if (this.gl) {
      this.gl.viewport(0, 0, w, h);
      this._makeTargets();
    }
  };

  /* ----------------------------- camera ----------------------------- */
  WS.prototype.setView = function (n) {
    this.view = clamp(n | 0, 0, 2);
    const presets = [
      { az: 0.72, el: 0.10, dist: 74.0, tx: 0, ty: 17.0, tz: -6.0 },
      { az: 0.55, el: 0.38, dist: 58.0, tx: 0, ty: 32.0, tz: -6.0 },
      { az: 0.86, el: 0.07, dist: 28.0, tx: 0, ty: 7.0, tz: 0 }
    ];
    const narrow = this.cssW / Math.max(1, this.cssH) < 0.72;
    if (narrow) {
      const mobilePresets = [
        { az: 0.72, el: 0.11, dist: 104.0, tx: 0, ty: 18.0, tz: -6.0 },
        { az: 0.55, el: 0.36, dist: 84.0, tx: 0, ty: 32.0, tz: -6.0 },
        { az: 0.86, el: 0.07, dist: 38.0, tx: 0, ty: 7.0, tz: 0 }
      ];
      this.camGoal = { ...mobilePresets[this.view] };
    } else {
      const p = presets[this.view];
      this.camGoal = { ...p };
    }
    this.userHold = Math.max(this.userHold, 6.0);
  };

  WS.prototype.setAutoOrbit = function (on) {
    this.autoOrbit = !!on;
  };

  WS.prototype._initEvents = function () {
    const c = this.canvas;
    c.style.touchAction = "none";
    c.addEventListener("pointerdown", e => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      try { c.setPointerCapture(e.pointerId); } catch (_) {}
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.userHold = 4.0;
      if (this.pointers.size === 1) {
        this.dragging = true;
        this.dragLast = { x: e.clientX, y: e.clientY };
      } else if (this.pointers.size === 2) {
        this.dragging = false;
        const pts = [...this.pointers.values()];
        this.pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
    });
    c.addEventListener("pointermove", e => {
      if (!this.pointers.has(e.pointerId)) return;
      const prev = this.pointers.get(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 2) {
        const pts = [...this.pointers.values()];
        const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (this.pinchDist > 0) {
          this.camGoal.dist = clamp(this.camGoal.dist * (this.pinchDist / Math.max(d, 1)), 20.0, 120.0);
        }
        this.pinchDist = d;
        return;
      }
      if (!this.dragging || !this.dragLast) return;
      const dx = e.clientX - this.dragLast.x;
      const dy = e.clientY - this.dragLast.y;
      this.dragLast = { x: e.clientX, y: e.clientY };
      this.camGoal.az -= dx * 0.0042;
      this.camGoal.el = clamp(this.camGoal.el + dy * 0.0034, 0.035, 1.18);
    });
    const end = e => {
      this.pointers.delete(e.pointerId);
      this.pinchDist = 0;
      if (this.pointers.size === 0) this.dragging = false;
      if (this.pointers.size === 1) {
        const p = [...this.pointers.values()][0];
        this.dragging = true;
        this.dragLast = { x: p.x, y: p.y };
      }
    };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
    c.addEventListener("wheel", e => {
      e.preventDefault();
      this.camGoal.dist = clamp(this.camGoal.dist * Math.exp(e.deltaY * 0.0011), 20.0, 120.0);
      this.userHold = 3.5;
    }, { passive: false });
    window.addEventListener("resize", () => {
      this._resize();
    });
  };

  WS.prototype._updateCamera = function (dt, now) {
    if (this.autoOrbit && !this.dragging && this.userHold <= 0) this.camGoal.az += dt * 0.044;
    this.userHold = Math.max(0, this.userHold - dt);
    const t = 1 - Math.exp(-dt * 4.1);
    this.cam.az += (this.camGoal.az - this.cam.az) * t;
    this.cam.el += (this.camGoal.el - this.cam.el) * t;
    this.cam.dist += (this.camGoal.dist - this.cam.dist) * t;
    this.cam.tx += (this.camGoal.tx - this.cam.tx) * t;
    this.cam.ty += (this.camGoal.ty - this.cam.ty) * t;
    this.cam.tz += (this.camGoal.tz - this.cam.tz) * t;
    const cp = Math.cos(this.cam.el), sp = Math.sin(this.cam.el);
    const eye = [
      this.cam.tx + Math.sin(this.cam.az) * cp * this.cam.dist,
      this.cam.ty + sp * this.cam.dist,
      this.cam.tz + Math.cos(this.cam.az) * cp * this.cam.dist
    ];
    const target = [this.cam.tx, this.cam.ty, this.cam.tz];
    const view = mat4(), proj = mat4();
    const aspect = this.width / Math.max(1, this.height);
    const narrow = this.cssW / Math.max(1, this.cssH) < 0.72;
    this.fov = narrow ? 58 : 46;
    look(view, eye, target, [0, 1, 0]);
    persp(proj, this.fov * D2R, aspect, 0.10, 240);
    m4mul(this.lastVP, proj, view);
    this.lastView = view;
    this.lastProj = proj;
    this.cameraPos = eye;
    this.camFwd = norm3(sub3(target, eye));
    this.camRight = norm3(cross3(this.camFwd, [0, 1, 0]));
    this.camUp = norm3(cross3(this.camRight, this.camFwd));
    this.tanHalf = Math.tan(this.fov * D2R / 2);
    this.aspect = aspect;
  };

  /* --------------------------- sun & sky ---------------------------- */
  function solarPosition(latDeg, lonDeg, date) {
    const rad = Math.PI / 180;
    const jd = date.getTime() / 86400000 + 2440587.5;
    const n = jd - 2451545.0;
    const L = ((280.460 + 0.9856474 * n) % 360 + 360) % 360;
    const g = (((357.528 + 0.9856003 * n) % 360) + 360) % 360 * rad;
    const lambda = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
    const eps = (23.439 - 0.0000004 * n) * rad;
    const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
    const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
    const gmst = (((18.697374558 + 24.06570982441908 * n) % 24) + 24) % 24;
    const lst = gmst * 15 + lonDeg;
    let H = (((lst - ra / rad + 540) % 360) - 180) * rad;
    const lat = latDeg * rad;
    const alt = Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H));
    const azSouth = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(lat) - Math.tan(dec) * Math.cos(lat));
    const az = azSouth + Math.PI;
    const ca = Math.cos(alt);
    return {
      dir: norm3([Math.sin(az) * ca, Math.sin(alt), -Math.cos(az) * ca]),
      alt, az
    };
  }

  function mixV(a, b, t) {
    return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
  }
  function mulV(a, s) {
    return [a[0] * s, a[1] * s, a[2] * s];
  }
  function luma(c) {
    return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
  }

  WS.prototype._updateSun = function (now) {
    const env = this.env || {};
    const lat = Number(this.place.latitude);
    const lon = Number(this.place.longitude);
    const sp = solarPosition(Number.isFinite(lat) ? lat : 31.23, Number.isFinite(lon) ? lon : 121.47, now);
    const alt = sp.alt;
    const day = smoothstep(-0.085, 0.10, alt);
    const twilight = clamp(Math.exp(-Math.pow(alt / 0.16, 2)) * smoothstep(-0.45, 0.01, alt), 0, 1);
    const cloudFrac = clamp((Number(env.cloud) || 0) / 100, 0, 1);
    const lightK = env.shortwave != null ? clamp((Number(env.shortwave) || 0) / 850, 0, 1.15) : 0.62;

    const mdRaw = [-sp.dir[0], Math.max(0.17, -sp.dir[1] * 1.04), -sp.dir[2] + 0.16];
    const moonDir = norm3(mdRaw);
    const moonUp = smoothstep(0.0, 0.24, moonDir[1]) * (1 - day);

    const sunStrength = smoothstep(-0.02, 0.25, alt) * (0.56 + 0.54 * lightK) * (1 - 0.28 * cloudFrac);
    let lightDir, lightColor, shadowOn;
    if (alt > -0.035) {
      lightDir = sp.dir;
      const warm = 1 - smoothstep(0.0, 0.36, alt);
      const base = [mix(2.15, 2.30, warm), mix(1.78, 1.16, warm), mix(1.38, 0.58, warm)];
      lightColor = mulV(base, sunStrength);
      shadowOn = luma(lightColor) > 0.04;
    } else {
      lightDir = moonDir;
      const k = moonUp * 0.95;
      lightColor = [0.23 * k, 0.32 * k, 0.50 * k];
      shadowOn = luma(lightColor) > 0.018;
    }

    const skyScale = (0.66 + 0.48 * lightK) * (1 - 0.28 * cloudFrac);
    let zenithDay = mulV([0.026, 0.086, 0.265], skyScale);
    let horizonDay = mulV([0.095, 0.255, 0.530], skyScale);
    horizonDay = mixV(horizonDay, mulV([0.22, 0.34, 0.46], skyScale), cloudFrac * 0.22);
    horizonDay = mixV(horizonDay, [0.74, 0.44, 0.26], twilight * 0.5);
    const zenithNight = [0.0032, 0.0075, 0.020];
    const horizonNight = [0.011, 0.019, 0.038];
    const nightFog = [0.008, 0.013, 0.024];
    const dayFog = mixV(mulV([0.080, 0.160, 0.260], skyScale), [0.20, 0.27, 0.32], cloudFrac * 0.45);
    let fogColor = mixV(nightFog, dayFog, day);
    fogColor = mixV(fogColor, [0.27, 0.14, 0.07], twilight * 0.16);

    const skyAmb = mixV([0.040, 0.050, 0.070], [0.17, 0.215, 0.27], day);
    const groundAmb = mixV([0.024, 0.028, 0.036], [0.105, 0.115, 0.095], day);
    const moonColor = [0.052 * (1 - day), 0.076 * (1 - day), 0.120 * (1 - day)];

    const litDay = mulV(mixV([0.72, 0.76, 0.80], [0.57, 0.60, 0.62], cloudFrac * 0.6), 0.72 + 0.4 * lightK);
    const shadeDay = mulV(mixV([0.22, 0.26, 0.30], [0.17, 0.19, 0.21], cloudFrac * 0.6), 0.7 + 0.35 * lightK);
    const litNight = [0.155, 0.185, 0.235];
    const shadeNight = [0.040, 0.052, 0.072];
    let cloudLit = mixV(litNight, litDay, day);
    let cloudShade = mixV(shadeNight, shadeDay, day);
    cloudLit = mixV(cloudLit, [0.30, 0.16, 0.09], twilight * 0.18 * day);

    const skySunColor = [mix(2.9, 3.4, 1 - smoothstep(0.0, 0.35, alt)), mix(2.45, 1.55, 1 - smoothstep(0.0, 0.35, alt)), mix(1.85, 0.7, 1 - smoothstep(0.0, 0.35, alt))];

    const lightView = mat4(), lightProj = mat4();
    const center = [0, 10.0, 0];
    const eye = add3(center, mul3(lightDir, 58));
    const up = Math.abs(lightDir[1]) > 0.94 ? [1, 0, 0] : [0, 1, 0];
    look(lightView, eye, center, up);
    ortho(lightProj, -34.0, 34.0, -34.0, 34.0, 1.0, 112);
    m4mul(this.lightVP, lightProj, lightView);

    const fogDen = DBG.has("nofog") ? 0 : 0.0032 + cloudFrac * 0.0018 + this.fx.rain * 0.0052 + this.fx.snow * 0.004 + this.fx.fog * 0.006 + (1 - day) * 0.0012;
    const exposure = 0.94 + (1 - day) * 0.78 + (1 - lightK) * 0.05;
    const overcast = clamp(Math.max(cloudFrac, this.fx.rain * 0.75), 0, 1);

    const lo = env.cloudLow != null ? clamp(Number(env.cloudLow) / 100, 0, 1) : cloudFrac * 0.46;
    const mi = env.cloudMid != null ? clamp(Number(env.cloudMid) / 100, 0, 1) : cloudFrac * 0.30;
    const hi = env.cloudHigh != null ? clamp(Number(env.cloudHigh) / 100, 0, 1) : cloudFrac * 0.24;
    let low = lo, mid = mi, high = hi;
    if (cloudFrac > 0.01 && low + mid + high < 0.02) {
      low = cloudFrac * 0.46; mid = cloudFrac * 0.30; high = cloudFrac * 0.24;
    }

    const groundFog = 0.06 + this.fx.rain * 0.66 + this.fx.snow * 0.50 + this.fx.fog * 1.20 + (1 - day) * 0.12;
    this.sun = {
      alt, day, twilight, skySunDir: sp.dir, moonDir, lightDir, lightColor, shadowOn,
      skySunColor, zenithDay, horizonDay, zenithNight, horizonNight,
      fogColor, fogDen, skyAmb, groundAmb, moonColor, cloudLit, cloudShade, exposure, cloudFrac, overcast, groundFog,
      shadowOnValue: shadowOn ? 1 : 0
    };
    this.cloudCoverage = { low, mid, high };
    if (DBG.has("nocloud")) this.cloudCoverage = { low: 0, mid: 0, high: 0 };
  };

  /* ---------------------------- uniforms ----------------------------- */
  WS.prototype._sceneUniforms = function () {
    const gl = this.gl, U = this.U.scene, s = this.sun;
    gl.useProgram(this.P.scene);
    gl.uniformMatrix4fv(U.uVP, false, this.lastVP);
    gl.uniform1f(U.uTime, this.time);
    gl.uniform3fv(U.uCamPos, this.cameraPos);
    gl.uniform3fv(U.uSunDir, s.lightDir);
    gl.uniform3fv(U.uSunColor, s.lightColor);
    gl.uniform3fv(U.uSkyAmb, s.skyAmb);
    gl.uniform3fv(U.uGroundAmb, s.groundAmb);
    gl.uniform3fv(U.uFogColor, s.fogColor);
    gl.uniform3fv(U.uMoonColor, s.moonColor);
    gl.uniform1f(U.uFogDen, s.fogDen);
    gl.uniform1f(U.uWet, this.fx.wet);
    gl.uniform1f(U.uRain, this.fx.rain);
    gl.uniform1f(U.uSnow, Math.max(this.fx.snow * 0.80, this.snowCover || 0));
    gl.uniform1f(U.uGroundFog, s.groundFog || 0);
    gl.uniform1f(U.uAlpha, 1.0);
    gl.uniform1f(U.uDay, s.day);
    gl.uniform1f(U.uLightning, this.lightning || 0);
    gl.uniform1i(U.uLampCount, 4);
    gl.uniformMatrix4fv(U.uLightVP, false, this.lightVP);
    gl.uniform1f(U.uShadowOn, s.shadowOnValue);

    const lp = new Float32Array(12), lc = new Float32Array(12), lw = new Float32Array(4);
    const nightLamp = 0.05 + 1.95 * (1 - s.day);
    for (let i = 0; i < 4; i++) {
      const p = this.lampPositions[i] || [0, 0, 0, 1];
      lp[i * 3] = p[0]; lp[i * 3 + 1] = p[1]; lp[i * 3 + 2] = p[2];
      lc[i * 3] = 1.0; lc[i * 3 + 1] = 0.47; lc[i * 3 + 2] = 0.17;
      lw[i] = (p[3] || 1) * nightLamp;
    }
    gl.uniform3fv(U["uLampPos[0]"], lp);
    gl.uniform3fv(U["uLampColor[0]"], lc);
    gl.uniform1fv(U["uLampPower[0]"], lw);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.shadow.tex);
    gl.uniform1i(U.uShadow, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.targets ? this.targets.reflectionTex : null);
    gl.uniform1i(U.uReflectionTex, 2);
    gl.uniformMatrix4fv(U.uReflectionVP, false, this.reflectionVP || M_IDENT);
    gl.uniform1f(U.uReflectionAvailable, this.reflectionReady ? clamp(this.fx.wet * 1.3, 0, 1) : 0);
    gl.activeTexture(gl.TEXTURE0);
  };

  WS.prototype._skyUniforms = function () {
    const gl = this.gl, U = this.U.sky, s = this.sun;
    gl.useProgram(this.P.sky);
    gl.uniform3fv(U.uCamPos, this.cameraPos);
    gl.uniform3fv(U.uCamFwd, this.camFwd);
    gl.uniform3fv(U.uCamRight, this.camRight);
    gl.uniform3fv(U.uCamUp, this.camUp);
    gl.uniform1f(U.uAspect, this.aspect);
    gl.uniform1f(U.uTanHalf, this.tanHalf);
    gl.uniform1f(U.uTime, this.time);
    gl.uniform1f(U.uDay, s.day);
    gl.uniform1f(U.uTwilight, s.twilight);
    gl.uniform3fv(U.uSunDir, s.skySunDir);
    gl.uniform3fv(U.uMoonDir, s.moonDir);
    gl.uniform3fv(U.uSunColor, s.skySunColor);
    gl.uniform3fv(U.uZenithDay, s.zenithDay);
    gl.uniform3fv(U.uHorizonDay, s.horizonDay);
    gl.uniform3fv(U.uZenithNight, s.zenithNight);
    gl.uniform3fv(U.uHorizonNight, s.horizonNight);
    gl.uniform3fv(U.uFogColor, s.fogColor);
    gl.uniform1f(U.uUV, clamp((Number(this.env?.uv) || 0) / 11, 0, 1));
    gl.uniform1f(U.uOvercast, s.overcast);
    gl.uniform1f(U.uLightning, this.lightning || 0);
  };

  WS.prototype._drawBatch = function (batch, water) {
    const gl = this.gl, U = this.U.scene, m = batch.mat;
    if (water) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
    }
    gl.uniform1f(U.uEmissive, m.emissive || 0);
    gl.uniform1f(U.uRough, m.rough != null ? m.rough : 0.8);
    gl.uniform1f(U.uMetal, m.metal || 0);
    gl.uniform1f(U.uAlpha, m.alpha != null ? m.alpha : 1);
    gl.uniform1f(U.uWater, water ? 1 : 0);
    gl.uniform1f(U.uDetail, m.detail != null ? m.detail : 0);
    gl.uniform1f(U.uReflect, m.reflect != null ? m.reflect : 0);
    gl.uniform1f(U.uWindowTint, batch.name === "light" ? 1 : 0);
    const model = batch.car != null && this.carModels && this.carModels[batch.car]
      ? this.carModels[batch.car] : M_IDENT;
    gl.uniformMatrix4fv(U.uModel, false, model);
    gl.bindVertexArray(batch.vao);
    gl.drawArrays(gl.TRIANGLES, 0, batch.count);
    if (water) {
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
  };

  WS.prototype._renderReflection = function () {
    const gl = this.gl, T = this.targets;
    if (!T || DBG.has("noreflect") || this.fx.wet < 0.07 || this.fx.snow > 0.12) {
      this.reflectionReady = false;
      return;
    }
    this.reflectionTick = (this.reflectionTick || 0) + 1;
    const interval = this.quality.reflectionInterval || (this.cssW < 620 ? 3 : 2);
    if (this.reflectionReady && this.reflectionTick % interval !== 0) return;
    const plane = 0.035;
    const eye = [this.cameraPos[0], plane * 2 - this.cameraPos[1], this.cameraPos[2]];
    const target = [this.cam.tx, plane * 2 - this.cam.ty, this.cam.tz];
    const up = [this.camUp[0], -this.camUp[1], this.camUp[2]];
    const view = mat4();
    look(view, eye, target, up);
    const vp = mat4();
    m4mul(vp, this.lastProj, view);
    this.reflectionVP = vp;
    const oldVP = this.lastVP, oldEye = this.cameraPos;
    this.lastVP = vp;
    this.cameraPos = eye;
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.reflectionFBO);
    gl.viewport(0, 0, T.rw, T.rh);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    const fc = this.sun.fogColor;
    gl.clearColor(fc[0] * 0.58, fc[1] * 0.62, fc[2] * 0.68, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this._sceneUniforms();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.uniform1f(this.U.scene.uReflectionAvailable, 0);
    gl.activeTexture(gl.TEXTURE0);
    const lightBatch = this.batches.find(b => b.name === "light");
    if (lightBatch) lightBatch.mat.emissive = 0.05 + 2.55 * (1 - this.sun.day);
    const carLightEmissive = 0.20 + 2.20 * (1 - this.sun.day);
    for (const b of this.batches) if (b.carLight) b.mat.emissive = carLightEmissive;
    for (const b of this.batches) {
      if (b.hidden || b.name === "terrain" || b.name === "water" || b.name === "uv" || b.name === "glass") continue;
      this._drawBatch(b, false);
    }
    this.lastVP = oldVP;
    this.cameraPos = oldEye;
    this.reflectionReady = true;
  };

  /* ------------------------------ draw ------------------------------- */
  WS.prototype._draw = function () {
    const gl = this.gl, T = this.targets, s = this.sun;
    if (!T) return;
    this.pixelRatio = this.width / Math.max(1, this.cssW);
    gl.disable(gl.CULL_FACE);

    /* shadow pass */
    const shadowDue = this.lastShadowTime == null || this.time - this.lastShadowTime > 0.75;
    if (s.shadowOn && shadowDue) {
      this.lastShadowTime = this.time;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadow.fbo);
      gl.viewport(0, 0, this.shadow.size, this.shadow.size);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(this.P.shadow);
      gl.uniformMatrix4fv(this.U.shadow.uLightVP, false, this.lightVP);
      for (const b of this.batches) {
        if (b.car != null || b.signal) continue;
        if (b.name === "glass" || b.name === "light" || b.name === "water" || b.name === "uv") continue;
        gl.bindVertexArray(b.vao);
        gl.drawArrays(gl.TRIANGLES, 0, b.count);
      }
    }

    this._renderReflection();

    /* scene pass */
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.sceneFBO);
    gl.viewport(0, 0, T.w, T.h);
    gl.clearColor(0.003, 0.005, 0.010, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    this._skyUniforms();
    gl.bindVertexArray(this.fsVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    this._sceneUniforms();
    const lightBatch = this.batches.find(b => b.name === "light");
    if (lightBatch) lightBatch.mat.emissive = 0.05 + 2.55 * (1 - s.day);
    const carLightEmissive = 0.20 + 2.20 * (1 - s.day);
    for (const b of this.batches) if (b.carLight) b.mat.emissive = carLightEmissive;
    const uvBatch = this.batches.find(b => b.name === "uv");
    const uvK = clamp((Number(this.env && this.env.uv) || 0) / 11, 0, 1);
    if (uvBatch) uvBatch.mat.emissive = uvK * 3.1;
    const sig = this.signal || this._signalState(this.time);
    for (const b of this.batches) {
      if (!b.signal) continue;
      const active = (b.signalDir === "ew" ? sig.ew : sig.ns) === b.signalColor;
      b.hidden = !active;
      b.mat.emissive = active ? 3.0 : 0;
    }
    for (const b of this.batches) {
      if (b.name === "glass" || b.hidden) continue;
      if (b.name === "water" && this.fx.wet < 0.055) continue;
      if (b.name === "uv" && (uvK < 0.05 || this.cssW < 620)) continue;
      this._drawBatch(b, b.name === "water");
    }

    /* clouds */
    const cov = this.cloudCoverage || { low: 0, mid: 0, high: 0 };
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.useProgram(this.P.cloud);
    const cu = this.U.cloud;
    gl.uniformMatrix4fv(cu.uVP, false, this.lastVP);
    gl.uniform3fv(cu.uCamRight, this.camRight);
    gl.uniform3fv(cu.uCamUp, this.camUp);
    gl.uniform1f(cu.uLow, cov.low);
    gl.uniform1f(cu.uMid, cov.mid);
    gl.uniform1f(cu.uHigh, cov.high);
    const fogCoverage = clamp(Math.max(this.fx.fog, this.fx.rain * 0.82 + this.fx.snow * 0.72 - 0.03), 0, 1);
    gl.uniform1f(cu.uSea, fogCoverage);
    gl.uniform3fv(cu.uSunDir, s.lightDir);
    gl.uniform3fv(cu.uFogColor, s.fogColor);
    gl.uniform1f(cu.uTime, this.time);
    gl.uniform3fv(cu.uCloudLit, s.cloudLit);
    gl.uniform3fv(cu.uCloudShade, s.cloudShade);
    gl.uniform3fv(cu.uSunColor, s.skySunColor);
    gl.uniform1f(cu.uDay, s.day);
    gl.uniform1f(cu.uLightning, this.lightning || 0);
    gl.bindVertexArray(this.cloud.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.cloud.count);

    /* rain */
    if (this.fx.rain > 0.012) {
      const rn = Math.min(this.rain.count, Math.floor(this.rain.count * clamp(0.10 + 0.84 * Math.pow(this.fx.rain, 0.62), 0, 1)));
      if (rn > 0) {
        const windRad = (Number(this.env?.windDir) || 0) * D2R;
        const windStrength = clamp((Number(this.env?.windSpeed) || 0) / 22, 0, 1.2);
        const windX = Math.sin(windRad) * windStrength;
        const windZ = Math.cos(windRad) * windStrength;
        gl.useProgram(this.P.rain);
        const ru = this.U.rain;
        gl.uniformMatrix4fv(ru.uVP, false, this.lastVP);
        gl.uniform1f(ru.uTime, this.time);
        gl.uniform1f(ru.uRain, this.fx.rain);
        gl.uniform2f(ru.uWind, windX, windZ);
        gl.uniform3fv(ru.uCamPos, this.cameraPos);
        gl.uniform2f(ru.uRes, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.uniform1f(ru.uScale, clamp(this.pixelRatio, 1, 2));
        gl.bindVertexArray(this.rain.vao);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, rn);
      }
    }

    /* snow */
    if (this.fx.snow > 0.012) {
      const sn = Math.min(this.snow.count, Math.floor(this.snow.count * clamp(this.fx.snow * 0.94, 0, 1)));
      if (sn > 0) {
        const windRadS = (Number(this.env?.windDir) || 0) * D2R;
        const windStrengthS = clamp((Number(this.env?.windSpeed) || 0) / 16, 0, 1.1);
        const windSX = Math.sin(windRadS) * windStrengthS;
        const windSZ = Math.cos(windRadS) * windStrengthS;
        gl.useProgram(this.P.snow);
        const su = this.U.snow;
        gl.uniformMatrix4fv(su.uVP, false, this.lastVP);
        gl.uniform1f(su.uTime, this.time);
        gl.uniform1f(su.uSnow, this.fx.snow);
        gl.uniform2f(su.uWind, windSX, windSZ);
        gl.uniform3fv(su.uCamPos, this.cameraPos);
        gl.uniform2f(su.uRes, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.bindVertexArray(this.snow.vao);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, sn);
      }
    }

    /* ripples */
    if (this.fx.rain > 0.015 && this.fx.wet > 0.03) {
      gl.useProgram(this.P.ripple);
      const pu = this.U.ripple;
      gl.uniformMatrix4fv(pu.uVP, false, this.lastVP);
      gl.uniform1f(pu.uTime, this.time);
      gl.uniform1f(pu.uRain, this.fx.rain);
      gl.bindVertexArray(this.ripples.vao);
      const dropCount = Math.min(this.ripples.count, Math.round(5 + this.fx.rain * 55));
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, dropCount);
      if (this.splashes) {
        gl.uniform1f(pu.uRain, Math.min(1.0, this.fx.rain * 2.2));
        gl.bindVertexArray(this.splashes.vao);
        const splashCount = Math.min(this.splashes.count, Math.round(30 + this.fx.rain * 470));
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, splashCount);
      }
    }

    /* glass last for tint over weather */
    const glass = this.batches.find(b => b.name === "glass");
    if (glass) {
      gl.useProgram(this.P.scene);
      gl.uniform1f(this.U.scene.uEmissive, glass.mat.emissive || 0.1);
      gl.uniform1f(this.U.scene.uRough, glass.mat.rough || 0.08);
      gl.uniform1f(this.U.scene.uMetal, glass.mat.metal || 0.2);
      gl.uniform1f(this.U.scene.uAlpha, glass.mat.alpha != null ? glass.mat.alpha : 0.24);
      gl.uniform1f(this.U.scene.uWater, 0);
      gl.bindVertexArray(glass.vao);
      gl.drawArrays(gl.TRIANGLES, 0, glass.count);
    }
    gl.disable(gl.BLEND);
    gl.depthMask(true);

    /* bloom */
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.bloomFA);
    gl.viewport(0, 0, T.bw, T.bh);
    gl.useProgram(this.P.bright);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, T.sceneTex);
    gl.uniform1i(this.U.bright.uTex, 0);
    gl.uniform1f(this.U.bright.uThreshold, this.hdr ? 1.02 : 0.82);
    gl.bindVertexArray(this.fsVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, T.bloomFB);
    gl.useProgram(this.P.blur);
    gl.bindTexture(gl.TEXTURE_2D, T.bloomA);
    gl.uniform1i(this.U.blur.uTex, 0);
    gl.uniform2f(this.U.blur.uTexel, 1 / T.bw, 1 / T.bh);
    gl.uniform2f(this.U.blur.uDir, 1, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, T.bloomFA);
    gl.bindTexture(gl.TEXTURE_2D, T.bloomB);
    gl.uniform2f(this.U.blur.uDir, 0, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    /* composite */
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, T.w, T.h);
    gl.useProgram(this.P.comp);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, T.sceneTex);
    gl.uniform1i(this.U.comp.uScene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, T.bloomA);
    gl.uniform1i(this.U.comp.uBloom, 1);
    gl.uniform1f(this.U.comp.uBloomAmt, DBG.has("nobloom") ? 0 : 0.44);
    gl.uniform1f(this.U.comp.uExposure, s.exposure);
    gl.uniform1f(this.U.comp.uVignette, 0.38);
    gl.uniform1f(this.U.comp.uGrain, 0.015);
    gl.uniform1f(this.U.comp.uTime, this.time);
    gl.uniform2f(this.U.comp.uTexel, 1.0 / T.w, 1.0 / T.h);
    gl.uniform1f(this.U.comp.uSnow, this.fx.snow);
    gl.uniform1f(this.U.comp.uRain, DBG.has("shaderdrops") ? this.fx.rain : 0.0);
    gl.uniform2f(this.U.comp.uRes, T.w, T.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(this.fsVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.disable(gl.DEPTH_TEST);
  };

  WS.prototype.snapEnvironment = function () {
    if (!this.fx || !this.fxTarget) return;
    for (const k of Object.keys(this.fxTarget)) this.fx[k] = this.fxTarget[k];
  };

  WS.prototype._signalState = function (time) {
    let t = (time || 0) % 24;
    if (t < 0) t += 24;
    if (t < 8) return { ew: "green", ns: "red" };
    if (t < 10) return { ew: "yellow", ns: "red" };
    if (t < 12) return { ew: "red", ns: "red" };
    if (t < 20) return { ew: "red", ns: "green" };
    if (t < 22) return { ew: "red", ns: "yellow" };
    return { ew: "red", ns: "red" };
  };

  WS.prototype._updateCars = function (dt) {
    const cars = (this.world && this.world.cars) || [];
    const step = dt || 0.016;
    const STOP = 25.4;
    if (!this.carStates || this.carStates.length !== cars.length) {
      this.carStates = cars.map(c => ({ travel: c.phase * 64, speed: c.speed }));
    }
    const sig = this._signalState(this.time);
    this.signal = sig;
    this.carModels = new Array(cars.length);
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const st = this.carStates[i];
      const go = (c.axis === "x" ? sig.ew : sig.ns) === "green";
      let target = c.speed;
      const dist = STOP - st.travel;
      if (!go && dist > -0.2 && dist < 4.8) target = 0;
      const accel = target > st.speed ? 2.2 : 6.0;
      st.speed += clamp(target - st.speed, -accel * step, 2.2 * step);
      if (target === 0 && st.speed < 0.03) st.speed = 0;
      let next = st.travel + st.speed * step;
      if (!go && st.travel <= STOP && next > STOP) next = STOP;
      if (next >= 64) next -= 64;
      if (next < 0) next += 64;
      st.travel = next;
      const pos = c.dir > 0 ? -32 + next : 32 - next;
      let x = 0, z = 0, ry = 0;
      if (c.axis === "x") {
        x = pos;
        z = c.lane;
        ry = c.dir > 0 ? 0 : Math.PI;
      } else {
        z = pos;
        x = c.lane;
        ry = c.dir > 0 ? -Math.PI / 2 : Math.PI / 2;
      }
      this.carModels[i] = modelMat(x, 0, z, ry);
    }
  };

  WS.prototype.render = function (timeSec, dt, nowDate) {    if (!this.ready) return;
    const d = clamp(dt || 0.016, 0.001, 0.1);
    this.time = timeSec;
    this._resize();
    const now = nowDate instanceof Date ? nowDate : new Date();
    const f = this.fx, t = this.fxTarget;
    const kFast = 1 - Math.exp(-d * 2.2);
    const kMed = 1 - Math.exp(-d * 1.25);
    const kSlow = 1 - Math.exp(-d * 0.62);
    f.rain += (t.rain - f.rain) * kFast;
    f.cloud += (t.cloud - f.cloud) * kMed;
    f.fog += (t.fog - f.fog) * kMed;
    f.uv += (t.uv - f.uv) * kFast;
    f.light += (t.light - f.light) * kFast;
    f.wet += (t.wet - f.wet) * kSlow;
    f.snow += (t.snow - f.snow) * kSlow;
    const snowTarget = t.snow > 0.02 ? clamp(0.28 + t.snow * 0.72, 0, 1) : 0;
    const snowK = t.snow > (this.snowCover || 0) ? 0.10 : 0.015;
    this.snowCover = (this.snowCover || 0) + (snowTarget - (this.snowCover || 0)) * (1 - Math.exp(-d * snowK));
        const stormActive = !!(this.env && this.env.storm) && !this.reducedMotion;
    if (stormActive && this.time >= (this.nextFlash || 0)) {
      this.lightning = 0.72;
      this.nextFlash = this.time + 6.0 + Math.random() * 11.0;
    }
    this.lightning = Math.max(0, (this.lightning || 0) - d * 4.8);
    this._updateSun(now);
    this._updateCars(d);
    this._updateCamera(d, now);
    this._draw();
  };
})();
