import { useId } from "react";

/** The console's own grounds, fixed: Light is drawn light in dark mode too. */
const TONES = {
  light: { frame: "#ebebeb", page: "#fafafa", line: "#dcdcdc", bar: "#c4c4c4", strong: "#8f8f8f" },
  dark: { frame: "#08090a", page: "#18191a", line: "#2c2e33", bar: "#3f4248", strong: "#7d828b" },
  /** The theme in use, for the pictures that are about shape. */
  current: {
    frame: "var(--shell)",
    page: "var(--content)",
    line: "var(--border)",
    bar: "var(--alpha-strong)",
    strong: "color-mix(in oklab, var(--foreground) 45%, transparent)",
  },
};

function Drawing({ tone, compact, flat }: { tone: keyof typeof TONES; compact: boolean; flat: boolean }) {
  const colors = TONES[tone];
  const rows = compact ? 7 : 4;
  const pitch = compact ? 7.5 : 13;
  return (
    <>
      <rect width="160" height="90" fill={colors.frame} />
      {Array.from({ length: compact ? 6 : 4 }, (_, i) => (
        <rect key={i} x="9" y={14 + i * (compact ? 8 : 12)} width={i === 0 ? 20 : 26} height="3.5" rx="1.75" fill={i === 0 ? colors.strong : colors.bar} />
      ))}
      {flat ? (
        <>
          <rect x="44" width="116" height="90" fill={colors.page} />
          <rect x="43.5" width="1" height="90" fill={colors.line} />
        </>
      ) : (
        <rect x="44.5" y="6.5" width="109" height="77" rx="7" fill={colors.page} stroke={colors.line} />
      )}
      <rect x="56" y="17" width="34" height="5" rx="2.5" fill={colors.strong} />
      {Array.from({ length: rows }, (_, i) => (
        <rect key={i} x="56" y={29 + i * pitch} width={[84, 70, 78, 58][i % 4]} height="4" rx="2" fill={colors.bar} />
      ))}
    </>
  );
}

/**
 * The console in miniature, for the appearance pickers. It is drawn from fixed
 * numbers, never from `--shell-*` or `--density`, or every option would show
 * the choice already made.
 */
export function ShellThumbnail({
  tone = "current",
  compact = false,
  flat = false,
}: {
  tone?: "light" | "dark" | "system" | "current";
  compact?: boolean;
  flat?: boolean;
}) {
  const half = useId();
  return (
    <svg viewBox="0 0 160 90" aria-hidden className="block h-auto w-full">
      <Drawing tone={tone === "system" ? "light" : tone} compact={compact} flat={flat} />
      {tone === "system" && (
        <>
          <clipPath id={half}>
            <path d="M104 0H160V90H56Z" />
          </clipPath>
          <g clipPath={`url(#${half})`}>
            <Drawing tone="dark" compact={compact} flat={flat} />
          </g>
        </>
      )}
    </svg>
  );
}
