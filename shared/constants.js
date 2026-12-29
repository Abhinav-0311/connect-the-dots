export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const PLAYER_COLORS = [
  { hex: '#38BDF8', lightHex: '#0284C7', name: 'Cyan', soft: 'rgba(56, 189, 248, 0.22)' },
  { hex: '#FF5722', lightHex: '#EA580C', name: 'Blaze', soft: 'rgba(255, 87, 34, 0.22)' },
];

export const DEFAULT_TURN_TIMER_SEC = 35;
export const DEFAULT_GRID_SIZE = 5;
export const DEFAULT_HEX_RADIUS = 2;
export const COLLAPSE_REFILL_LIMIT = 10;

export const MODES = [
  {
    id: 'classic',
    index: 1,
    name: 'CLASSIC',
    tag: 'TRADITIONAL',
    accent: '#38BDF8',
    tagline: 'Pure strategic line-drawing on 5×5 or 6×6 grids.',
    bullets: [
      'Original 5×5 / 6×6 grid',
      'Pure strategic line-drawing',
      'Claim square = +1 extra turn',
      'Timeless skill & tactics',
    ],
    gridOptions: [
      { value: 5, label: '5×5' },
      { value: 6, label: '6×6' },
    ],
    defaultGrid: 5,
    cta: 'PLAY CLASSIC',
  },
  {
    id: 'power_grid',
    index: 2,
    name: 'POWER GRID',
    tag: 'VOLATILE',
    accent: '#F59E0B',
    tagline: 'Bomb boxes, x2 multipliers, shielded edges & Q/W/E abilities.',
    bullets: [
      'Bomb & trapped boxes',
      'x2 Score Multipliers',
      'Shield & Laser Edges',
      'Ability Items: EMP / Double Draw',
    ],
    gridOptions: [
      { value: 5, label: '5×5' },
      { value: 6, label: '6×6' },
    ],
    defaultGrid: 5,
    cta: 'PLAY POWER GRID',
  },
  {
    id: 'hexa_link',
    index: 3,
    name: 'HEXA-LINK',
    tag: '6-SIDED HONEYCOMB',
    accent: '#A855F7',
    tagline: '6-sided hex cells, chain surges & teleport dot linkages.',
    bullets: [
      '6-sided cells (hexagonal traps)',
      'Multi-cell chain reactions',
      'Teleport dot linkages',
      'Shifting corner tactics',
    ],
    gridOptions: [
      { value: 2, label: 'R2 · 19' },
      { value: 3, label: 'R3 · 37' },
    ],
    defaultGrid: 2,
    cta: 'PLAY HEXA-LINK',
  },
  {
    id: 'grid_collapse',
    index: 4,
    name: 'GRID COLLAPSE',
    tag: 'GRAVITY CASCADE',
    accent: '#22C55E',
    tagline: 'Boxes pop, rows drop Tetris-style with surprise power nodes.',
    bullets: [
      'Boxes detonate & drop down',
      'Gravity-driven cascading rows',
      'Dropping surprise nodes',
      'Dynamic changing layout',
    ],
    gridOptions: [
      { value: 5, label: '5×5' },
      { value: 6, label: '6×6' },
    ],
    defaultGrid: 5,
    cta: 'PLAY COLLAPSE',
  },
  {
    id: 'laser_duel',
    index: 5,
    name: 'LASER DUEL',
    tag: 'TERRITORY BEAMS',
    accent: '#FF5722',
    tagline: 'Completed squares fire lasers that capture, lock & hijack edges.',
    bullets: [
      'Completed squares fire lasers',
      'Capture & lock enemy edges',
      'Beam hijack mechanics',
      'High-risk territory control',
    ],
    gridOptions: [
      { value: 5, label: '5×5' },
      { value: 6, label: '6×6' },
    ],
    defaultGrid: 5,
    cta: 'PLAY LASER DUEL',
  },
];

export const MODE_MAP = Object.fromEntries(MODES.map((m) => [m.id, m]));

export const ABILITIES = [
  { id: 'doubleDraw', key: 'Q', label: 'DOUBLE DRAW', shortDesc: 'Draw 2 edges this turn' },
  { id: 'empCut', key: 'W', label: 'EMP CUT', shortDesc: 'Remove an unlocked enemy edge' },
  { id: 'bombLine', key: 'E', label: 'BOMB LINE', shortDesc: 'Draw edge + shatter 2 adjacent' },
];

export function sanitizeName(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^\w\s\-]/g, '')
    .slice(0, 16);
  return cleaned || `Player${Math.floor(100 + Math.random() * 899)}`;
}

export function getPlayerInitial(name, fallbackIndex = 0) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return fallbackIndex === 0 ? 'B' : 'K';
  return trimmed[0].toUpperCase();
}
