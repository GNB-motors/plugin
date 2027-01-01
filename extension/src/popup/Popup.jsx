import { useState, useEffect, useRef, useCallback, useMemo, useId } from 'react';
import './Popup.css';
import { resetTransientState } from './lifecycle.js';
import { IconBack, IconList, IconRefresh, RowMenu } from './ui.jsx';
import { toastDurationMs } from './toast.js';
import { buildAccountsModel } from './accountsModel.js';
import { describeConnectResult as describeIalertConnect } from './ialertModel.js';
import { describeConnectResult as describeWheelseyeConnect } from './wheelseyeModel.js';
import HomeScreen from './HomeScreen.jsx';
import AccountScreen from './AccountScreen.jsx';
import ConnectScreen from './ConnectScreen.jsx';
import { openConnectTab } from '../shared/connectTabs.js';

const AUTO_REFRESH_MS = 30_000;
const MARK_SRC = '/icons/icon48.png';
const FLEETEDGE_URL = 'https://fleetedge.home.tatamotors/';

function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

const plural = (n, one, many) => `${Number(n || 0).toLocaleString('en-IN')} ${n === 1 ? one : many}`;

// ── sign in ───────────────────────────────────────────────────────────────────

function LoginView({ onAction, loading, error }) {
  const [id, setId] = useState('');
  const [pw, setPw] = useState('');
  const idField = useId();
  const pwField = useId();
  const submit = (e) => {
    e.preventDefault();
    if (!id.trim() || !pw.trim() || loading) return;
    onAction('login', { emailOrMobile: id.trim(), password: pw });
  };
  return (
    <div className="login">
      <div className="login-head">
        <img className="gnb-mark" src={MARK_SRC} alt="" />
        <h1>Sign in to GNB Edge</h1>
        <p>Use your GNB account to connect your fleet data.</p>
      </div>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor={idField}>Email or mobile number</label>
          <input
            id={idField}
            value={id}
            onChange={(e) => setId(e.target.value)}
            autoComplete="username"
            autoFocus
          />
        </div>
        <div className="field">
          <label htmlFor={pwField}>Password</label>
          <input
            id={pwField}
            type="password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            autoComplete="current-password"
          />
        </div>
        {error && (
          <p className="login-error" role="alert">
            {error}
          </p>
        )}
        <button
          type="submit"
          className="btn btn--primary btn--block"
          disabled={loading || !id.trim() || !pw.trim()}
        >
          {loading ? 'Signing inΓÇª' : 'Sign in'}
        </button>
      </form>
      <div className="login-foot">Version {chrome.runtime.getManifest().version}</div>
    </div>
  );
}

// ΓöÇΓöÇ activity log ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

function LogsView({ logs, onAction }) {
  const sorted = useMemo(
    () => [...(logs || [])].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)),
    [logs]
  );
  return (
    <>
      <div className="logs-head">
        <button
          type="button"
          className="gnb-icon-btn"
          onClick={() => onAction('viewHome')}
          aria-label="Back"
        >
          <IconBack />
        </button>
        <h2>Activity log</h2>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          onClick={() => onAction('refreshLogs')}
        >
          <IconRefresh /> Refresh
        </button>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          onClick={() => onAction('clearLogs')}
          disabled={sorted.length === 0}
        >
          Clear
        </button>
      </div>
      <div className="logs-list">
        {sorted.length === 0 ? (
          <div className="logs-empty">
            <span className="logs-empty-icon" aria-hidden="true">
              <IconList />
            </span>
            <strong>Nothing logged yet</strong>
            <span>Syncs, connections and errors show up here.</span>
          </div>
        ) : (
          sorted.map((log, i) => (
            <div key={i} className={`log log--${String(log.level || '').toLowerCase()}`}>
              <span className="log-dot" aria-hidden="true" />
              <span className="log-msg">{log.message}</span>
              <span className="log-meta">
                {new Date(log.timestamp).toLocaleString('en-IN', {
                  day: 'numeric',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
                {log.module ? ` ┬╖ ${log.module}` : ''}
              </span>
            </div>
          ))
        )}
      </div>
    </>
  );
}

// ΓöÇΓöÇ overlays ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

function Toast({ toast }) {
  if (!toast) return null;
  return (
    <div
      className={`toast${toast.kind ? ` toast--${toast.kind}` : ''}`}
      key={toast.id}
      role="status"
    >
      <span className="toast-dot" aria-hidden="true" />
      <span>{toast.message}</span>
    </div>
  );
}

function ConfirmModal({ title, body, confirmLabel = 'Confirm', danger, onConfirm, onCancel }) {
  const modalRef = useRef(null);
  const cancelBtnRef = useRef(null);
  const titleId = useId();

  // Esc to close + simple focus trap (Tab cycles between focusable elements).
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel?.();
        return;
      }
      if (e.key === 'Tab' && modalRef.current) {
        const focusables = modalRef.current.querySelectorAll(
          'button, [href], input, [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    // Auto-focus the cancel button so Esc/Enter feel natural.
    cancelBtnRef.current?.focus();
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div
        className="modal"
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id={titleId}>{title}</h3>
        <p>{body}</p>
        <div className="modal-actions">
          <button
            type="button"
            className="btn btn--secondary"
            ref={cancelBtnRef}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn--danger' : 'btn--primary'}`}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main Popup ────────────────────────────────────────────────────────────────

export default function Popup() {
  const [appState, setAppState] = useState(null);
  const [view, setView] = useState('home'); // home | login | logs | account | connect
  const [logs, setLogs] = useState([]);
  const [toast, setToast] = useState(null);
  const [confirming, setConfirming] = useState(null);
  const [tabPicker, setTabPicker] = useState(null); // { choices: [{tabId, fleetId, displayName}] }
  const [tabPickerSelected, setTabPickerSelected] = useState(null);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [ialert, setIalert] = useState(undefined);
  const [wheelseye, setWheelseye] = useState(undefined);
  const [selected, setSelected] = useState(null); // { provider, id }
  const [rename, setRename] = useState(null); // { value }
  const [connectBusy, setConnectBusy] = useState(false);
  const toastTimer = useRef(null);
  const mountedRef = useRef(true);
  // A ref, not state: two clicks in one tick must not both start a connect.
  const pickBusyRef = useRef(false);
  const viewRef = useRef(view);
  const screenRef = useRef(null);
  const now = useNow();

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const showToast = useCallback((message, kind = '') => {
    clearTimeout(toastTimer.current);
    setToast({ id: Date.now() + Math.random(), message, kind });
    toastTimer.current = setTimeout(() => {
      if (mountedRef.current) setToast(null);
    }, toastDurationMs(message));
  }, []);

  const refreshStatus = useCallback(async (signal) => {
    const ask = async (type) => {
      try {
        return await chrome.runtime.sendMessage({ type });
      } catch {
        return null;
      }
    };
    const [res, ia, we] = await Promise.all([
      ask('GET_STATUS'),
      ask('IALERT_STATUS'),
      ask('WHEELSEYE_STATUS'),
    ]);
    if (signal?.aborted || !mountedRef.current) return;
    if (res) {
      setAppState(res);
      if (res.authenticated && viewRef.current === 'login') setView('home');
      if (!res.authenticated) setView('login');
    }
    // A provider that did not answer is shown as failed, never as "all good".
    setIalert(ia || { error: 'No answer from the extension. Try again.' });
    setWheelseye(we || { error: 'No answer from the extension. Try again.' });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const ac = new AbortController();
    refreshStatus(ac.signal);
    const id = setInterval(() => refreshStatus(ac.signal), AUTO_REFRESH_MS);
    return () => {
      mountedRef.current = false;
      ac.abort();
      clearInterval(id);
      clearTimeout(toastTimer.current);
    };
  }, [refreshStatus]);

  const clearSession = useCallback(() => {
    resetTransientState({
      setAppState,
      setView,
      setLogs,
      setToast,
      setConfirming,
      setLoginLoading,
      setLoginError,
    });
    setIalert(undefined);
    setWheelseye(undefined);
    setSelected(null);
    setRename(null);
    setTabPicker(null);
  }, []);

  const onAction = useCallback(
    async (type, payload) => {
      try {
        switch (type) {
          case 'login': {
            setLoginLoading(true);
            setLoginError('');
            setLogs([]);
            const res = await chrome.runtime.sendMessage({ type: 'LOGIN', ...payload });
            if (!res) throw new Error('Service worker unavailable');
            if (res.error) {
              setLoginError(res.error);
              throw new Error(res.error);
            }
            await refreshStatus();
            setView('home');
            break;
          }

          case 'logout': {
            await chrome.runtime.sendMessage({ type: 'LOGOUT' });
            clearSession();
            showToast('Signed out', 'ok');
            break;
          }

          case 'connectAccount': {
            const granted = await chrome.permissions.request({
              origins: ['https://fleetedge.home.tatamotors/*', 'https://cvpauth.api.tatamotors/*'],
            });
            if (!granted) {
              showToast('Permission denied — allow access to the fleet portal', 'err');
              break;
            }
            showToast('Connecting to FleetEdge…');
            const connectMsg = { type: 'CONNECT_FLEETEDGE' };
            if (payload?.tabId) connectMsg.tabId = payload.tabId;
            const res = await chrome.runtime.sendMessage(connectMsg);
            if (res.success) {
              setTabPicker(null);
              setTabPickerSelected(null);
              if (res.noRefreshToken && res.refreshRejected === 'DIFFERENT_USER') {
                showToast(
                  'Connected, but this browser is signed in to FleetEdge as a DIFFERENT user, so the account cannot renew itself and will stop in 48 h. Sign in to FleetEdge as this account’s own user, then connect again.',
                  'err'
                );
              } else if (res.noRefreshToken) {
                showToast(
                  'Connected, but NO refresh token was captured — this account will die when its access token lapses. Reload FleetEdge, wait for the map to load, then connect again.',
                  'err'
                );
              } else if (res.sessionClearing) {
                showToast(
                  `Connected ✓ ${plural(res.vehicleCount ?? 0, 'vehicle', 'vehicles')} syncing. The FleetEdge tab closes in a few seconds; you can sign in again any time.`,
                  'ok'
                );
              } else {
                showToast(
                  `Connected ✓ ${plural(res.vehicleCount ?? 0, 'vehicle', 'vehicles')} syncing.`,
                  'ok'
                );
              }
              await refreshStatus();
            } else if (res.needsTabPick) {
              setTabPicker({ choices: res.choices || [] });
              setTabPickerSelected(res.choices?.[0]?.tabId ?? null);
            } else if (/No FleetEdge tab open/i.test(res.error || '')) {
              showToast('Open FleetEdge and sign in first. Opening it for you now.', 'err');
              await openConnectTab('fleetedge', FLEETEDGE_URL);
            } else {
              showToast(res.error || 'Connection failed', 'err');
            }
            break;
          }

          case 'reconnectAccount': {
            const { accountId } = payload;
            const granted = await chrome.permissions.request({
              origins: ['https://fleetedge.home.tatamotors/*', 'https://cvpauth.api.tatamotors/*'],
            });
            if (!granted) {
              showToast('Permission denied', 'err');
              break;
            }
            showToast('Reconnecting…');
            const res = await chrome.runtime.sendMessage({ type: 'RECONNECT_ACCOUNT', accountId });
            if (res.success) {
              if (res.sessionClearing) {
                showToast(
                  'Reconnected ✓ The FleetEdge tab closes in a few seconds; you can sign in again any time.',
                  'ok'
                );
              } else if (res.noRefreshToken) {
                showToast(
                  "Reconnected, but it can't renew itself. Sign out of FleetEdge, sign in again, wait for the map, then reconnect.",
                  'err'
                );
              } else {
                showToast('Reconnected ✓', 'ok');
              }
              await refreshStatus();
            } else {
              showToast(res.error || 'Reconnect failed', 'err');
            }
            break;
          }

          case 'disconnectAccount': {
            const res = await chrome.runtime.sendMessage({
              type: 'DISCONNECT_ACCOUNT',
              accountId: payload.accountId,
            });
            if (res.success) {
              showToast('Account disconnected', 'ok');
              await refreshStatus();
            } else showToast(res.error || 'Disconnect failed', 'err');
            break;
          }

          case 'ialertUnlink': {
            const res = await chrome.runtime.sendMessage({
              type: 'IALERT_UNLINK',
              accountId: payload.accountId,
            });
            if (res?.success) {
              showToast('iALERT account disconnected', 'ok');
              await refreshStatus();
            } else showToast(res?.error || 'Could not disconnect', 'err');
            break;
          }

          case 'wheelseyeUnlink': {
            const res = await chrome.runtime.sendMessage({
              type: 'WHEELSEYE_UNLINK',
              accountId: payload.accountId,
            });
            if (res?.success) {
              showToast('WheelsEye account disconnected', 'ok');
              await refreshStatus();
            } else showToast(res?.error || 'Could not disconnect', 'err');
            break;
          }

          case 'renameAccount': {
            await chrome.runtime.sendMessage({
              type: 'RENAME_ACCOUNT',
              accountId: payload.accountId,
              friendlyName: payload.friendlyName,
            });
            await refreshStatus();
            break;
          }

          case 'pullNow': {
            showToast('Pulling from FleetEdge…');
            const res = await chrome.runtime.sendMessage({ type: 'TRIGGER_PROCESS' });
            if (res.success) {
              showToast('Pull triggered ✓', 'ok');
              await refreshStatus();
            } else {
              showToast(res.error || 'Pull failed', 'err');
            }
            break;
          }

          case 'ialertConnect': {
            const res = await chrome.runtime.sendMessage({ type: 'IALERT_ENABLE' });
            const { text, kind } = describeIalertConnect(res);
            showToast(text, kind);
            await refreshStatus();
            break;
          }

          case 'wheelseyeConnect': {
            const res = await chrome.runtime.sendMessage({
              type: 'WHEELSEYE_ENABLE',
              fresh: payload?.fresh === true,
            });
            const { text, kind } = describeWheelseyeConnect(res);
            showToast(text, kind);
            await refreshStatus();
            break;
          }

          case 'viewLogs': {
            const res = await chrome.runtime.sendMessage({ type: 'GET_LOGS', limit: 100 });
            setLogs(res.logs || []);
            setView('logs');
            break;
          }

          case 'refreshLogs': {
            const res = await chrome.runtime.sendMessage({ type: 'GET_LOGS', limit: 100 });
            setLogs(res.logs || []);
            break;
          }

          case 'viewHome':
            setView('home');
            setSelected(null);
            setRename(null);
            break;

          case 'clearLogs':
            setConfirming({
              title: 'Clear logs?',
              body: 'All system log entries will be removed.',
              confirmLabel: 'Clear logs',
              danger: true,
              run: async () => {
                await chrome.runtime.sendMessage({ type: 'CLEAR_LOGS' });
                setLogs([]);
                showToast('Logs cleared', 'ok');
              },
            });
            break;

          case 'clearData':
            setConfirming({
              title: 'Clear all data?',
              body: "Disconnects every FleetEdge account and wipes local state. You'll have to sign in and reconnect.",
              confirmLabel: 'Clear everything',
              danger: true,
              run: async () => {
                const res = await chrome.runtime.sendMessage({ type: 'CLEAR_ALL' });
                if (!res?.success) throw new Error(res?.error || 'Failed to clear data');
                clearSession();
                showToast('All data cleared', 'ok');
              },
            });
            break;

          default:
            break;
        }
      } catch (err) {
        showToast(err.message || 'Something went wrong', 'err');
      } finally {
        if (type === 'login') setLoginLoading(false);
      }
    },
    [clearSession, refreshStatus, showToast]
  );

  const model = useMemo(
    () =>
      buildAccountsModel({
        fleetEdge: appState?.fleetEdge ?? { accounts: [] },
        ialert,
        wheelseye,
        now,
      }),
    [appState, ialert, wheelseye, now]
  );

  const account = selected
    ? model.accounts.find((a) => a.provider === selected.provider && a.id === selected.id)
    : null;

  const goHome = useCallback(() => {
    setView('home');
    setSelected(null);
    setRename(null);
  }, []);

  // The account can vanish under us (disconnected, or the portal dropped it).
  useEffect(() => {
    if (view === 'account' && selected && !account) goHome();
  }, [view, selected, account, goHome]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || confirming || tabPicker) return;
      if (view === 'account' || view === 'connect' || view === 'logs') goHome();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [view, confirming, tabPicker, goHome]);

  // A new screen starts at its own top, for keyboard and screen reader users.
  useEffect(() => {
    screenRef.current?.focus();
  }, [view, selected?.id]);

  const onFix = useCallback(
    (acc) => {
      if (acc.provider === 'fleetedge') {
        onAction('reconnectAccount', { accountId: acc.id });
        return;
      }
      if (acc.provider === 'ialert') {
        onAction('ialertConnect');
        return;
      }
      // WheelsEye has no refresh, so reconnecting starts from a clean sign-in —
      // and that signs this browser out of WheelsEye first. Without `fresh`, a
      // tab already signed in as another account would relink that one instead.
      setConfirming({
        title: 'Reconnect WheelsEye?',
        body: 'This signs this browser out of WheelsEye first, then opens it so you can sign in again. Accounts already connected keep working.',
        confirmLabel: 'Reconnect',
        run: () => onAction('wheelseyeConnect', { fresh: true }),
      });
    },
    [onAction]
  );

  const startConnect = useCallback(
    (run) => {
      if (pickBusyRef.current) return;
      pickBusyRef.current = true;
      setConnectBusy(true);
      Promise.resolve(run()).finally(() => {
        pickBusyRef.current = false;
        if (mountedRef.current) setConnectBusy(false);
      });
    },
    []
  );

  const onPick = useCallback(
    (provider, granted) => {
      if (provider === 'fleetedge') {
        if (!granted) {
          showToast('Permission denied — allow access to the fleet portal', 'err');
          return;
        }
        startConnect(() => onAction('connectAccount'));
        return;
      }
      const already = model.accounts.some((a) => a.provider === provider);
      if (!already) {
        startConnect(() =>
          onAction(provider === 'ialert' ? 'ialertConnect' : 'wheelseyeConnect', { fresh: false })
        );
        return;
      }
      setConfirming({
        title:
          provider === 'ialert'
            ? 'Connect another iALERT account?'
            : 'Connect another WheelsEye account?',
        body:
          provider === 'ialert'
            ? 'We open iALERT so you can sign in with the other account. Accounts already connected keep working.'
            : 'This clears the WheelsEye sign-in saved in this browser and opens WheelsEye so you can sign in with the other account. Accounts already connected keep working.',
        confirmLabel: 'Connect',
        run: () =>
          onAction(provider === 'ialert' ? 'ialertConnect' : 'wheelseyeConnect', {
            fresh: provider === 'wheelseye',
          }),
      });
    },
    [model, onAction, showToast, startConnect]
  );

  const onDisconnect = useCallback(
    (acc) => {
      setConfirming({
        title: `Disconnect ${acc.name}?`,
        body: 'GNB stops receiving its trucks. You can connect it again at any time.',
        confirmLabel: 'Disconnect',
        danger: true,
        run: () =>
          onAction(
            acc.provider === 'fleetedge'
              ? 'disconnectAccount'
              : acc.provider === 'ialert'
                ? 'ialertUnlink'
                : 'wheelseyeUnlink',
            { accountId: acc.id }
          ),
      });
    },
    [onAction]
  );

  const toastEl = <Toast toast={toast} />;
  const confirmEl = confirming ? (
    <ConfirmModal
      {...confirming}
      onConfirm={async () => {
        const run = confirming.run;
        setConfirming(null);
        try {
          await run?.();
        } catch (err) {
          showToast(err?.message || 'Action failed', 'err');
        }
      }}
      onCancel={() => setConfirming(null)}
    />
  ) : null;

  if (appState === null) {
    return (
      <div className="gnb-popup">
        <div className="splash">Loading…</div>
      </div>
    );
  }

  if (!appState.authenticated || view === 'login') {
    return (
      <div className="gnb-popup">
        <LoginView onAction={onAction} loading={loginLoading} error={loginError} />
        {toastEl}
      </div>
    );
  }

  if (view === 'logs') {
    return (
      <div className="gnb-popup">
        <div className="view-wrapper view-wrapper--logs view-wrapper--enter-right">
          <LogsView logs={logs} onAction={onAction} />
        </div>
        {toastEl}
        {confirmEl}
      </div>
    );
  }

  const userName = (appState.user?.name || '').trim();
  const role = String(appState.user?.role || '')
    .toLowerCase()
    .replace(/_/g, ' ');

  return (
    <div className="gnb-popup">
      <header className="gnb-header">
        <img className="gnb-mark" src={MARK_SRC} alt="" />
        <div className="gnb-brand">
          <div className="gnb-brand-name">GNB Edge</div>
          <div className="gnb-brand-sub">
            {userName || 'Signed in'}
            {role ? ` · ${role.charAt(0).toUpperCase()}${role.slice(1)}` : ''}
          </div>
        </div>
        <RowMenu
          label="Menu: activity, sign out, reset"
          items={[
            { label: 'Activity log', onSelect: () => onAction('viewLogs') },
            { label: 'Reset extension', danger: true, onSelect: () => onAction('clearData') },
            { label: 'Sign out', onSelect: () => onAction('logout') },
          ]}
        />
      </header>

      <main className="gnb-body gnb-body--flat" ref={screenRef} tabIndex={-1}>
        {view === 'account' && account ? (
          <AccountScreen
            account={account}
            now={now}
            onBack={goHome}
            onFix={onFix}
            onCheckNow={() => onAction('pullNow')}
            onDisconnect={onDisconnect}
            onRenameStart={() => setRename({ value: account.name })}
            rename={
              rename
                ? {
                    open: true,
                    value: rename.value,
                    onChange: (value) => setRename({ value }),
                    onSave: () => {
                      const name = rename.value.trim() || account.name;
                      setRename(null);
                      onAction('renameAccount', { accountId: account.id, friendlyName: name });
                    },
                    onCancel: () => setRename(null),
                  }
                : null
            }
          />
        ) : view === 'connect' ? (
          <ConnectScreen
            onBack={goHome}
            onPick={onPick}
            onError={(message) => showToast(message, 'err')}
            busy={connectBusy}
          />
        ) : (
          <HomeScreen
            summary={model.summary}
            accounts={model.accounts}
            now={now}
            tasks={appState.metrics}
            onOpenAccount={(acc) => {
              setSelected({ provider: acc.provider, id: acc.id });
              setView('account');
            }}
            onFix={onFix}
            onConnect={() => setView('connect')}
          />
        )}
      </main>

      {toastEl}
      {confirmEl}
      {tabPicker && (
        <div className="modal-backdrop" onClick={() => setTabPicker(null)}>
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label="Choose a FleetEdge tab"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>Which FleetEdge account?</h3>
            <p>More than one FleetEdge tab is open. Pick the account to connect.</p>
            <div className="modal-choices">
              {tabPicker.choices.map((c) => (
                <label key={c.tabId} className="modal-choice">
                  <input
                    type="radio"
                    name="tabPick"
                    value={c.tabId}
                    checked={tabPickerSelected === c.tabId}
                    onChange={() => setTabPickerSelected(c.tabId)}
                  />
                  <span>
                    {c.displayName}
                    {c.fleetId && c.displayName !== c.fleetId ? ` (${c.fleetId})` : ''}
                  </span>
                </label>
              ))}
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => setTabPicker(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={!tabPickerSelected}
                onClick={() => onAction('connectAccount', { tabId: tabPickerSelected })}
              >
                Connect
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
