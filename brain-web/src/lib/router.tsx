import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { SsrNotePayload } from '@/types/brain';

export type RouteMatch =
  | { name: 'home' }
  | { name: 'note'; slug: string }
  | { name: 'browse' }
  | { name: 'tree' }
  | { name: 'graph' }
  | { name: 'canvas'; slug: string }
  | { name: 'studio-triage' }
  | { name: 'studio-agents' }
  | { name: 'studio-conflicts' }
  | { name: 'studio-hygiene' }
  | { name: 'not-found'; path: string };

export function matchRoute(pathname: string): RouteMatch {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/') return { name: 'home' };
  if (clean === '/browse') return { name: 'browse' };
  if (clean === '/tree') return { name: 'tree' };
  if (clean === '/graph') return { name: 'graph' };
  if (clean === '/studio/triage') return { name: 'studio-triage' };
  if (clean === '/studio/agents') return { name: 'studio-agents' };
  if (clean === '/studio/conflicts') return { name: 'studio-conflicts' };
  if (clean === '/studio/hygiene') return { name: 'studio-hygiene' };

  if (clean.startsWith('/n/')) {
    const slug = decodeURIComponent(clean.slice(3));
    if (slug) return { name: 'note', slug };
  }
  if (clean.startsWith('/canvas/')) {
    const slug = decodeURIComponent(clean.slice(8));
    if (slug) return { name: 'canvas', slug };
  }
  if (clean === '/canvas') {
    return { name: 'canvas', slug: 'knowledge-tree' };
  }
  return { name: 'not-found', path: clean };
}

export function extractSsrNote(): SsrNotePayload | null {
  if (typeof document === 'undefined') return null;
  const el = document.getElementById('ssr-note');
  if (!el) return null;
  const slug =
    el.getAttribute('data-slug') ||
    (window.location.pathname.startsWith('/n/')
      ? decodeURIComponent(window.location.pathname.slice(3))
      : '');
  const title =
    el.getAttribute('data-title') ||
    el.querySelector('h1')?.textContent?.trim() ||
    document.title.replace(/\s*[—|-]\s*Living Brain.*$/, '').trim() ||
    slug;
  const html = el.innerHTML.trim();
  if (!html) return null;
  const payload: SsrNotePayload = {
    slug,
    title,
    html,
    tree_path: el.getAttribute('data-tree-path') || undefined,
    updated_at: el.getAttribute('data-updated-at') || undefined,
  };
  el.style.display = 'none';
  return payload;
}

interface RouterContextValue {
  pathname: string;
  search: string;
  route: RouteMatch;
  navigate: (to: string, options?: { replace?: boolean }) => void;
  ssrNote: SsrNotePayload | null;
  clearSsrNote: () => void;
}

const RouterContext = createContext<RouterContextValue | null>(null);

export function RouterProvider({
  children,
  initialSsrNote,
}: {
  children: React.ReactNode;
  initialSsrNote: SsrNotePayload | null;
}) {
  const [loc, setLoc] = useState(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
  }));
  const [ssrNote, setSsrNote] = useState<SsrNotePayload | null>(initialSsrNote);

  useEffect(() => {
    const onPopState = () => {
      setLoc({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    const url = new URL(to, window.location.origin);
    if (url.origin !== window.location.origin) {
      window.open(to, '_blank', 'noopener,noreferrer');
      return;
    }
    const nextPath = url.pathname + url.search + url.hash;
    if (options?.replace) {
      window.history.replaceState(null, '', nextPath);
    } else {
      window.history.pushState(null, '', nextPath);
    }
    setLoc({ pathname: url.pathname, search: url.search });
    if (!url.hash) {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
  }, []);

  const clearSsrNote = useCallback(() => setSsrNote(null), []);

  const route = useMemo(() => matchRoute(loc.pathname), [loc.pathname]);

  const value = useMemo<RouterContextValue>(
    () => ({
      pathname: loc.pathname,
      search: loc.search,
      route,
      navigate,
      ssrNote,
      clearSsrNote,
    }),
    [loc.pathname, loc.search, route, navigate, ssrNote, clearSsrNote],
  );

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useRouter(): RouterContextValue {
  const ctx = useContext(RouterContext);
  if (!ctx) throw new Error('useRouter must be used inside RouterProvider');
  return ctx;
}

interface LinkProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  to: string;
  replace?: boolean;
}

export function Link({ to, replace, onClick, children, ...rest }: LinkProps) {
  const { navigate } = useRouter();
  return (
    <a
      href={to}
      onClick={(e) => {
        if (
          e.defaultPrevented ||
          e.button !== 0 ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          e.altKey
        ) {
          return;
        }
        e.preventDefault();
        onClick?.(e);
        navigate(to, { replace });
      }}
      {...rest}
    >
      {children}
    </a>
  );
}
