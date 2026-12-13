/**
 * hy2scale's animated logo (v1): the nodes take turns receiving and
 * relaying, a packet runs along the chain, the arrow springs and shines.
 * Colours follow the app's theme; still when motion is reduced.
 */
export default function AnimatedLogo({ size = 160, className }: { size?: number; className?: string }) {
  return (
    <svg className={['alogo', className].filter(Boolean).join(' ')} viewBox="0 0 512 512" width={size} height={size} role="img" aria-label="hy2scale">
      <defs>
        <path id="alogo-link" pathLength="100" d="M128 128 173.42 139.47 167.92 201.86 230.3 196.36 224.81 258.75 287.19 253.25 281.7 315.64 344.08 310.14 338.58 372.53 384 384" />
        <path id="alogo-bolt" fill="none" strokeWidth="32" strokeMiterlimit="10"
          d="M64 448 254 230 258 282 448 64 M384 64 H448 V128 M128 448 H64 V384" />
        <mask id="alogo-cutout" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
          <use href="#alogo-bolt" stroke="white" />
        </mask>
        <linearGradient id="alogo-glint">
          <stop stopColor="#fff6a6" stopOpacity="0" />
          <stop offset=".5" stopColor="#fff9cd" />
          <stop offset="1" stopColor="#fff6a6" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g fill="none" strokeWidth="10" strokeMiterlimit="8" strokeLinecap="round">
        <use href="#alogo-link" className="al-chain" />
        <use href="#alogo-link" className="al-packet" />
      </g>
      <circle className="al-ring" cx="128" cy="128" r="20" />
      <circle className="al-ring" cx="384" cy="384" r="20" />
      {([[256, 104, '0s'], [408, 256, '-3.6s'], [256, 408, '-2.4s'], [104, 256, '-1.2s']] as const).map(([x, y, d]) => (
        <g key={`${x}-${y}`} transform={`translate(${x} ${y})`} style={{ ['--al-delay' as string]: d }}>
          <circle className="al-wave" r="56" />
          <circle className="al-ring" r="56" />
          <circle className="al-core" r="36" />
        </g>
      ))}
      <path className="al-letter" d="M213.24 183 H247.24 L218.76 329 H184.76 Z M293.24 183 H327.24 L298.76 329 H264.76 Z" />
      <g className="al-arrow">
        <use href="#alogo-bolt" stroke="#febd02" />
        <g mask="url(#alogo-cutout)">
          <g transform="translate(256 256) rotate(-45)">
            <rect className="al-shine" x="-90" y="-100" width="180" height="200" fill="url(#alogo-glint)" transform="translate(-400 0)" />
          </g>
        </g>
      </g>
    </svg>
  );
}
