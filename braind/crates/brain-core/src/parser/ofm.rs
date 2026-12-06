use std::collections::BTreeSet;
use std::sync::OnceLock;

use pulldown_cmark::{CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd, html};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::domain::frontmatter::slugify;
use crate::domain::zone::SecurityZone;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Heading {
    pub level: u8,
    pub text: String,
    pub anchor: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WikiLink {
    pub raw: String,
    pub target: String,
    pub heading: Option<String>,
    pub alias: Option<String>,
    pub is_embed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteChunkInput {
    pub heading_path: String,
    pub chunk_text: String,
    pub chunk_sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinkTargetInfo {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub zone: SecurityZone,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedOfm {
    pub title: String,
    pub headings: Vec<Heading>,
    pub tags: Vec<String>,
    pub wikilinks: Vec<WikiLink>,
    pub embeds: Vec<WikiLink>,
    pub plain_text: String,
    pub word_count: usize,
    pub rendered_html: String,
    pub chunks: Vec<NoteChunkInput>,
}

fn wikilink_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(!?)\[\[([^\[\]\r\n]+)\]\]").expect("valid regex"))
}

fn tag_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?:^|[\s(])#([A-Za-z][A-Za-z0-9_\-/]*)").expect("valid regex")
    })
}

fn display_math_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?s)\$\$(.+?)\$\$").expect("valid regex"))
}

fn inline_math_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?m)(^|[^\\$])\$([^\s$][^$\r\n]*?[^\s$\\]|[^\s$\\])\$([^$]|$)").expect("valid regex"))
}

fn html_wikilink_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"<a class="wikilink" data-wikilink="([^"]*)" href="[^"]*">(.*?)</a>"#)
            .expect("valid regex")
    })
}

fn html_embed_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"<div class="embed" data-embed="([^"]*)">(.*?)</div>"#).expect("valid regex")
    })
}

/// Parse Obsidian-Flavored Markdown into structured metadata, chunks, and rendered HTML.
pub fn parse_ofm(
    body: &str,
    frontmatter_title: Option<&str>,
    fallback_title: &str,
    frontmatter_tags: &[String],
) -> ParsedOfm {
    let mut tags_set: BTreeSet<String> = frontmatter_tags
        .iter()
        .map(|t| t.trim().trim_start_matches('#').to_string())
        .filter(|t| !t.is_empty())
        .collect();

    let mut wikilinks = Vec::new();
    let mut embeds = Vec::new();

    // Mask fenced code blocks so wikilink/tag/math/callout preprocessing never touches code
    let (body_no_code, code_placeholders) = extract_code_fences(body);

    // Extract tags from non-code text (ignoring inline code)
    let stripped_inline_code = strip_inline_code(&body_no_code);
    for cap in tag_regex().captures_iter(&stripped_inline_code) {
        if let Some(m) = cap.get(1) {
            tags_set.insert(m.as_str().to_string());
        }
    }

    // Extract wikilinks & embeds and transform them into safe HTML markers outside inline code
    let mut transformed = transform_outside_inline_code(&body_no_code, |seg| {
        // 1. Display math $$...$$
        let s1 = display_math_regex()
            .replace_all(seg, |caps: &regex::Captures| {
                let expr = caps[1].trim();
                let esc = escape_html(expr);
                format!(
                    r#"<div class="math math-display" data-math="{esc}">$${esc}$$</div>"#
                )
            })
            .into_owned();

        // 2. Inline math $...$
        let s2 = inline_math_regex()
            .replace_all(&s1, |caps: &regex::Captures| {
                let pre = &caps[1];
                let expr = caps[2].trim();
                let post = &caps[3];
                let esc = escape_html(expr);
                format!(
                    r#"{pre}<span class="math math-inline" data-math="{esc}">${esc}$</span>{post}"#
                )
            })
            .into_owned();

        // 3. Wikilinks and embeds
        wikilink_regex()
            .replace_all(&s2, |caps: &regex::Captures| {
                let is_embed = &caps[1] == "!";
                let inner = caps[2].trim();
                let (target_and_heading, alias) = match inner.split_once('|') {
                    Some((lhs, rhs)) => (lhs.trim(), Some(rhs.trim().to_string())),
                    None => (inner, None),
                };
                let (target, heading) = match target_and_heading.split_once('#') {
                    Some((t, h)) => (t.trim().to_string(), Some(h.trim().to_string())),
                    None => (target_and_heading.to_string(), None),
                };

                let link = WikiLink {
                    raw: caps[0].to_string(),
                    target: target.clone(),
                    heading: heading.clone(),
                    alias: alias.clone(),
                    is_embed,
                };

                let display = alias
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| {
                        target
                            .rsplit('/')
                            .next()
                            .unwrap_or(&target)
                            .strip_suffix(".md")
                            .unwrap_or(target.rsplit('/').next().unwrap_or(&target))
                    });

                let esc_target = escape_html(&target);
                let esc_display = escape_html(display);

                if is_embed {
                    embeds.push(link);
                    if is_image_target(&target) {
                        format!(
                            r#"<figure class="embed embed-image" data-embed="{esc_target}"><img src="/api/assets/{esc_target}" alt="{esc_display}" loading="lazy" /></figure>"#
                        )
                    } else {
                        format!(
                            r#"<div class="embed" data-embed="{esc_target}">{esc_display}</div>"#
                        )
                    }
                } else {
                    wikilinks.push(link);
                    let slug = slugify(
                        target
                            .rsplit('/')
                            .next()
                            .unwrap_or(&target)
                            .strip_suffix(".md")
                            .unwrap_or(&target),
                    );
                    format!(
                        r#"<a class="wikilink" data-wikilink="{esc_target}" href="/n/{slug}">{esc_display}</a>"#
                    )
                }
            })
            .into_owned()
    });

    // Transform Obsidian callouts `> [!type] title` before Markdown parsing
    transformed = preprocess_callouts(&transformed);

    // Restore code fences (turning ```mermaid blocks into `<pre class="mermaid">`)
    let restored = restore_code_fences(&transformed, &code_placeholders);

    // Parse with pulldown-cmark to extract headings, plain text, and HTML
    let mut opts = Options::empty();
    opts.insert(Options::ENABLE_TABLES);
    opts.insert(Options::ENABLE_FOOTNOTES);
    opts.insert(Options::ENABLE_STRIKETHROUGH);
    opts.insert(Options::ENABLE_TASKLISTS);
    opts.insert(Options::ENABLE_SMART_PUNCTUATION);

    let parser = Parser::new_ext(&restored, opts);

    let mut headings = Vec::new();
    let mut plain_text = String::new();
    let mut events_out: Vec<Event<'_>> = Vec::new();

    let mut in_heading: Option<u8> = None;
    let mut heading_buf = String::new();
    let mut in_mermaid = false;
    let mut mermaid_buf = String::new();

    for event in parser {
        match event {
            Event::Start(Tag::CodeBlock(CodeBlockKind::Fenced(ref lang)))
                if lang.trim().eq_ignore_ascii_case("mermaid") =>
            {
                in_mermaid = true;
                mermaid_buf.clear();
            }
            Event::End(TagEnd::CodeBlock) if in_mermaid => {
                in_mermaid = false;
                let escaped = escape_html(mermaid_buf.trim());
                events_out.push(Event::Html(
                    format!(r#"<pre class="mermaid">{escaped}</pre>"#).into(),
                ));
            }
            Event::Text(ref t) if in_mermaid => {
                mermaid_buf.push_str(t);
            }
            Event::Start(Tag::Heading { level, .. }) => {
                in_heading = Some(heading_level_num(level));
                heading_buf.clear();
                events_out.push(event);
            }
            Event::End(TagEnd::Heading(level)) => {
                let lvl = heading_level_num(level);
                let text = heading_buf.trim().to_string();
                let anchor = slugify(&text);
                if !text.is_empty() {
                    headings.push(Heading {
                        level: lvl,
                        text: text.clone(),
                        anchor: anchor.clone(),
                    });
                }
                in_heading = None;
                // Inject heading id by rewriting the Start(Tag::Heading) event
                if let Some(start_ev) = events_out.iter_mut().rev().find(|e| {
                    matches!(e, Event::Start(Tag::Heading { .. }))
                }) {
                    *start_ev = Event::Html(format!(r#"<h{lvl} id="{anchor}">"#).into());
                    events_out.push(Event::Html(format!("</h{lvl}>\n").into()));
                } else {
                    events_out.push(Event::End(TagEnd::Heading(level)));
                }
            }
            Event::Text(ref t) => {
                if in_heading.is_some() {
                    heading_buf.push_str(t);
                }
                plain_text.push_str(t);
                plain_text.push(' ');
                events_out.push(event);
            }
            Event::Code(ref c) => {
                if in_heading.is_some() {
                    heading_buf.push_str(c);
                }
                plain_text.push_str(c);
                plain_text.push(' ');
                events_out.push(event);
            }
            Event::SoftBreak | Event::HardBreak => {
                plain_text.push(' ');
                events_out.push(event);
            }
            other => {
                events_out.push(other);
            }
        }
    }

    let mut rendered_html = String::new();
    html::push_html(&mut rendered_html, events_out.into_iter());

    let title = frontmatter_title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            headings
                .iter()
                .find(|h| h.level == 1)
                .map(|h| h.text.clone())
        })
        .unwrap_or_else(|| fallback_title.to_string());

    let word_count = plain_text.split_whitespace().count();
    let chunks = chunk_markdown_by_headings(body, &title);

    ParsedOfm {
        title,
        headings,
        tags: tags_set.into_iter().collect(),
        wikilinks,
        embeds,
        plain_text: plain_text.trim().to_string(),
        word_count,
        rendered_html,
        chunks,
    }
}

/// Zone Scrubber: converts wikilinks and embeds targeting private/vault-only/unknown notes
/// into plain unlinked text when rendering for unauthenticated Public Garden visitors.
pub fn scrub_html_for_public<F>(html: &str, resolve_target: F) -> String
where
    F: Fn(&str) -> Option<LinkTargetInfo>,
{
    let step1 = html_wikilink_regex()
        .replace_all(html, |caps: &regex::Captures| {
            let raw_target = unescape_html(&caps[1]);
            let display = &caps[2];
            match resolve_target(&raw_target) {
                Some(info) if info.zone == SecurityZone::Public => {
                    let esc_target = escape_html(&raw_target);
                    format!(
                        r#"<a class="wikilink" data-wikilink="{esc_target}" href="/n/{}">{display}</a>"#,
                        info.slug
                    )
                }
                _ => {
                    // Strip href & data-wikilink completely so private note targets never leak!
                    format!(r#"<span class="wikilink-scrubbed">{display}</span>"#)
                }
            }
        })
        .into_owned();

    html_embed_regex()
        .replace_all(&step1, |caps: &regex::Captures| {
            let raw_target = unescape_html(&caps[1]);
            let display = &caps[2];
            match resolve_target(&raw_target) {
                Some(info) if info.zone == SecurityZone::Public => caps[0].to_string(),
                _ => format!(r#"<span class="embed-scrubbed">{display}</span>"#),
            }
        })
        .into_owned()
}

/// Rewrite path-qualified wikilinks (`[[00-Inbox/foo]]` or `[[00-Inbox/foo.md]]`) when Jev or rename moves a note.
pub fn rewrite_path_qualified_wikilinks(
    markdown: &str,
    old_rel_path: &str,
    new_rel_path: &str,
) -> String {
    let old_no_ext = old_rel_path.strip_suffix(".md").unwrap_or(old_rel_path);
    let new_no_ext = new_rel_path.strip_suffix(".md").unwrap_or(new_rel_path);

    wikilink_regex()
        .replace_all(markdown, |caps: &regex::Captures| {
            let bang = &caps[1];
            let inner = &caps[2];
            let (lhs, alias_part) = match inner.split_once('|') {
                Some((l, r)) => (l, Some(r)),
                None => (inner, None),
            };
            let (target, heading_part) = match lhs.split_once('#') {
                Some((t, h)) => (t.trim(), Some(h)),
                None => (lhs.trim(), None),
            };

            let target_norm = target.replace('\\', "/").trim_start_matches('/').to_string();
            let matches_old = target_norm.eq_ignore_ascii_case(old_rel_path)
                || target_norm.eq_ignore_ascii_case(old_no_ext);

            if !matches_old {
                return caps[0].to_string();
            }

            let mut rebuilt = String::new();
            rebuilt.push_str(bang);
            rebuilt.push_str("[[");
            rebuilt.push_str(new_no_ext);
            if let Some(h) = heading_part {
                rebuilt.push('#');
                rebuilt.push_str(h);
            }
            if let Some(a) = alias_part {
                rebuilt.push('|');
                rebuilt.push_str(a);
            }
            rebuilt.push_str("]]");
            rebuilt
        })
        .into_owned()
}

fn chunk_markdown_by_headings(body: &str, default_title: &str) -> Vec<NoteChunkInput> {
    let mut chunks = Vec::new();
    let mut current_heading = default_title.to_string();
    let mut current_buf = String::new();

    let flush = |heading: &str, buf: &mut String, out: &mut Vec<NoteChunkInput>| {
        let trimmed = buf.trim();
        if !trimmed.is_empty() {
            // Split oversized sections into ~1200 char chunks
            for piece in split_text_chunks(trimmed, 1200) {
                let mut hasher = Sha256::new();
                hasher.update(heading.as_bytes());
                hasher.update(b"\n");
                hasher.update(piece.as_bytes());
                let sha = hex::encode(hasher.finalize());
                out.push(NoteChunkInput {
                    heading_path: heading.to_string(),
                    chunk_text: piece,
                    chunk_sha256: sha,
                });
            }
        }
        buf.clear();
    };

    for line in body.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with('#') {
            let hashes = trimmed.chars().take_while(|&c| c == '#').count();
            if (1..=6).contains(&hashes) && trimmed.chars().nth(hashes) == Some(' ') {
                flush(&current_heading, &mut current_buf, &mut chunks);
                current_heading = trimmed[hashes + 1..].trim().to_string();
                continue;
            }
        }
        current_buf.push_str(line);
        current_buf.push('\n');
    }
    flush(&current_heading, &mut current_buf, &mut chunks);

    chunks
}

fn split_text_chunks(text: &str, max_chars: usize) -> Vec<String> {
    if text.len() <= max_chars {
        return vec![text.to_string()];
    }
    let mut out = Vec::new();
    let mut current = String::new();
    for para in text.split("\n\n") {
        if !current.is_empty() && current.len() + para.len() + 2 > max_chars {
            out.push(current.trim().to_string());
            current.clear();
        }
        if !current.is_empty() {
            current.push_str("\n\n");
        }
        current.push_str(para);
    }
    if !current.trim().is_empty() {
        out.push(current.trim().to_string());
    }
    out
}

fn extract_code_fences(input: &str) -> (String, Vec<String>) {
    let mut out = String::with_capacity(input.len());
    let mut blocks = Vec::new();
    let mut in_fence = false;
    let mut fence_marker = String::new();
    let mut current_block = String::new();

    for line in input.split_inclusive('\n') {
        let trimmed = line.trim_start();
        if !in_fence {
            if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                let ch = trimmed.chars().next().unwrap();
                let count = trimmed.chars().take_while(|&c| c == ch).count();
                fence_marker = std::iter::repeat_n(ch, count).collect();
                in_fence = true;
                current_block.clear();
                current_block.push_str(line);
            } else {
                out.push_str(line);
            }
        } else {
            current_block.push_str(line);
            if trimmed.starts_with(&fence_marker) && trimmed[fence_marker.len()..].trim().is_empty()
            {
                let idx = blocks.len();
                blocks.push(current_block.clone());
                out.push_str(&format!("\n@@BRAIN_CODE_FENCE_{idx}@@\n"));
                in_fence = false;
                current_block.clear();
            }
        }
    }

    if in_fence && !current_block.is_empty() {
        let idx = blocks.len();
        blocks.push(current_block);
        out.push_str(&format!("\n@@BRAIN_CODE_FENCE_{idx}@@\n"));
    }

    (out, blocks)
}

fn restore_code_fences(input: &str, blocks: &[String]) -> String {
    let mut out = input.to_string();
    for (idx, block) in blocks.iter().enumerate() {
        let token = format!("@@BRAIN_CODE_FENCE_{idx}@@");
        out = out.replace(&token, block);
    }
    out
}

fn strip_inline_code(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_code = false;
    for ch in input.chars() {
        if ch == '`' {
            in_code = !in_code;
            out.push(' ');
        } else if !in_code {
            out.push(ch);
        }
    }
    out
}

fn transform_outside_inline_code<F>(input: &str, mut f: F) -> String
where
    F: FnMut(&str) -> String,
{
    let mut out = String::with_capacity(input.len());
    let mut buf = String::new();
    let mut in_code = false;

    for ch in input.chars() {
        if ch == '`' {
            if !in_code {
                out.push_str(&f(&buf));
                buf.clear();
                in_code = true;
                out.push('`');
            } else {
                out.push_str(&buf);
                buf.clear();
                in_code = false;
                out.push('`');
            }
        } else {
            buf.push(ch);
        }
    }
    if !buf.is_empty() {
        if in_code {
            out.push_str(&buf);
        } else {
            out.push_str(&f(&buf));
        }
    }
    out
}

/// Convert Obsidian `> [!type] Title` callout blocks into semantic HTML `<div class="callout ...">`.
fn preprocess_callouts(input: &str) -> String {
    let lines: Vec<&str> = input.lines().collect();
    let mut out = String::with_capacity(input.len() + 128);
    let mut i = 0;

    while i < lines.len() {
        let trimmed = lines[i].trim_start();
        if let Some(after_gt) = trimmed.strip_prefix('>') {
            let after_gt = after_gt.trim_start();
            if let Some(rest) = after_gt.strip_prefix("[!")
                && let Some(close_idx) = rest.find(']') {
                    let callout_type = rest[..close_idx].trim().to_ascii_lowercase();
                    let after_bracket = rest[close_idx + 1..].trim();
                    let title_raw = after_bracket
                        .trim_start_matches(&['+', '-'][..])
                        .trim();
                    let title = if title_raw.is_empty() {
                        capitalize_first(&callout_type)
                    } else {
                        title_raw.to_string()
                    };

                    let mut body_lines = Vec::new();
                    i += 1;
                    while i < lines.len() {
                        let l_trim = lines[i].trim_start();
                        if let Some(body_part) = l_trim.strip_prefix('>') {
                            body_lines.push(body_part.strip_prefix(' ').unwrap_or(body_part));
                            i += 1;
                        } else {
                            break;
                        }
                    }

                    let body_md = body_lines.join("\n");
                    let mut opts = Options::empty();
                    opts.insert(Options::ENABLE_STRIKETHROUGH);
                    opts.insert(Options::ENABLE_TASKLISTS);
                    let mut inner_html = String::new();
                    html::push_html(&mut inner_html, Parser::new_ext(&body_md, opts));

                    let esc_type = escape_html(&callout_type);
                    let esc_title = escape_html(&title);
                    out.push_str(&format!(
                        "\n<div class=\"callout callout-{esc_type}\" data-callout=\"{esc_type}\"><div class=\"callout-title\">{esc_title}</div><div class=\"callout-content\">{inner_html}</div></div>\n"
                    ));
                    continue;
                }
        }

        out.push_str(lines[i]);
        out.push('\n');
        i += 1;
    }

    out
}

fn capitalize_first(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

fn heading_level_num(level: HeadingLevel) -> u8 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn is_image_target(target: &str) -> bool {
    let lower = target.to_ascii_lowercase();
    lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".webp")
        || lower.ends_with(".gif")
        || lower.ends_with(".svg")
}

pub fn escape_html(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn unescape_html(input: &str) -> String {
    input
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}
