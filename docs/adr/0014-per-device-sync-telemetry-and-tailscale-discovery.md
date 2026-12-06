# ADR-0014: Per-Device Sync Telemetry & Tailscale Peer Discovery

- **Status:** Accepted (Extends [ADR-0012](0012-single-process-rust-core-and-native-sync.md))
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
[ADR-0012](0012-single-process-rust-core-and-native-sync.md) replaced CouchDB with `braind`'s Native WebSocket Revision-Cursor Sync Engine (`WSS /sync/ws` + monotonic `sync_log`) and the cross-platform `brain-companion` Obsidian plugin (macOS, Windows, iOS, Android).

When operating a multi-device personal brain across a MacBook Pro, Windows workstation, Android phone, and 24/7 Linux VPS Hub, the owner needs immediate, trustworthy visibility into **which devices are online, how far synced each device is (`%`, `synced_files / total_files`, `last_sync_seq / head_seq`), and whether any device is behind, offline, or holding a conflict**:
1. A connected `brain-companion` client knows its exact local catch-up progress (`synced_files`, `total_files`, `pending_ops`, `last_sync_seq`).
2. However, devices that are powered off, asleep, or have not opened Obsidian recently do not hold an active WebSocket connection—yet Tailscale on the VPS knows their exact Tailnet IP, OS, online reachability, and `LastSeen` timestamp.

## Decision

Implement a **Dual-Source Per-Device Sync Telemetry Architecture** persisted in SQLite and streamed live to both `brain-web` and `brain-companion`:

### 1. SQLite Telemetry Table (`sync_devices`)
Add a `sync_devices` table to `/var/lib/brain/index.db` alongside `sync_log`:

```sql
CREATE TABLE sync_devices (
    device_id           TEXT PRIMARY KEY,          -- Stable plugin UUID (or tailscale:<node_id> / vps-hub)
    device_name         TEXT NOT NULL,             -- e.g. 'adityas-macbook-pro', 'aditya-s24', 'VPS Hub'
    platform            TEXT NOT NULL,             -- 'macos' | 'windows' | 'android' | 'ios' | 'linux'
    tailnet_ip          TEXT,                      -- 100.x.y.z from Tailscale peer discovery
    last_sync_seq       INTEGER NOT NULL DEFAULT 0,
    synced_files        INTEGER NOT NULL DEFAULT 0,
    total_files         INTEGER NOT NULL DEFAULT 0,
    progress_pct        INTEGER NOT NULL DEFAULT 0, -- 0..100 computed against head_seq & pending_ops
    state               TEXT NOT NULL DEFAULT 'offline', -- 'synced' | 'syncing' | 'behind' | 'offline' | 'conflict'
    pending_ops         INTEGER NOT NULL DEFAULT 0,
    app_version         TEXT,
    is_tailscale_online INTEGER NOT NULL DEFAULT 0,
    last_seen_at        TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);
```

API responses pair each device row with the canonical hub `head_seq` (from `MAX(sync_log.seq)`) and canonical vault `total_files` so every UI surface renders exact `progress_pct`, `synced_files / total_files`, and `last_sync_seq / head_seq`:
- `progress_pct` evaluates to `100` when `last_sync_seq >= head_seq && pending_ops == 0` (and always `100` for the VPS Hub itself).
- Otherwise, `progress_pct` is calculated from `synced_files / total_files` during batch catch-up or `last_sync_seq / head_seq` when lagging behind `head_seq`.

### 2. Dual-Source Telemetry Pipeline
1. **Source A — Real-Time `brain-companion` WebSocket Status Frames (`/sync/ws`):**
   - Each `brain-companion` installation generates and persists a stable UUID `device_id` (`crypto.randomUUID()`) and detects its normalized `platform` (`macos | windows | ios | android | linux`) via Obsidian's `Platform` API.
   - The plugin emits `{ type: "status", device_id, device_name, platform, last_sync_seq, synced_files, total_files, pending_ops, state, app_version }` frames over `WSS /sync/ws`:
     - On WebSocket connect / auth ack
     - Incrementally during batch catch-up (`/sync/changes?since=<seq>`)—throttled (e.g., every 5 files or 500 ms) with `state: "syncing"` and exact file counts
     - On catch-up completion (`state: "synced"`, `pending_ops: 0`)
     - On conflict detection (`state: "conflict"`)
     - On a periodic 30-second heartbeat while connected
   - `braind` automatically upserts `sync_devices` on WS open, status frame, push/ack, and marks the device `offline` (or preserves last known `last_sync_seq` / `progress_pct`) on WS disconnect.
2. **Source B — 30-Second VPS Tailscale Peer Discovery:**
   - A lightweight background Tokio task in `brain-server` executes `tailscale status --json` every 30 seconds (gracefully skipped with zero error spam if the `tailscale` binary is absent in local dev or CI).
   - Parses `Self` as the canonical **VPS Hub** (`platform: "linux"`, `state: "synced"`, `progress_pct: 100`, `last_sync_seq: head_seq`) and every Tailnet `Peer` (`HostName`, normalized `OS`, primary `TailscaleIPs[0]`, `Online`, `LastSeen`).
   - **Non-Destructive Merge Law:** Tailscale discovery enriches `tailnet_ip`, `is_tailscale_online`, and registers offline/unopened peers (Mac, Windows, Android, Linux) into `sync_devices`, but MUST NEVER overwrite higher-precision live sync progress (`last_sync_seq`, `synced_files`, `progress_pct`, `state: "syncing" | "conflict"`) reported by an active `brain-companion` WebSocket session.

### 3. Unified Query & Live Streaming Contracts
- **Public Web Plane (Owner-Authenticated):** `GET /api/devices` returns `{ head_seq, total_files, devices: [DeviceSyncStatus] }` (gated by [ADR-0013](0013-full-vault-lock-and-password-passkey-auth.md): returns `401` when unauthenticated), where each `DeviceSyncStatus` carries `device_id`, `device_name`, `platform`, `role` (`"hub" | "client"`), `tailnet_ip`, `last_sync_seq`, `head_seq`, `synced_files`, `total_files`, `progress_pct`, `state`, `pending_ops`, `app_version`, `is_tailscale_online`, `is_ws_connected`, `last_seen_at`, and `updated_at`.
- **Tailnet Plane (Bearer-Authenticated):** `GET /api/plugin/devices` returns the identical `{ head_seq, total_files, devices: [DeviceSyncStatus] }` payload for the Obsidian `Brain: View Devices Sync Status` modal.
- **Live SSE Broadcast:** Whenever any device connects, reports batch progress, completes sync, hits a conflict, or transitions online/offline, `braind` emits `event: device_sync_updated` with `{ type: "device_sync_updated", timestamp, device, payload: { device } }` over `/api/events` so the `brain-web` Sidebar widget and Owner Dashboard progress bars update in real time without polling.

## Consequences

### Positive
- **Complete Fleet Visibility:** The owner sees every Tailnet device (e.g., `VPS Hub 100%`, `MacBook Pro 100%`, `Windows RTX 4070 100%`, `Android S24 80%`) in both the Web Portal and Obsidian, even before Obsidian is opened on a newly booted machine.
- **Zero Extra Infrastructure RAM:** On-demand `tailscale status --json` invocation every 30 seconds and an in-process SQLite table add **<1 MB RAM** to `braind`, preserving the `~12–25 MB` RSS budget.
- **Actionable Sync Confidence:** Live percentage and `last_sync_seq / head_seq` counters eliminate the "did my mobile edit actually reach the VPS?" uncertainty common in file-sync tools.

### Trade-offs
- **Hostname / Device-ID Reconciliation:** A Tailscale peer discovered before its first `brain-companion` connection uses a Tailscale-derived identifier until matched by `device_name`/`tailnet_ip` with the plugin's persistent `device_id`; merge logic must deduplicate cleanly by `device_id` and normalized `device_name` / `tailnet_ip`.
- **Subprocess Dependency for Peer Discovery:** Requires read access to `tailscale status --json` on the VPS (read-only local Tailscale socket); local dev environments without Tailscale seamlessly fall back to WebSocket-only device telemetry.
