import { lazy, Suspense } from 'react';
import { BrainProvider } from '@/context/BrainContext';
import { Link, RouterProvider, useRouter } from '@/lib/router';
import type { SsrNotePayload } from '@/types/brain';
import { AppShell } from '@/components/AppShell';
import { CommandPalette } from '@/components/CommandPalette';
import { AuthModal } from '@/components/AuthModal';
import { HomePage } from '@/pages/HomePage';
import { NotePage } from '@/pages/NotePage';

// Strictly route-split heavy visualizers & owner studio views
const TreeExplorerPage = lazy(() => import('@/pages/TreeExplorerPage'));
const GraphPage = lazy(() => import('@/pages/GraphPage'));
const CanvasViewerPage = lazy(() => import('@/pages/CanvasViewerPage'));
const StudioTriagePage = lazy(() => import('@/pages/StudioTriagePage'));
const StudioAgentsPage = lazy(() => import('@/pages/StudioAgentsPage'));
const StudioConflictsPage = lazy(() => import('@/pages/StudioConflictsPage'));

function RouteLoading({ label }: { label: string }) {
  return (
    <div className="page-wrap">
      <div className="panel empty-state mono" style={{ fontSize: 12.5 }}>
        Loading {label}...
      </div>
    </div>
  );
}

function ActiveRoute() {
  const { route } = useRouter();

  switch (route.name) {
    case 'home':
      return <HomePage />;
    case 'note':
      return <NotePage slug={route.slug} />;
    case 'tree':
      return (
        <Suspense fallback={<RouteLoading label="D3 Knowledge Tree" />}>
          <TreeExplorerPage />
        </Suspense>
      );
    case 'graph':
      return (
        <Suspense fallback={<RouteLoading label="Graph View" />}>
          <GraphPage />
        </Suspense>
      );
    case 'canvas':
      return (
        <Suspense fallback={<RouteLoading label="JSON Canvas 1.0 Viewer" />}>
          <CanvasViewerPage slug={route.slug} />
        </Suspense>
      );
    case 'studio-triage':
      return (
        <Suspense fallback={<RouteLoading label="Jev Triage Console" />}>
          <StudioTriagePage />
        </Suspense>
      );
    case 'studio-agents':
      return (
        <Suspense fallback={<RouteLoading label="Agent Memory Inspector" />}>
          <StudioAgentsPage />
        </Suspense>
      );
    case 'studio-conflicts':
      return (
        <Suspense fallback={<RouteLoading label="Conflict Fork Resolver" />}>
          <StudioConflictsPage />
        </Suspense>
      );
    case 'not-found':
      return (
        <div className="page-wrap">
          <div className="panel empty-state">
            <div className="eyebrow">404 · Not Found</div>
            <h1 className="page-title" style={{ fontSize: 26, marginBottom: 8 }}>
              Page not found
            </h1>
            <p style={{ color: 'var(--ink-2)', marginBottom: 18 }}>
              No route matches <code className="mono">{route.path}</code>.
            </p>
            <Link to="/" className="btn btn-primary">
              Return Home
            </Link>
          </div>
        </div>
      );
  }
}

export function App({ initialSsrNote }: { initialSsrNote: SsrNotePayload | null }) {
  return (
    <RouterProvider initialSsrNote={initialSsrNote}>
      <BrainProvider>
        <AppShell>
          <ActiveRoute />
        </AppShell>
        <CommandPalette />
        <AuthModal />
      </BrainProvider>
    </RouterProvider>
  );
}
