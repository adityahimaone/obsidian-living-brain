import React, { useCallback, useEffect, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { ApiError, brainApi } from '@/lib/api';
import { formatRelativeTime } from '@/lib/format';
import type { PasskeyRecord } from '@/types/brain';
import {
  UiButton,
  UiDialog,
  UiDialogBackdrop,
  UiDialogClose,
  UiDialogContent,
  UiDialogDescription,
  UiDialogTitle,
  UiField,
  UiFieldDescription,
  UiFieldLabel,
  UiInput,
  UiTabs,
  UiTabsList,
  UiTabsPanel,
  UiTabsTab,
} from '@/components/ui';
import {
  IconFingerprint,
  IconKey,
  IconLoader,
  IconLogOut,
  IconPlus,
  IconShield,
  IconTrash,
  IconX,
} from '@/components/Icons';

function suggestedDeviceLabel(): string {
  const ua = navigator.userAgent || '';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'MacBook Pro Touch ID';
  if (/iPhone/i.test(ua)) return 'iPhone Face ID';
  if (/iPad/i.test(ua)) return 'iPad Biometrics';
  if (/Android/i.test(ua)) return 'Android S24 Biometric';
  if (/Windows/i.test(ua)) return 'Windows Hello';
  return 'Personal Passkey';
}

export function SecurityModal() {
  const {
    auth,
    setAuth,
    refreshAuth,
    securityModalOpen,
    setSecurityModalOpen,
    pushToast,
    bumpDataVersion,
  } = useBrain();

  const [passkeys, setPasskeys] = useState<PasskeyRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [label, setLabel] = useState(() => suggestedDeviceLabel());
  const [busyRegister, setBusyRegister] = useState(false);
  const [busyDeleteId, setBusyDeleteId] = useState<number | null>(null);
  const [busyLogout, setBusyLogout] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPasskeys = useCallback(async () => {
    if (!auth.authenticated) return;
    setLoadingList(true);
    setError(null);
    try {
      const list = await brainApi.listPasskeys();
      setPasskeys(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load registered passkeys.');
    } finally {
      setLoadingList(false);
    }
  }, [auth.authenticated]);

  useEffect(() => {
    if (securityModalOpen && auth.authenticated) {
      void loadPasskeys();
    }
  }, [securityModalOpen, auth.authenticated, loadPasskeys]);

  const handleRegisterPasskey = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setBusyRegister(true);
    setError(null);
    try {
      const res = await brainApi.registerPasskey(label.trim() || suggestedDeviceLabel());
      setPasskeys((prev) => [res.passkey, ...prev]);
      setAuth((prev) => ({
        ...prev,
        has_passkeys: res.passkey_count > 0,
        passkey_count: res.passkey_count,
      }));
      pushToast({
        kind: 'success',
        title: 'Biometric Passkey enrolled',
        detail: `${res.passkey.label || 'New passkey'} is now active for 1-tap vault unlock.`,
      });
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Passkey enrollment failed.');
    } finally {
      setBusyRegister(false);
    }
  };

  const handleRevoke = async (pk: PasskeyRecord) => {
    setBusyDeleteId(pk.id);
    setError(null);
    try {
      const res = await brainApi.deletePasskey(pk.id);
      setPasskeys((prev) => prev.filter((item) => item.id !== pk.id));
      setAuth((prev) => ({
        ...prev,
        has_passkeys: res.passkey_count > 0,
        passkey_count: res.passkey_count,
      }));
      pushToast({
        kind: 'info',
        title: 'Passkey revoked',
        detail: `${pk.label || `Passkey #${pk.id}`} was removed from this vault.`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke passkey.');
    } finally {
      setBusyDeleteId(null);
    }
  };

  const handleLogout = async () => {
    setBusyLogout(true);
    setError(null);
    try {
      await brainApi.logout();
      setSecurityModalOpen(false);
      setAuth({
        authenticated: false,
        is_owner: false,
        has_passkeys: auth.has_passkeys,
        passkey_count: auth.passkey_count,
        password_enabled: auth.password_enabled,
      });
      bumpDataVersion();
      void refreshAuth();
      pushToast({
        kind: 'info',
        title: 'Vault locked',
        detail: 'Session cookie cleared.',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-out failed.');
    } finally {
      setBusyLogout(false);
    }
  };

  return (
    <UiDialog open={securityModalOpen} onOpenChange={setSecurityModalOpen}>
      <UiDialogBackdrop />
      <UiDialogContent className="security-dialog">
        <div className="panel-head">
          <div>
            <UiDialogTitle className="panel-title security-dialog-title">
              <IconShield size={14} />
              <span>Security &amp; Passkeys</span>
            </UiDialogTitle>
            <UiDialogDescription className="security-dialog-desc">
              Manage FIDO2 biometric passkeys and owner session security.
            </UiDialogDescription>
          </div>
          <UiDialogClose className="icon-btn" aria-label="Close security modal">
            <IconX size={14} />
          </UiDialogClose>
        </div>

        <div className="security-dialog-body">
          <UiTabs defaultValue="passkeys">
            <UiTabsList aria-label="Security sections">
              <UiTabsTab value="passkeys">
                <IconFingerprint size={13} />
                <span>Passkeys ({passkeys.length})</span>
              </UiTabsTab>
              <UiTabsTab value="session">
                <IconKey size={13} />
                <span>Session</span>
              </UiTabsTab>
            </UiTabsList>

            <UiTabsPanel value="passkeys">
              <form onSubmit={handleRegisterPasskey} className="passkey-enroll-box">
                <UiField name="passkey-label">
                  <UiFieldLabel>Device Label</UiFieldLabel>
                  <div className="passkey-enroll-row">
                    <UiInput
                      value={label}
                      onValueChange={setLabel}
                      placeholder="e.g. MacBook Pro Touch ID"
                      disabled={busyRegister}
                    />
                    <UiButton
                      type="submit"
                      variant="primary"
                      disabled={busyRegister}
                    >
                      {busyRegister ? <IconLoader size={13} /> : <IconPlus size={13} />}
                      <span>{busyRegister ? 'Enrolling...' : 'Add Biometric Passkey'}</span>
                    </UiButton>
                  </div>
                  <UiFieldDescription>
                    Uses Touch ID, Face ID, Windows Hello, or Android Biometrics via WebAuthn FIDO2.
                  </UiFieldDescription>
                </UiField>
              </form>

              <div className="passkey-list-wrap">
                <div className="eyebrow">Registered Passkeys</div>
                {loadingList ? (
                  <div className="passkey-empty mono">Loading registered passkeys...</div>
                ) : passkeys.length === 0 ? (
                  <div className="passkey-empty">
                    No biometric passkeys enrolled yet. Add your current device above for instant
                    1-tap unlock while keeping your Argon2id password as fallback.
                  </div>
                ) : (
                  <div className="passkey-list">
                    {passkeys.map((pk) => (
                      <div key={pk.id} className="passkey-row">
                        <div className="passkey-row-main">
                          <span className="passkey-icon-wrap">
                            <IconFingerprint size={15} />
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div className="passkey-row-name">
                              {pk.label || `Passkey #${pk.id}`}
                            </div>
                            <div className="passkey-row-meta mono tabular">
                              <span>Added {formatRelativeTime(pk.created_at)}</span>
                              {pk.last_used_at && (
                                <span> · Used {formatRelativeTime(pk.last_used_at)}</span>
                              )}
                            </div>
                          </div>
                        </div>
                        <UiButton
                          type="button"
                          variant="danger"
                          size="sm"
                          disabled={busyDeleteId === pk.id}
                          onClick={() => void handleRevoke(pk)}
                          aria-label={`Revoke ${pk.label || `Passkey #${pk.id}`}`}
                        >
                          {busyDeleteId === pk.id ? <IconLoader size={12} /> : <IconTrash size={12} />}
                          <span>Revoke</span>
                        </UiButton>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </UiTabsPanel>

            <UiTabsPanel value="session">
              <div className="session-summary-box">
                <div className="eyebrow" style={{ marginBottom: 4 }}>
                  Authenticated Principal
                </div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>{auth.email || 'Vault Owner'}</div>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 6 }}>
                  Auth method: {auth.auth_method || 'session'} · Passkeys: {auth.passkey_count ?? passkeys.length}
                </div>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 3 }}>
                  Policy: HttpOnly · Secure · SameSite=Lax · Cache-Control: private, no-store
                </div>
              </div>

              <UiButton
                type="button"
                variant="danger"
                className="session-logout-btn"
                disabled={busyLogout}
                onClick={handleLogout}
              >
                {busyLogout ? <IconLoader size={14} /> : <IconLogOut size={14} />}
                <span>{busyLogout ? 'Locking Vault...' : 'Sign Out & Lock Vault'}</span>
              </UiButton>
            </UiTabsPanel>
          </UiTabs>

          {error && (
            <div className="lock-inline-notice is-error" role="alert">
              <span>{error}</span>
            </div>
          )}
        </div>
      </UiDialogContent>
    </UiDialog>
  );
}
