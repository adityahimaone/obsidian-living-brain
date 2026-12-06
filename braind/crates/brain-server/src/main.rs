use std::fs;
use std::io::{self, Read};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use tokio::net::{TcpListener, UnixListener};
use tracing_subscriber::{EnvFilter, layer::SubscriberExt, util::SubscriberInitExt};

use brain_core::{
    BrainConfig, BrainDb, GitHistorian, SyncStore, TaxonomyManifest,
    tree::project_canvases_to_vault,
};
use brain_server::{
    auth::hash_password,
    background::{spawn_fs_watcher, spawn_tailscale_discovery},
    build_public_router, build_tailnet_router, build_unix_router, init_runtime_state,
};

#[derive(Parser, Debug)]
#[command(
    name = "braind",
    version,
    about = "Obsidian Living Brain — single-process Rust core, Native Sync, MCP & embedded Web Portal"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Start multi-plane listeners (Public Web/TLS, Tailnet Sync/MCP, Local Unix Socket) and background daemons.
    Serve {
        /// Optional path to braind.toml configuration file.
        #[arg(short, long)]
        config: Option<PathBuf>,
    },
    /// Rebuild the derived SQLite Hybrid Brain Index (FTS5, vectors, graph, facets) from Canonical Vault FS.
    Reindex {
        /// Optional path to braind.toml configuration file.
        #[arg(short, long)]
        config: Option<PathBuf>,
    },
    /// Initialize a new Canonical Vault Disk Spine, default taxonomy.yaml, Git repo, SQLite index, and canvases.
    Init {
        /// Optional path to braind.toml configuration file.
        #[arg(short, long)]
        config: Option<PathBuf>,
    },
    /// Hash an owner password with Argon2id and print the PHC string cleanly to stdout.
    HashPassword {
        /// Password to hash (if omitted, reads from stdin).
        #[arg(short, long)]
        password: Option<String>,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();

    if let Commands::HashPassword { password } = cli.command {
        return cmd_hash_password(password);
    }

    tracing_subscriber::registry()
        .with(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("brain_server=info,brain_core=info,warn")),
        )
        .with(tracing_subscriber::fmt::layer().compact())
        .init();

    // Ensure rustls CryptoProvider is installed before any TLS listener or client starts
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

    match cli.command {
        Commands::Init { config } => cmd_init(config).await,
        Commands::Reindex { config } => cmd_reindex(config).await,
        Commands::Serve { config } => cmd_serve(config).await,
        Commands::HashPassword { .. } => unreachable!(),
    }
}

fn cmd_hash_password(password: Option<String>) -> Result<()> {
    let raw = match password {
        Some(pw) => pw,
        None => {
            let mut buf = String::new();
            io::stdin()
                .read_to_string(&mut buf)
                .context("failed to read password from stdin")?;
            buf.trim_end_matches(&['\r', '\n'][..]).to_string()
        }
    };
    if raw.is_empty() {
        bail!("password must not be empty");
    }
    let phc = hash_password(&raw).map_err(anyhow::Error::msg)?;
    println!("{phc}");
    Ok(())
}

async fn cmd_init(config_path: Option<PathBuf>) -> Result<()> {
    let cfg = BrainConfig::load(config_path.as_deref())?;
    let spine_dirs = [
        "00-Inbox",
        "10-Projects",
        "20-Areas/Work",
        "20-Areas/Trading",
        "20-Areas/Meetings",
        "20-Areas/Tasks",
        "20-Areas/Personal",
        "30-Knowledge/Dev",
        "30-Knowledge/Skills",
        "30-Knowledge/Concepts",
        "40-Agents/Memory",
        "40-Agents/Hermes",
        "40-Agents/Stockpick-Daily",
        "50-Daily",
        "60-Canvases",
        "90-Archive",
        "_system/Templates",
        "_system/Excalidraw",
        "_system/assets",
        "_system/_conflicts",
        "_system/_trash",
    ];
    for d in spine_dirs {
        fs::create_dir_all(cfg.vault_dir.join(d))?;
    }

    let tax_path = cfg.effective_taxonomy_path();
    if !tax_path.exists() {
        if let Some(parent) = tax_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let default_tax = TaxonomyManifest::default_manifest();
        let yaml = serde_yaml::to_string(&default_tax)?;
        fs::write(&tax_path, yaml)?;
    }

    let git = GitHistorian::new(cfg.vault_dir.clone());
    git.ensure_repo().await?;

    let db = Arc::new(BrainDb::open(&cfg.db_path)?);
    let store = SyncStore::new(cfg.vault_dir.clone(), db).with_taxonomy_path(tax_path.clone());
    let stats = store.reindex_vault()?;
    let taxonomy = TaxonomyManifest::load_or_default(&tax_path);
    let canvases = project_canvases_to_vault(&store, &taxonomy)?;

    tracing::info!(
        vault = %cfg.vault_dir.display(),
        db = %cfg.db_path.display(),
        indexed = stats.indexed_notes,
        skipped_vault_only = stats.skipped_vault_only,
        canvases = canvases.len(),
        "braind init complete"
    );
    Ok(())
}

async fn cmd_reindex(config_path: Option<PathBuf>) -> Result<()> {
    let cfg = BrainConfig::load(config_path.as_deref())?;
    let db = Arc::new(BrainDb::open(&cfg.db_path)?);
    let tax_path = cfg.effective_taxonomy_path();
    let store = SyncStore::new(cfg.vault_dir.clone(), db).with_taxonomy_path(tax_path.clone());
    let stats = store.reindex_vault()?;
    let taxonomy = TaxonomyManifest::load_or_default(&tax_path);
    let canvases = project_canvases_to_vault(&store, &taxonomy)?;

    tracing::info!(
        indexed_notes = stats.indexed_notes,
        skipped_vault_only = stats.skipped_vault_only,
        edges_resolved = stats.edges_resolved,
        pruned_stale = stats.pruned_stale,
        canvases_updated = canvases.len(),
        "braind reindex complete"
    );
    Ok(())
}

async fn cmd_serve(config_path: Option<PathBuf>) -> Result<()> {
    let cfg = BrainConfig::load(config_path.as_deref())?;
    fs::create_dir_all(&cfg.vault_dir)?;

    let state = init_runtime_state(cfg.clone(), Duration::from_secs(10))?;

    // Warm SQLite index & ensure Git repo before accepting connections
    let reindex_stats = state.store.reindex_vault()?;
    tracing::info!(
        indexed = reindex_stats.indexed_notes,
        skipped_vault_only = reindex_stats.skipped_vault_only,
        edges = reindex_stats.edges_resolved,
        "Initial vault reindex finished"
    );
    if let Err(err) = state.git.ensure_repo().await {
        tracing::warn!(error = %err, "Git Historian repo initialization warning");
    }

    // Keep FS watcher alive for the lifetime of the process
    let _watcher = spawn_fs_watcher(Arc::clone(&state));
    spawn_tailscale_discovery(Arc::clone(&state));

    let public_router = build_public_router(Arc::clone(&state));
    let tailnet_router = build_tailnet_router(Arc::clone(&state));

    // 1. Public Web Plane (direct rustls TLS 1.3 when cert+key are configured, or plain HTTP)
    let public_addr: SocketAddr = cfg
        .public_listen
        .parse()
        .with_context(|| format!("invalid public_listen address: {}", cfg.public_listen))?;
    let tls_pair = match (&cfg.tls_cert_path, &cfg.tls_key_path) {
        (Some(cert), Some(key)) => Some((cert.clone(), key.clone())),
        _ => None,
    };

    let public_task = tokio::spawn(async move {
        if let Some((cert_path, key_path)) = tls_pair {
            let tls_config = axum_server::tls_rustls::RustlsConfig::from_pem_file(&cert_path, &key_path)
                .await
                .with_context(|| {
                    format!(
                        "failed to load TLS cert/key ({} / {})",
                        cert_path.display(),
                        key_path.display()
                    )
                })?;
            tracing::info!(addr = %public_addr, "Public Web Plane listening (rustls TLS)");
            axum_server::bind_rustls(public_addr, tls_config)
                .serve(public_router.into_make_service())
                .await?;
        } else {
            let listener = TcpListener::bind(public_addr).await?;
            tracing::info!(addr = %public_addr, "Public Web Plane listening (HTTP)");
            axum::serve(listener, public_router).await?;
        }
        Ok::<(), anyhow::Error>(())
    });

    // 2. Tailnet Private Plane (WSS Sync + MCP + Companion Control API)
    let tailnet_addr: SocketAddr = cfg
        .tailnet_listen
        .parse()
        .with_context(|| format!("invalid tailnet_listen address: {}", cfg.tailnet_listen))?;
    let tailnet_task = tokio::spawn(async move {
        let listener = TcpListener::bind(tailnet_addr).await?;
        tracing::info!(addr = %tailnet_addr, "Tailnet Private Plane listening (Sync WSS + MCP + Companion)");
        axum::serve(listener, tailnet_router).await?;
        Ok::<(), anyhow::Error>(())
    });

    // 3. Local VPS Unix Socket Plane (optional — for Hermes Agent & Stockpick bots)
    let unix_task = if let Some(sock_path) = cfg.unix_socket.clone() {
        let unix_router = build_unix_router(Arc::clone(&state));
        Some(tokio::spawn(async move {
            if let Some(parent) = sock_path.parent() {
                fs::create_dir_all(parent)?;
            }
            if sock_path.exists() {
                let _ = fs::remove_file(&sock_path);
            }
            let listener = UnixListener::bind(&sock_path)
                .with_context(|| format!("failed to bind Unix socket {}", sock_path.display()))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&sock_path, fs::Permissions::from_mode(0o660));
            }
            tracing::info!(socket = %sock_path.display(), "Local VPS Unix Socket Plane listening (MCP)");
            axum::serve(listener, unix_router).await?;
            Ok::<(), anyhow::Error>(())
        }))
    } else {
        None
    };

    // Wait for Ctrl-C / SIGTERM or any plane exiting unexpectedly
    tokio::select! {
        _ = shutdown_signal() => {
            tracing::info!("Shutdown signal received; stopping braind cleanly");
        }
        res = public_task => {
            if let Ok(Err(err)) = res {
                tracing::error!(error = %err, "Public Web Plane exited with error");
                return Err(err);
            }
        }
        res = tailnet_task => {
            if let Ok(Err(err)) = res {
                tracing::error!(error = %err, "Tailnet Private Plane exited with error");
                return Err(err);
            }
        }
        res = async {
            match unix_task {
                Some(h) => h.await,
                None => std::future::pending().await,
            }
        } => {
            if let Ok(Err(err)) = res {
                tracing::error!(error = %err, "Unix Socket Plane exited with error");
                return Err(err);
            }
        }
    }

    if let Some(sock_path) = cfg.unix_socket {
        let _ = fs::remove_file(sock_path);
    }

    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
