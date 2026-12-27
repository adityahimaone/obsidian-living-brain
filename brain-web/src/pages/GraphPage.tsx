import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { colorForDomain } from '@/lib/format';
import { useRouter } from '@/lib/router';
import { useViewportZoomGuard } from '@/hooks/useViewportZoomGuard';
import type { GraphEdge, GraphNode } from '@/types/brain';
import { StageCanvasLoader } from '@/components/Skeletons';
import { UiButton, UiTooltip } from '@/components/ui';
import { IconMaximize, IconMinus, IconPlus } from '@/components/Icons';

interface SimNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  colorResolved: string;
}

const MIN_SCALE = 0.25;
const MAX_SCALE = 3.5;

const isSkill = (n: GraphNode) =>
  n.note_type === 'skill' || (n.tree_path ?? '').startsWith('skills');

export default function GraphPage() {
  const { auth, theme, dataVersion } = useBrain();
  const { navigate } = useRouter();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [rawNodes, setRawNodes] = useState<GraphNode[]>([]);
  const [rawEdges, setRawEdges] = useState<GraphEdge[]>([]);
  const [loading, setLoading] = useState(true);
  const [authorFilter, setAuthorFilter] = useState<'all' | 'human' | 'agent'>('all');
  const [showSkills, setShowSkills] = useState(false);
  const [showUnlinked, setShowUnlinked] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [hoveredNode, setHoveredNode] = useState<GraphNode | null>(null);
  const [zoomPct, setZoomPct] = useState(100);

  // Camera & interactive simulation refs (mutated at 60 FPS without React re-renders)
  const simNodesRef = useRef<SimNode[]>([]);
  const camRef = useRef({ x: 0, y: 0, scale: 1 });
  const hoverIdRef = useRef<string | null>(null);
  const dragNodeRef = useRef<SimNode | null>(null);
  const panStartRef = useRef<{ x: number; y: number; camX: number; camY: number } | null>(null);
  const didMoveRef = useRef(false);

  const zoomAtPoint = useCallback((factor: number, clientX: number, clientY: number) => {
    const el = canvasRef.current ?? stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cam = camRef.current;
    const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, cam.scale * factor));
    const localX = clientX - rect.left - rect.width / 2;
    const localY = clientY - rect.top - rect.height / 2;
    const wx = (localX - cam.x) / cam.scale;
    const wy = (localY - cam.y) / cam.scale;
    cam.x = localX - wx * nextScale;
    cam.y = localY - wy * nextScale;
    cam.scale = nextScale;
    setZoomPct(Math.round(nextScale * 100));
  }, []);

  const zoomCenter = useCallback(
    (factor: number) => {
      const el = canvasRef.current ?? stageRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      zoomAtPoint(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
    },
    [zoomAtPoint],
  );

  const handlePan = useCallback((dx: number, dy: number) => {
    camRef.current.x += dx;
    camRef.current.y += dy;
  }, []);

  useViewportZoomGuard(stageRef, {
    onZoom: zoomAtPoint,
    onPan: handlePan,
  });

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    brainApi
      .getGraph()
      .then((res) => {
        if (!cancelled) {
          setRawNodes(res.nodes);
          setRawEdges(res.edges);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [auth.is_owner, dataVersion]);

  const filtered = useMemo(() => {
    const wanted = rawNodes.filter((n) => {
      if (!showSkills && isSkill(n)) return false;
      if (authorFilter === 'human') return n.author_type !== 'agent';
      if (authorFilter === 'agent') return n.author_type === 'agent';
      return true;
    });
    const ids = new Set(wanted.map((n) => n.id));
    const edges = rawEdges.filter((e) => ids.has(e.source) && ids.has(e.target));
    const linked = new Set(edges.flatMap((e) => [e.source, e.target]));
    const nodes = showUnlinked ? wanted : wanted.filter((n) => linked.has(n.id));
    return { nodes, edges, unlinked: wanted.length - linked.size };
  }, [rawNodes, rawEdges, authorFilter, showSkills, showUnlinked]);

  const domainLegend = useMemo(() => {
    const map = new Map<string, { domain: string; color: string; count: number }>();
    for (const n of filtered.nodes) {
      const dom = n.domain || 'inbox';
      const existing = map.get(dom);
      if (existing) existing.count++;
      else map.set(dom, { domain: dom, color: colorForDomain(dom, n.color), count: 1 });
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [filtered.nodes]);

  const adjacency = useMemo(() => {
    const adj = new Map<string, Set<string>>();
    for (const n of filtered.nodes) adj.set(n.id, new Set([n.id]));
    for (const e of filtered.edges) {
      adj.get(e.source)?.add(e.target);
      adj.get(e.target)?.add(e.source);
    }
    return adj;
  }, [filtered]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const degreeMap = new Map<string, number>();
    for (const e of filtered.edges) {
      degreeMap.set(e.source, (degreeMap.get(e.source) ?? 0) + 1);
      degreeMap.set(e.target, (degreeMap.get(e.target) ?? 0) + 1);
    }

    const count = Math.max(1, filtered.nodes.length);
    const spread = Math.min(320, 75 + Math.sqrt(count) * 34);
    const simNodes: SimNode[] = filtered.nodes.map((n, i) => {
      const angle = (i / count) * Math.PI * 2;
      const deg = degreeMap.get(n.id) ?? 0;
      return {
        ...n,
        x: Math.cos(angle) * spread * (0.6 + (i % 5) * 0.1),
        y: Math.sin(angle) * spread * (0.6 + (i % 5) * 0.1),
        vx: 0,
        vy: 0,
        radius: Math.min(13, 5.5 + Math.sqrt(deg) * 2.2),
        colorResolved: colorForDomain(n.domain || n.tree_path, n.color),
      };
    });
    simNodesRef.current = simNodes;

    const nodeById = new Map(simNodes.map((n) => [n.id, n]));
    const resolvedEdges = filtered.edges
      .map((e) => ({
        edge: e,
        source: nodeById.get(e.source),
        target: nodeById.get(e.target),
      }))
      .filter((x): x is { edge: GraphEdge; source: SimNode; target: SimNode } =>
        Boolean(x.source && x.target),
      );

    let rafId = 0;
    let alpha = 1.0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const stepPhysics = () => {
      if (alpha < 0.015 && !dragNodeRef.current) return;
      alpha *= 0.992;

      const nLen = simNodes.length;
      const repel = 1850;
      for (let i = 0; i < nLen; i++) {
        const a = simNodes[i];
        a.vx -= a.x * 0.0022;
        a.vy -= a.y * 0.0022;
        for (let j = i + 1; j < nLen; j++) {
          const b = simNodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const distSq = dx * dx + dy * dy + 24;
          if (distSq > 180000) continue;
          const force = (repel / distSq) * 0.08;
          const fx = dx * force;
          const fy = dy * force;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }

      for (const { source, target } of resolvedEdges) {
        const dx = target.x - source.x;
        const dy = target.y - source.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const ideal = 105;
        const k = (dist - ideal) * 0.009;
        const fx = (dx / dist) * k;
        const fy = (dy / dist) * k;
        source.vx += fx;
        source.vy += fy;
        target.vx -= fx;
        target.vy -= fy;
      }

      for (const n of simNodes) {
        if (dragNodeRef.current === n) continue;
        n.vx *= 0.84;
        n.vy *= 0.84;
        n.x += n.vx;
        n.y += n.vy;
      }
    };

    const draw = () => {
      stepPhysics();

      const rect = canvas.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      const { x: camX, y: camY, scale } = camRef.current;

      ctx.clearRect(0, 0, w, h);

      ctx.save();
      ctx.translate(w / 2 + camX, h / 2 + camY);
      ctx.scale(scale, scale);

      const hoveredId = hoverIdRef.current;
      const neighborSet = hoveredId ? adjacency.get(hoveredId) : null;
      const q = searchText.trim().toLowerCase();

      const edgeBase = theme === 'dark' ? 'rgba(160,170,190,0.22)' : 'rgba(60,55,48,0.18)';
      const edgeHighlight = theme === 'dark' ? 'rgba(96,165,250,0.82)' : 'rgba(29,78,216,0.72)';
      const labelInk = theme === 'dark' ? '#f1efe9' : '#161614';

      for (const { edge, source, target } of resolvedEdges) {
        const isActive =
          !neighborSet || source.id === hoveredId || target.id === hoveredId;
        ctx.beginPath();
        ctx.moveTo(source.x, source.y);
        ctx.lineTo(target.x, target.y);
        ctx.strokeStyle = neighborSet && isActive ? edgeHighlight : edgeBase;
        ctx.lineWidth = neighborSet && isActive ? 1.8 / scale : 1 / scale;
        ctx.globalAlpha = neighborSet ? (isActive ? 0.95 : 0.08) : 0.85;
        if (edge.edge_type === 'agent_ref') {
          ctx.setLineDash([4 / scale, 3 / scale]);
        } else {
          ctx.setLineDash([]);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);

      for (const n of simNodes) {
        const matchesSearch =
          !q ||
          n.title.toLowerCase().includes(q) ||
          (n.tree_path || '').toLowerCase().includes(q);
        const inNeighborhood = !neighborSet || neighborSet.has(n.id);
        const emphasized = inNeighborhood && matchesSearch;

        ctx.globalAlpha = emphasized ? 1 : 0.14;
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
        ctx.fillStyle = n.colorResolved;
        ctx.fill();

        if (n.author_type === 'agent') {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + 3, 0, Math.PI * 2);
          ctx.strokeStyle = theme === 'dark' ? '#f472b6' : '#db2777';
          ctx.lineWidth = 1.4 / scale;
          ctx.stroke();
        }

        if (n.id === hoveredId || (q && matchesSearch)) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius + 4, 0, Math.PI * 2);
          ctx.strokeStyle = theme === 'dark' ? '#f1efe9' : '#161614';
          ctx.lineWidth = 1.6 / scale;
          ctx.stroke();
        }

        // Every label at once only fits a small or zoomed-in graph; otherwise name the hubs.
        const roomy = simNodes.length <= 60 ? scale > 0.72 : scale > 1.6;
        const hub = (degreeMap.get(n.id) ?? 0) >= 5 && scale > 0.72;
        if (roomy || hub || (neighborSet?.has(n.id) ?? false) || (q && matchesSearch)) {
          ctx.font = `${n.id === hoveredId ? 600 : 500} ${11 / Math.sqrt(scale)}px -apple-system, sans-serif`;
          ctx.fillStyle = labelInk;
          ctx.textAlign = 'center';
          const shortTitle = n.title.length > 26 ? `${n.title.slice(0, 25)}…` : n.title;
          ctx.fillText(shortTitle, n.x, n.y + n.radius + 13 / Math.sqrt(scale));
        }
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [filtered, adjacency, theme, searchText]);

  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const { x, y, scale } = camRef.current;
    return {
      wx: (clientX - rect.left - rect.width / 2 - x) / scale,
      wy: (clientY - rect.top - rect.height / 2 - y) / scale,
    };
  };

  const hitTest = (clientX: number, clientY: number): SimNode | null => {
    const { wx, wy } = screenToWorld(clientX, clientY);
    for (let i = simNodesRef.current.length - 1; i >= 0; i--) {
      const n = simNodesRef.current[i];
      const dx = n.x - wx;
      const dy = n.y - wy;
      if (dx * dx + dy * dy <= (n.radius + 6) * (n.radius + 6)) {
        return n;
      }
    }
    return null;
  };

  const resetCamera = () => {
    camRef.current = { x: 0, y: 0, scale: 1 };
    setZoomPct(100);
  };

  return (
    <div className="stage-page">
      <div className="stage-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <strong style={{ fontSize: 14 }}>Global Graph View</strong>
          <span className="pill tabular">
            {filtered.nodes.length} nodes · {filtered.edges.length} edges
          </span>
          <div style={{ display: 'flex', gap: 4 }}>
            {(['all', 'human', 'agent'] as const).map((f) => (
              <UiButton
                key={f}
                size="sm"
                variant={authorFilter === f ? 'primary' : 'default'}
                onClick={() => setAuthorFilter(f)}
              >
                {f[0].toUpperCase() + f.slice(1)}
              </UiButton>
            ))}
            <UiButton
              size="sm"
              variant={showSkills ? 'primary' : 'default'}
              aria-pressed={showSkills}
              onClick={() => setShowSkills((v) => !v)}
            >
              Skills
            </UiButton>
            <UiButton
              size="sm"
              variant={showUnlinked ? 'primary' : 'default'}
              aria-pressed={showUnlinked}
              onClick={() => setShowUnlinked((v) => !v)}
            >
              Unlinked {filtered.unlinked}
            </UiButton>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input
            type="search"
            className="input-field"
            style={{ width: 200, height: 28, padding: '0 8px', fontSize: 12.5 }}
            placeholder="Highlight node or domain..."
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            aria-label="Highlight graph node or domain"
          />

          <div className="zoom-toolbar" role="group" aria-label="Graph zoom controls">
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
            <UiTooltip label="Fit graph to viewport">
              <UiButton size="sm" className="zoom-tool-btn" onClick={resetCamera}>
                <IconMaximize size={12} />
                <span>Fit</span>
              </UiButton>
            </UiTooltip>
          </div>
        </div>
      </div>

      <div ref={stageRef} className="stage-canvas-wrap stage-viewport-guard">
        {loading && rawNodes.length === 0 ? (
          <StageCanvasLoader
            variant="graph"
            label="Hydrating Global Graph…"
            subtitle="Computing force layout & wikilink neighborhoods"
          />
        ) : (
          <canvas
            ref={canvasRef}
            className="stage-interactive-surface"
            style={{
              position: 'relative',
              zIndex: 1,
              width: '100%',
              height: '100%',
              display: 'block',
              cursor: hoveredNode ? 'pointer' : 'grab',
            }}
            onPointerDown={(e) => {
              didMoveRef.current = false;
              const hit = hitTest(e.clientX, e.clientY);
              if (hit) {
                dragNodeRef.current = hit;
              } else {
                panStartRef.current = {
                  x: e.clientX,
                  y: e.clientY,
                  camX: camRef.current.x,
                  camY: camRef.current.y,
                };
              }
            }}
            onPointerMove={(e) => {
              if (dragNodeRef.current) {
                didMoveRef.current = true;
                const { wx, wy } = screenToWorld(e.clientX, e.clientY);
                dragNodeRef.current.x = wx;
                dragNodeRef.current.y = wy;
                dragNodeRef.current.vx = 0;
                dragNodeRef.current.vy = 0;
                return;
              }
              if (panStartRef.current) {
                didMoveRef.current = true;
                camRef.current.x = panStartRef.current.camX + (e.clientX - panStartRef.current.x);
                camRef.current.y = panStartRef.current.camY + (e.clientY - panStartRef.current.y);
                return;
              }
              const hit = hitTest(e.clientX, e.clientY);
              hoverIdRef.current = hit?.id ?? null;
              setHoveredNode(hit);
            }}
            onPointerUp={(e) => {
              const wasDragNode = dragNodeRef.current;
              dragNodeRef.current = null;
              panStartRef.current = null;
              if (!didMoveRef.current && wasDragNode) {
                navigate(`/n/${encodeURIComponent(wasDragNode.slug)}`);
              } else if (!didMoveRef.current) {
                const hit = hitTest(e.clientX, e.clientY);
                if (hit) navigate(`/n/${encodeURIComponent(hit.slug)}`);
              }
            }}
            onPointerLeave={() => {
              dragNodeRef.current = null;
              panStartRef.current = null;
              hoverIdRef.current = null;
              setHoveredNode(null);
            }}
          />
        )}

        <div className="stage-overlay-card" style={{ top: 14, left: 14, maxWidth: 220, zIndex: 5 }}>
          <div className="eyebrow" style={{ marginBottom: 6 }}>
            Domain Legend
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {domainLegend.map((d) => (
              <div
                key={d.domain}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  fontSize: 12,
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="domain-dot" style={{ background: d.color }} />
                  <span>{d.domain}</span>
                </span>
                <span className="mono tabular" style={{ color: 'var(--ink-3)' }}>
                  {d.count}
                </span>
              </div>
            ))}
          </div>
        </div>

        {hoveredNode && (
          <div className="stage-overlay-card" style={{ bottom: 14, right: 14, maxWidth: 300, zIndex: 5 }}>
            <div className="eyebrow" style={{ marginBottom: 2 }}>
              1-Hop Neighborhood Isolated
            </div>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>{hoveredNode.title}</div>
            <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 4 }}>
              {hoveredNode.tree_path || 'inbox'} · {hoveredNode.author_type}
              {hoveredNode.maturity != null ? ` · M${hoveredNode.maturity.toFixed(1)}` : ''}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--accent)', marginTop: 4 }}>
              Click node to open note →
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
