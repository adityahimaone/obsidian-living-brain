import { useEffect } from 'react';
import type { ThemeMode } from '@/context/BrainContext';

/**
 * Dynamically imports mermaid ONLY when rendered note HTML contains a mermaid block.
 * Keeps the initial Public Garden JS chunk completely free of mermaid.
 */
export function useLazyNoteEnhancers(
  containerRef: React.RefObject<HTMLDivElement | null>,
  htmlKey: string,
  theme: ThemeMode,
) {
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    let cancelled = false;

    const mermaidNodes = Array.from(
      root.querySelectorAll<HTMLElement>('pre.mermaid, code.language-mermaid'),
    );
    if (mermaidNodes.length > 0) {
      void import('mermaid').then(async ({ default: mermaid }) => {
        if (cancelled) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: theme === 'dark' ? 'dark' : 'neutral',
          fontFamily: 'var(--font-sans)',
        });
        for (let i = 0; i < mermaidNodes.length; i++) {
          const el = mermaidNodes[i];
          const source = el.textContent?.trim();
          if (!source) continue;
          try {
            const id = `brain-mmd-${Date.now()}-${i}`;
            const { svg } = await mermaid.render(id, source);
            if (cancelled) return;
            const host = el.tagName === 'CODE' && el.parentElement?.tagName === 'PRE'
              ? el.parentElement
              : el;
            const wrapper = document.createElement('div');
            wrapper.className = 'mermaid-box';
            wrapper.innerHTML = svg;
            host.replaceWith(wrapper);
          } catch {
            // Leave raw source code block readable if diagram syntax is incomplete
          }
        }
      });
    }

    const mathNodes = Array.from(
      root.querySelectorAll<HTMLElement>('.math, .math-inline, .math-display'),
    );
    if (mathNodes.length > 0) {
      void Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([katexMod]) => {
        if (cancelled) return;
        const katex = katexMod.default;
        for (const el of mathNodes) {
          let expr = el.getAttribute('data-math')?.trim() || '';
          if (!expr) {
            const raw = el.textContent?.trim() || '';
            if (raw.startsWith('$$') && raw.endsWith('$$') && raw.length >= 4) {
              expr = raw.slice(2, -2).trim();
            } else if (raw.startsWith('$') && raw.endsWith('$') && raw.length >= 2) {
              expr = raw.slice(1, -1).trim();
            } else {
              expr = raw;
            }
            if (expr) el.setAttribute('data-math', expr);
          }
          if (!expr) continue;
          const displayMode = el.classList.contains('math-display') || el.tagName === 'DIV';
          try {
            katex.render(expr, el, { displayMode, throwOnError: false });
          } catch {
            // Keep raw LaTeX text readable
          }
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [containerRef, htmlKey, theme]);
}
