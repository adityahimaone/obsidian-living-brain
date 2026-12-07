import { lazy, Suspense } from 'react';
import { Link, useRouter } from '@/lib/router';
import { AppShell } from '@/components/AppShell';
import { CommandPalette } from '@/components/CommandPalette';
import { SecurityModal } from '@/components/SecurityModal';
import {
  MillerColumnsSkeleton,
  StageCanvasLoader,
  StudioListSkeleton,
} from '@/components/Skeletons';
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

function StageSuspenseFallback({
  variant,
  label,
  subtitle,
}: {
  variant: 'tree' | 'graph' | 'canvas';
  label: string;
  subtitle: string;
}) {
  return (
    <div className="stage-page">
      <div className="stage-canvas-wrap">
        <StageCanvasLoader variant={variant} label={label} subtitle={subtitle} />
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
        <Suspense
          fallback={
            <div className="stage-page miller-page">
              <div className="miller-track">
                <MillerColumnsSkeleton columns={3} />
              </div>
            </div>
          }
        >
          <MillerBrowserPage />
        </Suspense>
      );
    case 'tree':
      return (
        <Suspense
          fallback={
            <StageSuspenseFallback
              variant="tree"
              label="Loading Knowledge Tree…"
              subtitle="Preparing D3 hierarchy layout"
            />
          }
        >
          <TreeExplorerPage />
        </Suspense>
      );
    case 'graph':
      return (
        <Suspense
          fallback={
            <StageSuspenseFallback
              variant="graph"
              label="Loading Global Graph…"
              subtitle="Initializing 60 FPS force simulation"
            />
          }
        >
          <GraphPage />
        </Suspense>
      );
    case 'canvas':
      return (
        <Suspense
          fallback={
            <StageSuspenseFallback
              variant="canvas"
              label="Loading Canvas Viewer…"
              subtitle="Parsing JSON Canvas 1.0 graph"
            />
          }
        >
          <CanvasViewerPage slug={route.slug} />
        </Suspense>
      );
    case 'studio-triage':
      return (
        <Suspense fallback={<StudioListSkeleton withHeader rows={5} />}>
          <StudioTriagePage />
        </Suspense>
      );
    case 'studio-agents':
      return (
        <Suspense fallback={<StudioListSkeleton withHeader rows={5} />}>
          <StudioAgentsPage />
        </Suspense>
      );
    case 'studio-conflicts':
      return (
        <Suspense fallback={<StudioListSkeleton withHeader rows={4} />}>
          <StudioConflictsPage />
        </Suspense>
      );
    case 'studio-hygiene':
      return (
        <Suspense fallback={<StudioListSkeleton withHeader rows={6} />}>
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
