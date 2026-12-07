use std::sync::Arc;

use axum::{
    extract::State,
    http::{HeaderValue, StatusCode, Uri, header},
    response::{Html, IntoResponse, Response},
};
use rust_embed::RustEmbed;

use brain_core::{
    db::AccessScope,
    parser::ofm::{escape_html, scrub_html_for_public},
};

use crate::auth::{SessionContext, zero_leak_not_found};
use crate::state::AppState;

#[derive(RustEmbed)]
#[folder = "../../../brain-web/dist"]
struct WebAssets;

const FALLBACK_INDEX_HTML: &str = r#"<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Living Brain — Obsidian Knowledge Portal</title>
  </head>
  <body>
    <!-- SSR_NOTE_SLOT -->
    <div id="root"></div>
  </body>
</html>"#;

const PUBLIC_BRAND_ASSETS: &[&str] = &[
    "favicon.svg",
    "logo.svg",
    "logo-dark.svg",
    "apple-touch-icon.png",
    "icon-192.png",
    "icon-512.png",
    "manifest.webmanifest",
];

/// Determine the exact MIME type for embedded static assets, guaranteeing
/// accurate types for SVG, PNG, and Web App Manifest files.
pub fn content_type_for_asset(path: &str) -> String {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".svg") {
        "image/svg+xml".to_string()
    } else if lower.ends_with(".png") {
        "image/png".to_string()
    } else if lower.ends_with(".webmanifest") {
        "application/manifest+json".to_string()
    } else if lower.ends_with(".ico") {
        "image/x-icon".to_string()
    } else if lower.ends_with(".webp") {
        "image/webp".to_string()
    } else {
        mime_guess::from_path(path)
            .first_or_octet_stream()
            .to_string()
    }
}

/// Serve embedded `brain-web/dist` assets, SPA routes, and <1ms Rust HTML/OG shell injection on `/n/:slug`.
pub async fn serve_spa_or_asset(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    uri: Uri,
) -> Response {
    let raw_path = uri.path();
    let trimmed = raw_path.trim_start_matches('/');

    // 1. Direct static asset hit (JS/CSS/SVG/PNG/webmanifest/fonts — always accessible unauthenticated!)
    if !trimmed.is_empty()
        && trimmed != "index.html"
        && let Some(asset) = WebAssets::get(trimmed)
    {
        let mime = content_type_for_asset(trimmed);
        let mut resp = (StatusCode::OK, asset.data.into_owned()).into_response();
        resp.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_str(&mime)
                .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
        );
        if !session.is_owner {
            if trimmed.starts_with("assets/") {
                resp.headers_mut().insert(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("public, max-age=31536000, immutable"),
                );
            } else if PUBLIC_BRAND_ASSETS.contains(&trimmed) {
                resp.headers_mut().insert(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("public, max-age=3600"),
                );
            }
        }
        return resp;
    }

    // 2. Hard zero-leak guard for Owner Studio SPA routes
    if (raw_path == "/studio" || raw_path.starts_with("/studio/")) && !session.is_owner {
        return zero_leak_not_found();
    }

    // 3. Fast Rust HTML & OpenGraph shell injection for `/n/:slug`
    // ADR-0013 Full Vault Lock Gate: unauthenticated requests receive bare index.html with ZERO note/OG leakage!
    if let Some(rest) = raw_path.strip_prefix("/n/") {
        if !session.is_owner {
            return Html(load_index_html()).into_response();
        }
        let slug = rest.trim_matches('/');
        if slug.is_empty() || slug.contains('/') {
            return zero_leak_not_found();
        }
        return render_ssr_note_shell(&state, &session, slug);
    }

    // 4. Unknown API paths must return 404 JSON, never index.html
    if raw_path.starts_with("/api/") || raw_path.starts_with("/sync/") || raw_path == "/mcp" {
        return zero_leak_not_found();
    }

    // 5. Default SPA shell (`/`, `/tree`, `/graph`, `/canvas/:slug`, owner `/studio/*`)
    let html = load_index_html();
    Html(html).into_response()
}

fn load_index_html() -> String {
    WebAssets::get("index.html")
        .and_then(|f| String::from_utf8(f.data.into_owned()).ok())
        .unwrap_or_else(|| FALLBACK_INDEX_HTML.to_string())
}

fn render_ssr_note_shell(state: &AppState, session: &SessionContext, slug: &str) -> Response {
    let scope = if session.is_owner {
        AccessScope::Owner
    } else {
        AccessScope::Public
    };

    let Ok(Some(note)) = state.db.get_note_by_slug(slug, &scope) else {
        return zero_leak_not_found();
    };

    let raw_html = note.rendered_html.clone().unwrap_or_default();
    let safe_html = if session.is_owner {
        raw_html
    } else {
        scrub_html_for_public(&raw_html, |target| {
            state.db.resolve_wikilink_target(target).ok().flatten()
        })
    };

    let plain_excerpt = strip_html_tags(&safe_html);
    let og_desc: String = plain_excerpt.chars().take(160).collect();

    let esc_title = escape_html(&note.title);
    let esc_slug = escape_html(&note.slug);
    let esc_tree = escape_html(note.tree_path.as_deref().unwrap_or(""));
    let esc_updated = escape_html(&note.updated_at);
    let esc_desc = escape_html(og_desc.trim());
    let og_url = format!(
        "{}/n/{}",
        state.config.public_origin.trim_end_matches('/'),
        esc_slug
    );

    let mut page = load_index_html();

    // Inject <title>
    if let (Some(start), Some(end)) = (page.find("<title>"), page.find("</title>"))
        && start < end
    {
        page.replace_range(
            start..end + "</title>".len(),
            &format!("<title>{esc_title} — Living Brain</title>"),
        );
    }

    // Inject OpenGraph meta tags right before </head>
    let og_tags = format!(
        r#"    <meta property="og:title" content="{esc_title}" />
    <meta property="og:description" content="{esc_desc}" />
    <meta property="og:type" content="article" />
    <meta property="og:url" content="{og_url}" />
  </head>"#
    );
    if let Some(head_close) = page.find("</head>") {
        page.replace_range(head_close..head_close + "</head>".len(), &og_tags);
    }

    // Inject SQLite-cached <article id="ssr-note"> at <!-- SSR_NOTE_SLOT -->
    let ssr_article = format!(
        r#"<article id="ssr-note" data-slug="{esc_slug}" data-title="{esc_title}" data-tree-path="{esc_tree}" data-updated-at="{esc_updated}">{safe_html}</article>"#
    );
    if page.contains("<!-- SSR_NOTE_SLOT -->") {
        page = page.replacen("<!-- SSR_NOTE_SLOT -->", &ssr_article, 1);
    } else if let Some(root_idx) = page.find(r#"<div id="root">"#) {
        page.insert_str(root_idx, &ssr_article);
    }

    Html(page).into_response()
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len().min(256));
    let mut in_tag = false;
    let mut last_space = true;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                if !last_space {
                    out.push(' ');
                    last_space = true;
                }
            }
            c if !in_tag => {
                if c.is_whitespace() {
                    if !last_space {
                        out.push(' ');
                        last_space = true;
                    }
                } else {
                    out.push(c);
                    last_space = false;
                }
            }
            _ => {}
        }
        if out.len() >= 220 {
            break;
        }
    }
    out
}
