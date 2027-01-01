import { IconBack, ProviderMark } from './ui.jsx';

const FLEETEDGE_ORIGINS = [
  'https://fleetedge.home.tatamotors/*',
  'https://cvpauth.api.tatamotors/*',
];

const PICKS = [
  { provider: 'fleetedge', name: 'Tata FleetEdge', hint: 'Tata trucks' },
  { provider: 'ialert', name: 'Ashok Leyland iALERT', hint: 'Ashok Leyland trucks' },
  { provider: 'wheelseye', name: 'WheelsEye', hint: 'Any truck with a WheelsEye GPS' },
];

function Chevron() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="pick-chevron"
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/**
 * The provider picker. Stateless — everything comes in as props.
 */
export default function ConnectScreen({ onBack, onPick, onError, busy }) {
  const pick = (provider) => {
    if (busy) return;
    if (provider !== 'fleetedge') {
      onPick(provider, true);
      return;
    }
    // Chrome only shows the permission prompt while the click is still running,
    // so the request has to start here and not after some other await.
    Promise.resolve(chrome.permissions.request({ origins: FLEETEDGE_ORIGINS }))
      .then((granted) => onPick('fleetedge', granted === true))
      .catch((err) => onError?.(err?.message || 'Could not ask for access to the fleet portal'));
  };

  return (
    <>
      <div className="screen-head">
        <button type="button" className="gnb-icon-btn" onClick={onBack} aria-label="Back">
          <IconBack />
        </button>
        <h1 className="screen-title">Connect an account</h1>
      </div>

      <div className="connect-screen">
        <p className="connect-lead">Where do you track these trucks?</p>
        {PICKS.map((p) => (
          <button
            key={p.provider}
            type="button"
            className="pick"
            disabled={Boolean(busy)}
            onClick={() => pick(p.provider)}
          >
            <ProviderMark provider={p.provider} size={42} />
            <span className="pick-text">
              <span className="pick-name">{p.name}</span>
              <span className="pick-hint">{p.hint}</span>
            </span>
            <Chevron />
          </button>
        ))}

        <div className="connect-next">
          <div className="connect-next-title">What happens next</div>
          <p>
            We open the site in a new tab and guide you there. When it is connected, the tab closes
            and you come back here. Accounts you already connected keep working.
          </p>
        </div>
      </div>
    </>
  );
}
