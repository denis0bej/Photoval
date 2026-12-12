import React from "react";
import {
  AbsoluteFill,
  Audio,
  OffthreadVideo,
  Sequence,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { WebGLPhotoStage } from "../shaders/WebGLPhotoStage";
import { LyricCueConfig, RenderInputProps } from "../types/editConfig";

const CONDENSED_FONT = "'Impact', 'Arial Narrow', 'Segoe UI Black', sans-serif";

function joinUrl(base: string, file: string | null | undefined): string {
  if (!file) return "";
  const clean = base.replace(/\/+$/, "");
  return clean ? `${clean}/${file}` : file;
}

const LyricCueOverlay: React.FC<{ cue: LyricCueConfig }> = ({ cue }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const dur = Math.max(1, cue.endFrame - cue.startFrame);
  const len = cue.text.length;

  const isHero = cue.emphasis === "hero";
  const isStutter = cue.emphasis === "stutter";

  const pop = spring({
    frame,
    fps,
    config: {
      damping: isHero ? 10 : isStutter ? 9 : 14,
      stiffness: isHero ? 300 : isStutter ? 340 : 240,
      mass: 0.45,
    },
  });

  const scale = isHero
    ? interpolate(pop, [0, 1], [1.55, 1.05])
    : isStutter
    ? interpolate(pop, [0, 1], [1.42, 1.02])
    : interpolate(pop, [0, 1], [1.18, 1.0]);

  const fadeOut =
    dur > 6
      ? interpolate(frame, [dur - 2, dur], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
      : 1;

  const blurPx = (isStutter || isHero) && frame < 3 ? (3 - frame) * 1.3 : 0;
  const kickY = isStutter && frame < 3 ? (frame % 2 === 0 ? -7 : 5) : 0;

  let fontSize = isHero ? 228 : isStutter ? 176 : 128;
  if (len >= 9) fontSize = Math.round(fontSize * 0.78);
  else if (len >= 6) fontSize = Math.round(fontSize * 0.88);

  const useGradient = cue.emphasis === "normal" && !cue.color;
  const textStyle: React.CSSProperties = {
    fontFamily: CONDENSED_FONT,
    fontSize,
    fontWeight: 900,
    lineHeight: 0.9,
    letterSpacing: "0.01em",
    textTransform: "uppercase",
    textAlign: "center",
    transform: `translateY(${kickY}px) scale(${scale}) scaleX(0.76)`,
    userSelect: "none",
    whiteSpace: "nowrap",
  };

  if (useGradient) {
    textStyle.background = "linear-gradient(180deg, #ffffff 28%, #93c5fd 100%)";
    textStyle.WebkitBackgroundClip = "text";
    textStyle.WebkitTextFillColor = "transparent";
    textStyle.filter =
      blurPx > 0
        ? `blur(${blurPx}px) drop-shadow(0 6px 24px rgba(0,0,0,0.92))`
        : "drop-shadow(0 6px 24px rgba(0,0,0,0.92))";
  } else {
    textStyle.color = cue.color || "#ffffff";
    textStyle.filter = blurPx > 0 ? `blur(${blurPx}px)` : undefined;
    textStyle.textShadow = isHero
      ? `0 10px 40px rgba(0,0,0,0.95), 0 0 36px ${cue.color || "rgba(255,255,255,0.45)"}`
      : "0 8px 30px rgba(0,0,0,0.9), 0 0 22px rgba(255,255,255,0.32)";
  }

  return (
    <AbsoluteFill
      style={{
        alignItems: "center",
        justifyContent: "center",
        pointerEvents: "none",
        opacity: fadeOut,
        padding: "0 36px",
      }}
    >
      <div style={textStyle}>{cue.text}</div>
    </AbsoluteFill>
  );
};

/**
 * Replica of CapCut/TikTok Kinetic Stutter Typography (@vivianma141):
 * - Independent millisecond-synced lyricCues[] (normal white->ice gradient, stutter pops, hero climax)
 * - Full-bleed beat-synced cuts + rapid stutter flashes with zoom blur / whip / glitch underneath
 */
export const KineticHype: React.FC<RenderInputProps> = ({ config, assetBaseUrl }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const audioUrl = joinUrl(assetBaseUrl, config.audio.file);

  const cues: LyricCueConfig[] =
    config.lyricCues.length > 0
      ? config.lyricCues
      : config.segments
          .filter((s) => Boolean(s.kineticWord))
          .map((s) => ({
            startFrame: s.startFrame,
            endFrame: s.endFrame,
            text: s.kineticWord!,
            emphasis: s.stutterPulse ? ("stutter" as const) : ("normal" as const),
            color: "",
          }));

  const endFade = interpolate(
    frame,
    [Math.max(0, durationInFrames - Math.round(0.65 * fps)), durationInFrames],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );

  return (
    <AbsoluteFill style={{ backgroundColor: "#000", overflow: "hidden" }}>
      {audioUrl ? (
        <Audio
          src={audioUrl}
          startFrom={Math.round(config.audio.startSec * fps)}
          volume={(f) => {
            const fadeInF = Math.max(1, Math.round(config.audio.fadeInSec * fps));
            const fadeOutF = Math.max(1, Math.round(config.audio.fadeOutSec * fps));
            const vin = interpolate(f, [0, fadeInF], [0, 1], { extrapolateRight: "clamp" });
            const vout = interpolate(
              f,
              [Math.max(0, durationInFrames - fadeOutF), durationInFrames],
              [1, 0],
              { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
            );
            return vin * vout;
          }}
        />
      ) : null}

      <WebGLPhotoStage config={config} assetBaseUrl={assetBaseUrl} colorGrade="kinetic_vivid" />

      {config.segments
        .filter((s) => s.kind === "video" && s.file)
        .map((s) => (
          <Sequence key={s.id} from={s.startFrame} durationInFrames={s.endFrame - s.startFrame}>
            <AbsoluteFill style={{ backgroundColor: "#000" }}>
              <OffthreadVideo
                src={joinUrl(assetBaseUrl, s.file)}
                startFrom={Math.round(s.videoStartSec * fps)}
                muted
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
              />
            </AbsoluteFill>
          </Sequence>
        ))}

      {cues.map((cue, idx) => (
        <Sequence
          key={`cue_${idx}_${cue.startFrame}`}
          from={cue.startFrame}
          durationInFrames={Math.max(1, cue.endFrame - cue.startFrame)}
        >
          <LyricCueOverlay cue={cue} />
        </Sequence>
      ))}

      {endFade > 0.001 && (
        <AbsoluteFill style={{ backgroundColor: "#000", opacity: endFade, pointerEvents: "none" }} />
      )}
    </AbsoluteFill>
  );
};
