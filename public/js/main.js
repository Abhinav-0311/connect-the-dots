import { MODES, MODE_MAP, sanitizeName } from '/shared/constants.js';
import { createMatchState, applyMove, isLegalAbilityTarget } from '/shared/rules.js';
import { buildGeometry } from '/shared/boardMath.js';
import { chooseBotMove } from '/shared/ai.js';
import { BoardRenderer } from './renderer.js';
import { SoundEngine } from './audio.js';
import { createTransport, normalizeRoomCode } from './transport.js';

const MODE_HINTS = {
  classic: 'Tap an edge. Close a box to score and take another turn.',
  power_grid: 'Watch for bomb and x2 boxes. Use Q, W, or E once per match.',
  hexa_link: 'Close 6-sided cells to chain surges. Glowing dots link across the board.',
  grid_collapse: 'Completed boxes pop and drop rows down until the refill deck runs out.',
  laser_duel: 'Closed boxes fire cross-lasers that lock or hijack unlocked edges.',
};

const MODE_DIORAMAS = {
  classic: `<svg viewBox="0 0 180 126" xmlns="http://www.w3.org/2000/svg">
    <g stroke="rgba(156,163,175,0.28)" stroke-width="1.5">
      <line x1="36" y1="19" x2="144" y2="19"/><line x1="36" y1="55" x2="144" y2="55"/><line x1="36" y1="91" x2="144" y2="91"/><line x1="36" y1="115" x2="144" y2="115"/>
      <line x1="36" y1="19" x2="36" y2="115"/><line x1="72" y1="19" x2="72" y2="115"/><line x1="108" y1="19" x2="108" y2="115"/><line x1="144" y1="19" x2="144" y2="115"/>
    </g>
    <rect x="36" y="55" width="36" height="36" fill="rgba(56,189,248,0.22)"/>
    <rect x="72" y="55" width="36" height="36" fill="rgba(255,87,34,0.22)"/>
    <g stroke="#38BDF8" stroke-width="3" stroke-linecap="round">
      <line x1="36" y1="55" x2="72" y2="55"/><line x1="36" y1="55" x2="36" y2="91"/><line x1="36" y1="91" x2="72" y2="91"/><line x1="72" y1="55" x2="72" y2="91"/>
    </g>
    <g stroke="#FF5722" stroke-width="3" stroke-linecap="round">
      <line x1="72" y1="55" x2="108" y2="55"/><line x1="108" y1="55" x2="108" y2="91"/><line x1="72" y1="91" x2="108" y2="91"/>
    </g>
    <text x="54" y="78" text-anchor="middle" fill="#38BDF8" font-family="Instrument Sans,sans-serif" font-weight="700" font-size="13">P1</text>
    <text x="90" y="78" text-anchor="middle" fill="#FF5722" font-family="Instrument Sans,sans-serif" font-weight="700" font-size="13">P2</text>
    <g fill="#FDFBF7">
      <circle cx="36" cy="19" r="3"/><circle cx="72" cy="19" r="3"/><circle cx="108" cy="19" r="3"/><circle cx="144" cy="19" r="3"/>
      <circle cx="36" cy="55" r="3"/><circle cx="72" cy="55" r="3"/><circle cx="108" cy="55" r="3"/><circle cx="144" cy="55" r="3"/>
      <circle cx="36" cy="91" r="3"/><circle cx="72" cy="91" r="3"/><circle cx="108" cy="91" r="3"/><circle cx="144" cy="91" r="3"/>
    </g>
  </svg>`,

  power_grid: `<svg viewBox="0 0 180 126" xmlns="http://www.w3.org/2000/svg">
    <g stroke="rgba(156,163,175,0.22)" stroke-width="1.4">
      <rect x="46" y="18" width="88" height="88" fill="none"/>
      <line x1="90" y1="18" x2="90" y2="106"/><line x1="46" y1="62" x2="134" y2="62"/>
    </g>
    <circle cx="68" cy="40" r="20" fill="rgba(255,87,34,0.26)"/>
    <circle cx="68" cy="40" r="12" fill="#FF5722"/>
    <circle cx="68" cy="40" r="5" fill="#FDE68A"/>
    <rect x="92" y="20" width="40" height="40" rx="4" fill="rgba(245,158,11,0.18)" stroke="#F59E0B" stroke-width="1.5"/>
    <text x="112" y="45" text-anchor="middle" fill="#F59E0B" font-family="Instrument Sans,sans-serif" font-weight="700" font-size="13">x2</text>
    <line x1="46" y1="62" x2="90" y2="62" stroke="#F59E0B" stroke-width="3.5" stroke-dasharray="6 4"/>
    <path d="M68 74 L79 79 L77 92 L68 98 L59 92 L57 79 Z" fill="rgba(56,189,248,0.22)" stroke="#38BDF8" stroke-width="1.6"/>
    <circle cx="112" cy="84" r="4.5" fill="#F59E0B"/>
    <text x="24" y="43" text-anchor="middle" fill="#F59E0B" font-size="7.5" font-weight="700">BOMB</text>
    <text x="68" y="119" text-anchor="middle" fill="#38BDF8" font-size="7.5" font-weight="700">SHIELD</text>
  </svg>`,

  hexa_link: `<svg viewBox="0 0 180 126" xmlns="http://www.w3.org/2000/svg">
    <g fill="none" stroke="rgba(168,85,247,0.35)" stroke-width="1.5">
      <polygon points="90,18 112,31 112,57 90,70 68,57 68,31"/>
      <polygon points="112,57 134,70 134,96 112,109 90,96 90,70"/>
      <polygon points="68,57 90,70 90,96 68,109 46,96 46,70"/>
      <polygon points="46,18 68,31 68,57 46,70 24,57 24,31"/>
      <polygon points="134,18 156,31 156,57 134,70 112,57 112,31"/>
    </g>
    <polygon points="90,18 112,31 112,57 90,70 68,57 68,31" fill="rgba(56,189,248,0.2)" stroke="#38BDF8" stroke-width="2.4"/>
    <polygon points="112,57 134,70 134,96 112,109 90,96 90,70" fill="rgba(255,87,34,0.22)" stroke="#FF5722" stroke-width="2.4"/>
    <line x1="68" y1="57" x2="112" y2="109" stroke="#A855F7" stroke-width="1.6" stroke-dasharray="4 4"/>
    <circle cx="68" cy="57" r="4.5" fill="#A855F7"/>
    <circle cx="112" cy="109" r="4.5" fill="#A855F7"/>
    <text x="90" y="48" text-anchor="middle" fill="#38BDF8" font-family="Instrument Sans,sans-serif" font-weight="700" font-size="11">P1</text>
    <text x="112" y="87" text-anchor="middle" fill="#FF5722" font-family="Instrument Sans,sans-serif" font-weight="700" font-size="11">P2</text>
  </svg>`,

  grid_collapse: `<svg viewBox="0 0 180 126" xmlns="http://www.w3.org/2000/svg">
    <g stroke="rgba(156,163,175,0.24)" stroke-width="1.4">
      <line x1="48" y1="16" x2="48" y2="112"/><line x1="76" y1="16" x2="76" y2="112"/>
      <line x1="104" y1="16" x2="104" y2="112"/><line x1="132" y1="16" x2="132" y2="112"/>
    </g>
    <rect x="48" y="84" width="28" height="28" rx="3" fill="rgba(56,189,248,0.22)" stroke="#38BDF8" stroke-width="2"/>
    <rect x="76" y="84" width="28" height="28" rx="3" fill="rgba(34,197,94,0.22)" stroke="#22C55E" stroke-width="2"/>
    <rect x="104" y="84" width="28" height="28" rx="3" fill="rgba(255,87,34,0.24)" stroke="#FF5722" stroke-width="2"/>
    <rect x="48" y="56" width="28" height="28" rx="3" fill="rgba(56,189,248,0.18)" stroke="#38BDF8" stroke-width="1.6"/>
    <text x="62" y="102" text-anchor="middle" fill="#38BDF8" font-weight="700" font-size="10">P1</text>
    <text x="90" y="102" text-anchor="middle" fill="#22C55E" font-weight="700" font-size="10">x2</text>
    <text x="118" y="102" text-anchor="middle" fill="#FF5722" font-weight="700" font-size="10">P2</text>
    <path d="M90 20 v26 m-6 -6 l6 6 l6 -6" fill="none" stroke="#22C55E" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M118 28 v24 m-6 -6 l6 6 l6 -6" fill="none" stroke="#FF5722" stroke-width="2.2" stroke-linecap="round"/>
  </svg>`,

  laser_duel: `<svg viewBox="0 0 180 126" xmlns="http://www.w3.org/2000/svg">
    <g stroke="rgba(156,163,175,0.24)" stroke-width="1.4">
      <rect x="40" y="16" width="100" height="94" fill="none"/>
      <line x1="90" y1="16" x2="90" y2="110"/><line x1="40" y1="63" x2="140" y2="63"/>
    </g>
    <rect x="90" y="63" width="50" height="47" fill="rgba(255,87,34,0.2)" stroke="#FF5722" stroke-width="2.6"/>
    <line x1="40" y1="22" x2="140" y2="104" stroke="#FF5722" stroke-width="5" opacity="0.35"/>
    <line x1="40" y1="22" x2="140" y2="104" stroke="#FFFFFF" stroke-width="1.8"/>
    <line x1="40" y1="104" x2="140" y2="22" stroke="#38BDF8" stroke-width="5" opacity="0.35"/>
    <line x1="40" y1="104" x2="140" y2="22" stroke="#FFFFFF" stroke-width="1.8"/>
    <circle cx="90" cy="63" r="7" fill="#FF5722" opacity="0.55"/>
    <circle cx="90" cy="63" r="3" fill="#FFFFFF"/>
    <circle cx="115" cy="86" r="12" fill="#15181D" stroke="#FF5722" stroke-width="2"/>
    <text x="115" y="90" text-anchor="middle" fill="#FF5722" font-family="Instrument Sans,sans-serif" font-weight="700" font-size="11">P2</text>
  </svg>`,
};

const $ = (id) => document.getElementById(id);

const els = {
  homeBtn: $('homeBtn'),
  statusPill: $('statusPill'),
  statusText: $('statusText'),
  roomBadgeBtn: $('roomBadgeBtn'),
  roomCodeText: $('roomCodeText'),
  soundToggleBtn: $('soundToggleBtn'),
  soundOnIcon: $('soundOnIcon'),
  soundOffIcon: $('soundOffIcon'),
  themeToggleBtn: $('themeToggleBtn'),
  themeSunIcon: $('themeSunIcon'),
  themeMoonIcon: $('themeMoonIcon'),
  toastBanner: $('toastBanner'),

  selectorScreen: $('selectorScreen'),
  quickPlayClassicBtn: $('quickPlayClassicBtn'),
  modeGrid: $('modeGrid'),

  inviteScreen: $('inviteScreen'),
  inviteCodeBadge: $('inviteCodeBadge'),
  inviteNameInput: $('inviteNameInput'),
  inviteJoinBtn: $('inviteJoinBtn'),
  inviteCancelBtn: $('inviteCancelBtn'),

  setupOverlay: $('setupOverlay'),
  setupModeTag: $('setupModeTag'),
  setupModeTitle: $('setupModeTitle'),
  setupModeHint: $('setupModeHint'),
  setupCloseBtn: $('setupCloseBtn'),
  playerNameInput: $('playerNameInput'),
  p2NameGroup: $('p2NameGroup'),
  p2NameInput: $('p2NameInput'),
  gridSizePills: $('gridSizePills'),
  aiDiffGroup: $('aiDiffGroup'),
  aiDiffPills: $('aiDiffPills'),
  onlineControls: $('onlineControls'),
  createRoomBtn: $('createRoomBtn'),
  joinCodeInput: $('joinCodeInput'),
  joinRoomBtn: $('joinRoomBtn'),
  lobbyWaiting: $('lobbyWaiting'),
  lobbyCodeVal: $('lobbyCodeVal'),
  copyInviteBtn: $('copyInviteBtn'),
  inviteFallbackWrap: $('inviteFallbackWrap'),
  inviteFallbackInput: $('inviteFallbackInput'),
  seat0Name: $('seat0Name'),
  seat0Status: $('seat0Status'),
  seat1Name: $('seat1Name'),
  seat1Status: $('seat1Status'),
  readyBtn: $('readyBtn'),
  leaveLobbyBtn: $('leaveLobbyBtn'),
  setupFooter: $('setupFooter'),
  startLocalBtn: $('startLocalBtn'),

  gameScreen: $('gameScreen'),
  p0Card: $('p0Card'),
  p0Avatar: $('p0Avatar'),
  p0Name: $('p0Name'),
  p0Sub: $('p0Sub'),
  p0TurnBadge: $('p0TurnBadge'),
  p1Card: $('p1Card'),
  p1Avatar: $('p1Avatar'),
  p1Name: $('p1Name'),
  p1Sub: $('p1Sub'),
  p1TurnBadge: $('p1TurnBadge'),
  hudModeLabel: $('hudModeLabel'),
  p0Score: $('p0Score'),
  p1Score: $('p1Score'),
  hudTurns: $('hudTurns'),
  hudTimer: $('hudTimer'),
  liveRuleHint: $('liveRuleHint'),
  gameCanvas: $('gameCanvas'),
  floatingHint: $('floatingHint'),
  abilityBar: $('abilityBar'),
  abDoubleCount: $('abDoubleCount'),
  abEmpCount: $('abEmpCount'),
  abBombCount: $('abBombCount'),
  modeStatusBar: $('modeStatusBar'),
  quitMatchBtn: $('quitMatchBtn'),
  restartMatchBtn: $('restartMatchBtn'),

  resultOverlay: $('resultOverlay'),
  resultKicker: $('resultKicker'),
  resultTitle: $('resultTitle'),
  resP0Name: $('resP0Name'),
  resP0Score: $('resP0Score'),
  resP0Meta: $('resP0Meta'),
  resP1Name: $('resP1Name'),
  resP1Score: $('resP1Score'),
  resP1Meta: $('resP1Meta'),
  resultStats: $('resultStats'),
  rematchBtn: $('rematchBtn'),
  resultModesBtn: $('resultModesBtn'),

  statMatches: $('statMatches'),
  statWins: $('statWins'),
  statStreak: $('statStreak'),
};

const sound = new SoundEngine();
const renderer = new BoardRenderer(els.gameCanvas);
const transport = createTransport();

let stats = { matches: 0, wins: 0, streak: 0 };
let selectedModeId = 'classic';
let selectedPlayType = 'ai';
let selectedGridSize = 5;
let selectedAiDiff = 'normal';

let matchState = null;
let localSeat = 0;
let isOnlineMatch = false;
let roomCode = null;
let myReady = false;
let armedAbility = null;
let botTimer = null;
let toastTimer = null;
let resultShown = false;
let lastOpenerEl = null;

function loadPrefs() {
  try {
    const savedStats = JSON.parse(localStorage.getItem('dots-stats') || 'null');
    if (savedStats) stats = savedStats;
    const savedName = localStorage.getItem('dots-name');
    if (savedName) {
      els.playerNameInput.value = savedName;
      els.inviteNameInput.value = savedName;
    } else {
      els.playerNameInput.value = 'Player 1';
      els.inviteNameInput.value = 'Player 2';
    }
  } catch {}
  updateStatsUI();
  updateSoundUI();
  updateThemeUI();
}

function saveStats() {
  try {
    localStorage.setItem('dots-stats', JSON.stringify(stats));
  } catch {}
  updateStatsUI();
}

function updateStatsUI() {
  els.statMatches.textContent = stats.matches;
  els.statWins.textContent = stats.wins;
  els.statStreak.textContent = stats.streak;
}

function updateSoundUI() {
  els.soundOnIcon.classList.toggle('hidden', sound.muted);
  els.soundOffIcon.classList.toggle('hidden', !sound.muted);
  els.soundToggleBtn.setAttribute('aria-label', sound.muted ? 'Unmute sound' : 'Mute sound');
}

function updateThemeUI() {
  const isLight = document.documentElement.dataset.theme === 'light';
  els.themeSunIcon.classList.toggle('hidden', isLight);
  els.themeMoonIcon.classList.toggle('hidden', !isLight);
  els.themeToggleBtn.setAttribute('aria-label', isLight ? 'Switch to dark theme' : 'Switch to light theme');
}

function showToast(msg, ms = 2400) {
  els.toastBanner.textContent = msg;
  els.toastBanner.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toastBanner.classList.add('hidden'), ms);
}

function setStatusPill(status) {
  els.statusPill.classList.remove('hidden', 'status-online', 'status-offline');
  if (status === 'online') {
    els.statusPill.classList.add('status-online');
    els.statusText.textContent = 'Online';
  } else if (status === 'connecting') {
    els.statusText.textContent = 'Connecting';
  } else if (status === 'offline') {
    els.statusPill.classList.add('status-offline');
    els.statusText.textContent = 'Connection lost';
  } else {
    els.statusPill.classList.add('hidden');
  }
}

async function copyInviteLink(code) {
  if (!code) return;
  const link = `${location.origin}${location.pathname}?room=${code}`;
  try {
    if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('no-clipboard');
    await navigator.clipboard.writeText(link);
    els.inviteFallbackWrap.classList.add('hidden');
    showToast(`Invite link copied for room ${code}`);
  } catch {
    els.inviteFallbackInput.value = link;
    els.inviteFallbackWrap.classList.remove('hidden');
    els.inviteFallbackInput.focus();
    els.inviteFallbackInput.select();
    showToast('Copy the invite link manually below');
  }
}

function renderModeCards() {
  els.modeGrid.innerHTML = '';
  for (const mode of MODES) {
    const card = document.createElement('article');
    card.className = 'mode-card';
    card.dataset.mode = mode.id;
    card.style.setProperty('--mode-accent', mode.accent);
    const label = mode.id === 'classic' ? 'Play Classic' : `Play ${mode.name.replace(/\b\w+/g, (w) => w[0] + w.slice(1).toLowerCase())}`;
    card.innerHTML = `
      <div class="mode-card-head">
        <h2 class="mode-title">${mode.name}</h2>
        <span class="mode-tag">${mode.tag}</span>
      </div>
      <div class="mode-diorama" aria-hidden="true">${MODE_DIORAMAS[mode.id] || ''}</div>
      <p class="mode-hint">${MODE_HINTS[mode.id] || mode.tagline}</p>
      <button class="mode-cta" type="button" data-mode="${mode.id}">${label}</button>
    `;
    const btn = card.querySelector('.mode-cta');
    btn.addEventListener('click', () => openSetupModal(mode.id, btn));
    els.modeGrid.appendChild(card);
  }
}

function showScreen(name) {
  els.selectorScreen.classList.toggle('hidden', name !== 'selector');
  els.inviteScreen.classList.toggle('hidden', name !== 'invite');
  els.gameScreen.classList.toggle('hidden', name !== 'game');
  if (name === 'game') {
    renderer.start();
    renderer.resize();
  } else {
    renderer.stop();
  }
}

function openSetupModal(modeId, opener = null) {
  sound.unlock();
  lastOpenerEl = opener;
  selectedModeId = modeId;
  const mode = MODE_MAP[modeId];
  selectedGridSize = mode.defaultGrid;
  els.setupModeTag.textContent = mode.tag;
  els.setupModeTag.style.color = mode.accent;
  els.setupModeTitle.textContent = mode.name;
  els.setupModeHint.textContent = MODE_HINTS[modeId] || '';

  els.gridSizePills.innerHTML = '';
  for (const opt of mode.gridOptions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pill-btn${opt.value === selectedGridSize ? ' active' : ''}`;
    btn.textContent = opt.label;
    btn.addEventListener('click', () => {
      selectedGridSize = opt.value;
      els.gridSizePills.querySelectorAll('.pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
    });
    els.gridSizePills.appendChild(btn);
  }

  els.inviteFallbackWrap.classList.add('hidden');
  updateSetupTabs();
  els.lobbyWaiting.classList.toggle('hidden', !roomCode);
  els.setupOverlay.classList.remove('hidden');
  els.setupCloseBtn.focus();
}

function updateSetupTabs() {
  document.querySelectorAll('.tab-btn').forEach((t) => {
    t.classList.toggle('active', t.dataset.play === selectedPlayType);
  });
  els.p2NameGroup.classList.toggle('hidden', selectedPlayType !== 'local');
  els.aiDiffGroup.classList.toggle('hidden', selectedPlayType !== 'ai');
  els.onlineControls.classList.toggle('hidden', selectedPlayType !== 'online' || Boolean(roomCode));
  els.setupFooter.classList.toggle('hidden', selectedPlayType === 'online');
}

function closeSetupModal() {
  els.setupOverlay.classList.add('hidden');
  if (lastOpenerEl && typeof lastOpenerEl.focus === 'function') {
    lastOpenerEl.focus();
    lastOpenerEl = null;
  }
}

function leaveOnlineRoom() {
  if (isOnlineMatch || roomCode) {
    transport.send({ type: 'leave_room' });
  }
  roomCode = null;
  isOnlineMatch = false;
  myReady = false;
  els.roomBadgeBtn.classList.add('hidden');
  els.lobbyWaiting.classList.add('hidden');
  els.inviteFallbackWrap.classList.add('hidden');
  updateSetupTabs();
}

function startLocalOrAiMatch(overrideOpts = null) {
  const modeId = overrideOpts?.mode || selectedModeId;
  const playType = overrideOpts?.playType || selectedPlayType;
  const gridSize = overrideOpts?.gridSize || selectedGridSize;
  const aiDiff = overrideOpts?.aiDiff || selectedAiDiff;

  const p1Name = sanitizeName(els.playerNameInput.value || 'Player 1');
  try { localStorage.setItem('dots-name', p1Name); } catch {}
  const p2Name =
    playType === 'ai'
      ? `Bot (${aiDiff[0].toUpperCase()}${aiDiff.slice(1)})`
      : sanitizeName(els.p2NameInput.value || 'Player 2');

  selectedModeId = modeId;
  selectedPlayType = playType;
  selectedGridSize = gridSize;
  selectedAiDiff = aiDiff;

  isOnlineMatch = false;
  roomCode = null;
  els.roomBadgeBtn.classList.add('hidden');
  localSeat = playType === 'local' ? null : 0;
  armedAbility = null;
  resultShown = false;
  renderer.lastMoveEdgeId = null;

  matchState = createMatchState({
    mode: modeId,
    gridSize,
    timerSec: 0,
    players: [
      { id: 'local_0', name: p1Name, isBot: false },
      { id: 'local_1', name: p2Name, isBot: playType === 'ai' },
    ],
  });

  els.setupOverlay.classList.add('hidden');
  els.resultOverlay.classList.add('hidden');
  showScreen('game');
  syncGameUI();
  maybeTriggerBotTurn();
}

function isMyTurn() {
  if (!matchState || matchState.status !== 'playing') return false;
  if (localSeat === null) return true;
  return matchState.turn === localSeat;
}

function playEventSfx(events = []) {
  for (const ev of events) {
    if (ev.type === 'draw_edge') sound.drawEdge();
    else if (ev.type === 'shield_crack') sound.shieldCrack();
    else if (ev.type === 'cell_claim') sound.claimBox(matchState?.players[ev.seat]?.chainStreak || 1);
    else if (ev.type === 'bomb_blast' || ev.type === 'bomb_line') sound.bombBlast();
    else if (ev.type === 'emp_cut') sound.empCut();
    else if (ev.type === 'laser_fire') sound.laserFire();
    else if (ev.type === 'collapse_pop') sound.collapseDrop();
    else if (ev.type === 'portal_jump') sound.portalJump();
  }
}

function handleMoveResult(nextState, events = []) {
  matchState = nextState;
  armedAbility = null;
  renderer.setState(matchState, null);
  renderer.triggerEvents(events);
  playEventSfx(events);

  for (const ev of events) {
    if (ev.type === 'shield_crack') {
      const who = matchState.players[ev.seat]?.isBot ? 'Bot' : matchState.players[ev.seat]?.name || 'Player';
      showToast(`${who} cracked a shield edge`, 1800);
    } else if (ev.type === 'emp_cut') {
      const who = matchState.players[ev.seat]?.isBot ? 'Bot' : matchState.players[ev.seat]?.name || 'Player';
      showToast(`${who} used EMP Cut`, 1800);
    } else if (ev.type === 'bomb_blast') {
      showToast('Bomb detonated — neighbor lines shattered', 2000);
    }
  }

  syncGameUI();

  if (matchState.status === 'finished' && !resultShown) {
    resultShown = true;
    showResultModal();
  } else if (!isOnlineMatch) {
    maybeTriggerBotTurn();
  }
}

function submitMove(edgeId, abilityId = null) {
  if (!isMyTurn()) return;
  const geom = buildGeometry(matchState.mode, matchState.gridSize);

  if (abilityId && !isLegalAbilityTarget(matchState, geom, matchState.turn, abilityId, edgeId)) {
    showToast(abilityId === 'empCut' ? 'Pick an unlocked opponent edge' : 'Pick an unclaimed edge');
    return;
  }

  if (isOnlineMatch) {
    transport.send({
      type: abilityId ? 'use_ability' : 'draw_edge',
      edgeId,
      abilityId,
    });
    armedAbility = null;
    renderer.setState(matchState, null);
    syncAbilityBar();
    return;
  }

  const res = applyMove(matchState, { seat: matchState.turn, edgeId, abilityId });
  if (res.error) {
    showToast(res.error);
    return;
  }
  handleMoveResult(res.state, res.events);
}

function maybeTriggerBotTurn() {
  clearTimeout(botTimer);
  if (!matchState || matchState.status !== 'playing' || isOnlineMatch) return;
  const activePlayer = matchState.players[matchState.turn];
  if (!activePlayer || !activePlayer.isBot) return;

  botTimer = setTimeout(() => {
    if (!matchState || matchState.status !== 'playing') return;
    const move = chooseBotMove(matchState, selectedAiDiff);
    if (!move) return;
    const res = applyMove(matchState, move);
    if (!res.error) handleMoveResult(res.state, res.events);
  }, 500);
}

function syncGameUI() {
  if (!matchState) return;
  const mode = MODE_MAP[matchState.mode];
  els.hudModeLabel.textContent = mode ? mode.name : matchState.mode;
  els.hudModeLabel.style.color = mode?.accent || 'var(--orange)';
  els.liveRuleHint.textContent = MODE_HINTS[matchState.mode] || '';

  const p0 = matchState.players[0];
  const p1 = matchState.players[1];

  els.p0Avatar.textContent = 'P1';
  els.p0Name.textContent = p0.name;
  els.p0Sub.textContent = `${p0.boxes} ${p0.boxes === 1 ? 'box' : 'boxes'}`;
  els.p0Score.textContent = p0.score;

  els.p1Avatar.textContent = p1.isBot ? 'AI' : 'P2';
  els.p1Name.textContent = p1.name;
  els.p1Sub.textContent = `${p1.boxes} ${p1.boxes === 1 ? 'box' : 'boxes'}`;
  els.p1Score.textContent = p1.score;

  els.hudTurns.textContent = `Turn ${matchState.turnNumber}`;
  if (!isMyTurn()) {
    els.floatingHint.classList.add('hidden');
    renderer.hoveredEdgeId = null;
  }

  const extraReason = matchState.lastAction?.events?.some((e) => e.type === 'extra_turn' && e.seat === matchState.turn);
  els.p0Card.classList.toggle('active-turn', matchState.turn === 0 && matchState.status === 'playing');
  els.p1Card.classList.toggle('active-turn', matchState.turn === 1 && matchState.status === 'playing');

  if (matchState.turn === 0) {
    els.p0TurnBadge.className = 'turn-badge';
    els.p0TurnBadge.textContent = extraReason
      ? 'Extra turn'
      : localSeat === 0 || localSeat === null
        ? 'Your turn'
        : 'Opponent turn';
    els.p1TurnBadge.className = 'turn-badge waiting';
    els.p1TurnBadge.textContent = 'Waiting';
  } else {
    els.p1TurnBadge.className = 'turn-badge';
    els.p1TurnBadge.textContent = extraReason
      ? 'Extra turn'
      : p1.isBot
        ? 'Bot thinking'
        : localSeat === 1 || localSeat === null
          ? 'Your turn'
          : 'Opponent turn';
    els.p0TurnBadge.className = 'turn-badge waiting';
    els.p0TurnBadge.textContent = 'Waiting';
  }

  const showAbilities = matchState.mode === 'power_grid';
  els.abilityBar.classList.toggle('hidden', !showAbilities);
  if (showAbilities) syncAbilityBar();

  if (matchState.mode === 'grid_collapse') {
    els.modeStatusBar.classList.remove('hidden');
    els.modeStatusBar.textContent = matchState.refillRemaining > 0
      ? `Refill deck: ${matchState.refillRemaining} rows left`
      : 'Board shrinking — finish remaining edges';
  } else if (matchState.mode === 'hexa_link') {
    const portalsLeft = (matchState.portalPairs || []).filter((p) => !p.used).length;
    els.modeStatusBar.classList.remove('hidden');
    els.modeStatusBar.textContent = `Teleport pairs left: ${portalsLeft}`;
  } else if (matchState.mode === 'laser_duel') {
    els.modeStatusBar.classList.remove('hidden');
    els.modeStatusBar.textContent = 'Completed boxes fire cross-lasers';
  } else {
    els.modeStatusBar.classList.add('hidden');
  }

  renderer.setState(matchState, armedAbility);
  updateTimerUI();
}

function syncAbilityBar() {
  if (!matchState || matchState.mode !== 'power_grid') return;
  const seat = localSeat === null ? matchState.turn : localSeat;
  const player = matchState.players[seat];
  if (!player) return;
  els.abDoubleCount.textContent = player.abilities.doubleDraw;
  els.abEmpCount.textContent = player.abilities.empCut;
  els.abBombCount.textContent = player.abilities.bombLine;

  const canAct = isMyTurn();
  els.abilityBar.querySelectorAll('.ability-btn').forEach((btn) => {
    const id = btn.dataset.ability;
    const count = player.abilities[id] || 0;
    btn.disabled = !canAct || count <= 0;
    btn.classList.toggle('armed', armedAbility === id);
  });
}

function armAbility(abilityId) {
  if (!matchState || matchState.mode !== 'power_grid' || !isMyTurn()) return;
  const player = matchState.players[matchState.turn];
  if (!player || player.abilities[abilityId] <= 0) return;
  armedAbility = armedAbility === abilityId ? null : abilityId;
  renderer.setState(matchState, armedAbility);
  syncAbilityBar();
  if (armedAbility) {
    showToast(
      armedAbility === 'empCut'
        ? 'EMP Cut armed — select an opponent edge'
        : armedAbility === 'doubleDraw'
          ? 'Double Draw armed — draw 2 edges'
          : 'Bomb Line armed — place edge to clear neighbors'
    );
  }
}

function updateTimerUI() {
  if (!matchState || !matchState.turnDeadline) {
    els.hudTimer.textContent = '';
    els.hudTimer.classList.remove('low');
    return;
  }
  const secs = Math.max(0, Math.ceil((matchState.turnDeadline - Date.now()) / 1000));
  const mm = Math.floor(secs / 60);
  const ss = String(secs % 60).padStart(2, '0');
  els.hudTimer.textContent = `${mm}:${ss}`;
  els.hudTimer.classList.toggle('low', secs <= 8);
}

function showResultModal() {
  const p0 = matchState.players[0];
  const p1 = matchState.players[1];
  const isDraw = matchState.winner === 'draw';
  const mySeat = localSeat === null ? 0 : localSeat;
  const iWon = !isDraw && matchState.winner === mySeat;

  els.resultKicker.textContent = matchState.winReason === 'forfeit' ? 'Opponent left' : 'Match complete';
  els.resultTitle.textContent = isDraw
    ? 'Draw'
    : localSeat === null
      ? `${matchState.players[matchState.winner].name} wins`
      : iWon
        ? 'Victory'
        : 'Defeat';
  els.resultTitle.style.color = isDraw ? 'var(--amber)' : iWon ? 'var(--green)' : 'var(--orange)';

  els.resP0Name.textContent = p0.name;
  els.resP0Score.textContent = p0.score;
  els.resP0Meta.textContent = `${p0.boxes} boxes · max chain ${p0.maxChain}`;
  els.resP1Name.textContent = p1.name;
  els.resP1Score.textContent = p1.score;
  els.resP1Meta.textContent = `${p1.boxes} boxes · max chain ${p1.maxChain}`;
  els.resultStats.textContent = `Played ${matchState.turnNumber} turns in ${MODE_MAP[matchState.mode]?.name || matchState.mode}.`;

  stats.matches += 1;
  if (localSeat !== null) {
    if (iWon) {
      stats.wins += 1;
      stats.streak += 1;
    } else if (!isDraw) {
      stats.streak = 0;
    }
  }
  saveStats();

  sound.matchEnd(isDraw || iWon);
  els.resultOverlay.classList.remove('hidden');
  els.rematchBtn.focus();
}

function syncLobbyUI(room) {
  roomCode = room.code;
  els.roomBadgeBtn.classList.remove('hidden');
  els.roomCodeText.textContent = room.code;
  els.lobbyCodeVal.textContent = room.code;
  els.onlineControls.classList.add('hidden');
  els.lobbyWaiting.classList.remove('hidden');

  const s0 = room.seats[0];
  const s1 = room.seats[1];
  els.seat0Name.textContent = s0 ? s0.name : 'Waiting for player';
  els.seat0Status.textContent = s0 ? (s0.ready ? 'Ready' : s0.connected ? 'In lobby' : 'Disconnected') : '—';
  els.seat1Name.textContent = s1 ? s1.name : 'Waiting for player';
  els.seat1Status.textContent = s1 ? (s1.ready ? 'Ready' : s1.connected ? 'In lobby' : 'Disconnected') : 'Share room code';

  els.readyBtn.textContent = myReady ? 'Waiting for player' : 'Ready';
  els.readyBtn.disabled = myReady || !s1;
}

// Transport wiring
transport.on('status', (s) => setStatusPill(s));
transport.on('message', (msg) => {
  if (msg.type === 'error') {
    els.joinRoomBtn.disabled = false;
    els.joinRoomBtn.textContent = 'Join';
    showToast(msg.message || 'Action failed', 3200);
    return;
  }
  if (msg.type === 'room_closed') {
    els.joinRoomBtn.disabled = false;
    els.joinRoomBtn.textContent = 'Join';
    showToast(msg.message || 'Room closed', 3600);
    leaveOnlineRoom();
    showScreen('selector');
    return;
  }
  if (msg.type === 'joined_room') {
    els.joinRoomBtn.disabled = false;
    els.joinRoomBtn.textContent = 'Join';
    localSeat = msg.seat;
    isOnlineMatch = true;
    myReady = false;
    els.inviteScreen.classList.add('hidden');
    els.setupOverlay.classList.remove('hidden');
    selectedPlayType = 'online';
    updateSetupTabs();
    syncLobbyUI(msg.room);
    return;
  }
  if (msg.type === 'room_snapshot') {
    if (msg.started && msg.room.state) {
      resultShown = false;
      renderer.lastMoveEdgeId = null;
      els.setupOverlay.classList.add('hidden');
      els.resultOverlay.classList.add('hidden');
      matchState = msg.room.state;
      showScreen('game');
      syncGameUI();
    } else {
      syncLobbyUI(msg.room);
      if (msg.room.state && msg.room.state.status === 'finished' && !resultShown) {
        matchState = msg.room.state;
        resultShown = true;
        showResultModal();
      }
    }
    return;
  }
  if (msg.type === 'move_applied') {
    handleMoveResult(msg.room.state, msg.events || []);
  }
});

// Event bindings
els.quickPlayClassicBtn.addEventListener('click', () => {
  startLocalOrAiMatch({ mode: 'classic', playType: 'ai', gridSize: 5, aiDiff: 'normal' });
});

els.homeBtn.addEventListener('click', () => {
  clearTimeout(botTimer);
  els.resultOverlay.classList.add('hidden');
  leaveOnlineRoom();
  showScreen('selector');
});

els.soundToggleBtn.addEventListener('click', () => {
  sound.toggleMute();
  updateSoundUI();
});

els.themeToggleBtn.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('dots-appearance', next); } catch {}
  updateThemeUI();
  renderer.render();
});

els.roomBadgeBtn.addEventListener('click', () => copyInviteLink(roomCode));
els.copyInviteBtn.addEventListener('click', () => copyInviteLink(roomCode));

els.setupCloseBtn.addEventListener('click', closeSetupModal);

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    selectedPlayType = btn.dataset.play;
    updateSetupTabs();
  });
});

els.aiDiffPills.querySelectorAll('.pill-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    selectedAiDiff = btn.dataset.diff;
    els.aiDiffPills.querySelectorAll('.pill-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  });
});

els.startLocalBtn.addEventListener('click', () => startLocalOrAiMatch());

els.createRoomBtn.addEventListener('click', () => {
  const name = sanitizeName(els.playerNameInput.value || 'Player 1');
  try { localStorage.setItem('dots-name', name); } catch {}
  transport.send({ type: 'create_room', name, mode: selectedModeId, gridSize: selectedGridSize, timerSec: 35 });
});

function submitJoinCode() {
  const code = normalizeRoomCode(els.joinCodeInput.value);
  if (code.length < 4) {
    showToast('Enter a valid 5-character room code');
    return;
  }
  const name = sanitizeName(els.playerNameInput.value || 'Player 2');
  try { localStorage.setItem('dots-name', name); } catch {}
  els.joinCodeInput.value = code;
  els.joinRoomBtn.disabled = true;
  els.joinRoomBtn.textContent = 'Joining…';
  showToast(`Connecting to room ${code}…`, 3500);
  transport.send({ type: 'join_room', code, name });
}

els.joinRoomBtn.addEventListener('click', submitJoinCode);
els.joinCodeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    submitJoinCode();
  }
});

els.readyBtn.addEventListener('click', () => {
  myReady = true;
  els.readyBtn.disabled = true;
  els.readyBtn.textContent = 'Waiting for player';
  transport.send({ type: 'set_ready', ready: true });
});

els.leaveLobbyBtn.addEventListener('click', leaveOnlineRoom);

els.inviteJoinBtn.addEventListener('click', () => {
  const code = els.inviteCodeBadge.textContent.trim();
  const name = sanitizeName(els.inviteNameInput.value || 'Player 2');
  transport.send({ type: 'join_room', code, name });
});

els.inviteCancelBtn.addEventListener('click', () => {
  history.replaceState({}, '', location.pathname);
  showScreen('selector');
});

els.abilityBar.querySelectorAll('.ability-btn').forEach((btn) => {
  btn.addEventListener('click', () => armAbility(btn.dataset.ability));
});

els.quitMatchBtn.addEventListener('click', () => {
  clearTimeout(botTimer);
  leaveOnlineRoom();
  showScreen('selector');
});

els.restartMatchBtn.addEventListener('click', () => {
  if (isOnlineMatch) {
    transport.send({ type: 'rematch_request' });
    showToast('Rematch requested');
  } else {
    startLocalOrAiMatch();
  }
});

els.rematchBtn.addEventListener('click', () => {
  if (isOnlineMatch) {
    transport.send({ type: 'rematch_request' });
    showToast('Rematch requested');
  } else {
    startLocalOrAiMatch();
  }
});

els.resultModesBtn.addEventListener('click', () => {
  els.resultOverlay.classList.add('hidden');
  leaveOnlineRoom();
  showScreen('selector');
});

els.gameCanvas.addEventListener('pointermove', (e) => {
  if (!isMyTurn()) {
    renderer.hoveredEdgeId = null;
    els.floatingHint.classList.add('hidden');
    return;
  }
  const edgeId = renderer.pickEdge(e.clientX, e.clientY);
  renderer.hoveredEdgeId = edgeId;
  if (edgeId) {
    els.floatingHint.textContent = armedAbility
      ? `Tap to use ${armedAbility === 'empCut' ? 'EMP Cut' : armedAbility === 'doubleDraw' ? 'Double Draw' : 'Bomb Line'}`
      : 'Tap to draw edge';
    els.floatingHint.classList.remove('hidden');
  } else {
    els.floatingHint.classList.add('hidden');
  }
});

els.gameCanvas.addEventListener('pointerleave', () => {
  renderer.hoveredEdgeId = null;
  els.floatingHint.classList.add('hidden');
});

els.gameCanvas.addEventListener('pointerdown', (e) => {
  if (!isMyTurn()) return;
  sound.unlock();
  const edgeId = renderer.pickEdge(e.clientX, e.clientY);
  if (edgeId) submitMove(edgeId, armedAbility);
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!els.setupOverlay.classList.contains('hidden')) {
      closeSetupModal();
      return;
    }
    if (!els.resultOverlay.classList.contains('hidden')) {
      els.resultOverlay.classList.add('hidden');
      return;
    }
    if (armedAbility) {
      armedAbility = null;
      renderer.setState(matchState, null);
      syncAbilityBar();
      return;
    }
  }
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  const k = e.key.toLowerCase();
  if (k === 'q') armAbility('doubleDraw');
  else if (k === 'w') armAbility('empCut');
  else if (k === 'e') armAbility('bombLine');
});

window.addEventListener('resize', () => renderer.resize());

// Boot
loadPrefs();
renderModeCards();
transport.connect();
setInterval(updateTimerUI, 500);

const urlRoom = new URLSearchParams(location.search).get('room');
if (urlRoom && urlRoom.trim().length >= 4) {
  els.inviteCodeBadge.textContent = urlRoom.trim().toUpperCase();
  showScreen('invite');
} else {
  showScreen('selector');
}
