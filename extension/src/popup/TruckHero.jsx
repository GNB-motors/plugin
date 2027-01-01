/**
 * The truck-on-road picture at the top of the home screen. Decorative: the
 * words beside it carry the meaning, so the drawing is hidden from readers.
 */
const SUN = '#ffc53d';
const WHEELS = [16, 30, 68, 104];

function Truck() {
  return (
    <g transform="translate(218 92)">
      <ellipse cx="62" cy="47" rx="64" ry="4" fill="#0b1f52" opacity="0.28" />
      <rect x="0" y="4" width="82" height="32" rx="3" fill="#ffffff" />
      <rect x="0" y="26" width="82" height="10" rx="2" fill="#0b1f52" opacity="0.1" />
      <path
        d="M14 4v32M28 4v32M42 4v32M56 4v32M70 4v32"
        stroke="#0b1f52"
        strokeOpacity="0.14"
        strokeWidth="1.5"
      />
      <path d="M86 10h20q6 0 8 6l5 12q1 2 1 4v4H86z" fill={SUN} />
      <path d="M93 15h12q3 0 4 3l3 8H93z" fill="#163a94" />
      <rect x="84" y="34" width="38" height="5" rx="2" fill="#e09a12" />
      <rect x="0" y="36" width="86" height="4" fill="#0b1f52" />
      {WHEELS.map((cx) => (
        <g key={cx}>
          <circle cx={cx} cy="41" r="7" fill="#0b1f52" />
          <circle cx={cx} cy="41" r="2.8" fill="#c9d4ec" />
        </g>
      ))}
    </g>
  );
}

export default function TruckHero({ good = true, warn = false, children }) {
  const w = 380;
  const h = 150;
  const sky = good ? '#1f5ae0' : '#33415f';
  const far = good ? '#3a72ee' : '#465576';
  const near = good ? '#184bc2' : '#283450';
  return (
    <div className={`hero${good ? '' : ' hero--bad'}`}>
      <svg
        width={w}
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        aria-hidden="true"
        className="hero-art"
        preserveAspectRatio="xMidYMax slice"
      >
        <rect width={w} height={h} fill={sky} />
        <circle cx={w - 54} cy="34" r="15" fill={SUN} />
        <path
          d={`M0 ${h - 52} Q${w * 0.18} ${h - 92} ${w * 0.38} ${h - 58} T${w * 0.74} ${h - 66} T${w} ${h - 60} V${h} H0z`}
          fill={far}
        />
        <path
          d={`M0 ${h - 36} Q${w * 0.3} ${h - 62} ${w * 0.56} ${h - 38} T${w} ${h - 44} V${h} H0z`}
          fill={near}
        />
        <rect y={h - 24} width={w} height="24" fill="#0f2b73" />
        <path
          d={`M0 ${h - 10}H${w}`}
          stroke="#fff"
          strokeOpacity="0.75"
          strokeWidth="2"
          strokeDasharray="16 13"
        />
        <Truck />
        {/* The red triangle means "an account is broken", nothing softer. */}
        {warn && (
          <g>
            <path d="M196 138l9-17 9 17z" fill="#ff5a4f" />
            <path d="M205 127v5" stroke="#fff" strokeWidth="2" />
          </g>
        )}
      </svg>
      <div className="hero-text" aria-live="polite">
        {children}
      </div>
    </div>
  );
}
