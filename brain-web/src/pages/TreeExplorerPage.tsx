import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import { useBrain } from '@/context/BrainContext';
import { colorForDomain, maturityLabel } from '@/lib/format';
import { Link } from '@/lib/router';
import { useViewportZoomGuard } from '@/hooks/useViewportZoomGuard';
import type { KnowledgeTreeNode } from '@/types/brain';
import { UiButton, UiSelect, UiTooltip, type UiSelectOption } from '@/components/ui';
import { StageCanvasLoader } from '@/components/Skeletons';
import {
  IconFile,
  IconGlobe,
  IconLock,
  IconMaximize,
  IconMinus,
  IconPlus,
  IconX,
} from '@/components/Icons';

type TreeLayoutMode = 'horizontal' | 'radial';

interface HierarchyDatum {
  id: string;
  label: string;
  color: string;
  note_count: number;
  avg_maturity: number | null;
  description?: string;
  disk_dir?: string;
  raw?: KnowledgeTreeNode;
  children?: HierarchyDatum[];
}

function maturityHeatStroke(score: number | null): string {
  if (score == null) return 'transparent';
  if (score >= 4.2) return '#15803d';
  if (score >= 3.2) return '#2563eb';
  if (score >= 2.0) return '#d97706';
  return '#a8a29e';
}

export default function TreeExplorerPage() {
  const { tree, theme } = useBrain();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const zoomRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const [layoutMode, setLayoutMode] = useState<TreeLayoutMode>('horizontal');
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});
  const [facetHighlight, setFacetHighlight] = useState<string>('');
  const [selectedNode, setSelectedNode] = useState<KnowledgeTreeNode | null>(null);
  const [zoomPct, setZoomPct] = useState(95);

  const handleGuardedZoom = useCallback((factor: number, clientX: number, clientY: number) => {
    const svgEl = svgRef.current;
    const zoom = zoomRef.current;
    if (!svgEl || !zoom) return;
    const rect = svgEl.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    d3.select(svgEl).call(zoom.scaleBy, factor, [localX, localY]);
  }, []);

  const handleGuardedPan = useCallback((dx: number, dy: number) => {
    const svgEl = svgRef.current;
    const zoom = zoomRef.current;
    if (!svgEl || !zoom) return;
    const t = d3.zoomTransform(svgEl);
    d3.select(svgEl).call(zoom.translateBy, dx / t.k, dy / t.k);
  }, []);

  useViewportZoomGuard(stageRef, {
    onZoom: handleGuardedZoom,
    onPan: handleGuardedPan,
  });

  const zoomCenter = useCallback((factor: number) => {
    const svgEl = svgRef.current;
    const zoom = zoomRef.current;
    if (!svgEl || !zoom) return;
    d3.select(svgEl).transition().duration(160).call(zoom.scaleBy, factor);
  }, []);

  const hierarchyData = useMemo<HierarchyDatum | null>(() => {
    if (!tree) return null;
    const mapNode = (node: KnowledgeTreeNode): HierarchyDatum => {
      const collapsed = Boolean(collapsedIds[node.id]);
      return {
        id: node.id,
        label: node.label,
        color: colorForDomain(node.id, node.color),
        note_count: node.note_count,
        avg_maturity: node.avg_maturity,
        description: node.description,
        disk_dir: node.disk_dir,
        raw: node,
        children: collapsed ? [] : node.children.map(mapNode),
      };
    };
    return {
      id: '__root__',
      label: 'Living Brain',
      color: theme === 'dark' ? '#f1efe9' : '#161614',
      note_count: tree.total_notes,
      avg_maturity: null,
      children: tree.roots.map(mapNode),
    };
  }, [tree, collapsedIds, theme]);

  const allBranchIds = useMemo(() => {
    const out: string[] = [];
    const walk = (nodes: KnowledgeTreeNode[]) => {
      for (const n of nodes) {
        out.push(n.id);
        walk(n.children);
      }
    };
    if (tree) walk(tree.roots);
    return out;
  }, [tree]);

  const facetOptions = useMemo<UiSelectOption<string>[]>(
    () => [
      { value: '__all__', label: 'All facets (no filter)' },
      ...allBranchIds.map((id) => ({ value: id, label: `Facet: ${id}` })),
    ],
    [allBranchIds],
  );

  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl || !hierarchyData) return;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const rect = svgEl.getBoundingClientRect();
    const width = Math.max(rect.width, 720);
    const height = Math.max(rect.height, 540);

    const g = svg.append('g');
    const zoom = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.35, 3])
      .on('zoom', (event) => {
        g.attr('transform', event.transform.toString());
        setZoomPct(Math.round(event.transform.k * 100));
      });
    zoomRef.current = zoom;
    // Let D3 handle drag panning, while useViewportZoomGuard owns wheel + pinch + Safari gestures cleanly
    svg.call(zoom).on('wheel.zoom', null);

    const root = d3.hierarchy<HierarchyDatum>(hierarchyData);
    const inkColor = theme === 'dark' ? '#f1efe9' : '#161614';
    const mutedColor = theme === 'dark' ? '#9c988e' : '#6c6860';
    const lineColor = theme === 'dark' ? '#343948' : '#d5d0c5';
    const surfaceColor = theme === 'dark' ? '#151820' : '#ffffff';

    if (layoutMode === 'horizontal') {
      const dx = 46;
      const dy = 230;
      const treeLayout = d3.tree<HierarchyDatum>().nodeSize([dx, dy]);
      treeLayout(root);

      const linkGen = d3
        .linkHorizontal<d3.HierarchyPointLink<HierarchyDatum>, d3.HierarchyPointNode<HierarchyDatum>>()
        .x((d) => d.y)
        .y((d) => d.x);

      g.append('g')
        .attr('fill', 'none')
        .attr('stroke', lineColor)
        .attr('stroke-width', 1.4)
        .selectAll('path')
        .data(root.links() as d3.HierarchyPointLink<HierarchyDatum>[])
        .join('path')
        .attr('d', (d) => linkGen(d) ?? '');

      const nodeG = g
        .append('g')
        .selectAll('g')
        .data(root.descendants() as d3.HierarchyPointNode<HierarchyDatum>[])
        .join('g')
        .attr('transform', (d) => `translate(${d.y},${d.x})`)
        .style('cursor', 'pointer')
        .on('click', (_, d) => {
          if (d.data.raw) setSelectedNode(d.data.raw);
        })
        .on('dblclick', (event, d) => {
          event.stopPropagation();
          if (d.data.id !== '__root__') {
            setCollapsedIds((prev) => ({ ...prev, [d.data.id]: !prev[d.data.id] }));
          }
        });

      nodeG
        .append('circle')
        .attr('r', (d) => Math.min(18, 9 + Math.sqrt(d.data.note_count) * 1.8))
        .attr('fill', 'none')
        .attr('stroke', (d) => maturityHeatStroke(d.data.avg_maturity))
        .attr('stroke-width', (d) => (d.data.avg_maturity != null ? 2.2 : 0))
        .attr('stroke-dasharray', (d) =>
          facetHighlight && d.data.id.includes(facetHighlight) ? '4 2' : null,
        );

      nodeG
        .append('circle')
        .attr('r', (d) => Math.min(14, 6 + Math.sqrt(d.data.note_count) * 1.5))
        .attr('fill', (d) => d.data.color)
        .attr('stroke', surfaceColor)
        .attr('stroke-width', 2)
        .attr('opacity', (d) =>
          !facetHighlight || d.data.id === '__root__' || d.data.id.includes(facetHighlight)
            ? 1
            : 0.28,
        );

      nodeG
        .append('text')
        .attr('dy', '0.32em')
        .attr('x', (d) => (d.children && d.children.length > 0 ? -18 : 18))
        .attr('text-anchor', (d) => (d.children && d.children.length > 0 ? 'end' : 'start'))
        .attr('fill', inkColor)
        .attr('font-size', 12.5)
        .attr('font-weight', (d) => (d.depth <= 1 ? 600 : 500))
        .text((d) => `${d.data.label} (${d.data.note_count})`);

      nodeG
        .filter((d) => d.data.avg_maturity != null)
        .append('text')
        .attr('dy', '1.65em')
        .attr('x', (d) => (d.children && d.children.length > 0 ? -18 : 18))
        .attr('text-anchor', (d) => (d.children && d.children.length > 0 ? 'end' : 'start'))
        .attr('fill', mutedColor)
        .attr('font-size', 10)
        .attr('font-family', 'var(--font-mono)')
        .text((d) => `M${d.data.avg_maturity!.toFixed(1)}`);

      svg.call(zoom.transform, d3.zoomIdentity.translate(120, height / 2).scale(0.95));
    } else {
      const radius = Math.min(width, height) / 2 - 90;
      const radialTree = d3
        .tree<HierarchyDatum>()
        .size([2 * Math.PI, Math.max(180, radius)])
        .separation((a, b) => (a.parent === b.parent ? 1.2 : 2) / Math.max(1, a.depth));
      radialTree(root);

      const radialLink = d3
        .linkRadial<d3.HierarchyPointLink<HierarchyDatum>, d3.HierarchyPointNode<HierarchyDatum>>()
        .angle((d) => d.x)
        .radius((d) => d.y);

      g.append('g')
        .attr('fill', 'none')
        .attr('stroke', lineColor)
        .attr('stroke-width', 1.3)
        .selectAll('path')
        .data(root.links() as d3.HierarchyPointLink<HierarchyDatum>[])
        .join('path')
        .attr('d', (d) => radialLink(d) ?? '');

      const nodeG = g
        .append('g')
        .selectAll('g')
        .data(root.descendants() as d3.HierarchyPointNode<HierarchyDatum>[])
        .join('g')
        .attr('transform', (d) => `rotate(${(d.x * 180) / Math.PI - 90}) translate(${d.y},0)`)
        .style('cursor', 'pointer')
        .on('click', (_, d) => {
          if (d.data.raw) setSelectedNode(d.data.raw);
        });

      nodeG
        .append('circle')
        .attr('r', (d) => Math.min(16, 8 + Math.sqrt(d.data.note_count) * 1.6))
        .attr('fill', 'none')
        .attr('stroke', (d) => maturityHeatStroke(d.data.avg_maturity))
        .attr('stroke-width', (d) => (d.data.avg_maturity != null ? 2 : 0));

      nodeG
        .append('circle')
        .attr('r', (d) => Math.min(12, 5.5 + Math.sqrt(d.data.note_count) * 1.4))
        .attr('fill', (d) => d.data.color)
        .attr('stroke', surfaceColor)
        .attr('stroke-width', 1.8)
        .attr('opacity', (d) =>
          !facetHighlight || d.data.id === '__root__' || d.data.id.includes(facetHighlight)
            ? 1
            : 0.28,
        );

      nodeG
        .append('text')
        .attr('dy', '0.31em')
        .attr('x', (d) => (d.x < Math.PI ? 14 : -14))
        .attr('text-anchor', (d) => (d.x < Math.PI ? 'start' : 'end'))
        .attr('transform', (d) => (d.x >= Math.PI ? 'rotate(180)' : null))
        .attr('fill', inkColor)
        .attr('font-size', 11.5)
        .text((d) => `${d.data.label} (${d.data.note_count})`);

      svg.call(zoom.transform, d3.zoomIdentity.translate(width / 2, height / 2).scale(0.95));
    }
  }, [hierarchyData, layoutMode, facetHighlight, theme]);

  const resetZoom = () => {
    const svgEl = svgRef.current;
    if (!svgEl || !zoomRef.current) return;
    const rect = svgEl.getBoundingClientRect();
    d3.select(svgEl)
      .transition()
      .duration(220)
      .call(
        zoomRef.current.transform,
        layoutMode === 'horizontal'
          ? d3.zoomIdentity.translate(120, rect.height / 2).scale(0.95)
          : d3.zoomIdentity.translate(rect.width / 2, rect.height / 2).scale(0.95),
      );
  };

  return (
    <div className="stage-page">
      <div className="stage-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <strong style={{ fontSize: 14 }}>Knowledge Tree Explorer</strong>
          <span className="pill tabular">{tree ? `${tree.total_notes} notes` : 'Loading...'}</span>
          <div style={{ display: 'flex', gap: 4 }}>
            <UiButton
              size="sm"
              variant={layoutMode === 'horizontal' ? 'primary' : 'default'}
              onClick={() => setLayoutMode('horizontal')}
            >
              Horizontal
            </UiButton>
            <UiButton
              size="sm"
              variant={layoutMode === 'radial' ? 'primary' : 'default'}
              onClick={() => setLayoutMode('radial')}
            >
              Radial
            </UiButton>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <UiSelect
            size="sm"
            className="stage-select-md"
            value={facetHighlight || '__all__'}
            onValueChange={(next) => setFacetHighlight(next === '__all__' ? '' : next)}
            options={facetOptions}
            align="end"
            aria-label="Highlight multi-axis facet"
          />
          <UiButton size="sm" onClick={() => setCollapsedIds({})}>
            Expand All
          </UiButton>

          <div className="zoom-toolbar" role="group" aria-label="Tree zoom controls">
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
            <UiTooltip label="Fit tree to viewport">
              <UiButton size="sm" className="zoom-tool-btn" onClick={resetZoom}>
                <IconMaximize size={12} />
                <span>Fit</span>
              </UiButton>
            </UiTooltip>
          </div>
        </div>
      </div>

      <div ref={stageRef} className="stage-canvas-wrap stage-viewport-guard">
        {!tree ? (
          <StageCanvasLoader
            variant="tree"
            label="Loading Knowledge Tree…"
            subtitle="Computing branch hierarchy & maturity rings"
          />
        ) : (
          <svg
            ref={svgRef}
            className="stage-interactive-surface"
            style={{ position: 'relative', zIndex: 1, width: '100%', height: '100%', display: 'block' }}
          />
        )}

        <div
          className="stage-overlay-card"
          style={{ bottom: 14, left: 14, fontSize: 11.5, color: 'var(--ink-2)', zIndex: 5 }}
        >
          <div className="mono" style={{ fontSize: 10.5, marginBottom: 6, color: 'var(--ink-3)' }}>
            MATURITY HEAT RINGS · CLICK NODE TO INSPECT · DOUBLE-CLICK TO COLLAPSE
          </div>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span className="domain-dot" style={{ background: '#15803d' }} />
              Green ≥ 4.2 Canonical
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span className="domain-dot" style={{ background: '#2563eb' }} />
              Blue ≥ 3.2 Evergreen
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span className="domain-dot" style={{ background: '#d97706' }} />
              Amber ≥ 2.0 Draft
            </span>
          </div>
        </div>

        {selectedNode && (
          <aside className="drawer-panel" aria-label="Selected tree branch drawer">
            <div className="panel-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span
                  className="domain-dot"
                  style={{ background: colorForDomain(selectedNode.id, selectedNode.color) }}
                />
                <strong style={{ fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {selectedNode.label}
                </strong>
              </div>
              <UiButton
                size="icon"
                onClick={() => setSelectedNode(null)}
                aria-label="Close branch drawer"
              >
                <IconX size={14} />
              </UiButton>
            </div>
            <div style={{ padding: 14, overflowY: 'auto', flex: 1 }}>
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)', marginBottom: 8 }}>
                {selectedNode.id}
                {selectedNode.disk_dir ? ` → ${selectedNode.disk_dir}` : ''}
              </div>
              {selectedNode.description && (
                <p style={{ fontSize: 13, color: 'var(--ink-2)', margin: '0 0 12px' }}>
                  {selectedNode.description}
                </p>
              )}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
                <span className="pill tabular">{selectedNode.note_count} notes</span>
                {selectedNode.avg_maturity != null && (
                  <span className="pill tabular">
                    Avg {selectedNode.avg_maturity.toFixed(1)} · {maturityLabel(selectedNode.avg_maturity)}
                  </span>
                )}
              </div>

              <div className="eyebrow">Notes in Branch ({selectedNode.notes.length})</div>
              {selectedNode.notes.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--ink-3)' }}>
                  Notes live inside child branches ({selectedNode.children.length}).
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {selectedNode.notes.map((n) => (
                    <Link
                      key={n.id}
                      to={`/n/${encodeURIComponent(n.slug)}`}
                      className="backlink-item"
                      style={{ border: '1px solid var(--border)' }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <IconFile size={12} />
                        <span style={{ fontWeight: 500, flex: 1 }}>{n.title}</span>
                        {n.security_zone === 'public' ? <IconGlobe size={11} /> : <IconLock size={11} />}
                      </div>
                      <div className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 3 }}>
                        {n.note_type || 'note'}
                        {n.maturity != null ? ` · M${n.maturity.toFixed(1)}` : ''}
                        {n.is_primary === false ? ' · secondary facet' : ''}
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
