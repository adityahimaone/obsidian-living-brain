export const DOMAIN_COLORS: Record<string, string> = {
  engineering: '#2563EB',
  skills: '#7C3AED',
  markets: '#059669',
  study: '#D97706',
  agents: '#DB2777',
  'work-life': '#475569',
  inbox: '#92400E',
};

export function domainFromTreePath(treePath?: string | null): string {
  if (!treePath) return 'inbox';
  const root = treePath.split('/')[0]?.trim().toLowerCase();
  return root || 'inbox';
}

export function colorForDomain(treePathOrDomain?: string | null, explicit?: string): string {
  if (explicit && explicit.trim()) return explicit;
  const domain = domainFromTreePath(treePathOrDomain);
  return DOMAIN_COLORS[domain] || '#57534E';
}

export function maturityLabel(score?: number | null): string {
  if (score == null || Number.isNaN(score)) return 'Unscored';
  const rounded = Math.round(score);
  switch (rounded) {
    case 1:
      return 'Seedling';
    case 2:
      return 'Draft';
    case 3:
      return 'Developing';
    case 4:
      return 'Evergreen';
    case 5:
      return 'Canonical';
    default:
      return `${score.toFixed(1)} / 5`;
  }
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.round((Date.now() - ts) / 1000);
  const abs = Math.abs(diffSec);
  if (abs < 45) return 'just now';
  if (abs < 3600) return `${Math.round(abs / 60)}m ago`;
  if (abs < 86400) return `${Math.round(abs / 3600)}h ago`;
  if (abs < 86400 * 14) return `${Math.round(abs / 86400)}d ago`;
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatBytes(bytes?: number | null): string {
  if (bytes == null || Number.isNaN(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/\.md$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Lightweight client-side OFM preview renderer for the split live editor.
 * Server-rendered notes always use braind's pulldown-cmark rendered_html.
 */
export function renderQuickMarkdownPreview(md: string): string {
  let text = md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  const escapeHtml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  const codeBlocks: string[] = [];
  text = text.replace(/```(\w*)\r?\n([\s\S]*?)```/g, (_, lang: string, body: string) => {
    const idx = codeBlocks.length;
    if (lang === 'mermaid') {
      codeBlocks.push(`<pre class="mermaid">${escapeHtml(body.trim())}</pre>`);
    } else {
      codeBlocks.push(
        `<pre><code class="language-${escapeHtml(lang || 'text')}">${escapeHtml(body)}</code></pre>`,
      );
    }
    return `@@CODEBLOCK_${idx}@@`;
  });

  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let inList = false;

  const formatInline = (line: string) =>
    escapeHtml(line)
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, (_, target: string, alias: string) => {
        const slug = slugify(target.split('#')[0]);
        return `<a class="wikilink" data-slug="${slug}" href="/n/${slug}">${alias}</a>`;
      })
      .replace(/\[\[([^\]]+)\]\]/g, (_, target: string) => {
        const slug = slugify(target.split('#')[0]);
        return `<a class="wikilink" data-slug="${slug}" href="/n/${slug}">${target}</a>`;
      })
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(/(^|\s)#([a-zA-Z0-9/_-]+)/g, '$1<span class="ofm-tag">#$2</span>');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      continue;
    }
    if (/^@@CODEBLOCK_\d+@@$/.test(trimmed)) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(trimmed);
      continue;
    }
    const callout = trimmed.match(/^>\s*\[!([a-zA-Z]+)\]([+-])?\s*(.*)$/);
    if (callout) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      const kind = callout[1].toLowerCase();
      const title = callout[3] || callout[1].toUpperCase();
      const bodyLines: string[] = [];
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith('>')) {
        i++;
        bodyLines.push(lines[i].trim().replace(/^>\s?/, ''));
      }
      out.push(
        `<div class="callout callout-${escapeHtml(kind)}"><div class="callout-title">${escapeHtml(title)}</div><div class="callout-content"><p>${formatInline(bodyLines.join(' '))}</p></div></div>`,
      );
      continue;
    }
    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      const level = heading[1].length;
      const id = slugify(heading[2]);
      out.push(`<h${level} id="${id}">${formatInline(heading[2])}</h${level}>`);
      continue;
    }
    if (/^[-*]\s+/.test(trimmed)) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${formatInline(trimmed.replace(/^[-*]\s+/, ''))}</li>`);
      continue;
    }
    if (trimmed.startsWith('>')) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(`<blockquote><p>${formatInline(trimmed.replace(/^>\s?/, ''))}</p></blockquote>`);
      continue;
    }
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
    out.push(`<p>${formatInline(trimmed)}</p>`);
  }
  if (inList) out.push('</ul>');

  return out.join('\n').replace(/@@CODEBLOCK_(\d+)@@/g, (_, idx: string) => codeBlocks[Number(idx)] ?? '');
}
