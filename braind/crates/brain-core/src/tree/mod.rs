use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::db::{AccessScope, BrainDb, FacetNoteRow, NoteSummary};
use crate::domain::Actor;
use crate::domain::frontmatter::derive_slug;
use crate::domain::taxonomy::{TaxonomyManifest, TaxonomyNode};
use crate::domain::zone::{SecurityZone, ZoneGatekeeper};
use crate::error::BrainResult;
use crate::sync_store::{SyncStore, WriteRequest};

fn default_private_zone() -> SecurityZone {
    SecurityZone::Private
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TreeNoteBrief {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub rel_path: String,
    pub maturity: Option<f64>,
    pub note_type: Option<String>,
    #[serde(default = "default_private_zone")]
    pub security_zone: SecurityZone,
    pub is_primary: bool,
    #[serde(default)]
    pub excerpt: String,
    #[serde(default)]
    pub word_count: usize,
    #[serde(default)]
    pub backlink_count: usize,
    #[serde(default)]
    pub size_bytes: usize,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TreeNodeView {
    pub id: String,
    pub label: String,
    pub color: String,
    pub disk_dir: Option<String>,
    pub description: Option<String>,
    pub note_count: usize,
    pub direct_count: usize,
    pub avg_maturity: Option<f64>,
    pub top_notes: Vec<TreeNoteBrief>,
    pub children: Vec<TreeNodeView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TreeResponse {
    pub roots: Vec<TreeNodeView>,
    pub total_notes: usize,
    pub unclassified_count: usize,
    #[serde(default)]
    pub unclassified_notes: Vec<TreeNoteBrief>,
    pub taxonomy_version: u32,
}

/// Build a zone-filtered Multi-Axis Living Knowledge Tree.
/// Guarantees zero private-note count leakage into public parent nodes!
/// Includes ALL notes per branch (no truncation) and surfaces any unclassified notes
/// under a visible `"Vault / Other"` (`id: "unclassified"`) root so 0 notes are ever hidden.
pub fn build_tree(
    db: &BrainDb,
    taxonomy: &TaxonomyManifest,
    access: &AccessScope,
    root_path: Option<&str>,
    depth: Option<usize>,
) -> BrainResult<TreeResponse> {
    let (facets, accessible_notes) = db.load_facet_placements(access)?;
    let total_notes = accessible_notes.len();

    let mut by_path: HashMap<String, Vec<FacetNoteRow>> = HashMap::new();
    for row in facets {
        by_path.entry(row.tree_path.clone()).or_default().push(row);
    }

    let mut placed_note_ids: HashSet<String> = HashSet::new();
    let mut roots: Vec<TreeNodeView> = Vec::new();
    for root in &taxonomy.roots {
        let (view, subtree_ids, _) = build_subtree(root, "#64748b", None, &by_path, 0, depth);
        placed_note_ids.extend(subtree_ids);
        if let Some(filter) = root_path {
            if let Some(found) = find_view_node(&view, filter) {
                roots.push(found);
            }
        } else {
            roots.push(view);
        }
    }

    let mut unclassified_notes: Vec<TreeNoteBrief> = accessible_notes
        .into_iter()
        .filter(|n| !placed_note_ids.contains(&n.note_id))
        .map(|n| TreeNoteBrief {
            id: n.note_id,
            slug: n.slug,
            title: n.title,
            rel_path: n.rel_path,
            maturity: n.maturity,
            note_type: n.note_type,
            security_zone: n.security_zone,
            is_primary: true,
            excerpt: n.excerpt,
            word_count: n.word_count,
            backlink_count: n.backlink_count,
            size_bytes: n.size_bytes,
            updated_at: n.updated_at,
        })
        .collect();

    unclassified_notes.sort_by(|a, b| {
        b.maturity
            .unwrap_or(0.0)
            .total_cmp(&a.maturity.unwrap_or(0.0))
            .then_with(|| a.title.to_ascii_lowercase().cmp(&b.title.to_ascii_lowercase()))
            .then_with(|| a.title.cmp(&b.title))
    });

    let unclassified_count = unclassified_notes.len();
    if unclassified_count > 0 && matches!(root_path, None | Some("unclassified")) {
        let mats: Vec<f64> = unclassified_notes.iter().filter_map(|n| n.maturity).collect();
        let avg_maturity = if mats.is_empty() {
            None
        } else {
            let sum: f64 = mats.iter().sum();
            Some((sum / mats.len() as f64 * 100.0).round() / 100.0)
        };
        roots.push(TreeNodeView {
            id: "unclassified".to_string(),
            label: "Vault / Other".to_string(),
            color: "#94a3b8".to_string(),
            disk_dir: None,
            description: Some("Vault notes outside mapped taxonomy branches.".to_string()),
            note_count: unclassified_count,
            direct_count: unclassified_count,
            avg_maturity,
            top_notes: unclassified_notes.clone(),
            children: Vec::new(),
        });
    }

    Ok(TreeResponse {
        roots,
        total_notes,
        unclassified_count,
        unclassified_notes,
        taxonomy_version: taxonomy.version,
    })
}

fn build_subtree(
    node: &TaxonomyNode,
    inherited_color: &str,
    inherited_dir: Option<&str>,
    by_path: &HashMap<String, Vec<FacetNoteRow>>,
    current_depth: usize,
    max_depth: Option<usize>,
) -> (TreeNodeView, HashSet<String>, Vec<f64>) {
    let color = node.color.as_deref().unwrap_or(inherited_color).to_string();
    let disk_dir = node
        .disk_dir
        .as_deref()
        .or(inherited_dir)
        .map(str::to_string);

    let mut direct_notes: Vec<TreeNoteBrief> = Vec::new();
    let mut subtree_note_ids: HashSet<String> = HashSet::new();
    let mut maturities: Vec<f64> = Vec::new();

    if let Some(rows) = by_path.get(&node.id) {
        let mut sorted = rows.clone();
        sorted.sort_by(|a, b| {
            b.maturity
                .unwrap_or(0.0)
                .total_cmp(&a.maturity.unwrap_or(0.0))
                .then_with(|| a.title.cmp(&b.title))
        });

        for r in sorted {
            if subtree_note_ids.insert(r.note_id.clone())
                && let Some(m) = r.maturity {
                    maturities.push(m);
                }
            direct_notes.push(TreeNoteBrief {
                id: r.note_id,
                slug: r.slug,
                title: r.title,
                rel_path: r.rel_path,
                maturity: r.maturity,
                note_type: r.note_type,
                security_zone: r.security_zone,
                is_primary: r.is_primary,
                excerpt: r.excerpt,
                word_count: r.word_count,
                backlink_count: r.backlink_count,
                size_bytes: r.size_bytes,
                updated_at: r.updated_at,
            });
        }
    }

    let direct_count = direct_notes.len();
    let mut children_views = Vec::new();

    for child in &node.children {
        let (child_view, child_ids, child_mats) = build_subtree(
            child,
            &color,
            disk_dir.as_deref(),
            by_path,
            current_depth + 1,
            max_depth,
        );
        for cid in child_ids {
            subtree_note_ids.insert(cid);
        }
        maturities.extend(child_mats);
        if max_depth.map(|md| current_depth < md).unwrap_or(true) {
            children_views.push(child_view);
        }
    }

    let avg_maturity = if maturities.is_empty() {
        None
    } else {
        let sum: f64 = maturities.iter().sum();
        Some((sum / maturities.len() as f64 * 100.0).round() / 100.0)
    };

    let view = TreeNodeView {
        id: node.id.clone(),
        label: node.label.clone(),
        color,
        disk_dir,
        description: node.description.clone(),
        note_count: subtree_note_ids.len(),
        direct_count,
        avg_maturity,
        top_notes: direct_notes,
        children: children_views,
    };

    (view, subtree_note_ids, maturities)
}

fn find_view_node(node: &TreeNodeView, target_id: &str) -> Option<TreeNodeView> {
    if node.id == target_id {
        return Some(node.clone());
    }
    for child in &node.children {
        if let Some(found) = find_view_node(child, target_id) {
            return Some(found);
        }
    }
    None
}

// --- Deterministic JSON Canvas 1.0 Projector ---

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanvasDocument {
    pub nodes: Vec<CanvasNode>,
    pub edges: Vec<CanvasEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasNode {
    pub id: String,
    #[serde(rename = "type")]
    pub node_type: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasEdge {
    pub id: String,
    pub from_node: String,
    pub from_side: String,
    pub to_node: String,
    pub to_side: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// Generate the deterministic master `60-Canvases/Knowledge Tree.canvas` (JSON Canvas 1.0).
pub fn generate_master_canvas(tree: &TreeResponse) -> CanvasDocument {
    let mut nodes = Vec::new();
    let mut edges = Vec::new();

    let col_width = 420;
    let col_gap = 80;
    let total_cols = tree.roots.len().max(1) as i32;
    let total_width = total_cols * col_width + (total_cols - 1) * col_gap;
    let hub_w = 380;
    let hub_x = (total_width - hub_w) / 2;

    let hub_id = "hub-living-brain".to_string();
    nodes.push(CanvasNode {
        id: hub_id.clone(),
        node_type: "text".into(),
        x: hub_x,
        y: 0,
        width: hub_w,
        height: 120,
        color: Some("#0f172a".into()),
        label: None,
        text: Some(format!(
            "# Living Knowledge Tree\n\n**{}** indexed notes across **{}** domains\nUnclassified inbox: {}",
            tree.total_notes,
            tree.roots.len(),
            tree.unclassified_count
        )),
        file: None,
    });

    for (idx, root) in tree.roots.iter().enumerate() {
        let base_x = (idx as i32) * (col_width + col_gap);
        let group_y = 220;
        let child_h = 110;
        let child_gap = 24;
        let inner_pad = 24;
        let header_h = 76;

        let child_count = root.children.len().max(1) as i32;
        let group_h = header_h + child_count * (child_h + child_gap) + inner_pad;
        let group_id = canvas_id("grp", &root.id);

        nodes.push(CanvasNode {
            id: group_id.clone(),
            node_type: "group".into(),
            x: base_x,
            y: group_y,
            width: col_width,
            height: group_h,
            color: Some(root.color.clone()),
            label: Some(format!("{} ({})", root.label, root.note_count)),
            text: None,
            file: None,
        });

        edges.push(CanvasEdge {
            id: canvas_id("edge", &format!("hub-{}", root.id)),
            from_node: hub_id.clone(),
            from_side: "bottom".into(),
            to_node: group_id.clone(),
            to_side: "top".into(),
            color: Some(root.color.clone()),
            label: None,
        });

        for (cidx, child) in root.children.iter().enumerate() {
            let cy = group_y + header_h + (cidx as i32) * (child_h + child_gap);
            let cid = canvas_id("node", &child.id);
            let top_preview = child
                .top_notes
                .iter()
                .take(2)
                .map(|n| format!("- [[{}]]", n.title))
                .collect::<Vec<_>>()
                .join("\n");
            let text = if top_preview.is_empty() {
                format!(
                    "### {}\n_{} notes_\n{}",
                    child.label,
                    child.note_count,
                    child.description.as_deref().unwrap_or("")
                )
            } else {
                format!(
                    "### {} ({})\n{}",
                    child.label, child.note_count, top_preview
                )
            };

            nodes.push(CanvasNode {
                id: cid,
                node_type: "text".into(),
                x: base_x + inner_pad,
                y: cy,
                width: col_width - inner_pad * 2,
                height: child_h,
                color: Some(child.color.clone()),
                label: None,
                text: Some(text),
                file: None,
            });
        }
    }

    CanvasDocument { nodes, edges }
}

/// Generate a focused per-root domain canvas (e.g. `Skills Knowledge Tree.canvas`, `CPNS Knowledge Tree.canvas`).
pub fn generate_domain_canvas(root: &TreeNodeView) -> CanvasDocument {
    let mut nodes = Vec::new();
    let mut edges = Vec::new();

    let root_card_id = canvas_id("root", &root.id);
    nodes.push(CanvasNode {
        id: root_card_id.clone(),
        node_type: "text".into(),
        x: 0,
        y: 120,
        width: 320,
        height: 140,
        color: Some(root.color.clone()),
        label: None,
        text: Some(format!(
            "# {}\n\n{} notes · avg maturity {}\n{}",
            root.label,
            root.note_count,
            root.avg_maturity
                .map(|m| format!("{m:.1}/5"))
                .unwrap_or_else(|| "n/a".into()),
            root.description.as_deref().unwrap_or("")
        )),
        file: None,
    });

    let branch_x = 460;
    let file_x = 880;
    let mut cursor_y = 0;

    for child in &root.children {
        let branch_id = canvas_id("branch", &child.id);
        let note_cards = child.top_notes.iter().take(5).collect::<Vec<_>>();
        let block_height = (note_cards.len().max(1) as i32) * 90;

        nodes.push(CanvasNode {
            id: branch_id.clone(),
            node_type: "text".into(),
            x: branch_x,
            y: cursor_y,
            width: 320,
            height: 110,
            color: Some(child.color.clone()),
            label: None,
            text: Some(format!(
                "## {} ({})\n{}",
                child.label,
                child.note_count,
                child.description.as_deref().unwrap_or("")
            )),
            file: None,
        });

        edges.push(CanvasEdge {
            id: canvas_id("edge", &format!("{}-{}", root.id, child.id)),
            from_node: root_card_id.clone(),
            from_side: "right".into(),
            to_node: branch_id.clone(),
            to_side: "left".into(),
            color: Some(root.color.clone()),
            label: None,
        });

        for (nidx, note) in note_cards.iter().enumerate() {
            let fid = canvas_id("file", &format!("{}-{}", child.id, note.id));
            nodes.push(CanvasNode {
                id: fid.clone(),
                node_type: "file".into(),
                x: file_x,
                y: cursor_y + (nidx as i32) * 86,
                width: 340,
                height: 70,
                color: None,
                label: None,
                text: None,
                file: Some(note.rel_path.clone()),
            });

            edges.push(CanvasEdge {
                id: canvas_id("edge", &format!("{}-{}", child.id, note.id)),
                from_node: branch_id.clone(),
                from_side: "right".into(),
                to_node: fid,
                to_side: "left".into(),
                color: None,
                label: None,
            });
        }

        cursor_y += block_height.max(140) + 40;
    }

    CanvasDocument { nodes, edges }
}

/// Regenerate `60-Canvases/Knowledge Tree.canvas` and per-root domain canvases atomically in the vault.
/// Echo-loop safe via `SyncStore::write_note_atomic`!
pub fn project_canvases_to_vault(
    store: &SyncStore,
    taxonomy: &TaxonomyManifest,
) -> BrainResult<Vec<String>> {
    let tree = build_tree(store.db(), taxonomy, &AccessScope::Owner, None, None)?;
    let mut written = Vec::new();

    let master = generate_master_canvas(&tree);
    let master_json = serde_json::to_string_pretty(&master)?;
    let master_path = "60-Canvases/Knowledge Tree.canvas".to_string();
    let outcome = store.write_note_atomic(WriteRequest {
        rel_path: master_path.clone(),
        content: master_json,
        base_sha256: None,
        actor: Actor::Jev,
        ensure_id: false,
    })?;
    if !outcome.was_noop {
        written.push(master_path);
    }

    for root in &tree.roots {
        if root.id == "unclassified" {
            continue;
        }
        let canvas_name = domain_canvas_filename(&root.id);
        let rel_path = format!("60-Canvases/{canvas_name}");
        let doc = generate_domain_canvas(root);
        let json = serde_json::to_string_pretty(&doc)?;
        let out = store.write_note_atomic(WriteRequest {
            rel_path: rel_path.clone(),
            content: json,
            base_sha256: None,
            actor: Actor::Jev,
            ensure_id: false,
        })?;
        if !out.was_noop {
            written.push(rel_path);
        }
    }

    Ok(written)
}

fn domain_canvas_filename(root_id: &str) -> String {
    match root_id {
        "skills" => "Skills Knowledge Tree.canvas".to_string(),
        "study" => "CPNS Knowledge Tree.canvas".to_string(),
        "engineering" => "Engineering Knowledge Tree.canvas".to_string(),
        "markets" => "Markets Knowledge Tree.canvas".to_string(),
        "agents" => "Agents Knowledge Tree.canvas".to_string(),
        "work-life" => "Work-Life Knowledge Tree.canvas".to_string(),
        other => {
            let mut chars = other.chars();
            let cap = match chars.next() {
                Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
                None => "Domain".to_string(),
            };
            format!("{cap} Knowledge Tree.canvas")
        }
    }
}

fn canvas_id(prefix: &str, key: &str) -> String {
    let clean: String = key
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    format!("{prefix}-{clean}")
}

// --- Obsidian-Style Nested Vault Folder Hierarchy (`GET /api/folders`) ---

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderFileItem {
    pub kind: String,
    pub id: Option<String>,
    pub slug: String,
    pub title: String,
    pub name: String,
    pub rel_path: String,
    pub tree_path: Option<String>,
    pub security_zone: String,
    #[serde(default)]
    pub excerpt: String,
    #[serde(default)]
    pub word_count: usize,
    #[serde(default)]
    pub backlink_count: usize,
    #[serde(default)]
    pub size_bytes: usize,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderNode {
    pub name: String,
    pub path: String,
    pub note_count: usize,
    pub file_count: usize,
    pub folders: Vec<FolderNode>,
    pub files: Vec<FolderFileItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FoldersResponse {
    pub total_notes: usize,
    pub total_canvases: usize,
    pub total_files: usize,
    pub folders: Vec<FolderNode>,
    pub root_files: Vec<FolderFileItem>,
}

#[derive(Default)]
struct FolderBuilder {
    name: String,
    path: String,
    subfolders: HashMap<String, FolderBuilder>,
    files: Vec<FolderFileItem>,
}

impl FolderBuilder {
    fn insert(&mut self, dir_parts: &[&str], item: FolderFileItem) {
        if let Some((&head, tail)) = dir_parts.split_first() {
            let next_path = if self.path.is_empty() {
                head.to_string()
            } else {
                format!("{}/{head}", self.path)
            };
            let child = self
                .subfolders
                .entry(head.to_string())
                .or_insert_with(|| FolderBuilder {
                    name: head.to_string(),
                    path: next_path,
                    subfolders: HashMap::new(),
                    files: Vec::new(),
                });
            child.insert(tail, item);
        } else {
            self.files.push(item);
        }
    }

    fn into_node(mut self) -> FolderNode {
        let mut folders: Vec<FolderNode> = self
            .subfolders
            .into_values()
            .map(FolderBuilder::into_node)
            .collect();
        folders.sort_by(|a, b| {
            a.name
                .to_ascii_lowercase()
                .cmp(&b.name.to_ascii_lowercase())
                .then_with(|| a.name.cmp(&b.name))
        });

        self.files.sort_by(|a, b| {
            a.title
                .to_ascii_lowercase()
                .cmp(&b.title.to_ascii_lowercase())
                .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
                .then_with(|| a.name.cmp(&b.name))
        });

        let direct_notes = self.files.iter().filter(|f| f.kind == "note").count();
        let note_count = direct_notes + folders.iter().map(|f| f.note_count).sum::<usize>();
        let file_count = self.files.len() + folders.iter().map(|f| f.file_count).sum::<usize>();

        FolderNode {
            name: self.name,
            path: self.path,
            note_count,
            file_count,
            folders,
            files: self.files,
        }
    }
}

/// Discover all accessible `.canvas` files inside `vault_dir`, excluding ignored system & vault-only paths.
pub fn collect_vault_canvases(vault_dir: &Path, access: &AccessScope) -> Vec<FolderFileItem> {
    let mut out = Vec::new();
    if !vault_dir.exists() {
        return out;
    }

    for entry in WalkDir::new(vault_dir).into_iter().filter_map(Result::ok) {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("canvas") {
            continue;
        }
        let Ok(rel) = path.strip_prefix(vault_dir) else {
            continue;
        };
        let rel_path = rel.to_string_lossy().replace('\\', "/");
        if ZoneGatekeeper::is_ignored_system_path(&rel_path)
            || ZoneGatekeeper::is_vault_only_path(&rel_path)
        {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let slug = derive_slug(&rel_path);
        let zone = if slug == "knowledge-tree" {
            SecurityZone::Public
        } else {
            SecurityZone::Private
        };
        if !access.allows_path(&rel_path, zone) {
            continue;
        }
        let title = name.strip_suffix(".canvas").unwrap_or(name).to_string();
        let (size_bytes, updated_at) = entry
            .metadata()
            .ok()
            .map(|m| {
                let sz = m.len() as usize;
                let ts = m
                    .modified()
                    .ok()
                    .map(|st| chrono::DateTime::<chrono::Utc>::from(st).to_rfc3339())
                    .unwrap_or_default();
                (sz, ts)
            })
            .unwrap_or((0, String::new()));
        out.push(FolderFileItem {
            kind: "canvas".to_string(),
            id: None,
            slug,
            title,
            name: name.to_string(),
            rel_path,
            tree_path: None,
            security_zone: zone.as_str().to_string(),
            excerpt: String::new(),
            word_count: 0,
            backlink_count: 0,
            size_bytes,
            updated_at,
        });
    }

    out
}

/// Build the complete Obsidian-style nested folder hierarchy across ALL indexed notes and `.canvas` files.
pub fn build_folder_tree(
    db: &BrainDb,
    vault_dir: &Path,
    access: &AccessScope,
) -> BrainResult<FoldersResponse> {
    let notes = db.list_notes(access, None, usize::MAX, 0)?;
    let canvases = collect_vault_canvases(vault_dir, access);
    Ok(build_folder_tree_from_items(notes, canvases))
}

pub fn build_folder_tree_from_items(
    notes: Vec<NoteSummary>,
    canvases: Vec<FolderFileItem>,
) -> FoldersResponse {
    let total_notes = notes.len();
    let total_canvases = canvases.len();

    let mut root = FolderBuilder::default();

    for n in notes {
        let norm = n.rel_path.replace('\\', "/");
        let trimmed = norm.trim_start_matches('/');
        let parts: Vec<&str> = trimmed.split('/').filter(|s| !s.is_empty()).collect();
        let file_name = parts.last().copied().unwrap_or(trimmed).to_string();
        let item = FolderFileItem {
            kind: "note".to_string(),
            id: Some(n.id),
            slug: n.slug,
            title: n.title,
            name: file_name,
            rel_path: trimmed.to_string(),
            tree_path: n.tree_path,
            security_zone: n.security_zone.as_str().to_string(),
            excerpt: n.excerpt,
            word_count: n.word_count,
            backlink_count: n.backlink_count,
            size_bytes: n.size_bytes,
            updated_at: n.updated_at,
        };
        if parts.len() <= 1 {
            root.files.push(item);
        } else {
            root.insert(&parts[..parts.len() - 1], item);
        }
    }

    for c in canvases {
        let norm = c.rel_path.replace('\\', "/");
        let trimmed = norm.trim_start_matches('/');
        let parts: Vec<&str> = trimmed.split('/').filter(|s| !s.is_empty()).collect();
        if parts.len() <= 1 {
            root.files.push(c);
        } else {
            root.insert(&parts[..parts.len() - 1], c);
        }
    }

    let finalized = root.into_node();
    FoldersResponse {
        total_notes,
        total_canvases,
        total_files: total_notes + total_canvases,
        folders: finalized.folders,
        root_files: finalized.files,
    }
}
