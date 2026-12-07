import { lazy, Suspense } from 'react';
import { BrainProvider, useBrain } from '@/context/BrainContext';
import { RouterProvider } from '@/lib/router';
import type { SsrNotePayload } from '@/types/brain';
import { BrainLogo } from '@/components/BrainLogo';
import { LockScreen } from '@/components/LockScreen';
import { DitherSkeleton } from '@/components/DitherSurface';

const UnlockedApp = lazy(() => import('@/components/UnlockedApp'));

function BootPlaceholder({ label }: { label: string }) {
  return (
    <div className="vault-boot-screen" aria-label={label}>
      <div className="vault-boot-card">
        <BrainLogo size={36} variant="mark" />
        <DitherSkeleton height={10} width={160} />
      </div>
    </div>
  );
}

function VaultGate() {
  const { auth, authLoading } = useBrain();

  if (authLoading) {
    return <BootPlaceholder label="Checking vault lock status" />;
  }

  if (!auth.authenticated) {
    return <LockScreen />;
  }

  return (
    <Suspense fallback={<BootPlaceholder label="Unlocking Living Brain" />}>
      <UnlockedApp />
    </Suspense>
  );
}

export function App({ initialSsrNote }: { initialSsrNote: SsrNotePayload | null }) {
  return (
    <RouterProvider initialSsrNote={initialSsrNote}>
      <BrainProvider>
        <VaultGate />
      </BrainProvider>
    </RouterProvider>
  );
}
