import React, { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';

export function ShimmerBlock({
  width = '100%',
  height = 14,
  radius = 4,
  className,
  style,
}: {
  width?: number | string;
  height?: number | string;
  radius?: number | string;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <span
      className={cn('editorial-shimmer', className)}
      aria-hidden="true"
      style={{
        width: typeof width === 'number' ? `${width}px` : width,
        height: typeof height === 'number' ? `${height}px` : height,
        borderRadius: typeof radius === 'number' ? `${radius}px` : radius,
        ...style,
      }}
    />
  );
}

export function NoteReaderSkeleton({ showRail = true }: { showRail?: boolean }) {
  return (
    <div
      className={showRail ? 'note-layout skel-region' : 'skel-region'}
      role="status"
      aria-busy="true"
      aria-label="Loading note"
      data-skeleton="note-reader"
    >
      <article style={{ minWidth: 0 }}>
        <header className="note-header">
          <div className="note-toolbar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <ShimmerBlock width={9} height={9} radius="50%" />
              <ShimmerBlock width={140} height={13} />
              <ShimmerBlock width={110} height={12} />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <ShimmerBlock width={68} height={26} radius={5} />
              <ShimmerBlock width={86} height={26} radius={5} />
              <ShimmerBlock width={62} height={26} radius={5} />
            </div>
          </div>

          <ShimmerBlock width="68%" height={34} radius={6} style={{ marginTop: 12, marginBottom: 14 }} />

          <div className="note-props">
            <ShimmerBlock width={64} height={22} radius={999} />
            <ShimmerBlock width={82} height={22} radius={999} />
            <ShimmerBlock width={114} height={22} radius={999} />
            <ShimmerBlock width={76} height={22} radius={999} />
            <ShimmerBlock width={96} height={22} radius={999} />
          </div>
        </header>

        <div className="skel-prose-body">
          <div className="skel-prose-para">
            <ShimmerBlock width="96%" height={15} />
            <ShimmerBlock width="92%" height={15} />
            <ShimmerBlock width="84%" height={15} />
            <ShimmerBlock width="62%" height={15} />
          </div>

          <ShimmerBlock width="42%" height={22} radius={5} style={{ marginTop: 24, marginBottom: 12 }} />

          <div className="skel-prose-para">
            <ShimmerBlock width="98%" height={15} />
            <ShimmerBlock width="90%" height={15} />
            <ShimmerBlock width="94%" height={15} />
            <ShimmerBlock width="73%" height={15} />
          </div>

          <div className="skel-prose-callout">
            <ShimmerBlock width="36%" height={13} />
            <ShimmerBlock width="88%" height={14} />
            <ShimmerBlock width="74%" height={14} />
          </div>

          <div className="skel-prose-para">
            <ShimmerBlock width="95%" height={15} />
            <ShimmerBlock width="86%" height={15} />
            <ShimmerBlock width="54%" height={15} />
          </div>
        </div>
      </article>

      {showRail && (
        <aside className="note-rail" aria-hidden="true">
          <div className="rail-card">
            <div className="rail-card-head">
              <ShimmerBlock width={96} height={12} />
              <ShimmerBlock width={38} height={12} />
            </div>
            <div className="rail-card-body">
              <ShimmerBlock width="100%" height={144} radius={6} />
            </div>
          </div>

          <div className="rail-card">
            <div className="rail-card-head">
              <ShimmerBlock width={108} height={12} />
              <ShimmerBlock width={20} height={12} />
            </div>
            <div className="rail-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <ShimmerBlock width="78%" height={12} />
              <ShimmerBlock width="64%" height={12} style={{ marginLeft: 12 }} />
              <ShimmerBlock width="82%" height={12} />
              <ShimmerBlock width="58%" height={12} style={{ marginLeft: 12 }} />
            </div>
          </div>

          <div className="rail-card">
            <div className="rail-card-head">
              <ShimmerBlock width={72} height={12} />
              <ShimmerBlock width={18} height={12} />
            </div>
            <div className="rail-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <ShimmerBlock width="76%" height={13} />
                <ShimmerBlock width="52%" height={11} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <ShimmerBlock width="84%" height={13} />
                <ShimmerBlock width="46%" height={11} />
              </div>
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}

export function ChildListSkeleton({ rows = 8 }: { rows?: number }) {
  const widths = [
    ['72%', '88%', '46%'],
    ['64%', '82%', '54%'],
    ['80%', '74%', '42%'],
    ['58%', '90%', '50%'],
    ['76%', '68%', '48%'],
    ['68%', '84%', '40%'],
    ['84%', '76%', '52%'],
    ['62%', '80%', '44%'],
  ];

  return (
    <div
      className="skel-child-list"
      role="status"
      aria-busy="true"
      aria-label="Loading files"
      data-skeleton="child-list"
    >
      {Array.from({ length: rows }).map((_, i) => {
        const [w1, w2, w3] = widths[i % widths.length];
        return (
          <div key={i} className="skel-child-row">
            <div className="skel-child-line1">
              <ShimmerBlock width={12} height={12} radius={3} />
              <ShimmerBlock width={w1} height={13} />
            </div>
            <ShimmerBlock width={w2} height={11} />
            <div className="skel-child-meta">
              <ShimmerBlock width={w3} height={10} />
              <ShimmerBlock width={34} height={10} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function MillerColumnsSkeleton({ columns = 3 }: { columns?: number }) {
  const rowCounts = [9, 7, 6];
  const rowWidths = ['68%', '82%', '56%', '74%', '64%', '78%', '60%', '70%', '52%'];

  return (
    <div
      className="skel-miller-wrap"
      role="status"
      aria-busy="true"
      aria-label="Loading Miller Columns"
      data-skeleton="miller-columns"
    >
      {Array.from({ length: columns }).map((_, colIdx) => (
        <div key={colIdx} className="miller-col skel-miller-col">
          <div className="miller-col-head">
            <div className="miller-col-title-wrap">
              <ShimmerBlock width={colIdx === 0 ? 78 : 104} height={13} />
              <ShimmerBlock width={24} height={16} radius={999} />
            </div>
            <ShimmerBlock width={72} height={22} radius={4} />
          </div>
          <div className="skel-miller-rows">
            {Array.from({ length: rowCounts[colIdx % rowCounts.length] }).map((__, rIdx) => (
              <div key={rIdx} className="skel-miller-row">
                <ShimmerBlock width={13} height={13} radius={3} />
                <ShimmerBlock width={rowWidths[(rIdx + colIdx * 2) % rowWidths.length]} height={12.5} />
                <ShimmerBlock width={24} height={10} style={{ marginLeft: 'auto' }} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <div
      className="skel-dashboard"
      role="status"
      aria-busy="true"
      aria-label="Loading dashboard"
      data-skeleton="dashboard"
    >
      <div className="grid-stats">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="stat-card skel-stat-card">
            <ShimmerBlock width={84} height={11} />
            <ShimmerBlock width={52} height={28} radius={5} style={{ margin: '6px 0' }} />
            <ShimmerBlock width="76%" height={11} />
          </div>
        ))}
      </div>

      <div className="panel" style={{ marginBottom: 24 }}>
        <div className="panel-head">
          <ShimmerBlock width={168} height={14} />
          <ShimmerBlock width={94} height={24} radius={5} />
        </div>
        <div className="skel-device-grid">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="skel-device-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <ShimmerBlock width={116} height={13} />
                <ShimmerBlock width={56} height={18} radius={999} />
              </div>
              <ShimmerBlock width="100%" height={7} radius={3} />
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <ShimmerBlock width={82} height={10} />
                <ShimmerBlock width={48} height={10} />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <ShimmerBlock width={132} height={14} />
          <ShimmerBlock width={64} height={11} />
        </div>
        <div className="skel-studio-rows">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="skel-note-list-row">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <ShimmerBlock width={8} height={8} radius="50%" />
                  <ShimmerBlock width={`${52 + ((i * 11) % 30)}%`} height={14} />
                </div>
                <ShimmerBlock width={`${64 + ((i * 7) % 24)}%`} height={12} style={{ marginLeft: 16 }} />
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <ShimmerBlock width={72} height={20} radius={999} />
                <ShimmerBlock width={54} height={20} radius={999} />
                <ShimmerBlock width={46} height={11} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function StudioListSkeleton({
  rows = 5,
  withHeader = false,
}: {
  rows?: number;
  withHeader?: boolean;
}) {
  return (
    <div
      className={withHeader ? 'page-wrap skel-studio-page' : 'panel skel-studio-panel'}
      role="status"
      aria-busy="true"
      aria-label="Loading studio list"
      data-skeleton="studio-list"
    >
      {withHeader && (
        <div className="page-header" style={{ marginBottom: 18 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
            <ShimmerBlock width={190} height={11} />
            <ShimmerBlock width={260} height={28} radius={5} />
            <ShimmerBlock width="62%" height={14} />
          </div>
        </div>
      )}
      <div className={withHeader ? 'panel' : undefined}>
        <div className="panel-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <ShimmerBlock width={16} height={16} radius={4} />
            <ShimmerBlock width={180} height={14} />
          </div>
          <ShimmerBlock width={76} height={20} radius={999} />
        </div>
        <div className="skel-studio-rows">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="skel-studio-row">
              <ShimmerBlock width={16} height={16} radius={4} style={{ marginTop: 2 }} />
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <ShimmerBlock width={`${36 + ((i * 13) % 34)}%`} height={14} />
                  <ShimmerBlock width={68} height={18} radius={999} />
                </div>
                <ShimmerBlock width={`${56 + ((i * 9) % 28)}%`} height={11} />
                <ShimmerBlock width={`${42 + ((i * 11) % 26)}%`} height={10} />
              </div>
              <ShimmerBlock width={72} height={26} radius={5} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function StageCanvasLoader({
  variant = 'graph',
  label = 'Hydrating spatial viewport…',
  subtitle = 'Computing node geometry & layout',
}: {
  variant?: 'graph' | 'tree' | 'canvas';
  label?: string;
  subtitle?: string;
}) {
  return (
    <div
      className="stage-loader"
      role="status"
      aria-busy="true"
      aria-label={label}
      data-loader="stage-canvas"
      data-loader-variant={variant}
    >
      <div className="stage-loader-card">
        <svg
          className="stage-loader-svg"
          width="116"
          height="76"
          viewBox="0 0 116 76"
          fill="none"
          aria-hidden="true"
        >
          {variant === 'tree' ? (
            <>
              <path
                className="stage-loader-edge"
                d="M18 38 C36 38, 38 18, 58 18 M18 38 C36 38, 38 58, 58 58 M58 18 C76 18, 78 12, 98 12 M58 18 C76 18, 78 30, 98 30 M58 58 C76 58, 78 50, 98 50 M58 58 C76 58, 78 66, 98 66"
                stroke="var(--border-strong)"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
              <circle className="stage-loader-node n1" cx="18" cy="38" r="5" />
              <circle className="stage-loader-node n2" cx="58" cy="18" r="4.5" />
              <circle className="stage-loader-node n3" cx="58" cy="58" r="4.5" />
              <circle className="stage-loader-node n4" cx="98" cy="12" r="3.5" />
              <circle className="stage-loader-node n5" cx="98" cy="30" r="3.5" />
              <circle className="stage-loader-node n4" cx="98" cy="50" r="3.5" />
              <circle className="stage-loader-node n5" cx="98" cy="66" r="3.5" />
            </>
          ) : variant === 'canvas' ? (
            <>
              <path
                className="stage-loader-edge"
                d="M44 24 H70 M30 34 V52 H46 M84 34 V52 H70"
                stroke="var(--border-strong)"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
              <rect className="stage-loader-rect n1" x="12" y="14" width="32" height="20" rx="3.5" />
              <rect className="stage-loader-rect n2" x="70" y="14" width="32" height="20" rx="3.5" />
              <rect className="stage-loader-rect n3" x="46" y="42" width="24" height="20" rx="3.5" />
            </>
          ) : (
            <>
              <path
                className="stage-loader-edge"
                d="M24 48 L54 20 L92 30 L76 58 L24 48 M54 20 L76 58 M24 48 L56 42 L92 30"
                stroke="var(--border-strong)"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
              <circle className="stage-loader-node n1" cx="24" cy="48" r="4.5" />
              <circle className="stage-loader-node n2" cx="54" cy="20" r="5" />
              <circle className="stage-loader-node n3" cx="92" cy="30" r="4.5" />
              <circle className="stage-loader-node n4" cx="76" cy="58" r="4" />
              <circle className="stage-loader-node n5" cx="56" cy="42" r="3.8" />
            </>
          )}
        </svg>
        <div className="stage-loader-title">{label}</div>
        <div className="stage-loader-sub mono">{subtitle}</div>
      </div>
    </div>
  );
}

const SCAN_PHASES_BASE = [
  { label: 'Walking vault…', pct: 28 },
  { label: 'Hashing duplicates…', pct: 62 },
  { label: 'Checking backlinks…', pct: 88 },
];

const SCAN_PHASES_JEV = [
  { label: 'Walking vault…', pct: 22 },
  { label: 'Hashing duplicates…', pct: 48 },
  { label: 'Checking backlinks…', pct: 72 },
  { label: 'Scoring with Jev AI…', pct: 92 },
];

const TRASH_PHASES = [
  { label: 'Moving items to Trash Bin…', pct: 38 },
  { label: 'Updating SQLite index…', pct: 74 },
  { label: 'Syncing device deltas…', pct: 94 },
];

export function HygieneScanProgress({
  mode = 'scan',
  includeJev = false,
  itemCount,
}: {
  mode?: 'scan' | 'trash';
  includeJev?: boolean;
  itemCount?: number;
}) {
  const phases =
    mode === 'trash' ? TRASH_PHASES : includeJev ? SCAN_PHASES_JEV : SCAN_PHASES_BASE;
  const [phaseIdx, setPhaseIdx] = useState(0);

  useEffect(() => {
    setPhaseIdx(0);
    const interval = window.setInterval(() => {
      setPhaseIdx((prev) => (prev < phases.length - 1 ? prev + 1 : prev));
    }, mode === 'trash' ? 520 : 880);
    return () => window.clearInterval(interval);
  }, [mode, includeJev, phases.length]);

  const activePhase = phases[phaseIdx] ?? phases[phases.length - 1];

  return (
    <div
      className="panel hygiene-progress-panel"
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-hygiene-progress={mode}
    >
      <div className="hygiene-progress-head">
        <div className="hygiene-progress-title">
          <span className="hygiene-progress-dot" aria-hidden="true" />
          <span>{activePhase.label}</span>
          {mode === 'trash' && itemCount != null && itemCount > 0 && (
            <span className="mono tabular" style={{ color: 'var(--ink-3)', fontWeight: 500 }}>
              ({itemCount} item{itemCount === 1 ? '' : 's'})
            </span>
          )}
        </div>
        <span className="mono tabular hygiene-progress-pct">{activePhase.pct}%</span>
      </div>

      <div className="hygiene-progress-track" aria-hidden="true">
        <div
          className="hygiene-progress-fill"
          style={{ transform: `scaleX(${activePhase.pct / 100})` }}
        />
      </div>

      <div className="hygiene-progress-steps mono">
        {phases.map((step, i) => (
          <span
            key={step.label}
            className={cn(
              'hygiene-progress-step',
              i < phaseIdx && 'is-done',
              i === phaseIdx && 'is-active',
            )}
          >
            {step.label.replace(/…$/, '')}
          </span>
        ))}
      </div>
    </div>
  );
}
