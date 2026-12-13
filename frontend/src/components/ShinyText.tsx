import type { CSSProperties } from "react";
import "./ShinyText.css";

interface ShinyTextProps {
  text: string;
  disabled?: boolean;
  speed?: number;
  color?: string;
  shineColor?: string;
  className?: string;
}

/**
 * Animated metallic glint text inspired by React Bits ShinyText,
 * styled by default in metallic silver (`#cbd5e1`) with a slightly darker slate-gray glint (`#737d8c`).
 */
export function ShinyText({
  text,
  disabled = false,
  speed = 3,
  color = "#cbd5e1",
  shineColor = "#737d8c",
  className = "",
}: ShinyTextProps) {
  const style = {
    "--st-color": color,
    "--st-shine": shineColor,
    "--st-speed": `${speed}s`,
  } as CSSProperties;

  return (
    <span
      style={style}
      className={`shiny-text${disabled ? " shiny-text--disabled" : ""}${className ? ` ${className}` : ""}`}
    >
      {text}
    </span>
  );
}
