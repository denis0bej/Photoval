import React from "react";
import { Composition } from "remotion";
import { SAMPLE_EDIT_CONFIG } from "./sampleConfig";
import { CinemaRecap } from "./templates/CinemaRecap";
import { KineticHype } from "./templates/KineticHype";
import { RenderInputProps, RenderInputPropsSchema } from "./types/editConfig";

const FestivalEditRouter: React.FC<RenderInputProps> = (props) => {
  switch (props.config.template) {
    case "kinetic_hype":
      return <KineticHype {...props} />;
    case "cinema_recap":
    default:
      return <CinemaRecap {...props} />;
  }
};

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="FestivalEdit"
      component={FestivalEditRouter}
      schema={RenderInputPropsSchema}
      width={1080}
      height={1920}
      fps={30}
      durationInFrames={120}
      defaultProps={{
        config: SAMPLE_EDIT_CONFIG,
        assetBaseUrl: "",
      }}
      calculateMetadata={({ props }: { props: RenderInputProps }) => {
        const cfg = props.config;
        const last = cfg.segments[cfg.segments.length - 1];
        const totalFrames = Math.max(1, last ? last.endFrame : Math.round(cfg.audio.durationSec * cfg.canvas.fps));
        return {
          durationInFrames: totalFrames,
          fps: cfg.canvas.fps,
          width: cfg.canvas.width,
          height: cfg.canvas.height,
        };
      }}
    />
  );
};
