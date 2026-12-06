import { DEFAULT_EXCLUDED_PREFIXES, SyncStatusSnapshot } from "./types";

const encoder = new TextEncoder();

/**
 * Computes lowercase hex SHA-256 using strictly the Web Crypto API
 * (works on macOS, Windows, iOS, Android, and modern Node without Node's `crypto` module).
 */
export async function sha256Hex(content: string): Promise<string> {
  const bytes = encoder.encode(content);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const view = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Normalizes a vault-relative path to POSIX forward slashes with no leading slash.
 */
export function normalizeVaultPath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/^\.\//, "")
    .replace(/\/{2,}/g, "/");
}

/**
 * Hard-blocked security/system patterns that must NEVER leave the local vault.
 */
const HARD_BLOCKED_BASENAMES = new Set([".env", ".evomem.db", ".ds_store"]);

/**
 * Returns true if the given vault-relative path must never be synced or sent to braind.
 * Always enforces built-in vault-only & system exclusions (`Keys/`, `Finance/`, `.obsidian/`, `.trash/`, `.git/`)
 * in addition to any user-configured prefixes.
 */
export function isExcludedPath(
  rawPath: string,
  configuredPrefixes: string[] = DEFAULT_EXCLUDED_PREFIXES
): boolean {
  const normalized = normalizeVaultPath(rawPath);
  if (!normalized) return true;

  const lower = normalized.toLowerCase();
  const segments = lower.split("/");
  const basename = segments[segments.length - 1] ?? "";

  // Hard security guard: never sync private key files or env files
  if (HARD_BLOCKED_BASENAMES.has(basename)) return true;
  if (basename.startsWith(".env.") || basename.endsWith(".key") || basename.endsWith(".pem")) {
    return true;
  }

  // Always include default vault-only / system exclusions as a safety floor
  const merged = new Set<string>([
    ...DEFAULT_EXCLUDED_PREFIXES,
    ...configuredPrefixes,
  ]);

  for (const rawPrefix of merged) {
    const trimmed = normalizeVaultPath(rawPrefix.trim());
    if (!trimmed) continue;

    const prefixLower = trimmed.toLowerCase();
    const prefixNoSlash = prefixLower.endsWith("/")
      ? prefixLower.slice(0, -1)
      : prefixLower;
    const prefixWithSlash = `${prefixNoSlash}/`;

    // Direct prefix match (e.g. "Keys/api.md", ".obsidian/app.json", "Keys")
    if (lower === prefixNoSlash || lower.startsWith(prefixWithSlash)) {
      return true;
    }

    // Extra safety for vault-only folder names nested under legacy folders (e.g. "Notes/Keys/api.md")
    if (
      (prefixNoSlash === "keys" || prefixNoSlash === "finance") &&
      segments.includes(prefixNoSlash)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Builds the WebSocket URL for `braind` Native Sync from the configured HTTP/HTTPS server URL.
 */
export function buildWsUrl(
  serverUrl: string,
  deviceName: string,
  since: number,
  token: string
): string {
  const trimmed = serverUrl.trim().replace(/\/+$/, "");
  let wsBase: string;
  if (trimmed.startsWith("https://")) {
    wsBase = "wss://" + trimmed.slice("https://".length);
  } else if (trimmed.startsWith("http://")) {
    wsBase = "ws://" + trimmed.slice("http://".length);
  } else if (trimmed.startsWith("wss://") || trimmed.startsWith("ws://")) {
    wsBase = trimmed;
  } else {
    wsBase = "wss://" + trimmed;
  }

  const params = new URLSearchParams();
  params.set("device", deviceName || "obsidian-device");
  params.set("since", String(Math.max(0, Math.floor(since))));
  if (token) {
    params.set("token", token);
  }
  return `${wsBase}/sync/ws?${params.toString()}`;
}

/**
 * Normalizes an HTTP(S) base URL with no trailing slash.
 */
export function normalizeHttpUrl(serverUrl: string): string {
  const trimmed = serverUrl.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("wss://")) {
    return "https://" + trimmed.slice("wss://".length);
  }
  if (trimmed.startsWith("ws://")) {
    return "http://" + trimmed.slice("ws://".length);
  }
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

/**
 * Extracts the `id:` UUIDv7 value from leading YAML frontmatter, if present.
 */
export function extractFrontmatterId(markdown: string): string | null {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const frontmatter = match[1];
  const idMatch = frontmatter.match(/^\s*id\s*:\s*["']?([^"'\r\n#]+?)["']?\s*$/m);
  return idMatch ? idMatch[1].trim() : null;
}

/**
 * Extracts parent directory path of a normalized POSIX vault path.
 */
export function getParentDir(relPath: string): string {
  const norm = normalizeVaultPath(relPath);
  const idx = norm.lastIndexOf("/");
  return idx === -1 ? "" : norm.slice(0, idx);
}

/**
 * Parses `_system/_conflicts/<slug>.<UTC>.<actor>.conflict.md` into readable components.
 */
export function parseConflictForkPath(forkPath: string): {
  slug: string;
  timestamp: string | null;
  losingActor: string;
} {
  const norm = normalizeVaultPath(forkPath);
  const base = norm.split("/").pop() ?? norm;
  const stripped = base.replace(/\.conflict\.md$/i, "");
  // Pattern: <slug>.<YYYY-MM-DDTHH-MM-SSZ>.<actor>
  const match = stripped.match(
    /^(.+?)\.(\d{4}-\d{2}-\d{2}T[\d:-]+Z?)\.(.+)$/
  );
  if (match) {
    return {
      slug: match[1],
      timestamp: match[2],
      losingActor: match[3],
    };
  }
  return {
    slug: stripped,
    timestamp: null,
    losingActor: "unknown",
  };
}

export type DiffLineKind = "add" | "del" | "hunk" | "meta" | "ctx";

export function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith("@@")) return "hunk";
  if (
    line.startsWith("+++") ||
    line.startsWith("---") ||
    line.startsWith("diff --git") ||
    line.startsWith("index ")
  ) {
    return "meta";
  }
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "ctx";
}

/**
 * Formats the live status bar label cleanly.
 */
export function formatStatusBarText(status: SyncStatusSnapshot): string {
  const alerts: string[] = [];
  if (status.triageCount > 0) {
    alerts.push(`${status.triageCount} Triage`);
  }
  if (status.proposalCount > 0) {
    alerts.push(
      `${status.proposalCount} ${status.proposalCount === 1 ? "Proposal" : "Proposals"}`
    );
  }
  if (status.conflictCount > 0) {
    alerts.push(
      `${status.conflictCount} ${status.conflictCount === 1 ? "Conflict" : "Conflicts"}`
    );
  }

  let base: string;
  if (status.state === "offline") {
    base = "Brain: Offline";
  } else if (status.state === "syncing") {
    base = "Brain: Syncing...";
  } else {
    base = `Brain: Synced #${status.lastSyncSeq}`;
  }

  return alerts.length > 0 ? `${base} · ${alerts.join(" · ")}` : base;
}

/**
 * Generates a short collision-resistant request ID without Node `crypto`.
 */
export function makeRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Parses comma- or newline-separated prefix strings from settings UI.
 */
export function parsePrefixList(raw: string): string[] {
  return raw
    .split(/[,\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
