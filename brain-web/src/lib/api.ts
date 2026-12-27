import type {
  AuthSession,
  BrainSseEvent,
  BulkMoveResponse,
  BulkRestoreResponse,
  BulkTrashResponse,
  CanvasSummary,
  ConflictFork,
  DeviceSyncStatus,
  DevicesResponse,
  EmptyTrashResponse,
  FolderFileItem,
  FolderNode,
  FolderRenameResponse,
  FoldersResponse,
  FolderTrashResponse,
  GraphResponse,
  HygieneCandidate,
  HygieneDuplicateGroup,
  HygienePreviewResponse,
  HygieneScanReport,
  JsonCanvasDocument,
  KnowledgeTreeNode,
  KnowledgeTreeResponse,
  NoteDetail,
  NoteSummary,
  PasskeyRecord,
  PurgeTrashedResponse,
  RenameNoteResponse,
  RestoreTrashedResponse,
  SearchHit,
  SoftDeleteResponse,
  StagedProposal,
  StudioActivityResponse,
  TrashListResponse,
  TrashedItem,
  TreeNoteItem,
  TriageItem,
  TriggerDeviceSyncResponse,
} from '@/types/brain';
import { slugify } from './format';

export const IS_DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true';

let demoOwnerFlag = false;

export class ApiError extends Error {
  status: number;
  data: unknown;
  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
    ...init,
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    if (parsed && typeof parsed === 'object') {
      const rec = parsed as Record<string, unknown>;
      if (rec.error != null) msg = String(rec.error);
      else if (rec.message != null) msg = String(rec.message);
    }
    throw new ApiError(res.status, msg, parsed);
  }
  return parsed as T;
}

function asArray<T>(input: unknown, ...keys: string[]): T[] {
  if (Array.isArray(input)) return input as T[];
  if (input && typeof input === 'object') {
    const rec = input as Record<string, unknown>;
    for (const k of keys) {
      if (Array.isArray(rec[k])) return rec[k] as T[];
    }
  }
  return [];
}

function normalizeNoteSummary(raw: Record<string, unknown>): NoteSummary {
  const fm =
    raw.frontmatter && typeof raw.frontmatter === 'object'
      ? (raw.frontmatter as Record<string, unknown>)
      : {};
  const tagsRaw = raw.tags ?? fm.tags;
  const tags = Array.isArray(tagsRaw)
    ? tagsRaw.map(String)
    : typeof tagsRaw === 'string'
      ? tagsRaw.split(/[,\s]+/).filter(Boolean)
      : [];
  const facetsRaw = raw.tree_facets ?? fm.tree_facets;
  const tree_facets = Array.isArray(facetsRaw) ? facetsRaw.map(String) : [];

  return {
    id: String(raw.id ?? raw.slug ?? ''),
    slug: String(raw.slug ?? slugify(String(raw.title ?? raw.rel_path ?? ''))),
    rel_path: String(raw.rel_path ?? raw.path ?? ''),
    title: String(raw.title ?? raw.slug ?? 'Untitled'),
    security_zone: (raw.security_zone ?? raw.zone ?? fm.zone) === 'public' ? 'public' : 'private',
    tree_path: raw.tree_path != null ? String(raw.tree_path) : fm.tree_path != null ? String(fm.tree_path) : null,
    tree_facets,
    note_type: raw.note_type != null ? String(raw.note_type) : fm.note_type != null ? String(fm.note_type) : null,
    maturity: typeof raw.maturity === 'number' ? raw.maturity : typeof fm.maturity === 'number' ? fm.maturity : null,
    author_type: String(raw.author_type ?? fm.author_type ?? 'human'),
    author_id: String(raw.author_id ?? fm.author_id ?? 'owner'),
    content_sha256: String(raw.content_sha256 ?? raw.sha256 ?? ''),
    word_count: Number(raw.word_count ?? 0),
    backlink_count: raw.backlink_count != null ? Number(raw.backlink_count) : undefined,
    size_bytes: raw.size_bytes != null ? Number(raw.size_bytes) : undefined,
    tags,
    created_at: String(raw.created_at ?? ''),
    updated_at: String(raw.updated_at ?? raw.created_at ?? ''),
    excerpt: raw.excerpt != null ? String(raw.excerpt) : raw.snippet != null ? String(raw.snippet) : undefined,
    jev_confidence: typeof raw.jev_confidence === 'number' ? raw.jev_confidence : typeof fm.jev_confidence === 'number' ? fm.jev_confidence : null,
    jev_locked: Boolean(raw.jev_locked ?? fm.jev_locked ?? false),
  };
}

function normalizeNoteDetail(raw: Record<string, unknown>): NoteDetail {
  const summary = normalizeNoteSummary(raw);
  let frontmatter: Record<string, unknown> = {};
  if (raw.frontmatter && typeof raw.frontmatter === 'object') {
    frontmatter = raw.frontmatter as Record<string, unknown>;
  } else if (typeof raw.frontmatter_json === 'string') {
    try {
      frontmatter = JSON.parse(raw.frontmatter_json) as Record<string, unknown>;
    } catch {
      frontmatter = {};
    }
  }
  const headings = asArray<Record<string, unknown>>(raw.headings ?? raw.toc).map((h) => ({
    level: Number(h.level ?? 2),
    text: String(h.text ?? h.title ?? ''),
    id: String(h.id ?? slugify(String(h.text ?? h.title ?? ''))),
  }));
  const mapLinks = (val: unknown) =>
    asArray<Record<string, unknown>>(val).map((l) => ({
      id: String(l.id ?? l.slug ?? ''),
      slug: String(l.slug ?? slugify(String(l.title ?? ''))),
      title: String(l.title ?? l.slug ?? ''),
      rel_path: l.rel_path ? String(l.rel_path) : undefined,
      tree_path: l.tree_path ? String(l.tree_path) : null,
      edge_type: l.edge_type ? String(l.edge_type) : 'wikilink',
      excerpt: l.excerpt ? String(l.excerpt) : undefined,
    }));

  return {
    ...summary,
    frontmatter,
    raw_markdown: raw.raw_markdown != null ? String(raw.raw_markdown) : raw.content != null ? String(raw.content) : undefined,
    rendered_html: String(raw.rendered_html ?? raw.html ?? ''),
    headings,
    backlinks: mapLinks(raw.backlinks),
    outgoing_links: mapLinks(raw.outgoing_links ?? raw.outgoing),
    publish: Boolean(raw.publish ?? frontmatter.publish ?? summary.security_zone === 'public'),
    jev_classified_at: raw.jev_classified_at ? String(raw.jev_classified_at) : null,
  };
}

function normalizeTreeNoteItem(n: Record<string, unknown>): TreeNoteItem {
  return {
    id: String(n.id ?? n.slug ?? ''),
    slug: String(n.slug ?? ''),
    title: String(n.title ?? n.slug ?? ''),
    rel_path: n.rel_path != null ? String(n.rel_path) : undefined,
    excerpt: n.excerpt != null ? String(n.excerpt) : undefined,
    word_count: n.word_count != null ? Number(n.word_count) : undefined,
    backlink_count: n.backlink_count != null ? Number(n.backlink_count) : undefined,
    size_bytes: n.size_bytes != null ? Number(n.size_bytes) : undefined,
    maturity: typeof n.maturity === 'number' ? n.maturity : null,
    note_type: n.note_type ? String(n.note_type) : null,
    security_zone: n.security_zone === 'public' || n.zone === 'public' ? 'public' : 'private',
    author_type: n.author_type ? String(n.author_type) : undefined,
    updated_at: n.updated_at ? String(n.updated_at) : undefined,
    is_primary: n.is_primary !== false,
  };
}

function normalizeTreeNode(raw: Record<string, unknown>): KnowledgeTreeNode {
  return {
    id: String(raw.id ?? raw.node_path ?? raw.path ?? ''),
    label: String(raw.label ?? raw.name ?? raw.id ?? ''),
    color: raw.color ? String(raw.color) : undefined,
    disk_dir: raw.disk_dir ? String(raw.disk_dir) : undefined,
    description: raw.description ? String(raw.description) : undefined,
    note_count: Number(raw.note_count ?? raw.count ?? 0),
    direct_count: raw.direct_count != null ? Number(raw.direct_count) : undefined,
    avg_maturity: typeof raw.avg_maturity === 'number' ? raw.avg_maturity : null,
    children: asArray<Record<string, unknown>>(raw.children).map(normalizeTreeNode),
    notes: asArray<Record<string, unknown>>(raw.notes ?? raw.top_notes).map(normalizeTreeNoteItem),
  };
}

function normalizeFolderFile(raw: Record<string, unknown>): FolderFileItem {
  const relPath = String(raw.rel_path ?? raw.path ?? '');
  const kindRaw = String(raw.kind ?? raw.file_type ?? raw.type ?? '').toLowerCase();
  const isCanvas = kindRaw === 'canvas' || relPath.toLowerCase().endsWith('.canvas');
  const fileName = String(raw.name ?? (relPath.split('/').pop() || raw.title || raw.slug || 'Untitled'));
  return {
    kind: isCanvas ? 'canvas' : 'note',
    id: raw.id != null ? String(raw.id) : null,
    slug: String(raw.slug ?? slugify(String(raw.title ?? fileName))),
    title: String(raw.title ?? fileName.replace(/\.(md|canvas)$/i, '')),
    name: fileName,
    rel_path: relPath,
    tree_path: raw.tree_path != null ? String(raw.tree_path) : null,
    security_zone: raw.security_zone === 'public' || raw.zone === 'public' ? 'public' : 'private',
    excerpt: raw.excerpt != null ? String(raw.excerpt) : undefined,
    word_count: raw.word_count != null ? Number(raw.word_count) : undefined,
    backlink_count: raw.backlink_count != null ? Number(raw.backlink_count) : undefined,
    size_bytes: raw.size_bytes != null ? Number(raw.size_bytes) : undefined,
    updated_at: raw.updated_at ? String(raw.updated_at) : undefined,
  };
}

function normalizeFolderNode(raw: Record<string, unknown>): FolderNode {
  const folders = asArray<Record<string, unknown>>(raw.folders ?? raw.children ?? raw.subfolders).map(
    normalizeFolderNode,
  );
  const files = asArray<Record<string, unknown>>(raw.files ?? raw.notes ?? raw.items).map(
    normalizeFolderFile,
  );
  const computedFileCount =
    files.length + folders.reduce((sum, child) => sum + child.file_count, 0);
  const computedNoteCount =
    files.filter((f) => f.kind === 'note').length +
    folders.reduce((sum, child) => sum + child.note_count, 0);
  return {
    name: String(raw.name ?? raw.label ?? raw.path ?? ''),
    path: String(raw.path ?? raw.rel_path ?? raw.name ?? ''),
    note_count: typeof raw.note_count === 'number' ? raw.note_count : computedNoteCount,
    file_count:
      typeof raw.file_count === 'number'
        ? raw.file_count
        : typeof raw.count === 'number'
          ? raw.count
          : computedFileCount,
    folders,
    files,
  };
}

function buildFoldersClientSide(
  notes: NoteSummary[],
  canvases: CanvasSummary[],
): FoldersResponse {
  interface MutableDir {
    name: string;
    path: string;
    subfolders: Map<string, MutableDir>;
    files: FolderFileItem[];
  }

  const root: MutableDir = { name: '', path: '', subfolders: new Map(), files: [] };

  const insertFile = (file: FolderFileItem) => {
    const cleanPath = file.rel_path.replace(/^\/+|\/+$/g, '');
    const parts = cleanPath ? cleanPath.split('/').filter(Boolean) : [];
    if (parts.length <= 1) {
      root.files.push(file);
      return;
    }
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      let next = cursor.subfolders.get(seg);
      if (!next) {
        next = {
          name: seg,
          path: cursor.path ? `${cursor.path}/${seg}` : seg,
          subfolders: new Map(),
          files: [],
        };
        cursor.subfolders.set(seg, next);
      }
      cursor = next;
    }
    cursor.files.push(file);
  };

  for (const n of notes) {
    const fileName = n.rel_path.split('/').pop() || `${n.slug}.md`;
    insertFile({
      kind: 'note',
      id: n.id,
      slug: n.slug,
      title: n.title,
      name: fileName,
      rel_path: n.rel_path,
      tree_path: n.tree_path,
      security_zone: n.security_zone,
      excerpt: n.excerpt,
      word_count: n.word_count,
      backlink_count: n.backlink_count,
      size_bytes: n.size_bytes,
      updated_at: n.updated_at,
    });
  }

  for (const c of canvases) {
    const relPath = c.rel_path || `60-Canvases/${c.slug}.canvas`;
    const fileName = relPath.split('/').pop() || `${c.slug}.canvas`;
    insertFile({
      kind: 'canvas',
      id: null,
      slug: c.slug,
      title: c.title,
      name: fileName,
      rel_path: relPath,
      tree_path: null,
      security_zone: c.security_zone ?? 'private',
    });
  }

  const cmp = (a: string, b: string) =>
    a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

  const finalize = (dir: MutableDir): FolderNode => {
    const folders = Array.from(dir.subfolders.values())
      .map(finalize)
      .sort((a, b) => cmp(a.name, b.name));
    const files = [...dir.files].sort((a, b) => cmp(a.name, b.name));
    const note_count =
      files.filter((f) => f.kind === 'note').length +
      folders.reduce((sum, child) => sum + child.note_count, 0);
    const file_count = files.length + folders.reduce((sum, child) => sum + child.file_count, 0);
    return {
      name: dir.name,
      path: dir.path,
      note_count,
      file_count,
      folders,
      files,
    };
  };

  const finalized = finalize(root);
  return {
    total_notes: notes.length,
    total_canvases: canvases.length,
    total_files: notes.length + canvases.length,
    folders: finalized.folders,
    root_files: finalized.files,
  };
}

function normalizeTriageItem(raw: Record<string, unknown>): TriageItem {
  let candidatesRaw = raw.top_candidates;
  if (!candidatesRaw && typeof raw.top_candidates_json === 'string') {
    try {
      candidatesRaw = JSON.parse(raw.top_candidates_json);
    } catch {
      candidatesRaw = [];
    }
  }
  const top_candidates = asArray<Record<string, unknown>>(candidatesRaw).map((c) => ({
    tree_path: String(c.tree_path ?? c.label ?? c.id ?? ''),
    label: c.display_label ? String(c.display_label) : c.label ? String(c.label) : undefined,
    probability: Number(c.probability ?? c.prob ?? c.score ?? 0),
  }));
  return {
    id: Number(raw.id ?? 0),
    note_id: String(raw.note_id ?? ''),
    slug: String(raw.slug ?? ''),
    title: String(raw.title ?? raw.slug ?? 'Inbox Note'),
    rel_path: String(raw.rel_path ?? ''),
    excerpt: raw.excerpt ? String(raw.excerpt) : undefined,
    suggested_path: String(raw.suggested_path ?? top_candidates[0]?.tree_path ?? ''),
    confidence: Number(raw.confidence ?? top_candidates[0]?.probability ?? 0),
    top_candidates,
    sensitive_prob: Number(raw.sensitive_prob ?? raw.is_sensitive_candidate ?? 0),
    public_prob: Number(raw.public_prob ?? raw.suggest_public ?? 0),
    maturity_score: typeof raw.maturity_score === 'number' ? raw.maturity_score : null,
    status: (raw.status as TriageItem['status']) || 'PENDING',
    created_at: String(raw.created_at ?? ''),
  };
}

// Base64URL helpers for WebAuthn / Passkey
function b64urlToBuf(b64url: string): ArrayBuffer {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const b64 = (b64url + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer;
}

function bufToB64url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function normalizeAuthSession(raw: Record<string, unknown>, fallbackMethod?: string): AuthSession {
  const authenticated = Boolean(raw.authenticated ?? raw.is_owner ?? false);
  const isOwner = Boolean(raw.is_owner ?? authenticated);
  const passkeyCount = typeof raw.passkey_count === 'number' ? raw.passkey_count : 0;
  return {
    authenticated,
    is_owner: isOwner,
    email: raw.email ? String(raw.email) : undefined,
    auth_method: raw.auth_method ? String(raw.auth_method) : fallbackMethod,
    has_passkeys: raw.has_passkeys != null ? Boolean(raw.has_passkeys) : passkeyCount > 0,
    passkey_count: passkeyCount,
    password_enabled: raw.password_enabled != null ? Boolean(raw.password_enabled) : true,
  };
}

function normalizePasskeyRecord(raw: Record<string, unknown>): PasskeyRecord {
  return {
    id: Number(raw.id ?? 0),
    credential_id: String(raw.credential_id ?? ''),
    label: raw.label != null ? String(raw.label) : null,
    created_at: String(raw.created_at ?? ''),
    last_used_at: raw.last_used_at != null ? String(raw.last_used_at) : null,
  };
}

export function normalizeDeviceSyncStatus(raw: Record<string, unknown>): DeviceSyncStatus {
  const stateRaw = String(raw.state ?? 'offline').toLowerCase();
  const state: DeviceSyncStatus['state'] =
    stateRaw === 'synced' ||
    stateRaw === 'syncing' ||
    stateRaw === 'behind' ||
    stateRaw === 'conflict' ||
    stateRaw === 'never' ||
    stateRaw === 'idle' ||
    stateRaw === 'offline'
      ? stateRaw
      : 'offline';
  return {
    device_id: String(raw.device_id ?? raw.id ?? ''),
    device_name: String(raw.device_name ?? raw.name ?? 'Unknown device'),
    platform: String(raw.platform ?? 'linux'),
    role: String(raw.role ?? 'client'),
    tailnet_ip: raw.tailnet_ip != null ? String(raw.tailnet_ip) : null,
    last_sync_seq: Number(raw.last_sync_seq ?? 0),
    head_seq: Number(raw.head_seq ?? 0),
    synced_files: Number(raw.synced_files ?? 0),
    total_files: Number(raw.total_files ?? 0),
    progress_pct: Math.max(0, Math.min(100, Number(raw.progress_pct ?? 0))),
    state,
    pending_ops: Number(raw.pending_ops ?? 0),
    app_version: raw.app_version != null ? String(raw.app_version) : null,
    is_tailscale_online: Boolean(raw.is_tailscale_online ?? false),
    is_ws_connected: Boolean(raw.is_ws_connected ?? false),
    last_seen_at: String(raw.last_seen_at ?? raw.updated_at ?? ''),
    updated_at: String(raw.updated_at ?? raw.last_seen_at ?? ''),
  };
}

function defaultPasskeyLabel(): string {
  const ua = navigator.userAgent || '';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'MacBook Touch ID';
  if (/iPhone/i.test(ua)) return 'iPhone Face ID';
  if (/iPad/i.test(ua)) return 'iPad Biometrics';
  if (/Android/i.test(ua)) return 'Android Passkey';
  if (/Windows/i.test(ua)) return 'Windows Hello';
  return 'Browser Passkey';
}

function normalizeTrashedItem(raw: Record<string, unknown>): TrashedItem {
  const deletedAt = String(raw.deleted_at ?? '');
  const expiresAt = String(raw.expires_at ?? '');
  let daysRemaining = typeof raw.days_remaining === 'number' ? raw.days_remaining : 30;
  if (raw.days_remaining == null && expiresAt) {
    const expMs = Date.parse(expiresAt);
    if (!Number.isNaN(expMs)) {
      daysRemaining = Math.max(0, Math.ceil((expMs - Date.now()) / 86400_000));
    }
  }
  return {
    id: String(raw.id ?? ''),
    original_rel_path: String(raw.original_rel_path ?? ''),
    trash_rel_path: String(raw.trash_rel_path ?? ''),
    title: String(raw.title ?? raw.original_rel_path ?? 'Trashed file'),
    reason: String(raw.reason ?? 'manual'),
    size_bytes: Number(raw.size_bytes ?? 0),
    word_count: Number(raw.word_count ?? 0),
    content_sha256: raw.content_sha256 != null ? String(raw.content_sha256) : null,
    deleted_at: deletedAt,
    expires_at: expiresAt,
    days_remaining: daysRemaining,
  };
}

function normalizeHygieneCandidate(
  raw: Record<string, unknown>,
  fallbackCategory: HygieneCandidate['category'],
): HygieneCandidate {
  const catRaw = String(raw.category ?? fallbackCategory);
  const category: HygieneCandidate['category'] =
    catRaw === 'sync_conflicts' ||
    catRaw === 'empty_untitled' ||
    catRaw === 'duplicates' ||
    catRaw === 'stale_orphans'
      ? catRaw
      : fallbackCategory;
  const backlink_count = Number(raw.backlink_count ?? 0);
  const word_count = Number(raw.word_count ?? 0);
  const recommended_keep = Boolean(raw.recommended_keep ?? false);
  // Defense-in-depth UI safety invariant: never allow backlinked notes or canonical KEEP copies to default-check
  const rawDefaultChecked = Boolean(raw.default_checked ?? false);
  const safeDefaultChecked =
    rawDefaultChecked &&
    !recommended_keep &&
    backlink_count === 0 &&
    (word_count < 150 || raw.duplicate_kind === 'exact_hash');

  return {
    path: String(raw.path ?? ''),
    title: String(raw.title ?? String(raw.path ?? '').split('/').pop() ?? 'Untitled'),
    category,
    reason: String(raw.reason ?? ''),
    size_bytes: Number(raw.size_bytes ?? 0),
    word_count,
    backlink_count,
    outlink_count: Number(raw.outlink_count ?? 0),
    updated_at: String(raw.updated_at ?? ''),
    default_checked: safeDefaultChecked,
    has_backlinks_warning: Boolean(raw.has_backlinks_warning ?? backlink_count > 0),
    group_id: raw.group_id != null ? String(raw.group_id) : undefined,
    duplicate_kind:
      raw.duplicate_kind === 'exact_hash' || raw.duplicate_kind === 'same_title'
        ? raw.duplicate_kind
        : undefined,
    recommended_keep,
    days_stale: typeof raw.days_stale === 'number' ? raw.days_stale : undefined,
    jev_trash_prob: typeof raw.jev_trash_prob === 'number' ? raw.jev_trash_prob : undefined,
    jev_keep_value: typeof raw.jev_keep_value === 'number' ? raw.jev_keep_value : undefined,
    jev_is_mock: typeof raw.jev_is_mock === 'boolean' ? raw.jev_is_mock : undefined,
  };
}

function normalizeHygieneDuplicateGroup(raw: Record<string, unknown>): HygieneDuplicateGroup {
  const duplicate_kind: 'exact_hash' | 'same_title' =
    raw.duplicate_kind === 'exact_hash' ? 'exact_hash' : 'same_title';
  const items = asArray<Record<string, unknown>>(raw.items).map((item) =>
    normalizeHygieneCandidate(
      { ...item, duplicate_kind: item.duplicate_kind ?? duplicate_kind },
      'duplicates',
    ),
  );
  const keep_path =
    String(raw.keep_path ?? items.find((i) => i.recommended_keep)?.path ?? items[0]?.path ?? '');
  return {
    group_id: String(raw.group_id ?? keep_path),
    duplicate_kind,
    label: String(raw.label ?? items[0]?.title ?? keep_path),
    keep_path,
    items: items.map((item) => ({
      ...item,
      recommended_keep: item.recommended_keep || item.path === keep_path,
      default_checked: item.path === keep_path ? false : item.default_checked,
    })),
  };
}

export const brainApi = {
  async getAuthMe(): Promise<AuthSession> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      return { ...m.demoAuthState(demoOwnerFlag), has_passkeys: false, passkey_count: 0, password_enabled: true };
    }
    try {
      const raw = await fetchJson<Record<string, unknown>>('/api/auth/me');
      return normalizeAuthSession(raw);
    } catch {
      return {
        authenticated: false,
        is_owner: false,
        has_passkeys: false,
        passkey_count: 0,
        password_enabled: true,
      };
    }
  },

  async loginWithPassword(password: string): Promise<AuthSession> {
    if (IS_DEMO_MODE) {
      demoOwnerFlag = true;
      const m = await import('./demoData');
      return { ...m.demoAuthState(true), auth_method: 'password', has_passkeys: false, passkey_count: 0, password_enabled: true };
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    return normalizeAuthSession({ ...raw, authenticated: true, is_owner: true }, 'password');
  },

  async devLogin(token: string): Promise<AuthSession> {
    if (IS_DEMO_MODE) {
      demoOwnerFlag = true;
      const m = await import('./demoData');
      return { ...m.demoAuthState(true), has_passkeys: false, passkey_count: 0, password_enabled: true };
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/auth/dev-login', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
    return normalizeAuthSession({ ...raw, authenticated: true, is_owner: true }, 'dev_token');
  },

  async passkeyLogin(): Promise<AuthSession> {
    if (IS_DEMO_MODE) {
      demoOwnerFlag = true;
      const m = await import('./demoData');
      return { ...m.demoAuthState(true), auth_method: 'passkey', has_passkeys: true, passkey_count: 1, password_enabled: true };
    }
    if (!window.PublicKeyCredential || !navigator.credentials?.get) {
      throw new ApiError(400, 'Biometric Passkeys (WebAuthn) are not supported in this browser.');
    }
    const startResp = await fetchJson<Record<string, unknown>>('/api/auth/passkey/login/start', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const challengeId = String(startResp.challenge_id ?? '');
    const pkRaw = (startResp.publicKey ?? startResp.options ?? startResp) as Record<string, unknown>;
    const challenge = String(pkRaw.challenge ?? '');
    const allowCredentials = asArray<Record<string, unknown>>(pkRaw.allowCredentials).map((c) => ({
      type: 'public-key' as const,
      id: b64urlToBuf(String(c.id)),
      ...(Array.isArray(c.transports) ? { transports: c.transports as AuthenticatorTransport[] } : {}),
    }));

    let credential: PublicKeyCredential | null = null;
    try {
      credential = (await navigator.credentials.get({
        publicKey: {
          challenge: b64urlToBuf(challenge),
          rpId: pkRaw.rpId ? String(pkRaw.rpId) : window.location.hostname,
          allowCredentials: allowCredentials.length ? allowCredentials : undefined,
          userVerification: (pkRaw.userVerification as UserVerificationRequirement) || 'preferred',
          timeout: Number(pkRaw.timeout ?? 60_000),
        },
      })) as PublicKeyCredential | null;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        throw new ApiError(400, 'Biometric prompt was cancelled or timed out.');
      }
      throw err;
    }

    if (!credential) {
      throw new ApiError(400, 'Passkey sign-in cancelled.');
    }
    const resp = credential.response as AuthenticatorAssertionResponse;
    const finishRaw = await fetchJson<Record<string, unknown>>('/api/auth/passkey/login/finish', {
      method: 'POST',
      body: JSON.stringify({
        challenge_id: challengeId,
        credential: {
          id: credential.id,
          rawId: bufToB64url(credential.rawId),
          type: credential.type,
          response: {
            authenticatorData: bufToB64url(resp.authenticatorData),
            clientDataJSON: bufToB64url(resp.clientDataJSON),
            signature: bufToB64url(resp.signature),
            userHandle: resp.userHandle ? bufToB64url(resp.userHandle) : null,
          },
          extensions: {},
        },
      }),
    });
    return normalizeAuthSession({ ...finishRaw, authenticated: true, is_owner: true }, 'passkey');
  },

  async registerPasskey(label?: string): Promise<{ passkey: PasskeyRecord; passkey_count: number }> {
    const cleanLabel = label?.trim() || defaultPasskeyLabel();
    if (IS_DEMO_MODE) {
      return {
        passkey: {
          id: Date.now(),
          credential_id: 'demo-cred',
          label: cleanLabel,
          created_at: new Date().toISOString(),
          last_used_at: null,
        },
        passkey_count: 1,
      };
    }
    if (!window.PublicKeyCredential || !navigator.credentials?.create) {
      throw new ApiError(400, 'Biometric Passkeys (WebAuthn) are not supported in this browser.');
    }
    const startResp = await fetchJson<Record<string, unknown>>('/api/auth/passkey/register/start', {
      method: 'POST',
      body: JSON.stringify({ label: cleanLabel }),
    });
    const challengeId = String(startResp.challenge_id ?? '');
    const pkRaw = (startResp.publicKey ?? startResp.options ?? startResp) as Record<string, unknown>;
    const rpRaw = (pkRaw.rp ?? {}) as Record<string, unknown>;
    const userRaw = (pkRaw.user ?? {}) as Record<string, unknown>;
    const excludeCredentials = asArray<Record<string, unknown>>(pkRaw.excludeCredentials).map((c) => ({
      type: 'public-key' as const,
      id: b64urlToBuf(String(c.id)),
      ...(Array.isArray(c.transports) ? { transports: c.transports as AuthenticatorTransport[] } : {}),
    }));

    const pubKeyCredParams = asArray<Record<string, unknown>>(pkRaw.pubKeyCredParams).map((p) => ({
      type: 'public-key' as const,
      alg: Number(p.alg ?? -7),
    }));

    let credential: PublicKeyCredential | null = null;
    try {
      credential = (await navigator.credentials.create({
        publicKey: {
          challenge: b64urlToBuf(String(pkRaw.challenge ?? '')),
          rp: {
            id: rpRaw.id ? String(rpRaw.id) : window.location.hostname,
            name: rpRaw.name ? String(rpRaw.name) : 'Living Brain',
          },
          user: {
            id: b64urlToBuf(String(userRaw.id ?? '')),
            name: String(userRaw.name ?? 'owner'),
            displayName: String(userRaw.displayName ?? userRaw.name ?? 'Vault Owner'),
          },
          pubKeyCredParams: pubKeyCredParams.length
            ? pubKeyCredParams
            : [
                { type: 'public-key', alg: -7 },
                { type: 'public-key', alg: -257 },
              ],
          timeout: Number(pkRaw.timeout ?? 60_000),
          attestation: (pkRaw.attestation as AttestationConveyancePreference) || 'none',
          excludeCredentials: excludeCredentials.length ? excludeCredentials : undefined,
          authenticatorSelection: (pkRaw.authenticatorSelection as AuthenticatorSelectionCriteria) || {
            residentKey: 'preferred',
            userVerification: 'preferred',
          },
        },
      })) as PublicKeyCredential | null;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        throw new ApiError(400, 'Biometric registration was cancelled or timed out.');
      }
      if (err instanceof DOMException && err.name === 'InvalidStateError') {
        throw new ApiError(409, 'This authenticator already has a passkey registered for this vault.');
      }
      throw err;
    }

    if (!credential) {
      throw new ApiError(400, 'Passkey registration cancelled.');
    }
    const resp = credential.response as AuthenticatorAttestationResponse;
    const transports = typeof resp.getTransports === 'function' ? resp.getTransports() : undefined;
    const finishRaw = await fetchJson<Record<string, unknown>>('/api/auth/passkey/register/finish', {
      method: 'POST',
      body: JSON.stringify({
        challenge_id: challengeId,
        label: cleanLabel,
        credential: {
          id: credential.id,
          rawId: bufToB64url(credential.rawId),
          type: credential.type,
          response: {
            attestationObject: bufToB64url(resp.attestationObject),
            clientDataJSON: bufToB64url(resp.clientDataJSON),
            ...(transports ? { transports } : {}),
          },
          extensions: {},
        },
      }),
    });
    return {
      passkey: normalizePasskeyRecord((finishRaw.passkey as Record<string, unknown>) ?? {}),
      passkey_count: Number(finishRaw.passkey_count ?? 1),
    };
  },

  async listPasskeys(): Promise<PasskeyRecord[]> {
    if (IS_DEMO_MODE) return [];
    const raw = await fetchJson<unknown>('/api/auth/passkeys');
    return asArray<Record<string, unknown>>(raw, 'passkeys', 'items').map(normalizePasskeyRecord);
  },

  async deletePasskey(id: number): Promise<{ deleted_id: number; passkey_count: number }> {
    if (IS_DEMO_MODE) return { deleted_id: id, passkey_count: 0 };
    const raw = await fetchJson<Record<string, unknown>>(`/api/auth/passkeys/${encodeURIComponent(String(id))}`, {
      method: 'DELETE',
    });
    return {
      deleted_id: Number(raw.deleted_id ?? id),
      passkey_count: Number(raw.passkey_count ?? 0),
    };
  },

  async listDevices(): Promise<DevicesResponse> {
    if (IS_DEMO_MODE) {
      const nowIso = new Date().toISOString();
      return {
        head_seq: 142,
        total_files: 48,
        devices: [
          {
            device_id: 'vps-hub',
            device_name: 'VPS Hub',
            platform: 'linux',
            role: 'hub',
            tailnet_ip: '100.80.220.71',
            last_sync_seq: 142,
            head_seq: 142,
            synced_files: 48,
            total_files: 48,
            progress_pct: 100,
            state: 'synced',
            pending_ops: 0,
            app_version: '0.2.0',
            is_tailscale_online: true,
            is_ws_connected: true,
            last_seen_at: nowIso,
            updated_at: nowIso,
          },
          {
            device_id: 'macbook-pro',
            device_name: 'MacBook Pro',
            platform: 'macos',
            role: 'client',
            tailnet_ip: '100.80.220.12',
            last_sync_seq: 142,
            head_seq: 142,
            synced_files: 48,
            total_files: 48,
            progress_pct: 100,
            state: 'synced',
            pending_ops: 0,
            app_version: '0.2.0',
            is_tailscale_online: true,
            is_ws_connected: true,
            last_seen_at: nowIso,
            updated_at: nowIso,
          },
          {
            device_id: 'windows-rtx',
            device_name: 'Windows RTX 4070',
            platform: 'windows',
            role: 'client',
            tailnet_ip: '100.80.220.34',
            last_sync_seq: 142,
            head_seq: 142,
            synced_files: 48,
            total_files: 48,
            progress_pct: 100,
            state: 'synced',
            pending_ops: 0,
            app_version: '0.2.0',
            is_tailscale_online: true,
            is_ws_connected: true,
            last_seen_at: nowIso,
            updated_at: nowIso,
          },
          {
            device_id: 'android-s24',
            device_name: 'Android S24',
            platform: 'android',
            role: 'client',
            tailnet_ip: '100.80.220.49',
            last_sync_seq: 114,
            head_seq: 142,
            synced_files: 38,
            total_files: 48,
            progress_pct: 80,
            state: 'syncing',
            pending_ops: 10,
            app_version: '0.2.0',
            is_tailscale_online: true,
            is_ws_connected: true,
            last_seen_at: nowIso,
            updated_at: nowIso,
          },
        ],
      };
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/devices');
    const devices = asArray<Record<string, unknown>>(raw, 'devices', 'items').map(normalizeDeviceSyncStatus);
    return {
      head_seq: Number(raw.head_seq ?? 0),
      total_files: Number(raw.total_files ?? 0),
      devices,
    };
  },

  async triggerDeviceSync(deviceId?: string): Promise<TriggerDeviceSyncResponse> {
    if (IS_DEMO_MODE) {
      if (deviceId) {
        return {
          triggered: [deviceId],
          offline_queued: [],
          message: `Triggered sync on ${deviceId}`,
        };
      }
      return {
        triggered: ['MacBook Pro', 'Windows RTX 4070'],
        offline_queued: ['Android S24'],
        message: 'Triggered sync on MacBook Pro, Windows RTX 4070 · Queued for Android S24 (offline)',
      };
    }
    const payload = deviceId ? { device_id: deviceId } : {};
    const raw = await fetchJson<Record<string, unknown>>('/api/devices/sync', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const triggered = asArray<unknown>(raw.triggered).map(String);
    const offline_queued = asArray<unknown>(raw.offline_queued).map(String);
    const message = typeof raw.message === 'string' ? raw.message : '';
    return {
      triggered,
      offline_queued,
      message,
    };
  },

  async logout(): Promise<void> {
    if (IS_DEMO_MODE) {
      demoOwnerFlag = false;
      return;
    }
    await fetchJson('/api/auth/logout', { method: 'POST' });
  },

  async listNotes(params?: {
    tree_path?: string;
    zone?: string;
    sort?: 'updated' | 'name' | 'words' | 'backlinks';
    limit?: number;
    offset?: number;
  }): Promise<NoteSummary[]> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      let list = m.demoNoteSummaries(demoOwnerFlag);
      if (params?.tree_path) list = list.filter((n) => n.tree_path?.startsWith(params.tree_path!));
      if (params?.zone) list = list.filter((n) => n.security_zone === params.zone);
      return params?.limit ? list.slice(0, params.limit) : list;
    }
    const qs = new URLSearchParams();
    if (params?.tree_path) qs.set('tree_path', params.tree_path);
    if (params?.zone) qs.set('zone', params.zone);
    if (params?.sort) qs.set('sort', params.sort);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.offset) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs}` : '';
    const raw = await fetchJson<unknown>(`/api/notes${suffix}`);
    return asArray<Record<string, unknown>>(raw, 'notes', 'items', 'data').map(normalizeNoteSummary);
  },

  async listRecentNotes(limit = 30): Promise<NoteSummary[]> {
    if (IS_DEMO_MODE) {
      return this.listNotes({ limit });
    }
    try {
      const raw = await fetchJson<unknown>(`/api/notes/recent?limit=${encodeURIComponent(String(limit))}`);
      return asArray<Record<string, unknown>>(raw, 'notes', 'items', 'data').map(normalizeNoteSummary);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) throw err;
      return this.listNotes({ sort: 'updated', limit });
    }
  },

  async getNote(slug: string): Promise<NoteDetail> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      const found = m.DEMO_NOTES.find((n) => n.slug === slug);
      if (!found || (!demoOwnerFlag && found.security_zone !== 'public')) {
        throw new ApiError(404, 'Note not found');
      }
      return found;
    }
    const raw = await fetchJson<Record<string, unknown>>(`/api/notes/${encodeURIComponent(slug)}`);
    return normalizeNoteDetail((raw.note as Record<string, unknown>) ?? raw);
  },

  async saveNote(
    slug: string,
    payload: { content: string; base_sha256: string; zone?: 'public' | 'private'; publish?: boolean },
  ): Promise<{ note?: NoteDetail; conflict_fork_path?: string; content_sha256?: string }> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      const target = m.DEMO_NOTES.find((n) => n.slug === slug);
      if (target) {
        target.raw_markdown = payload.content;
        if (payload.zone) target.security_zone = payload.zone;
        if (payload.publish != null) target.publish = payload.publish;
        target.updated_at = new Date().toISOString();
      }
      return { note: target, content_sha256: target?.content_sha256 };
    }
    const raw = await fetchJson<Record<string, unknown>>(`/api/notes/${encodeURIComponent(slug)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return {
      note: raw.note
        ? normalizeNoteDetail(raw.note as Record<string, unknown>)
        : raw.slug
          ? normalizeNoteDetail(raw)
          : undefined,
      conflict_fork_path: raw.conflict_fork_path ? String(raw.conflict_fork_path) : undefined,
      content_sha256: raw.content_sha256 ? String(raw.content_sha256) : undefined,
    };
  },

  async createQuickNote(payload: {
    title: string;
    content: string;
    folder?: string;
    tree_path?: string | null;
    rel_path?: string;
    zone?: 'private' | 'public';
  }): Promise<NoteSummary> {
    const cleanFolder = (payload.folder ?? '00-Inbox').replace(/^\/+|\/+$/g, '');
    const fileSlug = slugify(payload.title || 'capture') || `note-${Date.now()}`;
    const computedRelPath =
      payload.rel_path ||
      (cleanFolder ? `${cleanFolder}/${fileSlug}.md` : `${fileSlug}.md`);

    if (IS_DEMO_MODE) {
      const slug = slugify(computedRelPath.replace(/\.md$/i, '')) || fileSlug;
      const created: NoteDetail = {
        id: crypto.randomUUID(),
        slug,
        rel_path: computedRelPath,
        title: payload.title,
        security_zone: payload.zone ?? 'private',
        publish: payload.zone === 'public',
        tree_path: payload.tree_path ?? null,
        note_type: 'log',
        maturity: 1,
        author_type: 'human',
        author_id: 'aditya',
        content_sha256: 'demo-sha',
        word_count: payload.content.split(/\s+/).filter(Boolean).length,
        backlink_count: 0,
        size_bytes: payload.content.length,
        tags: ['inbox'],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        frontmatter: {},
        raw_markdown: payload.content,
        rendered_html: `<p>${payload.content}</p>`,
        headings: [],
        backlinks: [],
        outgoing_links: [],
      };
      const m = await import('./demoData');
      m.DEMO_NOTES.unshift(created);
      return created;
    }

    let finalContent = payload.content;
    if (payload.tree_path && !/^---\r?\n/.test(finalContent)) {
      finalContent = `---\ntitle: "${payload.title.replace(/"/g, '\\"')}"\ntree_path: "${payload.tree_path}"\n---\n\n${finalContent}`;
    }

    const raw = await fetchJson<Record<string, unknown>>('/api/notes', {
      method: 'POST',
      body: JSON.stringify({
        title: payload.title,
        content: finalContent,
        folder: cleanFolder || undefined,
        rel_path: computedRelPath,
        tree_path: payload.tree_path || undefined,
        zone: payload.zone ?? 'private',
      }),
    });
    return normalizeNoteSummary((raw.note as Record<string, unknown>) ?? raw);
  },

  async renameNote(slug: string, newRelPath: string): Promise<RenameNoteResponse> {
    if (IS_DEMO_MODE) {
      const nextSlug = slugify(newRelPath.replace(/\.md$/i, ''));
      return {
        ok: true,
        old_rel_path: `${slug}.md`,
        new_rel_path: newRelPath,
        slug: nextSlug,
        rewritten_links_count: 0,
      };
    }
    const raw = await fetchJson<Record<string, unknown>>(
      `/api/notes/${encodeURIComponent(slug)}/rename`,
      {
        method: 'PATCH',
        body: JSON.stringify({ new_rel_path: newRelPath }),
      },
    );
    const note =
      raw.note && typeof raw.note === 'object'
        ? normalizeNoteDetail(raw.note as Record<string, unknown>)
        : undefined;
    const resolvedNewPath = String(raw.new_rel_path ?? note?.rel_path ?? newRelPath);
    return {
      ok: Boolean(raw.ok ?? true),
      note,
      old_rel_path: String(raw.old_rel_path ?? ''),
      new_rel_path: resolvedNewPath,
      slug: note?.slug || String(raw.slug ?? slugify(resolvedNewPath)),
      rewritten_links_count: Number(raw.rewritten_links_count ?? 0),
      sync_seq: typeof raw.sync_seq === 'number' ? raw.sync_seq : undefined,
    };
  },

  async trashNote(slug: string, reason = 'manual'): Promise<SoftDeleteResponse> {
    if (IS_DEMO_MODE) {
      const now = new Date().toISOString();
      const exp = new Date(Date.now() + 30 * 86400_000).toISOString();
      return {
        ok: true,
        deleted_rel_path: `${slug}.md`,
        trashed_item: {
          id: `demo-trash-${Date.now()}`,
          original_rel_path: `${slug}.md`,
          trash_rel_path: `_system/_trash/${slug}.md`,
          title: slug,
          reason,
          size_bytes: 120,
          word_count: 20,
          content_sha256: null,
          deleted_at: now,
          expires_at: exp,
          days_remaining: 30,
        },
      };
    }
    const qs = reason ? `?reason=${encodeURIComponent(reason)}` : '';
    const raw = await fetchJson<Record<string, unknown>>(
      `/api/notes/${encodeURIComponent(slug)}${qs}`,
      {
        method: 'DELETE',
        body: JSON.stringify({ reason }),
      },
    );
    const tiRaw = (raw.trashed_item as Record<string, unknown>) ?? {};
    const trashed_item = normalizeTrashedItem(tiRaw);
    return {
      ok: Boolean(raw.ok ?? true),
      deleted_rel_path: String(raw.deleted_rel_path ?? trashed_item.original_rel_path),
      sync_seq: typeof raw.sync_seq === 'number' ? raw.sync_seq : undefined,
      trash_count: typeof raw.trash_count === 'number' ? raw.trash_count : undefined,
      trashed_item,
    };
  },

  async bulkTrash(paths: string[], reason = 'manual'): Promise<BulkTrashResponse> {
    if (IS_DEMO_MODE) {
      return { ok: true, trashed_count: paths.length, trashed_items: [], failed: [] };
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/notes/bulk-trash', {
      method: 'POST',
      body: JSON.stringify({ paths, reason }),
    });
    const trashed_items = asArray<Record<string, unknown>>(raw.trashed_items ?? raw.trashed).map(
      normalizeTrashedItem,
    );
    const failed = asArray<Record<string, unknown>>(raw.failed).map((f) => ({
      path: String(f.path ?? ''),
      error: String(f.error ?? 'Failed'),
    }));
    return {
      ok: Boolean(raw.ok ?? true),
      trashed_count: Number(raw.trashed_count ?? trashed_items.length),
      trash_count: typeof raw.trash_count === 'number' ? raw.trash_count : undefined,
      trashed_items,
      failed,
    };
  },

  async bulkMove(paths: string[], targetDir: string): Promise<BulkMoveResponse> {
    if (IS_DEMO_MODE) {
      return { ok: true, moved_count: paths.length, moved: [], failed: [] };
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/notes/bulk-move', {
      method: 'POST',
      body: JSON.stringify({ paths, target_dir: targetDir }),
    });
    const moved = asArray<Record<string, unknown>>(raw.moved).map((m) => ({
      old_rel_path: String(m.old_rel_path ?? ''),
      new_rel_path: String(m.new_rel_path ?? ''),
      slug: String(m.slug ?? ''),
      sync_seq: typeof m.sync_seq === 'number' ? m.sync_seq : undefined,
    }));
    const failed = asArray<Record<string, unknown>>(raw.failed).map((f) => ({
      path: String(f.path ?? ''),
      error: String(f.error ?? 'Failed'),
    }));
    return {
      ok: Boolean(raw.ok ?? true),
      moved_count: Number(raw.moved_count ?? moved.length),
      moved,
      failed,
    };
  },

  async trashFolder(path: string, reason?: string): Promise<FolderTrashResponse> {
    if (IS_DEMO_MODE) {
      return {
        ok: true,
        folder_path: path,
        trashed_count: 0,
        removed_empty_dirs: 1,
        trashed_items: [],
      };
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/folders/trash', {
      method: 'POST',
      body: JSON.stringify(reason ? { path, reason } : { path }),
    });
    const trashed_items = asArray<Record<string, unknown>>(raw.trashed_items ?? raw.trashed).map(
      normalizeTrashedItem,
    );
    return {
      ok: Boolean(raw.ok ?? true),
      folder_path: String(raw.folder_path ?? path),
      trashed_count: Number(raw.trashed_count ?? trashed_items.length),
      trash_count: typeof raw.trash_count === 'number' ? raw.trash_count : undefined,
      removed_empty_dirs: Number(raw.removed_empty_dirs ?? 0),
      trashed_items,
    };
  },

  async renameFolder(oldPath: string, newPath: string): Promise<FolderRenameResponse> {
    if (IS_DEMO_MODE) {
      return {
        ok: true,
        old_path: oldPath,
        new_path: newPath,
        moved_files: 0,
        rewritten_links_count: 0,
      };
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/folders/rename', {
      method: 'POST',
      body: JSON.stringify({ old_path: oldPath, new_path: newPath }),
    });
    return {
      ok: Boolean(raw.ok ?? true),
      old_path: String(raw.old_path ?? oldPath),
      new_path: String(raw.new_path ?? newPath),
      moved_files: Number(raw.moved_files ?? 0),
      rewritten_links_count: Number(raw.rewritten_links_count ?? 0),
    };
  },

  async scanVaultHygiene(includeJev = false): Promise<HygieneScanReport> {
    if (IS_DEMO_MODE) {
      return {
        scanned_at: new Date().toISOString(),
        scanned_files: 48,
        include_jev: includeJev,
        summary: {
          total_candidates: 0,
          default_checked_count: 0,
          reclaimable_bytes: 0,
          sync_conflicts_count: 0,
          empty_untitled_count: 0,
          duplicates_groups_count: 0,
          duplicates_redundant_count: 0,
          stale_orphans_count: 0,
        },
        sync_conflicts: [],
        empty_untitled: [],
        duplicates: [],
        stale_orphans: [],
      };
    }
    const qs = includeJev ? '?include_jev=true' : '';
    const raw = await fetchJson<Record<string, unknown>>(`/api/studio/hygiene/scan${qs}`, {
      method: 'POST',
      body: JSON.stringify({ include_jev: includeJev }),
    });
    const sync_conflicts = asArray<Record<string, unknown>>(raw.sync_conflicts).map((c) =>
      normalizeHygieneCandidate(c, 'sync_conflicts'),
    );
    const empty_untitled = asArray<Record<string, unknown>>(raw.empty_untitled).map((c) =>
      normalizeHygieneCandidate(c, 'empty_untitled'),
    );
    const duplicates = asArray<Record<string, unknown>>(raw.duplicates).map(
      normalizeHygieneDuplicateGroup,
    );
    const stale_orphans = asArray<Record<string, unknown>>(raw.stale_orphans).map((c) =>
      normalizeHygieneCandidate(c, 'stale_orphans'),
    );
    const summaryRaw =
      raw.summary && typeof raw.summary === 'object'
        ? (raw.summary as Record<string, unknown>)
        : {};
    const dupRedundantCount = duplicates.reduce(
      (sum, g) => sum + g.items.filter((i) => !i.recommended_keep && i.path !== g.keep_path).length,
      0,
    );
    const allTrashable = [
      ...sync_conflicts,
      ...empty_untitled,
      ...duplicates.flatMap((g) => g.items.filter((i) => !i.recommended_keep && i.path !== g.keep_path)),
      ...stale_orphans,
    ];
    return {
      scanned_at: String(raw.scanned_at ?? new Date().toISOString()),
      scanned_files: Number(raw.scanned_files ?? 0),
      include_jev: Boolean(raw.include_jev ?? includeJev),
      summary: {
        total_candidates: Number(summaryRaw.total_candidates ?? allTrashable.length),
        default_checked_count: Number(
          summaryRaw.default_checked_count ?? allTrashable.filter((c) => c.default_checked).length,
        ),
        reclaimable_bytes: Number(
          summaryRaw.reclaimable_bytes ??
            allTrashable.reduce((sum, c) => sum + (c.size_bytes || 0), 0),
        ),
        sync_conflicts_count: Number(summaryRaw.sync_conflicts_count ?? sync_conflicts.length),
        empty_untitled_count: Number(summaryRaw.empty_untitled_count ?? empty_untitled.length),
        duplicates_groups_count: Number(summaryRaw.duplicates_groups_count ?? duplicates.length),
        duplicates_redundant_count: Number(summaryRaw.duplicates_redundant_count ?? dupRedundantCount),
        stale_orphans_count: Number(summaryRaw.stale_orphans_count ?? stale_orphans.length),
      },
      sync_conflicts,
      empty_untitled,
      duplicates,
      stale_orphans,
    };
  },

  async previewHygieneFile(path: string): Promise<HygienePreviewResponse> {
    if (IS_DEMO_MODE) {
      return {
        path,
        title: path.split('/').pop() || path,
        size_bytes: 0,
        word_count: 0,
        backlink_count: 0,
        updated_at: new Date().toISOString(),
        content: '',
        truncated: false,
      };
    }
    const raw = await fetchJson<Record<string, unknown>>(
      `/api/studio/hygiene/preview?path=${encodeURIComponent(path)}`,
    );
    return {
      path: String(raw.path ?? path),
      title: String(raw.title ?? path.split('/').pop() ?? path),
      size_bytes: Number(raw.size_bytes ?? 0),
      word_count: Number(raw.word_count ?? 0),
      backlink_count: Number(raw.backlink_count ?? 0),
      updated_at: String(raw.updated_at ?? ''),
      content: String(raw.content ?? ''),
      truncated: Boolean(raw.truncated ?? false),
    };
  },

  async listTrash(): Promise<TrashListResponse> {
    if (IS_DEMO_MODE) {
      return { items: [], total_count: 0, total_bytes: 0 };
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/studio/trash');
    const items = asArray<Record<string, unknown>>(raw, 'items', 'trashed_items').map(
      normalizeTrashedItem,
    );
    const total_bytes =
      typeof raw.total_bytes === 'number'
        ? raw.total_bytes
        : items.reduce((s, item) => s + item.size_bytes, 0);
    return {
      items,
      total_count: Number(raw.total_count ?? items.length),
      total_bytes,
    };
  },

  async restoreTrashedItem(id: string): Promise<RestoreTrashedResponse> {
    if (IS_DEMO_MODE) {
      return { ok: true, id, restored_rel_path: '', note: null };
    }
    const raw = await fetchJson<Record<string, unknown>>(
      `/api/studio/trash/${encodeURIComponent(id)}/restore`,
      { method: 'POST' },
    );
    return {
      ok: Boolean(raw.ok ?? true),
      id: String(raw.id ?? id),
      restored_rel_path: String(raw.restored_rel_path ?? ''),
      sync_seq: typeof raw.sync_seq === 'number' ? raw.sync_seq : undefined,
      trash_count: typeof raw.trash_count === 'number' ? raw.trash_count : undefined,
      note:
        raw.note && typeof raw.note === 'object'
          ? normalizeNoteSummary(raw.note as Record<string, unknown>)
          : null,
    };
  },

  async bulkRestoreTrash(ids: string[]): Promise<BulkRestoreResponse> {
    if (IS_DEMO_MODE) {
      return { ok: true, restored_count: ids.length, restored_paths: [], failed: [], trash_count: 0 };
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/studio/trash/bulk-restore', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
    const restored_paths = asArray<unknown>(raw.restored_paths).map(String);
    const failed = asArray<Record<string, unknown>>(raw.failed).map((f) => ({
      id: String(f.id ?? ''),
      error: String(f.error ?? 'Failed'),
    }));
    return {
      ok: Boolean(raw.ok ?? true),
      restored_count: Number(raw.restored_count ?? restored_paths.length),
      restored_paths,
      failed,
      trash_count: typeof raw.trash_count === 'number' ? raw.trash_count : undefined,
    };
  },

  async purgeTrashedItem(id: string): Promise<PurgeTrashedResponse> {
    if (IS_DEMO_MODE) {
      return { ok: true, id, purged_rel_path: '' };
    }
    const raw = await fetchJson<Record<string, unknown>>(
      `/api/studio/trash/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
    return {
      ok: Boolean(raw.ok ?? true),
      id: String(raw.id ?? id),
      purged_rel_path: String(raw.purged_rel_path ?? ''),
    };
  },

  async emptyTrash(): Promise<EmptyTrashResponse> {
    if (IS_DEMO_MODE) {
      return { ok: true, purged_count: 0, freed_bytes: 0 };
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/studio/trash/empty', {
      method: 'POST',
    });
    return {
      ok: Boolean(raw.ok ?? true),
      purged_count: Number(raw.purged_count ?? 0),
      freed_bytes: Number(raw.freed_bytes ?? 0),
    };
  },

  async getTree(): Promise<KnowledgeTreeResponse> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      if (demoOwnerFlag) return m.DEMO_TREE;
      const filterPublic = (node: KnowledgeTreeNode): KnowledgeTreeNode | null => {
        const notes = node.notes.filter((n) => n.security_zone === 'public');
        const children = node.children.map(filterPublic).filter(Boolean) as KnowledgeTreeNode[];
        const count = notes.length + children.reduce((acc, c) => acc + c.note_count, 0);
        if (count === 0) return null;
        return { ...node, notes, children, note_count: count };
      };
      const roots = m.DEMO_TREE.roots.map(filterPublic).filter(Boolean) as KnowledgeTreeNode[];
      return {
        version: m.DEMO_TREE.version,
        total_notes: roots.reduce((a, r) => a + r.note_count, 0),
        roots,
      };
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/tree');
    const roots = asArray<Record<string, unknown>>(raw.roots ?? raw.children ?? raw).map(normalizeTreeNode);
    const unclassified_notes = asArray<Record<string, unknown>>(
      raw.unclassified_notes ?? raw.unclassified,
    ).map(normalizeTreeNoteItem);
    const total =
      typeof raw.total_notes === 'number'
        ? raw.total_notes
        : roots.reduce((acc, r) => acc + r.note_count, 0);
    return {
      version: typeof raw.version === 'number' ? raw.version : 1,
      total_notes: total,
      unclassified_count:
        typeof raw.unclassified_count === 'number'
          ? raw.unclassified_count
          : unclassified_notes.length,
      unclassified_notes,
      roots,
    };
  },

  async getFolders(): Promise<FoldersResponse> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      const notes = m.demoNoteSummaries(demoOwnerFlag);
      const canvases = m.DEMO_CANVASES.filter((c) => demoOwnerFlag || c.security_zone === 'public');
      return buildFoldersClientSide(notes, canvases);
    }
    try {
      const raw = await fetchJson<Record<string, unknown>>('/api/folders');
      const folders = asArray<Record<string, unknown>>(raw.folders).map(normalizeFolderNode);
      const root_files = asArray<Record<string, unknown>>(raw.root_files).map(normalizeFolderFile);
      const computedNotes =
        root_files.filter((f) => f.kind === 'note').length +
        folders.reduce((sum, f) => sum + f.note_count, 0);
      const computedFiles =
        root_files.length + folders.reduce((sum, f) => sum + f.file_count, 0);
      const total_notes = typeof raw.total_notes === 'number' ? raw.total_notes : computedNotes;
      const total_files = typeof raw.total_files === 'number' ? raw.total_files : computedFiles;
      const total_canvases =
        typeof raw.total_canvases === 'number'
          ? raw.total_canvases
          : Math.max(0, total_files - total_notes);
      return {
        total_notes,
        total_canvases,
        total_files,
        folders,
        root_files,
      };
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        throw err;
      }
      const [notes, canvases] = await Promise.all([
        this.listNotes({ limit: 5000 }).catch(() => []),
        this.listCanvases().catch(() => []),
      ]);
      return buildFoldersClientSide(notes, canvases);
    }
  },

  async getGraph(): Promise<GraphResponse> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      if (demoOwnerFlag) return m.DEMO_GRAPH;
      const nodes = m.DEMO_GRAPH.nodes.filter((n) => n.security_zone === 'public');
      const ids = new Set(nodes.map((n) => n.id));
      const edges = m.DEMO_GRAPH.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
      return { nodes, edges };
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/graph');
    const nodes = asArray<Record<string, unknown>>(raw.nodes).map((n) => ({
      id: String(n.id ?? n.slug ?? ''),
      slug: String(n.slug ?? ''),
      title: String(n.title ?? n.label ?? n.slug ?? ''),
      tree_path: n.tree_path ? String(n.tree_path) : null,
      domain: String(n.domain ?? (n.tree_path ? String(n.tree_path).split('/')[0] : 'inbox')),
      color: n.color ? String(n.color) : undefined,
      maturity: typeof n.maturity === 'number' ? n.maturity : null,
      note_type: n.note_type ? String(n.note_type) : null,
      security_zone: (n.security_zone === 'public' || n.zone === 'public' ? 'public' : 'private') as 'public' | 'private',
      author_type: String(n.author_type ?? 'human'),
      author_id: n.author_id ? String(n.author_id) : undefined,
      degree: typeof n.degree === 'number' ? n.degree : undefined,
    }));
    const edges = asArray<Record<string, unknown>>(raw.edges ?? raw.links).map((e) => ({
      source: String(e.source ?? e.source_id ?? ''),
      target: String(e.target ?? e.target_id ?? ''),
      edge_type: String(e.edge_type ?? 'wikilink'),
      weight: typeof e.weight === 'number' ? e.weight : 1,
    }));
    return { nodes, edges };
  },

  async listCanvases(): Promise<CanvasSummary[]> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      return m.DEMO_CANVASES;
    }
    const raw = await fetchJson<unknown>('/api/canvases');
    return asArray<Record<string, unknown>>(raw, 'canvases', 'items').map((c) => ({
      slug: String(c.slug ?? slugify(String(c.title ?? c.rel_path ?? ''))),
      title: String(c.title ?? c.slug ?? 'Canvas'),
      rel_path: String(c.rel_path ?? ''),
      security_zone: c.security_zone === 'public' ? 'public' : 'private',
      node_count: typeof c.node_count === 'number' ? c.node_count : undefined,
      edge_count: typeof c.edge_count === 'number' ? c.edge_count : undefined,
      updated_at: c.updated_at ? String(c.updated_at) : undefined,
    }));
  },

  async getCanvas(slug: string): Promise<JsonCanvasDocument> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      return { ...m.DEMO_CANVAS_DOC, slug };
    }
    const raw = await fetchJson<Record<string, unknown>>(`/api/canvases/${encodeURIComponent(slug)}`);
    const doc = (raw.canvas && typeof raw.canvas === 'object' ? raw.canvas : raw) as Record<string, unknown>;
    return {
      slug: String(raw.slug ?? slug),
      title: String(raw.title ?? slug),
      rel_path: raw.rel_path ? String(raw.rel_path) : undefined,
      nodes: asArray(doc.nodes),
      edges: asArray(doc.edges),
    };
  },

  async search(query: string, opts?: { mode?: string; tree_path?: string; limit?: number }): Promise<SearchHit[]> {
    if (!query.trim()) return [];
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      return m.demoSearch(query).filter((h) => demoOwnerFlag || h.security_zone === 'public');
    }
    const qs = new URLSearchParams({ q: query });
    if (opts?.mode) qs.set('mode', opts.mode);
    if (opts?.tree_path) qs.set('tree_path', opts.tree_path);
    if (opts?.limit) qs.set('limit', String(opts.limit));
    const raw = await fetchJson<unknown>(`/api/search?${qs}`);
    return asArray<Record<string, unknown>>(raw, 'hits', 'results', 'items').map((h) => ({
      id: String(h.id ?? h.note_id ?? h.slug ?? ''),
      slug: String(h.slug ?? ''),
      title: String(h.title ?? h.slug ?? ''),
      rel_path: String(h.rel_path ?? ''),
      tree_path: h.tree_path ? String(h.tree_path) : null,
      security_zone: h.security_zone === 'public' || h.zone === 'public' ? 'public' : 'private',
      note_type: h.note_type ? String(h.note_type) : null,
      maturity: typeof h.maturity === 'number' ? h.maturity : null,
      author_type: h.author_type ? String(h.author_type) : undefined,
      snippet: String(h.snippet ?? h.excerpt ?? ''),
      score: Number(h.score ?? 0),
      tags: Array.isArray(h.tags) ? h.tags.map(String) : undefined,
      match_type: h.match_type ? String(h.match_type) : 'hybrid',
    }));
  },

  async classifyWithJev(noteIdOrSlug: string): Promise<Record<string, unknown>> {
    if (IS_DEMO_MODE) {
      return {
        status: 'CLASSIFIED',
        suggested_path: 'engineering/infra',
        confidence: 0.94,
        maturity: 4.5,
      };
    }
    return fetchJson<Record<string, unknown>>(
      `/api/studio/jev/classify/${encodeURIComponent(noteIdOrSlug)}`,
      { method: 'POST' },
    );
  },

  async listTriage(): Promise<TriageItem[]> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      return m.DEMO_TRIAGE.filter((t) => t.status === 'PENDING');
    }
    const raw = await fetchJson<unknown>('/api/studio/triage');
    return asArray<Record<string, unknown>>(raw, 'items', 'triage', 'queue').map(normalizeTriageItem);
  },

  async decideTriage(payload: {
    id: number;
    note_id: string;
    action: 'approve' | 'override' | 'lock' | 'dismiss';
    tree_path?: string;
    lock?: boolean;
  }): Promise<void> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      const item = m.DEMO_TRIAGE.find((t) => t.id === payload.id);
      if (item) {
        item.status =
          payload.action === 'dismiss'
            ? 'DISMISSED'
            : payload.action === 'override'
              ? 'OVERRIDDEN'
              : 'APPROVED';
      }
      return;
    }
    await fetchJson('/api/studio/triage', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async listProposals(): Promise<StagedProposal[]> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      return [...m.DEMO_PROPOSALS];
    }
    const raw = await fetchJson<unknown>('/api/studio/proposals');
    return asArray<Record<string, unknown>>(raw, 'proposals', 'items').map((p) => ({
      id: String(p.id ?? ''),
      agent_id: String(p.agent_id ?? 'agent'),
      target_note_id: String(p.target_note_id ?? ''),
      target_slug: p.target_slug ? String(p.target_slug) : undefined,
      target_title: p.target_title ? String(p.target_title) : undefined,
      target_path: p.target_path ? String(p.target_path) : undefined,
      base_sha256: String(p.base_sha256 ?? ''),
      unified_diff: String(p.unified_diff ?? ''),
      rationale: String(p.rationale ?? ''),
      status: (p.status as StagedProposal['status']) || 'OPEN',
      created_at: String(p.created_at ?? ''),
      resolved_at: p.resolved_at ? String(p.resolved_at) : null,
    }));
  },

  async decideProposal(id: string, decision: 'approve' | 'reject'): Promise<void> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      const found = m.DEMO_PROPOSALS.find((p) => p.id === id);
      if (found) found.status = decision === 'approve' ? 'APPROVED' : 'REJECTED';
      return;
    }
    await fetchJson('/api/studio/proposals', {
      method: 'POST',
      body: JSON.stringify({ id, decision, action: decision }),
    });
  },

  async listConflicts(): Promise<ConflictFork[]> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      return m.DEMO_CONFLICTS.filter((c) => !c.resolved_at);
    }
    const raw = await fetchJson<unknown>('/api/studio/conflicts');
    return asArray<Record<string, unknown>>(raw, 'conflicts', 'items').map((c) => ({
      id: Number(c.id ?? 0),
      note_id: c.note_id ? String(c.note_id) : null,
      slug: c.slug ? String(c.slug) : undefined,
      title: c.title ? String(c.title) : undefined,
      original_path: String(c.original_path ?? ''),
      fork_path: String(c.fork_path ?? ''),
      losing_actor: String(c.losing_actor ?? 'unknown'),
      main_content: String(c.main_content ?? ''),
      fork_content: String(c.fork_content ?? ''),
      main_sha256: c.main_sha256 ? String(c.main_sha256) : undefined,
      created_at: String(c.created_at ?? ''),
      resolved_at: c.resolved_at ? String(c.resolved_at) : null,
    }));
  },

  async resolveConflict(payload: {
    id: number;
    resolution: 'keep_main' | 'keep_fork' | 'custom_merge';
    merged_content?: string;
  }): Promise<void> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      const found = m.DEMO_CONFLICTS.find((c) => c.id === payload.id);
      if (found) found.resolved_at = new Date().toISOString();
      return;
    }
    await fetchJson('/api/studio/conflicts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async getStudioActivity(): Promise<StudioActivityResponse> {
    if (IS_DEMO_MODE) {
      const m = await import('./demoData');
      return m.DEMO_ACTIVITY;
    }
    const raw = await fetchJson<Record<string, unknown>>('/api/studio/activity');
    const audit_log = asArray<Record<string, unknown>>(raw.audit_log ?? raw.activity ?? raw.events).map((a, i) => ({
      id: Number(a.id ?? i),
      agent_id: String(a.agent_id ?? a.actor ?? 'agent'),
      action: String(a.action ?? 'read'),
      target_path: a.target_path ? String(a.target_path) : null,
      metadata: a.metadata && typeof a.metadata === 'object' ? (a.metadata as Record<string, unknown>) : undefined,
      created_at: String(a.created_at ?? ''),
    }));
    const commits = asArray<Record<string, unknown>>(raw.commits ?? raw.git_commits).map((c) => {
      const sha = String(c.sha ?? c.hash ?? '');
      return {
        sha,
        short_sha: String(c.short_sha ?? sha.slice(0, 7)),
        author: String(c.author ?? 'braind'),
        message: String(c.message ?? ''),
        timestamp: String(c.timestamp ?? c.date ?? ''),
        files_changed: typeof c.files_changed === 'number' ? c.files_changed : undefined,
      };
    });
    const countsRaw = raw.counts && typeof raw.counts === 'object' ? (raw.counts as Record<string, unknown>) : undefined;
    return {
      audit_log,
      commits,
      counts: countsRaw
        ? {
            inbox: Number(countsRaw.inbox ?? 0),
            triage_pending: Number(countsRaw.triage_pending ?? 0),
            proposals_open: Number(countsRaw.proposals_open ?? 0),
            conflicts_open: Number(countsRaw.conflicts_open ?? 0),
          }
        : undefined,
    };
  },

  async revertCommit(sha: string): Promise<void> {
    if (IS_DEMO_MODE) return;
    await fetchJson('/api/studio/git/revert', {
      method: 'POST',
      body: JSON.stringify({ sha }),
    });
  },

  subscribeEvents(
    onEvent: (ev: BrainSseEvent) => void,
    onStatus: (status: 'live' | 'connecting' | 'offline') => void,
  ): () => void {
    if (IS_DEMO_MODE) {
      onStatus('live');
      return () => {};
    }
    let closed = false;
    let source: EventSource | null = null;
    let retryTimer: number | null = null;

    const closeSource = () => {
      if (retryTimer != null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (source) {
        source.close();
        source = null;
      }
    };

    const connect = () => {
      if (closed) return;
      closeSource();
      onStatus('connecting');
      const next = new EventSource('/api/events', { withCredentials: true });
      source = next;
      next.onopen = () => onStatus('live');
      const handleMsg = (e: MessageEvent, explicitType?: string) => {
        let payload: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(String(e.data));
          if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
        } catch {
          payload = { raw: e.data };
        }
        onEvent({
          id: e.lastEventId || undefined,
          type: explicitType || String(payload.type ?? payload.event ?? 'message'),
          timestamp: String(payload.timestamp ?? new Date().toISOString()),
          payload,
        });
      };
      next.onmessage = (e) => handleMsg(e);
      const namedTypes = [
        'VaultDocumentChanged',
        'ConflictForkCreated',
        'JevClassificationCompleted',
        'TriageDecisionRecorded',
        'KnowledgeTreeMutated',
        'AgentProposalSubmitted',
        'AgentProposalApproved',
        'device_sync_updated',
        'note_changed',
        'note_deleted',
        'vault_batch_deleted',
      ];
      for (const t of namedTypes) {
        next.addEventListener(t, (e) => handleMsg(e as MessageEvent, t));
      }
      next.onerror = () => {
        onStatus('offline');
        if (source === next) {
          next.close();
          source = null;
        }
        if (!closed) {
          retryTimer = window.setTimeout(connect, 4000);
        }
      };
    };

    const onUnload = () => {
      closeSource();
    };

    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted && !closed && !source) {
        connect();
      }
    };

    window.addEventListener('pagehide', onUnload);
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('pageshow', onPageShow);

    connect();
    return () => {
      closed = true;
      window.removeEventListener('pagehide', onUnload);
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('pageshow', onPageShow);
      closeSource();
    };
  },
};
