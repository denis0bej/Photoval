import { useEffect, useRef, type MouseEvent } from "react";

const SPARK_EVENT = "photoval:like-spark";
const SPARK_COUNT = 10;
const SPARK_SIZE = 11;
const SPARK_RADIUS = 26;
const DURATION_MS = 420;
const EXTRA_SCALE = 1.0;
const SPARK_COLORS = ["#fb7185", "#fda4af", "#ffa500"];

interface Spark {
  x: number;
  y: number;
  angle: number;
  startTime: number;
  color: string;
}

/**
 * Trigger the radial like-button spark burst at the tap/click coordinates
 * (or the button center when activated via keyboard).
 */
export function triggerLikeSpark(e: MouseEvent<HTMLElement>): void {
  if (typeof window === "undefined") return;
  let x = e.clientX;
  let y = e.clientY;
  if (x === 0 && y === 0) {
    const rect = e.currentTarget.getBoundingClientRect();
    x = rect.left + rect.width / 2;
    y = rect.top + rect.height / 2;
  }
  window.dispatchEvent(new CustomEvent<{ x: number; y: number }>(SPARK_EVENT, { detail: { x, y } }));
}

/**
 * Fullscreen pointer-events-none canvas overlay rendering React Bits ClickSpark
 * bursts exclusively when triggered by like buttons via `triggerLikeSpark`.
 */
export function LikeSparkOverlay() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sparksRef = useRef<Spark[]>([]);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener("resize", resize);

    const draw = (timestamp: number) => {
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

      sparksRef.current = sparksRef.current.filter((spark) => {
        const elapsed = timestamp - spark.startTime;
        if (elapsed >= DURATION_MS) return false;

        const progress = elapsed / DURATION_MS;
        const eased = progress * (2 - progress);
        const distance = eased * SPARK_RADIUS * EXTRA_SCALE;
        const lineLength = SPARK_SIZE * (1 - eased);

        const x1 = spark.x + distance * Math.cos(spark.angle);
        const y1 = spark.y + distance * Math.sin(spark.angle);
        const x2 = spark.x + (distance + lineLength) * Math.cos(spark.angle);
        const y2 = spark.y + (distance + lineLength) * Math.sin(spark.angle);

        ctx.strokeStyle = spark.color;
        ctx.lineWidth = 2.2;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        return true;
      });

      if (sparksRef.current.length > 0) {
        rafRef.current = requestAnimationFrame(draw);
      } else {
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        rafRef.current = null;
      }
    };

    const onSpark = (ev: Event) => {
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
      const detail = (ev as CustomEvent<{ x: number; y: number }>).detail;
      if (!detail) return;
      const now = performance.now();
      for (let i = 0; i < SPARK_COUNT; i++) {
        sparksRef.current.push({
          x: detail.x,
          y: detail.y,
          angle: (2 * Math.PI * i) / SPARK_COUNT,
          startTime: now,
          color: SPARK_COLORS[i % SPARK_COLORS.length],
        });
      }
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(draw);
      }
    };

    window.addEventListener(SPARK_EVENT, onSpark);
    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener(SPARK_EVENT, onSpark);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  return <canvas ref={canvasRef} className="pointer-events-none fixed inset-0 z-[9999]" aria-hidden="true" />;
}
