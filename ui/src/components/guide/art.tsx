// Drawings of the empty pages, in the theme's colours (CSS variables), with
// a slow flow along their links. Decorative only.

/** Members: this device and two others meeting in one network. */
export function MembersArt() {
  return (
    <svg viewBox="0 0 320 180" className="ga">
      <circle cx="160" cy="92" r="74" className="ga-halo" />
      <circle cx="160" cy="92" r="48" className="ga-ring" />
      {/* links */}
      <path d="M160 92 L74 132" className="ga-link" />
      <path d="M160 92 L246 132" className="ga-link" />
      <path d="M160 92 L160 34" className="ga-link" />
      <path d="M74 132 Q160 176 246 132" className="ga-link ga-link-soft" />
      {/* laptop (this device) */}
      <g transform="translate(160 92)">
        <rect x="-26" y="-18" width="52" height="34" rx="5" className="ga-dev ga-dev-main" />
        <rect x="-20" y="-12" width="40" height="22" rx="2" className="ga-screen" />
        <path d="M-32 19 H32" className="ga-base" />
      </g>
      {/* phone */}
      <g transform="translate(74 132)">
        <rect x="-11" y="-19" width="22" height="38" rx="5" className="ga-dev" />
        <rect x="-7" y="-14" width="14" height="24" rx="2" className="ga-screen ga-screen-soft" />
      </g>
      {/* desktop */}
      <g transform="translate(246 132)">
        <rect x="-22" y="-18" width="44" height="30" rx="4" className="ga-dev" />
        <rect x="-17" y="-13" width="34" height="20" rx="2" className="ga-screen ga-screen-soft" />
        <path d="M-8 18 H8 M0 12 V18" className="ga-base" />
      </g>
      {/* tablet */}
      <g transform="translate(160 34)">
        <rect x="-15" y="-13" width="30" height="24" rx="4" className="ga-dev" />
        <rect x="-11" y="-9" width="22" height="16" rx="2" className="ga-screen ga-screen-soft" />
      </g>
      <circle cx="117" cy="112" r="3" className="ga-spark" />
      <circle cx="203" cy="112" r="3" className="ga-spark ga-d2" />
      <circle cx="160" cy="63" r="3" className="ga-spark ga-d3" />
    </svg>
  );
}

/** Nodes: this device through a gateway to the nodes behind it. */
export function NodesArt() {
  return (
    <svg viewBox="0 0 320 180" className="ga">
      <circle cx="160" cy="90" r="70" className="ga-halo" />
      <path d="M52 90 C96 90 112 90 148 90" className="ga-link ga-link-main" />
      <path d="M172 90 C214 90 222 46 262 46" className="ga-link" />
      <path d="M172 90 C214 90 222 90 262 90" className="ga-link" />
      <path d="M172 90 C214 90 222 134 262 134" className="ga-link" />
      {/* this device */}
      <g transform="translate(44 90)">
        <rect x="-20" y="-14" width="40" height="26" rx="4" className="ga-dev ga-dev-main" />
        <rect x="-15" y="-9" width="30" height="16" rx="2" className="ga-screen" />
        <path d="M-25 15 H25" className="ga-base" />
      </g>
      {/* gateway */}
      <circle cx="160" cy="90" r="22" className="ga-gw-ring" />
      <circle cx="160" cy="90" r="13" className="ga-gw" />
      {/* nodes */}
      <circle cx="268" cy="46" r="9" className="ga-node" />
      <circle cx="268" cy="90" r="9" className="ga-node ga-node-alt" />
      <circle cx="268" cy="134" r="9" className="ga-node" />
      <circle cx="100" cy="90" r="3" className="ga-spark" />
      <circle cx="222" cy="68" r="3" className="ga-spark ga-d2" />
      <circle cx="222" cy="112" r="3" className="ga-spark ga-d3" />
    </svg>
  );
}

/** Rules: connections sorted at a decision into their ways out. */
export function RulesArt() {
  return (
    <svg viewBox="0 0 320 180" className="ga">
      <circle cx="160" cy="90" r="70" className="ga-halo" />
      <path d="M36 90 H138" className="ga-link ga-link-main" />
      <path d="M182 90 C214 90 220 44 262 44" className="ga-link ga-lane-blue" />
      <path d="M182 90 H262" className="ga-link ga-lane-green" />
      <path d="M182 90 C214 90 220 136 262 136" className="ga-link ga-lane-red" />
      {/* incoming connections */}
      <circle cx="44" cy="90" r="5" className="ga-pkt" />
      <circle cx="70" cy="90" r="5" className="ga-pkt ga-d2" />
      <circle cx="96" cy="90" r="5" className="ga-pkt ga-d3" />
      {/* the decision */}
      <rect x="142" y="72" width="36" height="36" rx="7" transform="rotate(45 160 90)" className="ga-decide" />
      <path d="M152 90 h16 M160 82 v16" className="ga-decide-mark" />
      {/* ways out: through a gateway, direct, blocked */}
      <g transform="translate(276 44)"><circle r="12" className="ga-end ga-end-blue" /><path d="M-5 0 h10 M1 -4 l4 4 -4 4" className="ga-end-mark" /></g>
      <g transform="translate(276 90)"><circle r="12" className="ga-end ga-end-green" /><path d="M-5 0 h10" className="ga-end-mark" /></g>
      <g transform="translate(276 136)"><circle r="12" className="ga-end ga-end-red" /><path d="M-4 -4 l8 8 M4 -4 l-8 8" className="ga-end-mark" /></g>
    </svg>
  );
}

