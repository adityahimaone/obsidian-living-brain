import React, { useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { ApiError, brainApi, IS_DEMO_MODE } from '@/lib/api';
import { IconKey, IconLock, IconX } from './Icons';

export function AuthModal() {
  const { auth, setAuth, authModalOpen, setAuthModalOpen, pushToast, bumpDataVersion } = useBrain();
  const [devToken, setDevToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!authModalOpen) return null;

  const handlePasskey = async () => {
    setBusy(true);
    setError(null);
    try {
      const session = await brainApi.passkeyLogin();
      setAuth(session);
      bumpDataVersion();
      pushToast({ kind: 'success', title: 'Signed in with Passkey', detail: 'Owner Studio unlocked.' });
      setAuthModalOpen(false);
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Passkey sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDevLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!devToken.trim() && !IS_DEMO_MODE) {
      setError('Enter the owner_dev_token from braind.toml');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const session = await brainApi.devLogin(devToken.trim());
      setAuth(session);
      setDevToken('');
      bumpDataVersion();
      pushToast({ kind: 'success', title: 'Owner session active', detail: 'Authenticated via dev token.' });
      setAuthModalOpen(false);
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Invalid token');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    setError(null);
    try {
      await brainApi.logout();
      setAuth({ authenticated: false, is_owner: false });
      bumpDataVersion();
      pushToast({ kind: 'info', title: 'Signed out', detail: 'Returned to Public Garden mode.' });
      setAuthModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Logout failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Owner authentication"
      onClick={(e) => {
        if (e.target === e.currentTarget) setAuthModalOpen(false);
      }}
    >
      <div className="modal-card" style={{ maxWidth: 440 }}>
        <div className="panel-head">
          <h2 className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <IconLock size={14} />
            <span>{auth.is_owner ? 'Owner Session' : 'Owner Studio Sign-In'}</span>
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setAuthModalOpen(false)}
            aria-label="Close modal"
          >
            <IconX size={14} />
          </button>
        </div>

        <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {auth.is_owner ? (
            <>
              <div
                style={{
                  padding: 12,
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <div className="eyebrow" style={{ marginBottom: 2 }}>
                  Authenticated Principal
                </div>
                <div style={{ fontWeight: 600 }}>{auth.email || 'Vault Owner'}</div>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 4 }}>
                  Method: {auth.auth_method || 'session'} · Cache-Control: private, no-store
                </div>
              </div>
              <button type="button" className="btn btn-danger" disabled={busy} onClick={handleLogout}>
                Sign Out to Public Garden
              </button>
            </>
          ) : (
            <>
              <p style={{ margin: 0, fontSize: 13.5, color: 'var(--ink-2)' }}>
                Authenticate to unlock private notes, live CodeMirror 6 editing, Jev Triage, Agent
                Proposals, and Conflict Fork resolution.
              </p>

              <button
                type="button"
                className="btn btn-primary"
                style={{ width: '100%', height: 38 }}
                disabled={busy}
                onClick={handlePasskey}
              >
                <IconKey size={14} />
                <span>Sign In with Passkey (WebAuthn)</span>
              </button>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  color: 'var(--ink-3)',
                  fontSize: 11,
                  fontFamily: 'var(--font-mono)',
                  textTransform: 'uppercase',
                }}
              >
                <span style={{ flex: 1, height: 1, background: 'var(--border)' }} />
                <span>or dev token</span>
                <span style={{ flex: 1, height: 1, background: 'var(--border)' }} />
              </div>

              <form onSubmit={handleDevLogin} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <label style={{ fontSize: 12, color: 'var(--ink-2)' }}>
                  Owner Dev Token (<code className="mono">/api/auth/dev-login</code>)
                </label>
                <input
                  type="password"
                  className="input-field mono"
                  placeholder={IS_DEMO_MODE ? 'Any token (demo mode)' : 'Enter owner_dev_token'}
                  value={devToken}
                  onChange={(e) => setDevToken(e.target.value)}
                />
                <button type="submit" className="btn" disabled={busy}>
                  {busy ? 'Authenticating...' : 'Sign In with Dev Token'}
                </button>
              </form>
            </>
          )}

          {error && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--danger-soft)',
                color: 'var(--danger)',
                fontSize: 12.5,
              }}
            >
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
