use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::process::Command;
use tokio::sync::mpsc;

use crate::domain::Actor;
use crate::error::{BrainError, BrainResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitCommitInfo {
    pub sha: String,
    pub short_sha: String,
    pub author: String,
    pub timestamp: String,
    pub message: String,
}

/// On-demand Git Historian invoking the system `git` CLI via `tokio::process::Command` (0 MB idle RAM).
#[derive(Clone)]
pub struct GitHistorian {
    vault_dir: PathBuf,
}

impl GitHistorian {
    pub fn new(vault_dir: PathBuf) -> Self {
        Self { vault_dir }
    }

    pub fn vault_dir(&self) -> &Path {
        &self.vault_dir
    }

    async fn run_git(&self, args: &[&str]) -> BrainResult<String> {
        let output = Command::new("git")
            .args(args)
            .current_dir(&self.vault_dir)
            .output()
            .await?;

        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            Err(BrainError::Other(anyhow::anyhow!(
                "git {:?} failed: {} {}",
                args,
                stderr,
                stdout
            )))
        }
    }

    /// Initialize a Git repository inside `vault_dir` if one does not exist, ensuring user.name & user.email.
    pub async fn ensure_repo(&self) -> BrainResult<()> {
        tokio::fs::create_dir_all(&self.vault_dir).await?;
        if !self.vault_dir.join(".git").exists() {
            self.run_git(&["init"]).await?;
        }
        if self.run_git(&["config", "user.name"]).await.is_err() {
            self.run_git(&["config", "user.name", "Living Brain"]).await?;
        }
        if self.run_git(&["config", "user.email"]).await.is_err() {
            self.run_git(&["config", "user.email", "braind@local.invalid"])
                .await?;
        }
        Ok(())
    }

    pub async fn has_changes(&self) -> BrainResult<bool> {
        self.ensure_repo().await?;
        let status = self.run_git(&["status", "--porcelain"]).await?;
        Ok(!status.is_empty())
    }

    /// Stage all vault changes and commit with standardized actor prefix (`human:`, `agent(<id>):`, `jev:`).
    /// Returns `Ok(Some(sha))` if a commit was created, or `Ok(None)` if working tree was clean.
    pub async fn commit_changes(&self, actor: &Actor, summary: &str) -> BrainResult<Option<String>> {
        self.ensure_repo().await?;
        if !self.has_changes().await? {
            return Ok(None);
        }

        self.run_git(&["add", "-A"]).await?;
        let prefix = actor.as_commit_prefix();
        let message = format!("{prefix}: {}", summary.trim());
        self.run_git(&["commit", "-m", &message]).await?;
        let sha = self.run_git(&["rev-parse", "HEAD"]).await?;
        Ok(Some(sha))
    }

    /// List recent commits from the Canonical Vault Git history.
    pub async fn recent_commits(&self, limit: usize) -> BrainResult<Vec<GitCommitInfo>> {
        if !self.vault_dir.join(".git").exists() {
            return Ok(Vec::new());
        }
        let lim = limit.clamp(1, 200).to_string();
        let raw = match self
            .run_git(&[
                "log",
                "-n",
                &lim,
                "--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s",
            ])
            .await
        {
            Ok(out) => out,
            Err(_) => return Ok(Vec::new()), // Repo has no commits yet
        };

        let mut commits = Vec::new();
        for line in raw.lines() {
            let parts: Vec<&str> = line.split('\x1f').collect();
            if parts.len() == 5 {
                commits.push(GitCommitInfo {
                    sha: parts[0].to_string(),
                    short_sha: parts[1].to_string(),
                    author: parts[2].to_string(),
                    timestamp: parts[3].to_string(),
                    message: parts[4].to_string(),
                });
            }
        }
        Ok(commits)
    }

    /// Safely revert a commit by hex SHA (`git revert --no-edit <sha>`). Returns the new HEAD SHA.
    pub async fn revert_commit(&self, sha: &str) -> BrainResult<String> {
        let trimmed = sha.trim();
        if trimmed.len() < 4
            || trimmed.len() > 40
            || !trimmed.chars().all(|c| c.is_ascii_hexdigit())
        {
            return Err(BrainError::InvalidInput(format!(
                "invalid git commit sha: {sha}"
            )));
        }
        self.ensure_repo().await?;
        self.run_git(&["revert", "--no-edit", trimmed]).await?;
        self.run_git(&["rev-parse", "HEAD"]).await
    }

    /// Spawn a debounced background Git committer task that coalesces rapid edits and commits once quiet.
    /// Exits cleanly when the sender is dropped.
    pub fn spawn_debounced_committer(
        self,
        debounce: Duration,
    ) -> mpsc::UnboundedSender<(Actor, String)> {
        let (tx, mut rx) = mpsc::unbounded_channel::<(Actor, String)>();
        tokio::spawn(async move {
            let mut pending: Option<(Actor, String)> = None;
            let sleep = tokio::time::sleep(Duration::from_secs(3600));
            tokio::pin!(sleep);
            let mut timer_armed = false;

            loop {
                tokio::select! {
                    maybe_msg = rx.recv() => {
                        match maybe_msg {
                            Some((actor, summary)) => {
                                pending = Some((actor, summary));
                                sleep.as_mut().reset(tokio::time::Instant::now() + debounce);
                                timer_armed = true;
                            }
                            None => {
                                // Flush any remaining pending commit on shutdown
                                if let Some((actor, summary)) = pending.take()
                                    && let Err(err) = self.commit_changes(&actor, &summary).await {
                                        tracing::warn!(error = %err, "final git commit failed");
                                    }
                                break;
                            }
                        }
                    }
                    _ = &mut sleep, if timer_armed => {
                        timer_armed = false;
                        if let Some((actor, summary)) = pending.take()
                            && let Err(err) = self.commit_changes(&actor, &summary).await {
                                tracing::warn!(error = %err, "debounced git commit failed");
                            }
                    }
                }
            }
        });
        tx
    }
}
