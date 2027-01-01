import { useEffect, useState } from 'react';
import { IconBack } from './ui.jsx';

/** "4:10 pm tomorrow" — the time the sharing window ends. */
function untilText(until) {
  const date = new Date(until);
  const time = date
    .toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })
    .toLowerCase();
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return `${time} today`;
  const tomorrow = new Date(now.getTime() + 86_400_000);
  if (date.toDateString() === tomorrow.toDateString()) return `${time} tomorrow`;
  return `${time} on ${date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`;
}

export default function HelpScreen({ onBack }) {
  const [sharing, setSharing] = useState(null); // null until we know
  const [until, setUntil] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    chrome.runtime
      .sendMessage({ type: 'LOG_SHARE_STATUS' })
      .then((res) => {
        if (!alive) return;
        setSharing(!!res?.sharing);
        setUntil(res?.until || 0);
      })
      .catch(() => {
        if (alive) setSharing(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const run = async (type) => {
    setBusy(true);
    setError('');
    try {
      const res = await chrome.runtime.sendMessage({ type });
      if (!res?.success) throw new Error(res?.error || 'Could not change sharing');
      if (type === 'LOG_SHARE_START') {
        setSharing(true);
        setUntil(res.until);
      } else {
        setSharing(false);
      }
    } catch (err) {
      setError(err?.message || 'Could not change sharing. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="screen-head">
        <button type="button" className="gnb-icon-btn" onClick={onBack} aria-label="Back">
          <IconBack />
        </button>
        <h2 className="screen-title">Get help</h2>
      </div>
      <div className="help-screen">
        <p className="help-line">
          We share what the extension did on this computer in the last 14 days, so the GNB team can
          fix it.
        </p>
        <p className="help-line">
          No passwords, no sign-in tokens, no phone numbers or emails.
        </p>

        {sharing ? (
          <>
            <p className="help-status" role="status">
              Sharing until {untilText(until)}
            </p>
            <button
              type="button"
              className="btn btn--secondary btn--block"
              onClick={() => run('LOG_SHARE_STOP')}
              disabled={busy}
            >
              Stop sharing
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn--primary btn--block"
            onClick={() => run('LOG_SHARE_START')}
            disabled={busy || sharing === null}
          >
            Share with GNB for 24 hours
          </button>
        )}

        {error && (
          <p className="help-error" role="alert">
            {error}
          </p>
        )}

        <p className="help-version">Version {chrome.runtime.getManifest().version}</p>
      </div>
    </>
  );
}
