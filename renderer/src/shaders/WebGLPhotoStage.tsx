import React, { useEffect, useMemo, useRef, useState } from "react";
import { continueRender, delayRender, random, useCurrentFrame, useVideoConfig } from "remotion";
import { EditConfig, SegmentConfig } from "../types/editConfig";

export type ColorGradeMode = "film35mm" | "cinema_vivid" | "bw_club" | "kinetic_vivid";

interface Props {
  config: EditConfig;
  assetBaseUrl: string;
  colorGrade?: ColorGradeMode;
}

interface PhotoSlot {
  file: string;
  width: number;
  height: number;
  layout: "cover" | "contain_blur";
  focusX: number;
  focusY: number;
  faceScale: number;
  motionKind: "hold" | "push_in" | "pull_out" | "drift" | "match_face";
  motionAmount: number;
  startFrame: number;
  endFrame: number;
  punchIn: boolean;
  beatFx: SegmentConfig["beatFx"];
  isTitleBg: boolean;
  titleStyle: string;
  seedIdx: number;
}

const VERT_SRC = `#version 300 es
in vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

out vec4 outColor;

uniform vec2 uRes;
uniform float uFrame;
uniform float uFps;
uniform float uTime;

uniform sampler2D uTexA;
uniform vec2 uSizeA;
uniform float uLayoutA; // 0 = cover, 1 = contain_blur
uniform vec2 uFocusA;
uniform float uZoomA;
uniform vec2 uPanA;
uniform float uTitleDimA;

uniform sampler2D uTexB;
uniform vec2 uSizeB;
uniform float uLayoutB;
uniform vec2 uFocusB;
uniform float uZoomB;
uniform vec2 uPanB;
uniform float uTitleDimB;

// Transition: 0=none, 1=zoom_blur, 2=whip, 3=film_burn, 4=flash, 5=glitch, 6=crossfade
uniform int uTransType;
uniform float uTransP;
uniform float uTransStrength;
uniform float uTransDir;

// Per-frame beat optics
uniform float uBeatZoom;
uniform float uBeatRgb;
uniform float uBeatExposure;
uniform float uBeatWarp;
uniform float uBeatVignette;
uniform vec2 uShakeOffset;

// Palette accent (RGB 0..1)
uniform vec3 uAccentA;
uniform vec3 uAccentB;
// Color grade: 0=film35mm, 1=cinema_vivid, 2=bw_club, 3=kinetic_vivid
uniform int uColorGrade;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise2d(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash12(i + vec2(0.0, 0.0)), hash12(i + vec2(1.0, 0.0)), u.x),
    mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float easeInOutCubic(float t) {
  t = clamp(t, 0.0, 1.0);
  return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) / 2.0;
}

float roundedBoxSdf(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

vec2 coverUv(vec2 uv, vec2 imgSize, vec2 focus, float zoom, vec2 pan) {
  float cAspect = uRes.x / uRes.y;
  float iAspect = max(0.01, imgSize.x / max(1.0, imgSize.y));
  vec2 vis = iAspect > cAspect
    ? vec2(cAspect / iAspect, 1.0)
    : vec2(1.0, iAspect / cAspect);
  vis /= max(1.0, zoom);
  vec2 halfVis = vis * 0.5;
  vec2 center = clamp(focus + pan * vis, halfVis, 1.0 - halfVis);
  return clamp(center + (uv - 0.5) * vis, vec2(0.001), vec2(0.999));
}

vec3 sampleContainBlur(sampler2D tex, vec2 uv, vec2 imgSize, vec2 focus, float zoom, vec2 pan) {
  // Blurred background cover
  vec2 bgUv = coverUv(uv, imgSize, focus, 1.08 + (zoom - 1.0) * 0.35, pan * 0.4);
  vec3 bg = vec3(0.0);
  float rad = 0.014;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.78539816;
    vec2 off = vec2(cos(a), sin(a)) * rad;
    bg += texture(tex, clamp(bgUv + off, 0.001, 0.999)).rgb;
  }
  bg = (bg / 8.0) * 0.34;
  // Subtle dark gradient backdrop
  bg *= mix(0.85, 1.05, 1.0 - abs(uv.y - 0.5));

  // Foreground rounded card with 2.5D parallax
  float cAspect = uRes.x / uRes.y;
  float iAspect = max(0.01, imgSize.x / max(1.0, imgSize.y));
  float cardW = 0.92;
  float cardH = (cardW * cAspect) / iAspect;
  if (cardH > 0.78) {
    cardH = 0.78;
    cardW = (cardH * iAspect) / cAspect;
  }
  vec2 fgCenter = vec2(0.5, 0.49) - pan * 0.18;
  vec2 halfCard = vec2(cardW, cardH) * 0.5;
  vec2 pPx = (uv - fgCenter) * uRes;
  vec2 bPx = halfCard * uRes;
  float d = roundedBoxSdf(pPx, bPx, 28.0);
  float shadow = 1.0 - smoothstep(0.0, 52.0, roundedBoxSdf(pPx - vec2(0.0, 18.0), bPx, 28.0));
  bg *= (1.0 - 0.55 * shadow);

  float mask = 1.0 - smoothstep(-1.5, 1.5, d);
  if (mask > 0.001) {
    vec2 localUv = (uv - (fgCenter - halfCard)) / (halfCard * 2.0);
    // Slight zoom inside frame
    vec2 zoomedUv = clamp((localUv - 0.5) / max(1.0, zoom) + 0.5, 0.001, 0.999);
    vec3 fg = texture(tex, zoomedUv).rgb;
    // Crisp 1.5px hairline border
    float border = smoothstep(-2.0, 0.0, d) * (1.0 - smoothstep(0.0, 2.0, d));
    fg = mix(fg, vec3(1.0, 1.0, 1.0), border * 0.16);
    bg = mix(bg, fg, mask);
  }
  return bg;
}

vec3 samplePhoto(
  sampler2D tex,
  vec2 uv,
  vec2 imgSize,
  float layoutMode,
  vec2 focus,
  float zoom,
  vec2 pan,
  float titleDim
) {
  vec3 col;
  if (layoutMode > 0.5) {
    col = sampleContainBlur(tex, uv, imgSize, focus, zoom, pan);
  } else {
    vec2 cuv = coverUv(uv, imgSize, focus, zoom, pan);
    col = texture(tex, cuv).rgb;
  }
  if (titleDim > 0.001) {
    // Soft darkened editorial backdrop behind title cards
    col = mix(col, col * 0.36, titleDim);
  }
  return col;
}

vec3 sampleZoomBlur(
  sampler2D tex,
  vec2 uv,
  vec2 imgSize,
  float layoutMode,
  vec2 focus,
  float zoom,
  vec2 pan,
  float titleDim,
  float amount
) {
  if (amount <= 0.002) {
    return samplePhoto(tex, uv, imgSize, layoutMode, focus, zoom, pan, titleDim);
  }
  vec3 acc = vec3(0.0);
  vec2 dir = uv - vec2(0.5, 0.45);
  const int TAPS = 10;
  for (int i = 0; i < TAPS; i++) {
    float t = float(i) / float(TAPS - 1) - 0.5;
    vec2 suv = clamp(uv - dir * t * amount, 0.0, 1.0);
    acc += samplePhoto(tex, suv, imgSize, layoutMode, focus, zoom, pan, titleDim);
  }
  return acc / float(TAPS);
}

vec3 sampleDirBlur(
  sampler2D tex,
  vec2 uv,
  vec2 imgSize,
  float layoutMode,
  vec2 focus,
  float zoom,
  vec2 pan,
  float titleDim,
  vec2 dir
) {
  vec3 acc = vec3(0.0);
  const int TAPS = 10;
  for (int i = 0; i < TAPS; i++) {
    float t = float(i) / float(TAPS - 1) - 0.5;
    vec2 suv = clamp(uv + dir * t, 0.0, 1.0);
    acc += samplePhoto(tex, suv, imgSize, layoutMode, focus, zoom, pan, titleDim);
  }
  return acc / float(TAPS);
}

void main() {
  vec2 uv = vec2(gl_FragCoord.x / uRes.x, 1.0 - gl_FragCoord.y / uRes.y);

  // Beat lens barrel warp + shake
  vec2 p = uv - 0.5;
  float r2 = dot(p, p);
  vec2 warpedUv = 0.5 + p * (1.0 - uBeatWarp * 0.22 * r2);
  warpedUv = clamp(warpedUv + uShakeOffset, 0.001, 0.999);

  vec3 col = vec3(0.0);

  if (uTransType == 0) {
    col = samplePhoto(uTexA, warpedUv, uSizeA, uLayoutA, uFocusA, uZoomA * uBeatZoom, uPanA, uTitleDimA);
  } else if (uTransType == 1) {
    // 1: Radial Zoom-Blur + Barrel Warp + Warm Drop Flash
    float bell = sin(3.14159265 * uTransP);
    if (uTransP < 0.5) {
      float q = easeInOutCubic(uTransP * 2.0);
      float z = mix(1.0, 1.55 + 0.35 * uTransStrength, q);
      vec2 zuv = 0.5 + (warpedUv - 0.5) / z;
      col = sampleZoomBlur(
        uTexA, zuv, uSizeA, uLayoutA, uFocusA, uZoomA * uBeatZoom, uPanA, uTitleDimA,
        0.24 * bell * (0.6 + 0.4 * uTransStrength)
      );
    } else {
      float q = easeInOutCubic((uTransP - 0.5) * 2.0);
      float z = mix(1.55 + 0.35 * uTransStrength, 1.0, q);
      vec2 zuv = 0.5 + (warpedUv - 0.5) / z;
      col = sampleZoomBlur(
        uTexB, zuv, uSizeB, uLayoutB, uFocusB, uZoomB * uBeatZoom, uPanB, uTitleDimB,
        0.24 * bell * (0.6 + 0.4 * uTransStrength)
      );
    }
    float peak = pow(max(0.0, 1.0 - abs(2.0 * uTransP - 1.0)), 2.2);
    col = mix(col, vec3(1.0, 0.97, 0.92), peak * (0.28 + 0.34 * uTransStrength));
  } else if (uTransType == 2) {
    // 2: High-Speed Whip-Pan with Directional Motion Blur
    float e = easeInOutCubic(uTransP);
    float bell = sin(3.14159265 * uTransP);
    float blurAmt = 0.14 * bell * (0.65 + 0.35 * uTransStrength);
    float shift = e * uTransDir;
    float x = warpedUv.x + shift;
    if (uTransDir > 0.0) {
      if (x < 1.0) {
        col = sampleDirBlur(uTexA, vec2(x, warpedUv.y), uSizeA, uLayoutA, uFocusA, uZoomA * uBeatZoom, uPanA, uTitleDimA, vec2(blurAmt, 0.0));
      } else {
        col = sampleDirBlur(uTexB, vec2(x - 1.0, warpedUv.y), uSizeB, uLayoutB, uFocusB, uZoomB * uBeatZoom, uPanB, uTitleDimB, vec2(blurAmt, 0.0));
      }
    } else {
      if (x >= 0.0) {
        col = sampleDirBlur(uTexA, vec2(x, warpedUv.y), uSizeA, uLayoutA, uFocusA, uZoomA * uBeatZoom, uPanA, uTitleDimA, vec2(blurAmt, 0.0));
      } else {
        col = sampleDirBlur(uTexB, vec2(x + 1.0, warpedUv.y), uSizeB, uLayoutB, uFocusB, uZoomB * uBeatZoom, uPanB, uTitleDimB, vec2(blurAmt, 0.0));
      }
    }
  } else if (uTransType == 3) {
    // 3: 35mm Film Burn / Light Leak Transition
    float e = easeInOutCubic(uTransP);
    float bell = sin(3.14159265 * uTransP);
    vec3 colA = samplePhoto(uTexA, warpedUv, uSizeA, uLayoutA, uFocusA, uZoomA * uBeatZoom, uPanA, uTitleDimA);
    vec3 colB = samplePhoto(uTexB, warpedUv, uSizeB, uLayoutB, uFocusB, uZoomB * uBeatZoom, uPanB, uTitleDimB);
    float n = noise2d(uv * vec2(3.5, 2.2) + vec2(uTransP * 2.5, uFrame * 0.01));
    float burn = smoothstep(0.25, 0.95, bell * 0.95 + n * 0.45 * bell);
    col = mix(colA, colB, e);
    vec3 leakCol = mix(vec3(1.0, 0.42, 0.12), uAccentB, n);
    // Screen blend light leak
    vec3 leak = leakCol * burn * (0.65 + 0.35 * uTransStrength);
    col = 1.0 - (1.0 - col) * (1.0 - leak);
  } else if (uTransType == 4) {
    // 4: Beat-Drop Exposure Flash
    col = uTransP < 0.5
      ? samplePhoto(uTexA, warpedUv, uSizeA, uLayoutA, uFocusA, uZoomA * uBeatZoom, uPanA, uTitleDimA)
      : samplePhoto(uTexB, warpedUv, uSizeB, uLayoutB, uFocusB, uZoomB * uBeatZoom, uPanB, uTitleDimB);
    float peak = pow(max(0.0, 1.0 - abs(2.0 * uTransP - 1.0)), 1.5);
    col = mix(col, vec3(1.0, 0.98, 0.95), peak * (0.55 + 0.40 * uTransStrength));
  } else if (uTransType == 5) {
    // 5: Chromatic Glitch Slice
    float bell = max(0.0, 1.0 - abs(2.0 * uTransP - 1.0));
    float row = floor(warpedUv.y * 28.0);
    float jitter = (hash12(vec2(row, floor(uTransP * 14.0))) - 0.5) * 0.12 * bell;
    float split = (0.012 + 0.024 * uTransStrength) * bell;
    vec2 guv = vec2(fract(warpedUv.x + jitter), warpedUv.y);
    if (uTransP < 0.5) {
      float r = samplePhoto(uTexA, guv + vec2(split, 0.0), uSizeA, uLayoutA, uFocusA, uZoomA * uBeatZoom, uPanA, uTitleDimA).r;
      float g = samplePhoto(uTexA, guv, uSizeA, uLayoutA, uFocusA, uZoomA * uBeatZoom, uPanA, uTitleDimA).g;
      float b = samplePhoto(uTexA, guv - vec2(split, 0.0), uSizeA, uLayoutA, uFocusA, uZoomA * uBeatZoom, uPanA, uTitleDimA).b;
      col = vec3(r, g, b);
    } else {
      float r = samplePhoto(uTexB, guv + vec2(split, 0.0), uSizeB, uLayoutB, uFocusB, uZoomB * uBeatZoom, uPanB, uTitleDimB).r;
      float g = samplePhoto(uTexB, guv, uSizeB, uLayoutB, uFocusB, uZoomB * uBeatZoom, uPanB, uTitleDimB).g;
      float b = samplePhoto(uTexB, guv - vec2(split, 0.0), uSizeB, uLayoutB, uFocusB, uZoomB * uBeatZoom, uPanB, uTitleDimB).b;
      col = vec3(r, g, b);
    }
  } else {
    // 6: Smooth Crossfade
    float e = easeInOutCubic(uTransP);
    vec3 colA = samplePhoto(uTexA, warpedUv, uSizeA, uLayoutA, uFocusA, uZoomA * uBeatZoom, uPanA, uTitleDimA);
    vec3 colB = samplePhoto(uTexB, warpedUv, uSizeB, uLayoutB, uFocusB, uZoomB * uBeatZoom, uPanB, uTitleDimB);
    col = mix(colA, colB, e);
  }

  // Beat-reactive Chromatic Aberration (radial edge RGB split)
  if (uBeatRgb > 0.002 && uTransType == 0) {
    vec2 dir = (uv - 0.5) * uBeatRgb * 0.032;
    float r = samplePhoto(uTexA, clamp(warpedUv + dir, 0.001, 0.999), uSizeA, uLayoutA, uFocusA, uZoomA * uBeatZoom, uPanA, uTitleDimA).r;
    float b = samplePhoto(uTexA, clamp(warpedUv - dir, 0.001, 0.999), uSizeA, uLayoutA, uFocusA, uZoomA * uBeatZoom, uPanA, uTitleDimA).b;
    col = vec3(r, col.g, b);
  }

  // Beat exposure hit
  if (uBeatExposure > 0.002) {
    col = col * (1.0 + 0.28 * uBeatExposure) + vec3(0.05 * uBeatExposure);
  }

  // Color grading & finishing per template
  col = clamp(col, 0.0, 1.0);
  vec3 sCurve = col * col * (3.0 - 2.0 * col);
  float dist = length((uv - 0.5) * vec2(0.85, 1.05));
  float grainSeed = hash12(gl_FragCoord.xy + fract(uFrame * 0.137) * 913.7) - 0.5;

  if (uColorGrade == 2) {
    // bw_club: high-contrast monochrome Boiler Room look
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    float bw = mix(luma, smoothstep(0.04, 0.96, luma), 0.58);
    col = vec3(bw);
    float vigStrength = 0.36 + 0.30 * uBeatVignette;
    col *= 1.0 - smoothstep(0.42, 0.95, dist) * vigStrength;
    col = clamp(col + grainSeed * 0.055, 0.0, 1.0);
  } else if (uColorGrade == 1) {
    // cinema_vivid: rich clean festival color, gentle vignette, subtle grain
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(luma), col, 1.12);
    col = mix(col, sCurve, 0.24);
    float vigStrength = 0.18 + 0.25 * uBeatVignette;
    col *= 1.0 - smoothstep(0.46, 0.96, dist) * vigStrength;
    col = clamp(col + grainSeed * 0.018, 0.0, 1.0);
  } else if (uColorGrade == 3) {
    // kinetic_vivid: punchy contrast & saturation for high-energy night cuts
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(luma), col, 1.20);
    col = mix(col, sCurve, 0.34);
    float vigStrength = 0.24 + 0.30 * uBeatVignette;
    col *= 1.0 - smoothstep(0.44, 0.94, dist) * vigStrength;
    col = clamp(col + grainSeed * 0.025, 0.0, 1.0);
  } else {
    // film35mm (default)
    col = mix(col, sCurve, 0.22);
    float vigStrength = 0.28 + 0.35 * uBeatVignette;
    col *= 1.0 - smoothstep(0.42, 0.92, dist) * vigStrength;
    col = clamp(col + grainSeed * 0.042, 0.0, 1.0);
  }

  outColor = vec4(col, 1.0);
}
`;

function hexToVec3(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return [0.63, 0.25, 1.0];
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function transCode(type: string | undefined): number {
  switch (type) {
    case "zoom_blur":
      return 1;
    case "whip":
      return 2;
    case "film_burn":
      return 3;
    case "flash":
      return 4;
    case "glitch":
      return 5;
    case "crossfade":
      return 6;
    default:
      return 0;
  }
}

function easeCos(p: number): number {
  const t = Math.min(1, Math.max(0, p));
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

function computeSlotMotion(slot: PhotoSlot, frame: number, fps: number, seedStr: string): { zoom: number; pan: [number, number] } {
  const dur = Math.max(1, slot.endFrame - slot.startFrame);
  const localF = frame - slot.startFrame;
  const p = Math.min(1, Math.max(0, localF / dur));
  const e = easeCos(p);
  let zoom = 1.0;
  let pan: [number, number] = [0, 0];

  if (slot.motionKind === "push_in") {
    zoom = 1.0 + slot.motionAmount * e;
  } else if (slot.motionKind === "pull_out") {
    zoom = 1.0 + slot.motionAmount * (1 - e);
  } else if (slot.motionKind === "drift") {
    const dir = slot.seedIdx % 2 === 0 ? 1 : -1;
    zoom = 1.0 + slot.motionAmount * 0.7;
    pan = [dir * 0.03 * (e - 0.5), 0.015 * Math.sin(p * Math.PI)];
  } else if (slot.motionKind === "match_face") {
    const targetZ = slot.faceScale > 0.01 ? Math.min(1.55, Math.max(1.06, 0.24 / slot.faceScale)) : 1.12;
    const settle = 1.0 + 0.05 * Math.exp((-localF / fps) * 12);
    zoom = targetZ * settle;
    pan = [0, 0.08 * (1 / zoom)];
  }

  if (slot.punchIn && localF >= 0 && localF < Math.round(0.2 * fps)) {
    const t = localF / (0.2 * fps);
    zoom *= 1.0 + 0.1 * Math.pow(1 - t, 2);
  }

  // Subtle organic camera breathing on longer holds
  const micro = 0.0025 * Math.sin(frame * 0.12 + random(`${seedStr}:${slot.seedIdx}`) * 6.28);
  return { zoom: Math.max(1.0, zoom), pan: [pan[0] + micro, pan[1] - micro * 0.6] };
}

function gradeCode(mode: ColorGradeMode): number {
  switch (mode) {
    case "cinema_vivid":
      return 1;
    case "bw_club":
      return 2;
    case "kinetic_vivid":
      return 3;
    default:
      return 0;
  }
}

export const WebGLPhotoStage: React.FC<Props> = ({ config, assetBaseUrl, colorGrade = "film35mm" }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [glState, setGlState] = useState<{
    gl: WebGL2RenderingContext;
    prog: WebGLProgram;
    textures: Map<string, { tex: WebGLTexture; w: number; h: number }>;
    locs: Record<string, WebGLUniformLocation | null>;
  } | null>(null);
  const [fallbackFailed, setFallbackFailed] = useState(false);

  const slots: PhotoSlot[] = useMemo(() => {
    return config.segments.map((seg, idx) => {
      const isTitle = seg.kind === "title";
      const file = isTitle ? (seg.title?.bgFile ?? "") : (seg.file ?? "");
      const w = isTitle ? (seg.title?.bgWidth ?? 1080) : (seg.width ?? 1080);
      const h = isTitle ? (seg.title?.bgHeight ?? 1920) : (seg.height ?? 1920);
      const layout = isTitle ? (seg.title?.bgLayout ?? "cover") : seg.layout;
      const focus = isTitle ? (seg.title?.bgFocus ?? { x: 0.5, y: 0.5 }) : seg.focus;
      return {
        file,
        width: w || 1080,
        height: h || 1920,
        layout,
        focusX: focus.x,
        focusY: focus.y,
        faceScale: seg.faceScale ?? 0.22,
        motionKind: isTitle ? "drift" : seg.motion.kind,
        motionAmount: isTitle ? 0.02 : seg.motion.amount,
        startFrame: seg.startFrame,
        endFrame: seg.endFrame,
        punchIn: seg.punchIn,
        beatFx: seg.beatFx,
        isTitleBg: isTitle,
        titleStyle: seg.title?.style ?? "",
        seedIdx: idx,
      };
    });
  }, [config.segments]);

  const uniqueFiles = useMemo(() => {
    const set = new Set<string>();
    for (const s of slots) {
      if (s.file) set.add(s.file);
    }
    return Array.from(set);
  }, [slots]);

  // Preload images & initialize WebGL2 once
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    const handle = delayRender("Loading WebGL photo textures");

    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });

    if (!gl) {
      setFallbackFailed(true);
      continueRender(handle);
      return;
    }

    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(sh) || "Shader compile failed");
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) || "Program link failed");
    }

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const posLoc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const uniformNames = [
      "uRes", "uFrame", "uFps", "uTime",
      "uTexA", "uSizeA", "uLayoutA", "uFocusA", "uZoomA", "uPanA", "uTitleDimA",
      "uTexB", "uSizeB", "uLayoutB", "uFocusB", "uZoomB", "uPanB", "uTitleDimB",
      "uTransType", "uTransP", "uTransStrength", "uTransDir",
      "uBeatZoom", "uBeatRgb", "uBeatExposure", "uBeatWarp", "uBeatVignette", "uShakeOffset",
      "uAccentA", "uAccentB", "uColorGrade",
    ];
    const locs: Record<string, WebGLUniformLocation | null> = {};
    for (const u of uniformNames) locs[u] = gl.getUniformLocation(prog, u);

    const textures = new Map<string, { tex: WebGLTexture; w: number; h: number }>();

    // Fallback 1x1 dark texture
    const makeSolidTex = () => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([12, 10, 18, 255]));
      return { tex, w: 1080, h: 1920 };
    };
    textures.set("__black__", makeSolidTex());

    Promise.all(
      uniqueFiles.map(
        (file) =>
          new Promise<void>((resolve) => {
            const img = new Image();
            img.crossOrigin = "anonymous";
            img.onload = async () => {
              try {
                if (img.decode) await img.decode();
              } catch {
                // ignore decode errors, onload already succeeded
              }
              if (cancelled) return resolve();
              const tex = gl.createTexture()!;
              gl.bindTexture(gl.TEXTURE_2D, tex);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
              textures.set(file, { tex, w: img.naturalWidth || 1080, h: img.naturalHeight || 1920 });
              resolve();
            };
            img.onerror = () => resolve();
            const base = assetBaseUrl.replace(/\/+$/, "");
            img.src = base ? `${base}/${file}` : file;
          })
      )
    )
      .then(() => {
        if (!cancelled) {
          setGlState({ gl, prog, textures, locs });
          continueRender(handle);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFallbackFailed(true);
          continueRender(handle);
        }
      });

    return () => {
      cancelled = true;
      for (const entry of textures.values()) gl.deleteTexture(entry.tex);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteBuffer(vbo);
      gl.deleteVertexArray(vao);
    };
  }, [uniqueFiles, assetBaseUrl]);

  // Draw deterministic frame
  useEffect(() => {
    if (!glState || config.segments.length === 0) return;
    const { gl, prog, textures, locs } = glState;

    const segs = config.segments;
    let curIdx = segs.findIndex((s) => frame >= s.startFrame && frame < s.endFrame);
    if (curIdx < 0) curIdx = frame < segs[0].startFrame ? 0 : segs.length - 1;

    // Check if frame falls in a cut-centered transition window
    let transSegIdx: number | null = null;
    let transP = 0;
    for (let j = Math.max(1, curIdx); j <= Math.min(segs.length - 1, curIdx + 1); j++) {
      const tr = segs[j].transitionIn;
      if (!tr) continue;
      const prevDur = segs[j - 1].endFrame - segs[j - 1].startFrame;
      const curDur = segs[j].endFrame - segs[j].startFrame;
      const win = Math.min(tr.durationFrames, Math.floor(prevDur * 0.8), Math.floor(curDur * 0.8));
      if (win < 2) continue;
      const half = Math.floor(win / 2);
      const cutF = segs[j].startFrame;
      if (frame >= cutF - half && frame < cutF + (win - half)) {
        transSegIdx = j;
        transP = (frame - (cutF - half) + 0.5) / win;
        break;
      }
    }

    const slotA = transSegIdx !== null ? slots[transSegIdx - 1] : slots[curIdx];
    const slotB = transSegIdx !== null ? slots[transSegIdx] : slots[curIdx];

    const texA = textures.get(slotA.file) ?? textures.get("__black__")!;
    const texB = textures.get(slotB.file) ?? textures.get("__black__")!;

    const motA = computeSlotMotion(slotA, frame, fps, config.seed);
    const motB = computeSlotMotion(slotB, frame, fps, config.seed);

    // Inner beat FX envelopes for active segment
    const activeSeg = segs[curIdx];
    const activeSlot = slots[curIdx];
    let beatZoom = 1.0;
    let beatRgb = 0.0;
    let beatExp = 0.0;
    let beatWarp = 0.0;
    let beatVig = 0.0;
    let shakeX = 0.0;
    let shakeY = 0.0;

    for (const fx of activeSeg.beatFx) {
      const dt = (frame - (activeSeg.startFrame + fx.offsetFrame)) / fps;
      if (dt < 0 || dt > 0.36) continue;
      const env = fx.strength * Math.exp(-dt / 0.11);
      if (fx.type === "zoom_pulse") beatZoom += 0.065 * env;
      else if (fx.type === "lens_warp") {
        beatZoom += 0.055 * env;
        beatWarp += 0.85 * env;
      } else if (fx.type === "rgb_split") beatRgb += env;
      else if (fx.type === "exposure") beatExp += env;
      else if (fx.type === "vignette") beatVig += env;
      else if (fx.type === "shake") {
        beatZoom += 0.03 * env;
        shakeX += 0.014 * env * Math.sin(46 * dt);
        shakeY += 0.011 * env * Math.cos(37 * dt);
      }
    }

    const pal0 = hexToVec3(config.festival.palette[0] ?? "#a040ff");
    const pal1 = hexToVec3(config.festival.palette[1] ?? "#ed3a7c");

    gl.viewport(0, 0, width, height);
    gl.useProgram(prog);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texA.tex);
    gl.uniform1i(locs.uTexA, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texB.tex);
    gl.uniform1i(locs.uTexB, 1);

    gl.uniform2f(locs.uRes, width, height);
    gl.uniform1f(locs.uFrame, frame);
    gl.uniform1f(locs.uFps, fps);
    gl.uniform1f(locs.uTime, frame / fps);

    gl.uniform2f(locs.uSizeA, texA.w, texA.h);
    gl.uniform1f(locs.uLayoutA, slotA.layout === "contain_blur" ? 1 : 0);
    gl.uniform2f(locs.uFocusA, slotA.focusX, slotA.focusY);
    gl.uniform1f(locs.uZoomA, motA.zoom);
    gl.uniform2f(locs.uPanA, motA.pan[0], motA.pan[1]);
    gl.uniform1f(locs.uTitleDimA, slotA.isTitleBg ? 1.0 : 0.0);

    gl.uniform2f(locs.uSizeB, texB.w, texB.h);
    gl.uniform1f(locs.uLayoutB, slotB.layout === "contain_blur" ? 1 : 0);
    gl.uniform2f(locs.uFocusB, slotB.focusX, slotB.focusY);
    gl.uniform1f(locs.uZoomB, motB.zoom);
    gl.uniform2f(locs.uPanB, motB.pan[0], motB.pan[1]);
    gl.uniform1f(locs.uTitleDimB, slotB.isTitleBg ? 1.0 : 0.0);

    const tr = transSegIdx !== null ? segs[transSegIdx].transitionIn : null;
    gl.uniform1i(locs.uTransType, tr ? transCode(tr.type) : 0);
    gl.uniform1f(locs.uTransP, transP);
    gl.uniform1f(locs.uTransStrength, tr?.strength ?? 0);
    gl.uniform1f(locs.uTransDir, tr?.direction ?? 1);

    gl.uniform1f(locs.uBeatZoom, activeSlot.isTitleBg ? 1.0 : beatZoom);
    gl.uniform1f(locs.uBeatRgb, activeSlot.isTitleBg ? 0.0 : beatRgb);
    gl.uniform1f(locs.uBeatExposure, activeSlot.isTitleBg ? 0.0 : beatExp);
    gl.uniform1f(locs.uBeatWarp, activeSlot.isTitleBg ? 0.0 : beatWarp);
    gl.uniform1f(locs.uBeatVignette, activeSlot.isTitleBg ? 0.0 : beatVig);
    gl.uniform2f(locs.uShakeOffset, activeSlot.isTitleBg ? 0 : shakeX, activeSlot.isTitleBg ? 0 : shakeY);

    gl.uniform3f(locs.uAccentA, pal0[0], pal0[1], pal0[2]);
    gl.uniform3f(locs.uAccentB, pal1[0], pal1[1], pal1[2]);
    gl.uniform1i(locs.uColorGrade, gradeCode(colorGrade));

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }, [glState, frame, fps, width, height, config, slots, colorGrade]);

  if (fallbackFailed) {
    return (
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: "#09090b",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "#fff",
        }}
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block" }}
    />
  );
};
