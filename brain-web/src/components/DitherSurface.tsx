import type { CSSProperties } from 'react';
import { DitherShader, ditherMaskStyle } from '@/lib/dither';
import type { DitherColor, DitherPalette } from '@/lib/dither';
import { cn } from '@/lib/utils';

/**
 * Editorial atmospheric field: radial-anchored warm noise contour
 * driven by Bayer 8x8 ordered dithering with slow organic drift.
 * Used exclusively on the Lock Screen atmospheric backdrop.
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
  variant?: 'lock';
  className?: string;
  style?: CSSProperties;
}

/**
 * Animated WebGL ordered-dither surface reserved strictly for the Lock Screen backdrop.
 * Automatically updates live on light/dark theme switch via --dither-paper / --dither-accent / --dither-muted,
 * pauses offscreen via IntersectionObserver, and freezes to a crisp still frame under prefers-reduced-motion.
 */
export function DitherAtmosphere({
  variant = 'lock',
  className,
  style,
}: DitherAtmosphereProps) {
  const palette: DitherPalette = ['--dither-paper', '--dither-muted', '--dither-accent'];

  return (
    <DitherShader
      field={ATMOSPHERE_FIELD}
      matrix="bayer8"
      cell={3}
      fps={24}
      levels={3}
      stillTime={1.8}
      palette={palette}
      uniforms={{
        anchor: [0.5, 0.32],
        scale: 1.45,
        falloff: 1.55,
        baseTone: 0.04,
        peakTone: 0.44,
      }}
      className={cn('dither-atmosphere', `dither-atmosphere-${variant}`, className)}
      style={style}
      fallback={
        <div
          className="dither-shader-fallback-fill"
          style={{ background: 'var(--bg)' }}
        />
      }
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
 * Clean solid loading skeleton placeholder (no dot/pattern texture).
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
    />
  );
}
