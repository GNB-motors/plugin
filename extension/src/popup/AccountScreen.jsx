import { IconBack, ProviderMark } from './ui.jsx';
import { formatDay, formatTrucks, statusLine } from './accountsModel.js';
import { ago, until, daysUntil } from './time.js';

function Fact({ label, value }) {
  return (
    <div className="fact">
      <span className="fact-label">{label}</span>
      <span className="fact-value">{value}</span>
    </div>
  );
}

/**
 * One account: the facts the backend really sent for that portal, and the
 * actions that exist for it today. Stateless — everything comes in as props.
 */
export default function AccountScreen({
  account,
  now,
  onBack,
  onFix,
  onCheckNow,
  onDisconnect,
  rename,
  onRenameStart,
}) {
  const d = account.details;
  const trucks = formatTrucks(account.trucks);
  const days = d.signInByAt ? daysUntil(d.signInByAt, now) : null;
  const isFleetEdge = account.provider === 'fleetedge';
  // Nothing in this popup can undo an admin disabling the account.
  const canFix = account.state === 'broken' && !account.disabled;

  return (
    <>
      <div className="screen-head">
        <button type="button" className="gnb-icon-btn" onClick={onBack} aria-label="Back">
          <IconBack />
        </button>
        <h1 className="screen-title">{account.name}</h1>
      </div>

      <div className="acct-screen">
        <div className="acct-top">
          <ProviderMark provider={account.provider} size={44} />
          <div>
            <div className="acct-big">{trucks || 'Account'}</div>
            <div className={`acct-status acct-status--${account.state}`}>
              {statusLine(account)}
            </div>
          </div>
        </div>

        <div className="facts">
          <Fact label="Portal" value={d.portal} />
          {account.lastDataAt && (
            <Fact
              label={d.lastKind === 'checked' ? 'Last check' : 'Last data'}
              value={ago(account.lastDataAt, now)}
            />
          )}
          {d.nextCheckAt && <Fact label="Next check" value={until(d.nextCheckAt, now)} />}
          {d.signInByAt && !account.disabled && (
            <Fact
              label="Sign in again by"
              value={[
                formatDay(d.signInByAt),
                days == null ? null : days >= 0 ? `${days} days left` : 'ended',
              ]
                .filter(Boolean)
                .join(' · ')}
            />
          )}
          {days != null && days >= 0 && days <= 30 && !account.disabled && (
            <p className="acct-note">
              {days === 0
                ? 'Sign in to FleetEdge again today'
                : `Sign in to FleetEdge again within ${days} ${days === 1 ? 'day' : 'days'}`}
            </p>
          )}
          {d.note && <p className={`acct-note acct-note--${d.note.tone}`}>{d.note.text}</p>}
          {d.lastErrorMessage && account.state !== 'broken' && (
            <p className="acct-note acct-note--crit">The last sync failed: {d.lastErrorMessage}</p>
          )}
        </div>

        {rename?.open && (
          <div className="rename">
            <input
              autoFocus
              aria-label="Account name"
              value={rename.value}
              onChange={(e) => rename.onChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') rename.onSave();
                if (e.key === 'Escape') rename.onCancel();
              }}
            />
            <div className="rename-actions">
              <button type="button" className="btn btn--sm btn--primary" onClick={rename.onSave}>
                Save
              </button>
              <button type="button" className="btn btn--sm btn--ghost" onClick={rename.onCancel}>
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="acct-actions">
          {canFix && (
            <button type="button" className="btn btn--primary btn--block" onClick={() => onFix(account)}>
              Fix
            </button>
          )}
          {isFleetEdge && (
            <div className="acct-actions-row">
              <button type="button" className="btn btn--primary" onClick={onCheckNow}>
                Check now
              </button>
              <button type="button" className="btn btn--secondary" onClick={onRenameStart}>
                Rename
              </button>
            </div>
          )}
          <button type="button" className="acct-disconnect" onClick={() => onDisconnect(account)}>
            Disconnect this account
          </button>
        </div>
      </div>
    </>
  );
}
