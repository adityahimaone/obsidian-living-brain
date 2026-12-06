import { lazy, Suspense } from 'react';
import { Link, useRouter } from '@/lib/router';
import { AppShell } from '@/components/AppShell';
import { CommandPalette } from '@/components/CommandPalette';
import { SecurityModal } from '@/components/SecurityModal';
import { DitherSkeleton } from '@/components/DitherSurface';
import { HomePage } from '@/pages/HomePage';
import { NotePage } from '@/pages/NotePage';

const MillerBrowserPage = lazy(() => import('@/pages/MillerBrowserPage'));
const TreeExplorerPage = lazy(() => import('@/pages/TreeExplorerPage'));
const GraphPage = lazy(() => import('@/pages/GraphPage'));
const CanvasViewerPage = lazy(() => import('@/pages/CanvasViewerPage'));
const StudioTriagePage = lazy(() => import('@/pages/StudioTriagePage'));
const StudioAgentsPage = lazy(() => import('@/pages/StudioAgentsPage'));
const StudioConflictsPage = lazy(() => import('@/pages/StudioConflictsPage'));
const StudioHygienePage = lazy(() => import('@/pages/StudioHygienePage'));

function RouteLoading({ label }: { label: string }) {
  return (
    <div className="page-wrap">
      <div className="panel" style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="mono" style={{ fontSize: 12, color: 'var(--ink-3)' }}>
          Loading {label}...
        </div>
        <DitherSkeleton height={18} width="42%" />
        <DitherSkeleton height={12} width="84%" />
        <DitherSkeleton height={12} width="68%" />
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
    case 'browse':
      return (
        <Suspense fallback={<RouteLoading label="Miller Columns Explorer" />}>
          <MillerBrowserPage />
        </Suspense>
      );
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
    case 'studio-hygiene':
      return (
        <Suspense fallback={<RouteLoading label="Vault Hygiene & Trash Scanner" />}>
          <StudioHygienePage />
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

export default function UnlockedApp() {
  return (
    <>
      <AppShell>
        <ActiveRoute />
      </AppShell>
      <CommandPalette />
      <SecurityModal />
    </>
  );
}
