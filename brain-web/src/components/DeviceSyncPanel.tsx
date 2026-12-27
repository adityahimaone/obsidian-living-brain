import { useCallback, useEffect, useRef, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { formatRelativeTime } from '@/lib/format';
import type {
  DeviceSyncState,
  DeviceSyncStatus,
  TriggerDeviceSyncResponse,
} from '@/types/brain';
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
  IconAlert,
  IconCheck,
  IconChevronDown,
  IconDevices,
  IconLaptop,
  IconLoader,
  IconMonitor,
  IconRefresh,
  IconServer,
  IconSmartphone,
  IconX,
} from '@/components/Icons';

interface InlineSyncNotice {
  kind: 'success' | 'info' | 'error';
  text: string;
}

function formatSyncFeedback(
  res: TriggerDeviceSyncResponse,
  devices: DeviceSyncStatus[],
): string {
  if (res.message && res.message.trim().length > 0) {
    return res.message.trim();
  }
  const nameById = new Map(devices.map((d) => [d.device_id, d.device_name]));
  const label = (idOrName: string) => nameById.get(idOrName) || idOrName;
  const parts: string[] = [];
  if (res.triggered.length > 0) {
    parts.push(`Triggered sync on ${res.triggered.map(label).join(', ')}`);
  }
  if (res.offline_queued.length > 0) {
    parts.push(`Queued for ${res.offline_queued.map(label).join(', ')} (offline)`);
  }
  return parts.join(' · ') || 'Sync signal dispatched.';
}

function useRemoteDeviceSync(devices: DeviceSyncStatus[]) {
  const { refreshDevices, pushToast } = useBrain();
  const [syncingAll, setSyncingAll] = useState(false);
  const [pendingIds, setPendingIds] = useState<Record<string, boolean>>({});
  const [inlineNotice, setInlineNotice] = useState<InlineSyncNotice | null>(null);
  const clearTimerRef = useRef<number | null>(null);
  const followUpTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (clearTimerRef.current != null) window.clearTimeout(clearTimerRef.current);
      if (followUpTimerRef.current != null) window.clearTimeout(followUpTimerRef.current);
    };
  }, []);

  const showInlineNotice = useCallback((notice: InlineSyncNotice) => {
    setInlineNotice(notice);
    if (clearTimerRef.current != null) window.clearTimeout(clearTimerRef.current);
    clearTimerRef.current = window.setTimeout(() => {
      setInlineNotice(null);
    }, 6500);
  }, []);

  const triggerSync = useCallback(
    async (device?: DeviceSyncStatus) => {
      const targetId = device?.device_id;
      if (targetId) {
        setPendingIds((prev) => ({ ...prev, [targetId]: true }));
      } else {
        setSyncingAll(true);
      }

      try {
        const res = await brainApi.triggerDeviceSync(targetId);
        const text = formatSyncFeedback(res, devices);
        const kind: InlineSyncNotice['kind'] =
          res.triggered.length > 0 ? 'success' : 'info';

        showInlineNotice({ kind, text });
        pushToast({
          kind,
          title: targetId
            ? `Sync requested · ${device?.device_name ?? targetId}`
            : 'Remote sync dispatched',
          detail: text,
        });

        void refreshDevices();
        if (followUpTimerRef.current != null) {
          window.clearTimeout(followUpTimerRef.current);
        }
        followUpTimerRef.current = window.setTimeout(() => {
          void refreshDevices();
        }, 1600);
      } catch (err) {
        const detail =
          err instanceof Error ? err.message : 'Unable to reach braind sync endpoint.';
        showInlineNotice({ kind: 'error', text: detail });
        pushToast({
          kind: 'error',
          title: targetId
            ? `Sync failed · ${device?.device_name ?? targetId}`
            : 'Sync All failed',
          detail,
        });
      } finally {
        if (targetId) {
          setPendingIds((prev) => {
            const next = { ...prev };
            delete next[targetId];
            return next;
          });
        } else {
          setSyncingAll(false);
        }
      }
    },
    [devices, pushToast, refreshDevices, showInlineNotice],
  );

  return {
    syncingAll,
    pendingIds,
    inlineNotice,
    clearInlineNotice: () => setInlineNotice(null),
    triggerSync,
  };
}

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
    case 'never':
      return { label: 'Never synced', pillClass: 'pill-private', tone: 'muted' };
    case 'idle':
      return { label: 'Obsidian closed', pillClass: 'pill-private', tone: 'muted' };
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

function DeviceRowCard({
  device,
  syncPending,
  onTriggerSync,
}: {
  device: DeviceSyncStatus;
  syncPending: boolean;
  onTriggerSync: (device: DeviceSyncStatus) => void;
}) {
  const badge = stateBadgeMeta(device.state);
  const pct = Math.max(0, Math.min(100, Math.round(device.progress_pct)));
  const isClient = device.role !== 'hub';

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
          {isClient && (
            <UiTooltip
              label={
                device.is_ws_connected
                  ? `Trigger immediate sync on ${device.device_name}`
                  : `Queue sync for ${device.device_name} (will run on reconnect)`
              }
              side="top"
            >
              <UiButton
                size="sm"
                className="device-sync-row-btn"
                disabled={syncPending}
                onClick={() => onTriggerSync(device)}
                aria-label={`Sync ${device.device_name}`}
                data-sync-device={device.device_id}
              >
                {syncPending ? <IconLoader size={11} /> : <IconRefresh size={11} />}
                <span>{syncPending ? 'Syncing' : 'Sync'}</span>
              </UiButton>
            </UiTooltip>
          )}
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
function isActiveSyncDevice(d: DeviceSyncStatus): boolean {
  return (
    d.role === 'hub' ||
    d.is_ws_connected ||
    d.state === 'synced' ||
    d.state === 'syncing' ||
    d.state === 'behind' ||
    d.state === 'conflict'
  );
}

function shortDeviceTag(d: DeviceSyncStatus): string {
  if (d.role === 'hub') return 'VPS';
  switch (d.platform.toLowerCase()) {
    case 'macos':
    case 'mac':
    case 'darwin':
      return 'Mac';
    case 'windows':
    case 'win':
      return 'Win';
    case 'android':
      return 'Android';
    case 'ios':
      return 'iOS';
    default: {
      const token = d.device_name.split(/[\s._-]+/)[0] || 'Node';
      return token.slice(0, 8);
    }
  }
}

export function DeviceSyncPanel() {
  const { devices, devicesLoading, refreshDevices } = useBrain();
  const list = devices?.devices ?? [];
  const syncedCount = list.filter((d) => d.state === 'synced').length;
  const onlineCount = list.filter((d) => d.is_ws_connected || d.is_tailscale_online).length;
  const { syncingAll, pendingIds, inlineNotice, clearInlineNotice, triggerSync } =
    useRemoteDeviceSync(list);

  return (
    <section className="panel device-sync-panel" aria-label="Per-Device Sync Status">
      <div className="panel-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <IconDevices size={14} />
          <h2 className="panel-title">Device Sync Mesh</h2>
          <span className="pill tabular">
            {syncedCount} synced · {onlineCount}/{list.length} online
          </span>
          {devices && (
            <span className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
              head seq #{devices.head_seq} · {devices.total_files} files
            </span>
          )}
        </div>
        <div className="device-sync-header-actions">
          <UiTooltip label="Trigger remote sync on all connected client devices" side="left">
            <UiButton
              size="sm"
              variant="primary"
              className="device-sync-all-btn"
              onClick={() => void triggerSync()}
              disabled={syncingAll || list.length === 0}
              aria-label="Sync all devices"
              data-sync-action="all"
            >
              {syncingAll ? <IconLoader size={12} /> : <IconRefresh size={12} />}
              <span>{syncingAll ? 'Syncing…' : 'Sync All'}</span>
            </UiButton>
          </UiTooltip>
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
      </div>

      {inlineNotice && (
        <div
          role={inlineNotice.kind === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className={`device-sync-feedback is-${inlineNotice.kind}`}
        >
          <span className="device-sync-feedback-body">
            {inlineNotice.kind === 'error' ? (
              <IconAlert size={13} />
            ) : (
              <IconCheck size={13} />
            )}
            <span>{inlineNotice.text}</span>
          </span>
          <button
            type="button"
            className="device-sync-feedback-close"
            onClick={clearInlineNotice}
            aria-label="Dismiss sync status"
          >
            <IconX size={12} />
          </button>
        </div>
      )}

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
          list.map((device) => (
            <DeviceRowCard
              key={device.device_id}
              device={device}
              syncPending={Boolean(pendingIds[device.device_id]) || syncingAll}
              onTriggerSync={(d) => void triggerSync(d)}
            />
          ))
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
  const [showOtherPeers, setShowOtherPeers] = useState(false);

  const clientDevices = list.filter((d) => d.role !== 'hub');
  const activeDevices = list.filter(isActiveSyncDevice);
  const otherPeers = list.filter((d) => !isActiveSyncDevice(d));
  const onlineCount = list.filter((d) => d.is_ws_connected || d.is_tailscale_online).length;

  const activeAvgPct =
    activeDevices.length > 0
      ? Math.round(
          activeDevices.reduce((sum, d) => sum + Math.max(0, Math.min(100, d.progress_pct)), 0) /
            activeDevices.length,
        )
      : 0;

  let summaryText = devicesLoading ? '…' : '0';
  if (list.length > 0) {
    if (activeDevices.length > 0 && activeDevices.length <= 2) {
      // Put active client devices before Hub so summary reads crisply: "Mac · VPS 100%"
      const ordered = [...activeDevices].sort((a, b) => {
        if (a.role === 'hub' && b.role !== 'hub') return 1;
        if (b.role === 'hub' && a.role !== 'hub') return -1;
        return a.device_name.localeCompare(b.device_name);
      });
      const tags = Array.from(new Set(ordered.map(shortDeviceTag)));
      summaryText = `${tags.join(' · ')} ${activeAvgPct}%`;
    } else if (activeDevices.length > 2) {
      summaryText = `${activeDevices.length} active · ${activeAvgPct}%`;
    } else {
      summaryText = `${onlineCount}/${list.length} peers`;
    }
  }

  const summaryTooltip =
    activeDevices.length > 0
      ? `${activeDevices.map((d) => `${d.device_name} (${Math.round(d.progress_pct)}%)`).join(', ')} · ${onlineCount}/${list.length} Tailnet peers online`
      : `${onlineCount}/${list.length} Tailnet peers online`;

  const visibleDevices = showOtherPeers ? list : activeDevices.length > 0 ? activeDevices : list;
  const { syncingAll, pendingIds, inlineNotice, triggerSync } = useRemoteDeviceSync(list);

  return (
    <div className="sidebar-device-widget" aria-label="Connected device sync summary">
      <UiCollapsible defaultOpen>
        <UiCollapsibleTrigger className="sidebar-device-trigger">
          <span className="sidebar-device-title">
            <IconDevices size={13} />
            <span>Device Sync</span>
          </span>
          <UiTooltip label={summaryTooltip} side="top">
            <span className="sidebar-device-summary mono tabular">
              <span>{summaryText}</span>
              <IconChevronDown size={12} className="collapsible-chevron" />
            </span>
          </UiTooltip>
        </UiCollapsibleTrigger>

        <UiCollapsiblePanel className="sidebar-device-panel">
          {list.length === 0 ? (
            <div className="sidebar-device-empty mono">
              {devicesLoading ? 'Discovering peers...' : 'Waiting for Tailnet peers'}
            </div>
          ) : (
            <>
              <div className="sidebar-device-list">
                {visibleDevices.map((device) => {
                  const badge = stateBadgeMeta(device.state);
                  const pct = Math.max(0, Math.min(100, Math.round(device.progress_pct)));
                  const isClient = device.role !== 'hub';
                  const isPending = Boolean(pendingIds[device.device_id]) || syncingAll;
                  return (
                    <div key={device.device_id} className="sidebar-device-row">
                      <div className="sidebar-device-row-head">
                        <span className="sidebar-device-row-name">
                          <PlatformIcon platform={device.platform} role={device.role} size={12} />
                          <span className="tree-label">{device.device_name}</span>
                        </span>
                        <span className="sidebar-device-row-actions">
                          <span className="mono tabular sidebar-device-pct">{pct}%</span>
                          {isClient && (
                            <UiTooltip label={`Trigger sync on ${device.device_name}`} side="top">
                              <button
                                type="button"
                                className="sidebar-device-sync-btn"
                                disabled={isPending}
                                onClick={() => void triggerSync(device)}
                                aria-label={`Trigger sync on ${device.device_name}`}
                                data-sidebar-sync-device={device.device_id}
                              >
                                {isPending ? <IconLoader size={11} /> : <IconRefresh size={11} />}
                              </button>
                            </UiTooltip>
                          )}
                        </span>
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

              {activeDevices.length > 0 && otherPeers.length > 0 && (
                <button
                  type="button"
                  className="sidebar-device-peers-toggle mono tabular"
                  onClick={() => setShowOtherPeers((v) => !v)}
                >
                  {showOtherPeers
                    ? `Hide ${otherPeers.length} other Tailnet peer${otherPeers.length === 1 ? '' : 's'}`
                    : `+ ${otherPeers.length} other Tailnet peer${otherPeers.length === 1 ? '' : 's'} (${onlineCount}/${list.length} online)`}
                </button>
              )}

              {clientDevices.length > 0 && (
                <div className="sidebar-device-footer">
                  <UiButton
                    size="sm"
                    className="sidebar-device-sync-all-btn"
                    disabled={syncingAll}
                    onClick={() => void triggerSync()}
                    aria-label="Sync all devices from sidebar"
                  >
                    {syncingAll ? <IconLoader size={11} /> : <IconRefresh size={11} />}
                    <span>{syncingAll ? 'Syncing…' : 'Sync All Devices'}</span>
                  </UiButton>
                </div>
              )}

              {inlineNotice && (
                <div
                  role={inlineNotice.kind === 'error' ? 'alert' : 'status'}
                  className={`sidebar-device-notice is-${inlineNotice.kind}`}
                >
                  {inlineNotice.text}
                </div>
              )}
            </>
          )}
        </UiCollapsiblePanel>
      </UiCollapsible>
    </div>
  );
}
