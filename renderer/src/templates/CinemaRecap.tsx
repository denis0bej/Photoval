import React from "react";
import {
  AbsoluteFill,
  Audio,
  Easing,
  OffthreadVideo,
  Sequence,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { WebGLPhotoStage } from "../shaders/WebGLPhotoStage";
import { RenderInputProps } from "../types/editConfig";

const DISPLAY_FONT = "'Segoe UI', 'Inter', 'Helvetica Neue', Arial, sans-serif";
const SERIF_FONT = "Georgia, 'Times New Roman', serif";

function joinUrl(base: string, file: string | null | undefined): string {
  if (!file) return "";
  const clean = base.replace(/\/+$/, "");
  return clean ? `${clean}/${file}` : file;
}

/**
 * Replica of CapCut/TikTok "Welcome to Coachella" Cinema Recap (@rd.template124):
 * - 0.00s -> 1.73s: black letterbox bars open from a thin 44%-top/bottom slit to full 9:16
 * - 0.20s -> 1.50s: typewriter "WELCOME TO"
 * - 1.67s -> introEnd: festival name + "BY <CREATOR>" pop in and hold over full-screen shot
 * - Body: 100% full-bleed beat-synced cuts, zero HUD/text clutter, smooth fade to black
 */
export const CinemaRecap: React.FC<RenderInputProps> = ({ config, assetBaseUrl }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const audioUrl = joinUrl(assetBaseUrl, config.audio.file);
  const firstSeg = config.segments[0];
  const introEnd = firstSeg ? firstSeg.endFrame : Math.round(4.37 * fps);

  // Slit-to-fullscreen letterbox bars: 44% top & bottom -> 0% by frame 52 (1.73s)
  const barOpenEnd = Math.min(introEnd - 10, Math.round(1.73 * fps));
  const barHeightPct = interpolate(frame, [2, barOpenEnd], [44, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });

  // Typewriter "WELCOME TO" across frames 6..45
  const welcomeText = "WELCOME TO";
  const twStart = Math.round(0.2 * fps);
  const twEnd = Math.round(1.5 * fps);
  const visibleChars = Math.min(
    welcomeText.length,
    Math.max(
      0,
      Math.floor(
        interpolate(frame, [twStart, twEnd], [0, welcomeText.length + 0.99], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        })
      )
    )
  );
  const typedWelcome = welcomeText.slice(0, visibleChars);

  // Pop-in "{FESTIVAL_NAME}" and bottom "BY {CREATOR}" at frame 49 (1.63s)
  const festStart = Math.round(1.63 * fps);
  const showFest = frame >= festStart;
  const festPop = showFest
    ? spring({ frame: frame - festStart, fps, config: { damping: 14, stiffness: 180, mass: 0.7 } })
    : 0;

  const textFadeOut = interpolate(frame, [Math.max(festStart + 6, introEnd - 7), introEnd - 1], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  // Final cinema fade to black (last 1.5s)
  const endFade = interpolate(
    frame,
    [Math.max(0, durationInFrames - Math.round(1.5 * fps)), durationInFrames],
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

      <WebGLPhotoStage config={config} assetBaseUrl={assetBaseUrl} colorGrade="cinema_vivid" />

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

      {/* Opening Slit-to-Fullscreen Letterbox Bars */}
      {barHeightPct > 0.05 && (
        <>
          <div
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              height: `${barHeightPct}%`,
              backgroundColor: "#000",
              pointerEvents: "none",
            }}
          />
          <div
            style={{
              position: "absolute",
              bottom: 0,
              left: 0,
              right: 0,
              height: `${barHeightPct}%`,
              backgroundColor: "#000",
              pointerEvents: "none",
            }}
          />
        </>
      )}

      {/* Opening Typewriter + Festival Title + Bottom Credit */}
      {frame < introEnd && textFadeOut > 0.01 && (
        <AbsoluteFill
          style={{
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
            opacity: textFadeOut,
            padding: "0 56px",
          }}
        >
          <div style={{ textAlign: "center", color: "#fff" }}>
            <div
              style={{
                fontFamily: DISPLAY_FONT,
                fontSize: 42,
                fontWeight: 800,
                letterSpacing: "0.06em",
                textTransform: "uppercase",
                minHeight: 52,
                textShadow: "0 4px 18px rgba(0,0,0,0.85)",
                marginBottom: 4,
              }}
            >
              {typedWelcome}
            </div>
            <div
              style={{
                fontFamily: DISPLAY_FONT,
                fontSize: config.festival.name.length > 12 ? 84 : 104,
                fontWeight: 900,
                letterSpacing: "-0.02em",
                lineHeight: 0.96,
                textTransform: "uppercase",
                opacity: festPop,
                transform: `scale(${interpolate(festPop, [0, 1], [0.88, 1])})`,
                textShadow: "0 8px 34px rgba(0,0,0,0.85)",
                minHeight: 102,
              }}
            >
              {showFest ? config.festival.name : ""}
            </div>
          </div>

          {config.festival.creator && showFest && (
            <div
              style={{
                position: "absolute",
                bottom: "10%",
                fontFamily: SERIF_FONT,
                fontSize: 24,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: "rgba(255,255,255,0.92)",
                textShadow: "0 2px 12px rgba(0,0,0,0.9)",
                opacity: festPop,
              }}
            >
              BY {config.festival.creator}
            </div>
          )}
        </AbsoluteFill>
      )}

      {/* Smooth Cinema Fade to Black */}
      {endFade > 0.001 && (
        <AbsoluteFill style={{ backgroundColor: "#000", opacity: endFade, pointerEvents: "none" }} />
      )}
    </AbsoluteFill>
  );
};
