import { z } from "zod";

export const TransitionTypeSchema = z.enum([
  "zoom_blur",
  "whip",
  "film_burn",
  "flash",
  "glitch",
  "crossfade",
]);

export const BeatFxTypeSchema = z.enum([
  "zoom_pulse",
  "shake",
  "rgb_split",
  "exposure",
  "lens_warp",
  "vignette",
]);

export const MotionKindSchema = z.enum([
  "hold",
  "push_in",
  "pull_out",
  "drift",
  "match_face",
]);

export const TitleStyleSchema = z.enum([
  "slab",
  "ticket",
  "neon",
  "polaroid",
  "burst",
]);

export const TemplateNameSchema = z.enum([
  "tiktok_festival_dump",
  "cinema_recap",
  "bw_club_strobe",
  "kinetic_hype",
]);

export const FocusPointSchema = z.object({
  x: z.number().default(0.5),
  y: z.number().default(0.5),
});

export const MotionConfigSchema = z.object({
  kind: MotionKindSchema.default("drift"),
  amount: z.number().default(0.04),
});

export const TakenAtLabelSchema = z.object({
  day: z.string(),
  clock: z.string().default(""),
});

export const TitleConfigSchema = z.object({
  style: TitleStyleSchema.default("slab"),
  text: z.string(),
  sub: z.string().default(""),
  beatFrames: z.array(z.number()).default([]),
  bgFile: z.string().nullable().default(null),
  bgWidth: z.number().nullable().default(null),
  bgHeight: z.number().nullable().default(null),
  bgLayout: z.enum(["cover", "contain_blur"]).default("cover"),
  bgFocus: FocusPointSchema.default({ x: 0.5, y: 0.5 }),
});

export const TransitionConfigSchema = z.object({
  type: TransitionTypeSchema.default("crossfade"),
  durationFrames: z.number().int().min(1).default(8),
  strength: z.number().default(0.7),
  direction: z.number().int().default(1),
  isDrop: z.boolean().default(false),
});

export const BeatFxConfigSchema = z.object({
  offsetFrame: z.number().int().min(0),
  type: BeatFxTypeSchema,
  strength: z.number().default(0.5),
});

export const LyricCueConfigSchema = z.object({
  startFrame: z.number().int().min(0),
  endFrame: z.number().int().min(1),
  text: z.string(),
  emphasis: z.enum(["normal", "stutter", "hero"]).default("normal"),
  color: z.string().default(""),
});

export const SegmentConfigSchema = z.object({
  id: z.string(),
  kind: z.enum(["title", "photo", "video"]),
  startFrame: z.number().int().min(0),
  endFrame: z.number().int().min(1),
  file: z.string().nullable().default(null),
  width: z.number().int().nullable().default(null),
  height: z.number().int().nullable().default(null),
  layout: z.enum(["cover", "contain_blur"]).default("cover"),
  focus: FocusPointSchema.default({ x: 0.5, y: 0.5 }),
  faceScale: z.number().nullable().default(null),
  motion: MotionConfigSchema.default({ kind: "drift", amount: 0.04 }),
  videoStartSec: z.number().default(0),
  takenAt: TakenAtLabelSchema.nullable().default(null),
  title: TitleConfigSchema.nullable().default(null),
  transitionIn: TransitionConfigSchema.nullable().default(null),
  punchIn: z.boolean().default(false),
  beatFx: z.array(BeatFxConfigSchema).default([]),
  kineticWord: z.string().nullable().default(null),
  stutterPulse: z.boolean().default(false),
});

export const EditConfigSchema = z.object({
  version: z.number().int().default(1),
  template: TemplateNameSchema.default("tiktok_festival_dump"),
  kind: z.enum(["story", "hype", "recap"]).default("hype"),
  seed: z.string().default(""),
  canvas: z.object({
    width: z.number().int().default(1080),
    height: z.number().int().default(1920),
    fps: z.number().int().default(30),
  }),
  festival: z.object({
    name: z.string(),
    subtitle: z.string().default(""),
    hashtag: z.string().default(""),
    creator: z.string().default(""),
    palette: z.array(z.string()).default(["#a040ff", "#ed3a7c", "#3cbeff"]),
    logoFile: z.string().nullable().default(null),
  }),
  audio: z.object({
    file: z.string().default(""),
    startSec: z.number().default(0),
    durationSec: z.number().default(0),
    fadeInSec: z.number().default(0.25),
    fadeOutSec: z.number().default(1.5),
    bpm: z.number().default(120),
    beats: z.array(z.number()).default([]),
    beatStrengths: z.array(z.number()).default([]),
    dropFrame: z.number().int().nullable().default(null),
  }),
  sweeps: z.array(z.number().int()).default([]),
  lyricCues: z.array(LyricCueConfigSchema).default([]),
  segments: z.array(SegmentConfigSchema),
});

export type EditConfig = z.infer<typeof EditConfigSchema>;
export type SegmentConfig = z.infer<typeof SegmentConfigSchema>;
export type TransitionConfig = z.infer<typeof TransitionConfigSchema>;
export type BeatFxConfig = z.infer<typeof BeatFxConfigSchema>;
export type LyricCueConfig = z.infer<typeof LyricCueConfigSchema>;

export const RenderInputPropsSchema = z.object({
  config: EditConfigSchema,
  assetBaseUrl: z.string().default(""),
});

export type RenderInputProps = z.infer<typeof RenderInputPropsSchema>;
