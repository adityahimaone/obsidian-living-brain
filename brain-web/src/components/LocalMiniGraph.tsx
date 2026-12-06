import { useMemo } from 'react';
import { colorForDomain } from '@/lib/format';
import { useRouter } from '@/lib/router';
import type { NoteLinkRef } from '@/types/brain';

interface LocalMiniGraphProps {
  centerTitle: string;
  centerTreePath?: string | null;
  backlinks: NoteLinkRef[];
  outgoing: NoteLinkRef[];
}

export function LocalMiniGraph({
  centerTitle,
  centerTreePath,
  backlinks,
  outgoing,
}: LocalMiniGraphProps) {
  const { navigate } = useRouter();

  const neighbors = useMemo(() => {
    const map = new Map<string, NoteLinkRef & { direction: 'in' | 'out' | 'both' }>();
    for (const l of outgoing) {
      map.set(l.slug, { ...l, direction: 'out' });
    }
    for (const l of backlinks) {
      const existing = map.get(l.slug);
      if (existing) {
        existing.direction = 'both';
      } else {
        map.set(l.slug, { ...l, direction: 'in' });
      }
    }
    return Array.from(map.values()).slice(0, 12);
  }, [backlinks, outgoing]);

  const width = 266;
  const height = 188;
  const cx = width / 2;
  const cy = height / 2;
  const radius = 64;

  if (neighbors.length === 0) {
    return (
      <div style={{ padding: '14px 4px', fontSize: 12, color: 'var(--ink-3)', textAlign: 'center' }}>
        No local wikilink edges yet.
      </div>
    );
  }

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      style={{ width: '100%', height: 'auto', display: 'block' }}
      aria-label="Local 1-hop note graph"
    >
      {neighbors.map((n, idx) => {
        const angle = (idx / neighbors.length) * Math.PI * 2 - Math.PI / 2;
        const x = cx + Math.cos(angle) * radius;
        const y = cy + Math.sin(angle) * radius;
        const stroke =
          n.direction === 'in'
            ? 'var(--accent)'
            : n.direction === 'both'
              ? 'var(--ok)'
              : 'var(--border-strong)';
        return (
          <g key={n.slug}>
            <line
              x1={cx}
              y1={cy}
              x2={x}
              y2={y}
              stroke={stroke}
              strokeWidth={1.2}
              strokeDasharray={n.direction === 'out' ? '3 2' : undefined}
              opacity={0.85}
            />
          </g>
        );
      })}

      {/* Center Node */}
      <circle
        cx={cx}
        cy={cy}
        r={9}
        fill={colorForDomain(centerTreePath)}
        stroke="var(--surface)"
        strokeWidth={2}
      />
      <text
        x={cx}
        y={cy + 21}
        textAnchor="middle"
        fontSize={10}
        fontWeight={600}
        fill="var(--ink)"
      >
        {centerTitle.length > 22 ? `${centerTitle.slice(0, 21)}…` : centerTitle}
      </text>

      {/* Neighbor Nodes */}
      {neighbors.map((n, idx) => {
        const angle = (idx / neighbors.length) * Math.PI * 2 - Math.PI / 2;
        const x = cx + Math.cos(angle) * radius;
        const y = cy + Math.sin(angle) * radius;
        const short = n.title.length > 16 ? `${n.title.slice(0, 15)}…` : n.title;
        return (
          <g
            key={`node-${n.slug}`}
            style={{ cursor: 'pointer' }}
            onClick={() => navigate(`/n/${encodeURIComponent(n.slug)}`)}
          >
            <circle
              cx={x}
              cy={y}
              r={5.5}
              fill={colorForDomain(n.tree_path)}
              stroke="var(--surface)"
              strokeWidth={1.5}
            />
            <title>{`${n.title} (${n.direction})`}</title>
            <text
              x={x}
              y={y > cy ? y + 14 : y - 9}
              textAnchor="middle"
              fontSize={9.2}
              fill="var(--ink-2)"
            >
              {short}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
