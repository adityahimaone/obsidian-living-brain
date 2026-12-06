import { useBrain } from '@/context/BrainContext';
import { formatRelativeTime } from '@/lib/format';
import type { DeviceSyncState, DeviceSyncStatus } from '@/types/brain';
import { DitherProgressBar, DitherSkeleton } from '@/components/DitherSurface';
import type { DitherTone } from '@/components/DitherSurface';
import {
  UiButton,
  UiCollapsible,
  UiCollapsiblePanel,
  UiCollapsibleTrigger,
  UiTooltip,
} from '@/components/ui';
import {
  IconChevronDown,
  IconDevices,
  IconLaptop,
  IconMonitor,
  IconRefresh,
  IconServer,
  IconSmartphone,
} from '@/components/Icons';

function PlatformIcon({
  platform,
  role,
  size = 15,
}: {
  platform: string;
  role: string;
  size?: number;
}) {
  if (role === 'hub') return <IconServer size={size} />;
  const p = platform.toLowerCase();
  if (p === 'macos' || p === 'mac' || p === 'darwin') return <IconLaptop size={size} />;
  if (p === 'windows' || p === 'win') return <IconMonitor size={size} />;
  if (p === 'android' || p === 'ios') return <IconSmartphone size={size} />;
  return <IconServer size={size} />;
}

function stateBadgeMeta(state: DeviceSyncState): {
  label: string;
  pillClass: string;
  tone: DitherTone;
} {
  switch (state) {
    case 'synced':
      return { label: 'Synced', pillClass: 'pill-public', tone: 'ok' };
    case 'syncing':
      return { label: 'Syncing', pillClass: 'pill-accent', tone: 'accent' };
    case 'behind':
      return { label: 'Behind', pillClass: 'pill-warn', tone: 'warn' };
    case 'conflict':
      return { label: 'Conflict', pillClass: 'pill-danger', tone: 'danger' };
    case 'offline':
    default:
      return { label: 'Offline', pillClass: 'pill-private', tone: 'muted' };
  }
}

function platformLabel(platform: string, role: string): string {
  if (role === 'hub') return 'VPS Hub';
  switch (platform.toLowerCase()) {
    case 'macos':
      return 'macOS';
    case 'windows':
      return 'Windows';
    case 'android':
      return 'Android';
    case 'ios':
      return 'iOS';
    default:
      return 'Linux';
  }
}

function DeviceRowCard({ device }: { device: DeviceSyncStatus }) {
  const badge = stateBadgeMeta(device.state);
  const pct = Math.max(0, Math.min(100, Math.round(device.progress_pct)));

  return (
    <div className="device-sync-card" data-device-id={device.device_id}>
      <div className="device-sync-card-top">
        <div className="device-sync-identity">
          <span className={`device-platform-icon ${device.is_ws_connected || device.is_tailscale_online ? 'is-online' : ''}`}>
            <PlatformIcon platform={device.platform} role={device.role} size={15} />
          </span>
          <div style={{ minWidth: 0 }}>
            <div className="device-sync-name">{device.device_name}</div>
            <div className="device-sync-sub mono">
              <span>{platformLabel(device.platform, device.role)}</span>
              {device.tailnet_ip && <span> · {device.tailnet_ip}</span>}
            </div>
          </div>
        </div>

        <div className="device-sync-right">
          <span className={`pill ${badge.pillClass}`}>{badge.label}</span>
          <span className="device-sync-pct mono tabular">{pct}%</span>
        </div>
      </div>

      <DitherProgressBar
        value={pct}
        tone={badge.tone}
        label={`${device.device_name} sync progress ${pct}%`}
      />

      <div className="device-sync-meta mono tabular">
        <span>
          seq {device.last_sync_seq} / {device.head_seq}
          {device.total_files > 0 ? ` · ${device.synced_files}/${device.total_files} files` : ''}
          {device.pending_ops > 0 ? ` · ${device.pending_ops} pending` : ''}
        </span>
        <span>{formatRelativeTime(device.last_seen_at)}</span>
      </div>
    </div>
  );
}

/**
 * Full expandable Device Sync Status & Progress panel for the Owner Dashboard.
 */
export function DeviceSyncPanel() {
  const { devices, devicesLoading, refreshDevices } = useBrain();
  const list = devices?.devices ?? [];
  const syncedCount = list.filter((d) => d.state === 'synced').length;

  return (
    <section className="panel device-sync-panel" aria-label="Per-Device Sync Status">
      <div className="panel-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <IconDevices size={14} />
          <h2 className="panel-title">Device Sync Mesh</h2>
          <span className="pill tabular">
            {syncedCount}/{list.length} synced
          </span>
          {devices && (
            <span className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
              head seq #{devices.head_seq} · {devices.total_files} files
            </span>
          )}
        </div>
        <UiTooltip label="Refresh device telemetry" side="left">
          <UiButton
            size="sm"
            variant="ghost"
            onClick={() => void refreshDevices()}
            disabled={devicesLoading}
            aria-label="Refresh device sync status"
          >
            <IconRefresh size={13} className={devicesLoading ? 'spin' : undefined} />
            <span>Refresh</span>
          </UiButton>
        </UiTooltip>
      </div>

      <div className="device-sync-grid">
        {devicesLoading && list.length === 0 ? (
          <>
            <div className="device-sync-card">
              <DitherSkeleton height={16} width="55%" />
              <DitherSkeleton height={10} width="100%" />
              <DitherSkeleton height={12} width="70%" />
            </div>
            <div className="device-sync-card">
              <DitherSkeleton height={16} width="60%" />
              <DitherSkeleton height={10} width="100%" />
              <DitherSkeleton height={12} width="65%" />
            </div>
          </>
        ) : list.length === 0 ? (
          <div className="device-sync-empty">
            No synced devices reported yet. Connect Obsidian Companion over Tailscale to stream
            live per-device sync progress.
          </div>
        ) : (
          list.map((device) => <DeviceRowCard key={device.device_id} device={device} />)
        )}
      </div>
    </section>
  );
}

/**
 * Compact live device sync summary pinned cleanly at the bottom of the Sidebar.
 * Expandable via @ui-sdk/react Collapsible.
 */
export function SidebarDeviceWidget() {
  const { devices, devicesLoading } = useBrain();
  const list = devices?.devices ?? [];
  const onlineCount = list.filter((d) => d.is_ws_connected || d.is_tailscale_online).length;
  const avgPct =
    list.length > 0
      ? Math.round(list.reduce((sum, d) => sum + d.progress_pct, 0) / list.length)
      : 0;

  return (
    <div className="sidebar-device-widget" aria-label="Connected device sync summary">
      <UiCollapsible defaultOpen>
        <UiCollapsibleTrigger className="sidebar-device-trigger">
          <span className="sidebar-device-title">
            <IconDevices size={13} />
            <span>Device Sync</span>
          </span>
          <span className="sidebar-device-summary mono tabular">
            <span>
              {list.length > 0 ? `${onlineCount}/${list.length} · ${avgPct}%` : devicesLoading ? '…' : '0'}
            </span>
            <IconChevronDown size={12} className="collapsible-chevron" />
          </span>
        </UiCollapsibleTrigger>

        <UiCollapsiblePanel className="sidebar-device-panel">
          {list.length === 0 ? (
            <div className="sidebar-device-empty mono">
              {devicesLoading ? 'Discovering peers...' : 'Waiting for Tailnet peers'}
            </div>
          ) : (
            <div className="sidebar-device-list">
              {list.map((device) => {
                const badge = stateBadgeMeta(device.state);
                const pct = Math.max(0, Math.min(100, Math.round(device.progress_pct)));
                return (
                  <div key={device.device_id} className="sidebar-device-row">
                    <div className="sidebar-device-row-head">
                      <span className="sidebar-device-row-name">
                        <PlatformIcon platform={device.platform} role={device.role} size={12} />
                        <span className="tree-label">{device.device_name}</span>
                      </span>
                      <span className="mono tabular sidebar-device-pct">{pct}%</span>
                    </div>
                    <DitherProgressBar
                      value={pct}
                      tone={badge.tone}
                      compact
                      label={`${device.device_name} ${pct}%`}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </UiCollapsiblePanel>
      </UiCollapsible>
    </div>
  );
}
