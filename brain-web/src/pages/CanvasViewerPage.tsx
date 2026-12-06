import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { slugify } from '@/lib/format';
import { Link, useRouter } from '@/lib/router';
import { useViewportZoomGuard } from '@/hooks/useViewportZoomGuard';
import type {
  CanvasSummary,
  JsonCanvasDocument,
  JsonCanvasEdge,
  JsonCanvasNode,
  JsonCanvasSide,
} from '@/types/brain';
import { DitherBackdrop, DitherSkeleton } from '@/components/DitherSurface';
import { UiButton, UiTooltip } from '@/components/ui';
import { IconFile, IconMaximize, IconMinus, IconPlus } from '@/components/Icons';

const PRESET_CANVAS_COLORS: Record<string, string> = {
  '1': '#dc2626',
  '2': '#ea580c',
  '3': '#d97706',
  '4': '#16a34a',
  '5': '#0891b2',
  '6': '#7c3aed',
};

const MIN_SCALE = 0.2;
const MAX_SCALE = 2.5;

function resolveCanvasColor(c?: string): string {
  if (!c) return 'var(--border-strong)';
  return PRESET_CANVAS_COLORS[c] || c;
}

function sideAnchor(node: JsonCanvasNode, side: JsonCanvasSide): { x: number; y: number } {
  switch (side) {
    case 'top':
      return { x: node.x + node.width / 2, y: node.y };
    case 'bottom':
      return { x: node.x + node.width / 2, y: node.y + node.height };
    case 'left':
      return { x: node.x, y: node.y + node.height / 2 };
    case 'right':
      return { x: node.x + node.width, y: node.y + node.height / 2 };
  }
}

function inferSide(from: JsonCanvasNode, to: JsonCanvasNode): [JsonCanvasSide, JsonCanvasSide] {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? ['right', 'left'] : ['left', 'right'];
  }
  return dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom'];
}

function bezierPath(
  from: { x: number; y: number },
  to: { x: number; y: number },
  fromSide: JsonCanvasSide,
  toSide: JsonCanvasSide,
): string {
  const dist = Math.max(40, Math.min(180, Math.hypot(to.x - from.x, to.y - from.y) * 0.4));
  const offset = (p: { x: number; y: number }, side: JsonCanvasSide) => {
    switch (side) {
      case 'top':
        return { x: p.x, y: p.y - dist };
      case 'bottom':
        return { x: p.x, y: p.y + dist };
      case 'left':
        return { x: p.x - dist, y: p.y };
      case 'right':
        return { x: p.x + dist, y: p.y };
    }
  };
  const c1 = offset(from, fromSide);
  const c2 = offset(to, toSide);
  return `M ${from.x} ${from.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${to.x} ${to.y}`;
}

export default function CanvasViewerPage({ slug }: { slug: string }) {
  const { auth, dataVersion } = useBrain();
  const { navigate } = useRouter();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [canvases, setCanvases] = useState<CanvasSummary[]>([]);
  const [doc, setDoc] = useState<JsonCanvasDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [cam, setCam] = useState({ x: 60, y: 60, scale: 0.9 });
  const panRef = useRef<{ x: number; y: number; camX: number; camY: number } | null>(null);

  const zoomAtPoint = useCallback((factor: number, clientX: number, clientY: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    setCam((prev) => {
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, prev.scale * factor));
      const worldX = (localX - prev.x) / prev.scale;
      const worldY = (localY - prev.y) / prev.scale;
      return {
        x: localX - worldX * nextScale,
        y: localY - worldY * nextScale,
        scale: nextScale,
      };
    });
  }, []);

  const zoomCenter = useCallback(
    (factor: number) => {
      const el = stageRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      zoomAtPoint(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
    },
    [zoomAtPoint],
  );

  const handlePan = useCallback((dx: number, dy: number) => {
    setCam((prev) => ({ ...prev, x: prev.x + dx, y: prev.y + dy }));
  }, []);

  useViewportZoomGuard(stageRef, {
    onZoom: zoomAtPoint,
    onPan: handlePan,
  });

  useEffect(() => {
    brainApi.listCanvases().then(setCanvases).catch(() => {});
  }, [auth.is_owner, dataVersion]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    brainApi
      .getCanvas(slug)
      .then((loaded) => {
        if (!cancelled) setDoc(loaded);
      })
      .catch((err) => {
        if (!cancelled) {
          setDoc(null);
          setError(err instanceof Error ? err.message : 'Canvas not found');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, auth.is_owner, dataVersion]);

  const bounds = useMemo(() => {
    const nodes = doc?.nodes ?? [];
    if (nodes.length === 0) return { minX: 0, minY: 0, maxX: 800, maxY: 600, w: 800, h: 600 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + n.height);
    }
    return {
      minX: minX - 40,
      minY: minY - 40,
      maxX: maxX + 40,
      maxY: maxY + 40,
      w: Math.max(200, maxX - minX + 80),
      h: Math.max(200, maxY - minY + 80),
    };
  }, [doc]);

  const fitToScreen = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const scale = Math.max(
      MIN_SCALE,
      Math.min(1.25, Math.min((rect.width - 80) / bounds.w, (rect.height - 80) / bounds.h)),
    );
    const x = (rect.width - bounds.w * scale) / 2 - bounds.minX * scale;
    const y = (rect.height - bounds.h * scale) / 2 - bounds.minY * scale;
    setCam({ x, y, scale });
  }, [bounds]);

  useEffect(() => {
    if (doc && doc.nodes.length > 0) {
      const id = window.requestAnimationFrame(fitToScreen);
      return () => window.cancelAnimationFrame(id);
    }
  }, [doc, fitToScreen]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, JsonCanvasNode>();
    for (const n of doc?.nodes ?? []) m.set(n.id, n);
    return m;
  }, [doc]);

  const groups = useMemo(() => (doc?.nodes ?? []).filter((n) => n.type === 'group'), [doc]);
  const cards = useMemo(() => (doc?.nodes ?? []).filter((n) => n.type !== 'group'), [doc]);
  const zoomPct = Math.round(cam.scale * 100);

  const renderEdge = (edge: JsonCanvasEdge) => {
    const fromNode = nodeMap.get(edge.fromNode);
    const toNode = nodeMap.get(edge.toNode);
    if (!fromNode || !toNode) return null;
    const [autoFrom, autoTo] = inferSide(fromNode, toNode);
    const fromSide = edge.fromSide ?? autoFrom;
    const toSide = edge.toSide ?? autoTo;
    const p1 = sideAnchor(fromNode, fromSide);
    const p2 = sideAnchor(toNode, toSide);
    const d = bezierPath(p1, p2, fromSide, toSide);
    const midX = (p1.x + p2.x) / 2;
    const midY = (p1.y + p2.y) / 2;
    const stroke = edge.color ? resolveCanvasColor(edge.color) : 'var(--border-strong)';

    return (
      <g key={edge.id}>
        <path
          d={d}
          fill="none"
          stroke={stroke}
          strokeWidth={2}
          markerEnd={edge.toEnd === 'none' ? undefined : 'url(#canvas-arrow)'}
        />
        {edge.label && (
          <g transform={`translate(${midX}, ${midY})`}>
            <rect
              x={-edge.label.length * 3.8 - 8}
              y={-11}
              width={edge.label.length * 7.6 + 16}
              height={22}
              rx={4}
              fill="var(--surface)"
              stroke="var(--border)"
            />
            <text
              textAnchor="middle"
              dy="0.34em"
              fontSize={11}
              fontFamily="var(--font-mono)"
              fill="var(--ink-2)"
            >
              {edge.label}
            </text>
          </g>
        )}
      </g>
    );
  };

  return (
    <div className="stage-page">
      <div className="stage-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <strong style={{ fontSize: 14 }}>{doc?.title || slug}</strong>
          <span className="pill">JSON Canvas 1.0</span>
          {doc && (
            <span className="pill tabular">
              {doc.nodes.length} nodes · {doc.edges.length} edges
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {canvases.length > 0 && (
            <select
              className="input-field"
              style={{ width: 210, height: 28, padding: '0 8px', fontSize: 12 }}
              value={slug}
              onChange={(e) => navigate(`/canvas/${encodeURIComponent(e.target.value)}`)}
              aria-label="Select canvas file"
            >
              {canvases.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.title}
                </option>
              ))}
            </select>
          )}

          <div className="zoom-toolbar" role="group" aria-label="Canvas zoom controls">
            <UiTooltip label="Zoom out">
              <UiButton
                size="sm"
                className="zoom-tool-btn"
                onClick={() => zoomCenter(0.84)}
                aria-label="Zoom out"
              >
                <IconMinus size={12} />
              </UiButton>
            </UiTooltip>
            <span className="zoom-pct mono tabular" data-zoom-pct={zoomPct}>
              {zoomPct}%
            </span>
            <UiTooltip label="Zoom in">
              <UiButton
                size="sm"
                className="zoom-tool-btn"
                onClick={() => zoomCenter(1.2)}
                aria-label="Zoom in"
              >
                <IconPlus size={12} />
              </UiButton>
            </UiTooltip>
            <UiTooltip label="Fit canvas to viewport">
              <UiButton size="sm" className="zoom-tool-btn" onClick={fitToScreen}>
                <IconMaximize size={12} />
                <span>Fit</span>
              </UiButton>
            </UiTooltip>
          </div>
        </div>
      </div>

      <div
        ref={stageRef}
        className="stage-canvas-wrap stage-viewport-guard"
        style={{ cursor: 'grab' }}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('a, button')) return;
          panRef.current = { x: e.clientX, y: e.clientY, camX: cam.x, camY: cam.y };
        }}
        onPointerMove={(e) => {
          if (!panRef.current) return;
          setCam((c) => ({
            ...c,
            x: panRef.current!.camX + (e.clientX - panRef.current!.x),
            y: panRef.current!.camY + (e.clientY - panRef.current!.y),
          }));
        }}
        onPointerUp={() => {
          panRef.current = null;
        }}
        onPointerLeave={() => {
          panRef.current = null;
        }}
      >
        <DitherBackdrop level={0.07} cell={4} />

        {loading && !doc ? (
          <div className="empty-state" style={{ position: 'relative', zIndex: 2, maxWidth: 340, margin: '48px auto' }}>
            <DitherSkeleton height={14} width="65%" />
            <div style={{ height: 10 }} />
            <DitherSkeleton height={10} width="85%" />
          </div>
        ) : error ? (
          <div className="empty-state" style={{ position: 'relative', zIndex: 2 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Unable to load canvas</div>
            <div style={{ fontSize: 13 }}>{error}</div>
          </div>
        ) : (
          doc && (
            <div
              className="stage-interactive-surface"
              style={{
                position: 'absolute',
                inset: 0,
                zIndex: 1,
                transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.scale})`,
                transformOrigin: '0 0',
              }}
            >
              {groups.map((g) => {
                const border = resolveCanvasColor(g.color);
                return (
                  <div
                    key={g.id}
                    style={{
                      position: 'absolute',
                      left: g.x,
                      top: g.y,
                      width: g.width,
                      height: g.height,
                      borderRadius: 8,
                      border: `1.5px solid ${border}`,
                      background: 'color-mix(in srgb, var(--surface) 72%, transparent)',
                    }}
                  >
                    {g.label && (
                      <div
                        className="mono"
                        style={{
                          position: 'absolute',
                          top: -24,
                          left: 2,
                          fontSize: 12,
                          fontWeight: 600,
                          color: border,
                        }}
                      >
                        {g.label}
                      </div>
                    )}
                  </div>
                );
              })}

              <svg
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  overflow: 'visible',
                  pointerEvents: 'none',
                }}
                width={1}
                height={1}
              >
                <defs>
                  <marker
                    id="canvas-arrow"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--border-strong)" />
                  </marker>
                </defs>
                {doc.edges.map(renderEdge)}
              </svg>

              {cards.map((node) => {
                const accent = resolveCanvasColor(node.color);
                const fileSlug =
                  node.slug ||
                  (node.file ? slugify(node.file.split('/').pop() || node.file) : '');
                return (
                  <div
                    key={node.id}
                    style={{
                      position: 'absolute',
                      left: node.x,
                      top: node.y,
                      width: node.width,
                      height: node.height,
                      background: 'var(--surface)',
                      border: '1px solid var(--border-strong)',
                      borderTop: `3px solid ${accent}`,
                      borderRadius: 6,
                      padding: '10px 12px',
                      overflow: 'hidden',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      boxShadow: 'var(--shadow-card)',
                    }}
                  >
                    {node.type === 'file' ? (
                      <>
                        <div
                          className="mono"
                          style={{
                            fontSize: 10.5,
                            color: 'var(--ink-3)',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                          }}
                        >
                          <IconFile size={11} />
                          <span>FILE NODE</span>
                        </div>
                        <Link
                          to={`/n/${encodeURIComponent(fileSlug)}`}
                          style={{
                            fontWeight: 600,
                            fontSize: 13.5,
                            color: 'var(--ink)',
                            textDecoration: 'underline',
                            textDecorationColor: 'var(--border-strong)',
                          }}
                        >
                          {(node.file || '').split('/').pop()?.replace(/\.md$/i, '') || node.id}
                        </Link>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                          {node.file}
                        </div>
                      </>
                    ) : node.type === 'link' ? (
                      <>
                        <div className="mono" style={{ fontSize: 10.5, color: 'var(--ink-3)' }}>
                          EXTERNAL LINK
                        </div>
                        <a
                          href={node.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ fontWeight: 600, color: 'var(--accent)', fontSize: 13 }}
                        >
                          {node.label || node.url}
                        </a>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                          {node.url}
                        </div>
                      </>
                    ) : (
                      <div style={{ fontSize: 13, lineHeight: 1.45, whiteSpace: 'pre-wrap' }}>
                        {node.text || node.label || ''}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        )}

        {doc && doc.nodes.length > 0 && (
          <div
            className="stage-overlay-card"
            style={{ bottom: 14, right: 14, width: 176, height: 118, padding: 6, zIndex: 5 }}
            aria-label="Canvas minimap"
          >
            <svg
              viewBox={`${bounds.minX} ${bounds.minY} ${bounds.w} ${bounds.h}`}
              style={{ width: '100%', height: '100%', display: 'block' }}
            >
              {doc.nodes.map((n) => (
                <rect
                  key={`mm-${n.id}`}
                  x={n.x}
                  y={n.y}
                  width={n.width}
                  height={n.height}
                  rx={4}
                  fill={n.type === 'group' ? 'transparent' : resolveCanvasColor(n.color)}
                  stroke={resolveCanvasColor(n.color)}
                  strokeWidth={Math.max(4, bounds.w / 140)}
                  opacity={n.type === 'group' ? 0.5 : 0.85}
                />
              ))}
            </svg>
          </div>
        )}
      </div>
    </div>
  );
}
