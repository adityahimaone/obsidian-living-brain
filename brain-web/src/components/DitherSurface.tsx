import type { CSSProperties } from 'react';
import { DitherShader, ditherMaskStyle } from '@/lib/dither';
import type { DitherColor, DitherMatrix, DitherPalette } from '@/lib/dither';
import { cn } from '@/lib/utils';

/**
 * Editorial atmospheric field: radial-anchored warm noise contour
 * driven by Bayer 8x8 ordered dithering with slow organic drift.
 */
const ATMOSPHERE_FIELD = `
float field(vec2 uv, vec2 res, float t) {
  float aspect = res.x / max(res.y, 1.0);
  vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - 0.5);
  vec2 c = vec2((anchor.x - 0.5) * aspect, 0.5 - anchor.y);
  float dist = length(p - c);
  float wave = fbm(p * scale + vec2(t * 0.032, -t * 0.022));
  float ridge = smoothstep(0.25, 0.88, wave);
  float glow = exp(-dist * falloff);
  float tone = mix(baseTone, peakTone, clamp(glow * 0.72 + ridge * 0.36, 0.0, 1.0));
  return clamp(tone, 0.0, 1.0);
}
`;

export interface DitherAtmosphereProps {
  variant?: 'lock' | 'hero';
  className?: string;
  style?: CSSProperties;
}

/**
 * Animated WebGL ordered-dither surface for the Lock Screen and Owner Dashboard Hero.
 * Automatically updates live on light/dark theme switch via --dither-paper / --dither-accent / --dither-muted,
 * pauses offscreen via IntersectionObserver, and freezes to a crisp still frame under prefers-reduced-motion.
 */
export function DitherAtmosphere({
  variant = 'lock',
  className,
  style,
}: DitherAtmosphereProps) {
  const isLock = variant === 'lock';
  const palette: DitherPalette = isLock
    ? ['--dither-paper', '--dither-muted', '--dither-accent']
    : ['--dither-paper', '--dither-muted', '--dither-accent'];

  const fallbackGradient = isLock
    ? 'radial-gradient(ellipse 80% 70% at 50% 35%, color-mix(in srgb, var(--accent) 14%, var(--bg)) 0%, var(--bg) 72%)'
    : 'linear-gradient(125deg, color-mix(in srgb, var(--accent) 10%, var(--surface)) 0%, var(--surface) 64%)';

  return (
    <DitherShader
      field={ATMOSPHERE_FIELD}
      matrix="bayer8"
      cell={isLock ? 3 : 3}
      fps={24}
      levels={3}
      stillTime={isLock ? 1.8 : 2.6}
      palette={palette}
      uniforms={
        isLock
          ? {
              anchor: [0.5, 0.32],
              scale: 1.45,
              falloff: 1.55,
              baseTone: 0.04,
              peakTone: 0.44,
            }
          : {
              anchor: [0.88, 0.25],
              scale: 1.9,
              falloff: 1.75,
              baseTone: 0.02,
              peakTone: 0.36,
            }
      }
      className={cn('dither-atmosphere', `dither-atmosphere-${variant}`, className)}
      style={style}
      fallback={
        <div
          className="dither-shader-fallback-fill"
          style={{ background: fallbackGradient }}
        />
      }
    />
  );
}

/**
 * Subtle low-contrast static ordered-dither backdrop for Graph View & JSON Canvas empty canvas areas.
 * Zero WebGL overhead — pure SVG data-URI mask over theme tokens.
 */
export function DitherBackdrop({
  level = 0.08,
  cell = 4,
  matrix = 'bayer8',
  className,
}: {
  level?: number;
  cell?: number;
  matrix?: DitherMatrix;
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn('dither-backdrop', className)}
      style={{
        backgroundColor: 'var(--dither-ink)',
        opacity: 0.14,
        ...ditherMaskStyle(level, { matrix, cell }),
      }}
    />
  );
}

export type DitherTone = 'accent' | 'ok' | 'warn' | 'danger' | 'muted';

const TONE_COLOR: Record<DitherTone, DitherColor> = {
  accent: '--dither-accent',
  ok: '--dither-color-green',
  warn: '--dither-color-orange',
  danger: '--dither-color-red',
  muted: '--dither-color-grey',
};

/**
 * Ordered-dither progress bar for Per-Device Sync cards (100%, 80%, etc.).
 * Uses Bayer 4x4 CSS mask on the fill edge and subtle dithered track texture.
 */
export function DitherProgressBar({
  value,
  tone = 'accent',
  compact = false,
  label,
}: {
  value: number;
  tone?: DitherTone;
  compact?: boolean;
  label?: string;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  const fillColor = `var(${TONE_COLOR[tone]})`;
  const cell = compact ? 2 : 3;

  return (
    <div
      className={cn('dither-progress-track', compact && 'dither-progress-compact')}
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
    >
      <div
        aria-hidden="true"
        className="dither-progress-track-dots"
        style={{
          backgroundColor: 'var(--dither-ink)',
          ...ditherMaskStyle(0.14, { matrix: 'bayer4', cell }),
        }}
      />
      <div
        className="dither-progress-fill"
        style={{
          transform: `scaleX(${clamped / 100})`,
          backgroundColor: fillColor,
        }}
      >
        <div
          aria-hidden="true"
          className="dither-progress-fill-grain"
          style={{
            backgroundColor: 'var(--dither-paper)',
            ...ditherMaskStyle(clamped >= 100 ? 0.12 : 0.24, { matrix: 'bayer4', cell }),
          }}
        />
      </div>
    </div>
  );
}

/**
 * Ordered-dither loading skeleton — replaces flat gray boxes with crisp Bayer-textured placeholders.
 */
export function DitherSkeleton({
  height = 16,
  width = '100%',
  radius = 'var(--radius-sm)',
  className,
}: {
  height?: number | string;
  width?: number | string;
  radius?: string;
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn('dither-skeleton', className)}
      style={{
        height,
        width,
        borderRadius: radius,
      }}
    >
      <div
        className="dither-skeleton-dots"
        style={{
          backgroundColor: 'var(--dither-ink)',
          ...ditherMaskStyle(0.22, { matrix: 'bayer8', cell: 3 }),
        }}
      />
    </div>
  );
}
