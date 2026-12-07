import React, { useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { ApiError, brainApi } from '@/lib/api';
import { BrainLogo } from '@/components/BrainLogo';
import { DitherAtmosphere } from '@/components/DitherSurface';
import { UiButton } from '@/components/ui/Button';
import { UiField, UiFieldLabel } from '@/components/ui/Field';
import { UiPasswordInput } from '@/components/ui/Input';
import { UiTooltip } from '@/components/ui/Tooltip';
import {
  IconAlert,
  IconFingerprint,
  IconLoader,
  IconLock,
  IconMoon,
  IconShield,
  IconSun,
} from '@/components/Icons';

export function LockScreen() {
  const { auth, setAuth, theme, toggleTheme, pushToast, bumpDataVersion } = useBrain();
  const [password, setPassword] = useState('');
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passkeyMsg, setPasskeyMsg] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const anyBusy = passkeyBusy || passwordBusy;

  const handlePasskeyLogin = async () => {
    setPasskeyBusy(true);
    setPasskeyMsg(null);
    setPasswordError(null);
    try {
      const session = await brainApi.passkeyLogin();
      setAuth(session);
      bumpDataVersion();
      pushToast({
        kind: 'success',
        title: 'Vault unlocked with Passkey',
        detail: 'Biometric FIDO2 session active.',
      });
    } catch (err) {
      if (err instanceof ApiError) {
        const msg = err.message.toLowerCase();
        if (msg.includes('no_passkeys_registered') || err.status === 400 && msg.includes('no passkey')) {
          setPasskeyMsg({
            kind: 'info',
            text: 'No passkeys registered yet. Sign in with your vault password first, then enroll Touch ID / Face ID / Windows Hello in one click.',
          });
        } else {
          setPasskeyMsg({ kind: 'error', text: err.message });
        }
      } else {
        setPasskeyMsg({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Passkey authentication failed.',
        });
      }
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setPasswordError('Enter your vault password to unlock.');
      return;
    }
    setPasswordBusy(true);
    setPasswordError(null);
    setPasskeyMsg(null);
    try {
      const session = await brainApi.loginWithPassword(password);
      setPassword('');
      setAuth(session);
      bumpDataVersion();
      pushToast({
        kind: 'success',
        title: 'Vault unlocked',
        detail:
          (session.passkey_count ?? 0) === 0
            ? 'Signed in with password. You can enroll a biometric passkey from the banner.'
            : 'Owner session active.',
      });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) {
          const data = err.data as Record<string, unknown> | undefined;
          const retry = typeof data?.retry_after_secs === 'number' ? data.retry_after_secs : 60;
          setPasswordError(`Too many attempts. Wait ${retry}s before trying again.`);
        } else if (err.status === 401 || err.message === 'invalid_password') {
          setPasswordError('Incorrect vault password. Check your credentials and try again.');
        } else {
          setPasswordError(err.message);
        }
      } else {
        setPasswordError(err instanceof Error ? err.message : 'Sign-in failed.');
      }
    } finally {
      setPasswordBusy(false);
    }
  };

  return (
    <div className="lock-screen" data-lock-gate="locked">
      <DitherAtmosphere variant="lock" />

      <div className="lock-topbar">
        <div className="lock-badge mono">
          <IconShield size={13} />
          <span>ZERO-LEAK VAULT GATE</span>
        </div>
        <UiTooltip label={`Switch to ${theme === 'dark' ? 'Warm Paper' : 'Obsidian Ink'}`} side="left">
          <UiButton
            size="icon"
            className="lock-theme-btn"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          >
            {theme === 'dark' ? <IconSun size={15} /> : <IconMoon size={15} />}
          </UiButton>
        </UiTooltip>
      </div>

      <main className="lock-center">
        <section className="lock-card" aria-label="Unlock Living Brain vault">
          <header className="lock-card-header">
            <div className="lock-brand-row">
              <BrainLogo size={40} variant="mark" className="lock-brand-logo" />
              <div className="lock-brand-copy">
                <span className="lock-brand-name">Living Brain</span>
                <span className="mono lock-brand-meta">PERSONAL KNOWLEDGE VAULT</span>
              </div>
            </div>
            <h1 className="lock-title serif">Vault Locked</h1>
            <p className="lock-subtitle">
              Authenticate with your registered biometric passkey or owner password to access your
              knowledge vault, graph, and live device telemetry.
            </p>
          </header>

          <div className="lock-actions">
            <UiButton
              type="button"
              variant="primary"
              className="lock-passkey-btn"
              disabled={anyBusy}
              onClick={handlePasskeyLogin}
            >
              {passkeyBusy ? <IconLoader size={15} /> : <IconFingerprint size={16} />}
              <span>
                {passkeyBusy
                  ? 'Waiting for Biometric Passkey...'
                  : 'Sign in with Biometric Passkey'}
              </span>
            </UiButton>

            {passkeyMsg && (
              <div
                role={passkeyMsg.kind === 'error' ? 'alert' : 'status'}
                className={`lock-inline-notice ${passkeyMsg.kind === 'error' ? 'is-error' : 'is-info'}`}
              >
                <IconAlert size={14} className="lock-notice-icon" />
                <span>{passkeyMsg.text}</span>
              </div>
            )}

            <div className="lock-divider" aria-hidden="true">
              <span className="lock-divider-line" />
              <span className="mono">or unlock with password</span>
              <span className="lock-divider-line" />
            </div>

            <form onSubmit={handlePasswordLogin} className="lock-form" noValidate>
              <UiField name="vault-password" invalid={passwordError ? true : undefined}>
                <UiFieldLabel>Owner Vault Password</UiFieldLabel>
                <UiPasswordInput
                  id="vault-password-input"
                  name="password"
                  value={password}
                  onValueChange={(val) => {
                    setPassword(val);
                    if (passwordError) setPasswordError(null);
                  }}
                  placeholder="Enter owner vault password"
                  autoComplete="current-password"
                  disabled={anyBusy}
                  required
                />
                {passwordError && (
                  <div className="ui-field-error" role="alert">
                    {passwordError}
                  </div>
                )}
              </UiField>

              <UiButton
                type="submit"
                variant="accent"
                className="lock-submit-btn"
                disabled={anyBusy}
              >
                {passwordBusy ? <IconLoader size={14} /> : <IconLock size={14} />}
                <span>{passwordBusy ? 'Verifying Password...' : 'Unlock with Password'}</span>
              </UiButton>
            </form>
          </div>

          <footer className="lock-footer mono">
            <span>Touch ID · Face ID · Windows Hello · Argon2id</span>
            {auth.has_passkeys && (
              <span className="tabular">{auth.passkey_count} passkey{auth.passkey_count === 1 ? '' : 's'} active</span>
            )}
          </footer>
        </section>
      </main>
    </div>
  );
}
