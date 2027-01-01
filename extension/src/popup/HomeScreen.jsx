import TruckHero from './TruckHero.jsx';
import { ProviderMark } from './ui.jsx';
import { rowMeta } from './accountsModel.js';

function Tick() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" role="img" aria-label="Sending data" className="acct-tick">
      <circle cx="12" cy="12" r="11" />
      <path d="M7 12.5l3.4 3.3L17 9" fill="none" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TasksLine({ tasks }) {
  const waiting = (tasks.pending || 0) + (tasks.inProgress || 0);
  return (
    <div className="tasks-line">
      <span className="tasks-label">Audit tasks</span>
      <span className="tasks-values">
        {waiting.toLocaleString('en-IN')} waiting · {(tasks.completed || 0).toLocaleString('en-IN')} done
        {tasks.flagged ? (
          <>
            {' · '}
            <span className="tasks-flagged">{tasks.flagged.toLocaleString('en-IN')} flagged</span>
          </>
        ) : null}
      </span>
    </div>
  );
}

/**
 * Home: the hero, one flat list of every account, the audit line and the
 * connect button. Stateless — everything comes in as props.
 */
export default function HomeScreen({ summary, accounts, now, tasks, onOpenAccount, onFix, onConnect, onHelp }) {
  const good = summary.kind === 'good';
  const rows = accounts || [];
  return (
    <>
      <TruckHero good={good} warn={summary.brokenCount > 0}>
        <h1 className="hero-headline">{summary.headline}</h1>
        <p className="hero-lines">
          {summary.lines.map((line) => (
            <span key={line} className="hero-line">
              {line}
            </span>
          ))}
        </p>
      </TruckHero>

      {summary.problem && summary.kind !== 'offline' && (
        <p className="home-problem" role="status">
          {summary.problem}
        </p>
      )}

      {rows.length > 0 && (
        <div className="acct-list">
          {rows.map((account) => (
            <div
              key={`${account.provider}:${account.id}`}
              className={`acct-row${
                account.state === 'broken'
                  ? ' acct-row--bad'
                  : account.state === 'quiet'
                    ? ' acct-row--quiet'
                    : ''
              }`}
            >
              <button
                type="button"
                className="acct-main"
                onClick={() => onOpenAccount(account)}
                aria-label={`${account.name}, ${rowMeta(account, now)}`}
              >
                <ProviderMark provider={account.provider} />
                <span className="acct-text">
                  <span className="acct-name">{account.name}</span>
                  <span className="acct-meta">{rowMeta(account, now)}</span>
                </span>
              </button>
              {/* A disabled account can only be brought back by an owner or manager. */}
              {account.state === 'broken' && !account.disabled ? (
                <button type="button" className="btn btn--sm acct-fix" onClick={() => onFix(account)}>
                  Fix
                </button>
              ) : account.state === 'ok' ? (
                <Tick />
              ) : null}
            </div>
          ))}
        </div>
      )}

      {tasks && summary.accountCount > 0 && <TasksLine tasks={tasks} />}

      <div className="home-foot">
        <button type="button" className="btn btn--primary home-connect" onClick={onConnect}>
          Connect an account
        </button>
        <button type="button" className="btn btn--secondary home-help" onClick={onHelp}>
          Get help
        </button>
      </div>
    </>
  );
}
