import { useState, useEffect, useCallback } from 'react';
import {
  wheelseyeBadge,
  wheelseyeAccountName,
  describeWheelseyeProblem,
  describeConnectResult,
} from './wheelseyeModel.js';
import { IconPlus, IconRefresh, Pill, RowMenu } from './ui.jsx';
import { ago } from './time.js';

const count = (n) => Number(n || 0).toLocaleString('en-IN');
const plural = (n, one, many) => `${count(n)} ${n === 1 ? one : many}`;

function WheelseyeAccountRow({ account, onUnlink, style }) {
  const badge = wheelseyeBadge(account);
  const name = wheelseyeAccountName(account);
  const data = ago(account.lastDataAt);
  const syncFailed = Boolean(account.lastErrorMessage);
  return (
    <div className="acc" style={style}>
      <div className="acc-main">
        <div className="acc-name">{name}</div>
        <div className="acc-meta">
          {plural(account.vehicleCount ?? 0, 'vehicle', 'vehicles')}
          {data ? ` · data ${data}` : ' · waiting for first data'}
        </div>
        {syncFailed ? (
          <div className="acc-note acc-note--crit">
            The last sync failed. If it keeps failing, open WheelsEye again.
          </div>
        ) : null}
      </div>
      <div className="acc-side">
        <Pill tone={badge.tone}>{badge.label}</Pill>
        <RowMenu
          label={`Options for ${name}`}
          items={[
            { label: 'Disconnect', danger: true, onSelect: () => onUnlink(account.accountId) },
          ]}
        />
      </div>
    </div>
  );
}

/**
 * The WheelsEye card. Linking happens on WheelsEye's own site: the extension
 * picks up the session when the user signs in there. WheelsEye has no refresh,
 * so a dead link is re-captured by signing in again.
 *
 * @param {{ showToast: (msg: string, kind?: string) => void,
 *           confirm: (opts: { title: string, body: string, confirmLabel: string,
 *                             danger: boolean, run: () => Promise<void> }) => void }} props
 */
export default function WheelseyeSection({ showToast, confirm, style }) {
  const [loading, setLoading] = useState(true);
  const [accounts, setAccounts] = useState([]);
  const [error, setError] = useState(null);
  const [connecting, setConnecting] = useState(false);

  const isBusy = loading && accounts.length > 0;

  const refreshStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await chrome.runtime.sendMessage({ type: 'WHEELSEYE_STATUS' });
      if (res) {
        setAccounts(res.accounts || []);
        if (res.error) setError(describeWheelseyeProblem(res.errorStatus, res.error));
      }
    } catch (err) {
      setError(describeWheelseyeProblem(null, err.message));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  const handleConnect = async (fresh = false) => {
    setConnecting(true);
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'WHEELSEYE_ENABLE',
        fresh: fresh === true,
      });
      const { text, kind } = describeConnectResult(res);
      showToast(text, kind);
      if (res?.state === 'LINKED') await refreshStatus();
    } catch (err) {
      showToast(err.message || 'Could not connect WheelsEye', 'err');
    } finally {
      setConnecting(false);
    }
  };

  const doUnlink = useCallback(
    async (accountId) => {
      try {
        const res = await chrome.runtime.sendMessage({ type: 'WHEELSEYE_UNLINK', accountId });
        if (res?.success) {
          showToast('WheelsEye account disconnected', 'ok');
          await refreshStatus();
        } else {
          showToast(res?.error || 'Could not disconnect', 'err');
        }
      } catch (err) {
        showToast(err.message || 'Could not disconnect', 'err');
      }
    },
    [refreshStatus, showToast]
  );

  const handleUnlink = (accountId) =>
    confirm({
      title: 'Disconnect this WheelsEye account?',
      body: 'GNB stops receiving its vehicles. You can connect it again at any time.',
      confirmLabel: 'Disconnect',
      danger: true,
      run: () => doUnlink(accountId),
    });

  const vehicles = accounts.reduce((n, a) => n + (a.vehicleCount ?? 0), 0);
  let sub = 'Not connected';
  if (loading && accounts.length === 0) sub = 'Checking…';
  else if (error && accounts.length === 0) sub = 'Status unavailable';
  else if (accounts.length) {
    sub = `${plural(accounts.length, 'account', 'accounts')} · ${plural(vehicles, 'vehicle', 'vehicles')}`;
  }

  let body;
  if (loading && accounts.length === 0 && !error) {
    body = (
      <div className="skel" aria-hidden="true">
        <span />
        <span />
      </div>
    );
  } else if (error) {
    body = (
      <div className="inline-alert" role="alert">
        <p>{error}</p>
        <button type="button" className="btn btn--sm btn--secondary" onClick={refreshStatus}>
          <IconRefresh /> Retry
        </button>
      </div>
    );
  } else if (accounts.length === 0) {
    body = (
      <div className="prov-empty">
        <ol className="prov-steps">
          <li>Press Connect WheelsEye.</li>
          <li>Sign in to WheelsEye.</li>
          <li>WheelsEye confirms with a green note.</li>
        </ol>
        <button
          type="button"
          className="btn btn--primary btn--block"
          onClick={() => handleConnect(false)}
          disabled={connecting}
        >
          {connecting ? 'Connecting…' : 'Connect WheelsEye'}
        </button>
        <button
          type="button"
          className="btn btn--sm btn--secondary btn--block"
          onClick={() => handleConnect(true)}
          disabled={connecting}
        >
          Use a different WheelsEye account
        </button>
        <p className="prov-hint">
          Don't press Sign out in WheelsEye. It disconnects that account from GNB.
        </p>
      </div>
    );
  } else {
    body = (
      <>
        <div className="prov-rows">
          {accounts.map((account, i) => (
            <WheelseyeAccountRow
              key={account.tokenDocId || account.accountId}
              account={account}
              onUnlink={handleUnlink}
              style={{ '--i': i }}
            />
          ))}
        </div>
        <footer className="prov-foot">
          <div className="prov-foot-text">
            <span className="prov-foot-note">Vehicles update every few minutes.</span>
            <span className="prov-foot-note">
              Don't press Sign out in WheelsEye. It disconnects the account here. Use Add for
              another account.
            </span>
          </div>
          <button
            type="button"
            className="btn btn--sm btn--secondary"
            onClick={refreshStatus}
            disabled={loading}
          >
            <IconRefresh className={loading ? 'spin' : ''} /> Refresh
          </button>
        </footer>
      </>
    );
  }

  return (
    <section
      className={`prov${isBusy ? ' prov--busy' : ''}`}
      aria-labelledby="prov-we"
      aria-busy={loading}
      style={style}
    >
      <header className="prov-head">
        <span className="prov-logo prov-logo--we" aria-hidden="true">
          WE
        </span>
        <div className="prov-title">
          <div className="prov-name" id="prov-we">
            WheelsEye
          </div>
          <div className="prov-sub">{sub}</div>
        </div>
        {accounts.length > 0 && !error && (
          <button
            type="button"
            className="btn btn--sm btn--ghost"
            onClick={() => handleConnect(true)}
            disabled={connecting}
          >
            <IconPlus /> Add
          </button>
        )}
      </header>
      {body}
    </section>
  );
}
