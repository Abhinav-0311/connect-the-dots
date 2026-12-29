import {
  buildGeometry,
  getPerpendicularAdjacentEdges,
  getEdgesAtDot,
} from './boardMath.js';
import {
  PLAYER_COLORS,
  DEFAULT_TURN_TIMER_SEC,
  COLLAPSE_REFILL_LIMIT,
  getPlayerInitial,
} from './constants.js';

// Simple deterministic Mulberry32 PRNG for reproducible board setups and synced events.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

export function createMatchState(options = {}) {
  const mode = options.mode || 'classic';
  const gridSize =
    mode === 'hexa_link'
      ? Number(options.gridSize) === 3
        ? 3
        : 2
      : Number(options.gridSize) === 6
        ? 6
        : 5;
  const seed = Number.isFinite(options.seed)
    ? options.seed >>> 0
    : Math.floor(Math.random() * 0xffffffff);
  const rng = mulberry32(seed);
  const timerSec = Number.isFinite(options.timerSec) ? options.timerSec : DEFAULT_TURN_TIMER_SEC;
  const geom = buildGeometry(mode, gridSize);

  const p0Name = options.players?.[0]?.name || 'PLAYER 1';
  const p1Name = options.players?.[1]?.name || 'PLAYER 2';
  const players = [
    {
      id: options.players?.[0]?.id || 'p0',
      name: p0Name,
      initial: getPlayerInitial(p0Name, 0),
      seat: 0,
      color: PLAYER_COLORS[0].hex,
      score: 0,
      boxes: 0,
      bonusPoints: 0,
      chainStreak: 0,
      maxChain: 0,
      connected: true,
      ready: true,
      isBot: Boolean(options.players?.[0]?.isBot),
      abilities:
        mode === 'power_grid'
          ? { doubleDraw: 1, empCut: 1, bombLine: 1 }
          : { doubleDraw: 0, empCut: 0, bombLine: 0 },
    },
    {
      id: options.players?.[1]?.id || 'p1',
      name: p1Name,
      initial: getPlayerInitial(p1Name, 1),
      seat: 1,
      color: PLAYER_COLORS[1].hex,
      score: 0,
      boxes: 0,
      bonusPoints: 0,
      chainStreak: 0,
      maxChain: 0,
      connected: true,
      ready: true,
      isBot: Boolean(options.players?.[1]?.isBot),
      abilities:
        mode === 'power_grid'
          ? { doubleDraw: 1, empCut: 1, bombLine: 1 }
          : { doubleDraw: 0, empCut: 0, bombLine: 0 },
    },
  ];

  const edges = {};
  for (const e of geom.edges) {
    edges[e.id] = {
      owner: null,
      shield: 0,
      locked: false,
      wild: false,
      collapsed: false,
    };
  }

  const cells = {};
  for (const c of geom.cells) {
    cells[c.id] = {
      owner: null,
      type: 'normal', // normal | bomb | x2
      value: 1,
      collapsed: false,
    };
  }

  const portalPairs = [];

  if (mode === 'power_grid') {
    const n = geom.size;
    // Symmetrical x2 multiplier boxes
    const x2Candidates = [];
    const bombCandidates = [];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const mr = n - 1 - r;
        const mc = n - 1 - c;
        if (r === mr && c === mc) continue;
        if (r < mr || (r === mr && c < mc)) {
          const distCenter = Math.hypot(r - (n - 1) / 2, c - (n - 1) / 2);
          if (distCenter <= n * 0.45) {
            x2Candidates.push([`b:${r}:${c}`, `b:${mr}:${mc}`]);
          } else {
            bombCandidates.push([`b:${r}:${c}`, `b:${mr}:${mc}`]);
          }
        }
      }
    }
    // Always put one x2 near center and mirror another pair
    if (x2Candidates.length > 0) {
      const pick = x2Candidates[Math.floor(rng() * x2Candidates.length)];
      for (const id of pick) {
        cells[id].type = 'x2';
        cells[id].value = 2;
      }
    }
    if (n % 2 === 1) {
      const mid = (n - 1) / 2;
      const midId = `b:${mid}:${mid}`;
      if (cells[midId]) {
        cells[midId].type = rng() > 0.45 ? 'x2' : 'bomb';
        cells[midId].value = cells[midId].type === 'x2' ? 2 : 1;
      }
    }
    // Add 1 mirrored bomb pair
    const availableBombs = bombCandidates.filter(([a, b]) => cells[a].type === 'normal' && cells[b].type === 'normal');
    if (availableBombs.length > 0) {
      const pick = availableBombs[Math.floor(rng() * availableBombs.length)];
      for (const id of pick) {
        cells[id].type = 'bomb';
        cells[id].value = 1;
      }
    } else if (x2Candidates.length > 1) {
      const alt = x2Candidates.find(([a]) => cells[a].type === 'normal');
      if (alt) {
        for (const id of alt) cells[id].type = 'bomb';
      }
    }

    // Symmetrical shielded edges (4 edges)
    const interiorEdges = geom.edges.filter((e) => e.cells.length === 2);
    let shieldsPlaced = 0;
    const shuffled = [...interiorEdges].sort(() => rng() - 0.5);
    for (const e of shuffled) {
      if (shieldsPlaced >= 4) break;
      const mirrorId =
        e.orientation === 'h'
          ? `h:${n - e.r}:${n - 1 - e.c}`
          : `v:${n - 1 - e.r}:${n - e.c}`;
      if (edges[e.id].shield === 0 && edges[mirrorId] && edges[mirrorId].shield === 0 && e.id !== mirrorId) {
        edges[e.id].shield = 1;
        edges[mirrorId].shield = 1;
        shieldsPlaced += 2;
      }
    }
  } else if (mode === 'hexa_link') {
    // Mark outer perimeter edges as wild corner edges for visual flair / anchor lines
    for (const e of geom.edges) {
      if (e.cells.length === 1) {
        const d1Edges = getEdgesAtDot(geom, e.d1).length;
        const d2Edges = getEdgesAtDot(geom, e.d2).length;
        if (d1Edges === 2 || d2Edges === 2) {
          edges[e.id].wild = true;
        }
      }
    }
    // Create 2 opposite teleport dot pairs on inner ring
    const sortedDots = [...geom.dots].sort((a, b) => Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x));
    const innerDots = sortedDots.filter((d) => getEdgesAtDot(geom, d.id).length >= 3);
    if (innerDots.length >= 6) {
      const step = Math.floor(innerDots.length / 4);
      const a1 = innerDots[0];
      const a2 = innerDots[Math.floor(innerDots.length / 2)];
      const b1 = innerDots[step];
      const b2 = innerDots[(step + Math.floor(innerDots.length / 2)) % innerDots.length];
      portalPairs.push(
        { id: 'A', color: '#A855F7', dots: [a1.id, a2.id], used: false },
        { id: 'B', color: '#22C55E', dots: [b1.id, b2.id], used: false }
      );
    }
    // Place 1 central x2 hex
    if (cells['hx:0:0']) {
      cells['hx:0:0'].type = 'x2';
      cells['hx:0:0'].value = 2;
    }
  } else if (mode === 'grid_collapse') {
    const n = geom.size;
    // Start with 2 surprise x2 nodes and 1 bomb node
    const center = Math.floor(n / 2);
    if (cells[`b:${center}:${center}`]) {
      cells[`b:${center}:${center}`].type = 'x2';
      cells[`b:${center}:${center}`].value = 2;
    }
    if (cells[`b:${n - 1}:${0}`]) {
      cells[`b:${n - 1}:${0}`].type = 'bomb';
    }
    if (cells[`b:${n - 1}:${n - 1}`]) {
      cells[`b:${n - 1}:${n - 1}`].type = 'x2';
      cells[`b:${n - 1}:${n - 1}`].value = 2;
    }
  } else if (mode === 'laser_duel') {
    // Center cell gets x2 bonus emitter
    const mid = Math.floor(geom.size / 2);
    if (cells[`b:${mid}:${mid}`]) {
      cells[`b:${mid}:${mid}`].type = 'x2';
      cells[`b:${mid}:${mid}`].value = 2;
    }
  }

  return {
    roomCode: options.roomCode || 'LOCAL',
    mode,
    gridSize,
    seed,
    rngState: Math.floor(rng() * 0xffffffff),
    status: options.status || 'playing',
    turn: options.firstTurn === 1 ? 1 : 0,
    turnNumber: 1,
    timerSec,
    turnDeadline: timerSec > 0 ? Date.now() + timerSec * 1000 : null,
    players,
    edges,
    cells,
    portalPairs,
    activeAbility: null,
    doubleDrawRemaining: 0,
    refillRemaining: mode === 'grid_collapse' ? COLLAPSE_REFILL_LIMIT : 0,
    shrinkLevel: 0,
    lastAction: null,
    winner: null,
    winReason: null,
  };
}

function nextRand(state) {
  let a = (state.rngState || 123456789) >>> 0;
  a |= 0;
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  state.rngState = a >>> 0;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function getEdgeState(state, edgeId) {
  return state.edges[edgeId] || null;
}

export function isCellComplete(state, geom, cellId) {
  const cell = state.cells[cellId];
  const cellGeom = geom.cellMap[cellId];
  if (!cell || !cellGeom || cell.collapsed) return false;
  return cellGeom.edgeIds.every((eid) => {
    const es = state.edges[eid];
    return es && es.owner !== null;
  });
}

export function countUnclaimedEdges(state, geom) {
  let count = 0;
  for (const e of geom.edges) {
    const es = state.edges[e.id];
    if (es && !es.collapsed && es.owner === null) count++;
  }
  return count;
}

export function isLegalAbilityTarget(state, geom, seat, abilityId, targetId) {
  if (state.status !== 'playing' || state.turn !== seat) return false;
  const player = state.players[seat];
  if (!player || !player.abilities || player.abilities[abilityId] <= 0) return false;
  const es = state.edges[targetId];
  if (!es || es.collapsed) return false;

  if (abilityId === 'doubleDraw') {
    return es.owner === null;
  }
  if (abilityId === 'bombLine') {
    return es.owner === null;
  }
  if (abilityId === 'empCut') {
    const other = 1 - seat;
    return es.owner === other && !es.locked;
  }
  return false;
}

export function getLegalEdges(state, geom, seat = state.turn, abilityId = null) {
  if (abilityId) {
    return geom.edges
      .map((e) => e.id)
      .filter((eid) => isLegalAbilityTarget(state, geom, seat, abilityId, eid));
  }
  return geom.edges
    .map((e) => e.id)
    .filter((eid) => {
      const es = state.edges[eid];
      return es && !es.collapsed && es.owner === null;
    });
}

export function getCompletableCellsForEdge(state, geom, edgeId) {
  const edge = geom.edgeMap[edgeId];
  if (!edge) return [];
  const es = state.edges[edgeId];
  if (!es || es.owner !== null || es.shield > 0) return [];
  const completed = [];
  for (const cid of edge.cells) {
    const cell = state.cells[cid];
    if (!cell || cell.owner !== null || cell.collapsed) continue;
    const cg = geom.cellMap[cid];
    const remaining = cg.edgeIds.filter((id) => id !== edgeId && state.edges[id]?.owner === null);
    if (remaining.length === 0) completed.push(cid);
  }
  return completed;
}

function finalizeIfMatchOver(state, geom, events) {
  const remaining = countUnclaimedEdges(state, geom);
  const openCells = Object.values(state.cells).filter((c) => !c.collapsed && c.owner === null).length;
  const shouldEnd =
    remaining === 0 ||
    (state.mode !== 'grid_collapse' && openCells === 0);

  if (!shouldEnd) return false;

  state.status = 'finished';
  state.activeAbility = null;
  state.doubleDrawRemaining = 0;
  state.turnDeadline = null;

  const s0 = state.players[0].score;
  const s1 = state.players[1].score;
  if (s0 > s1) {
    state.winner = 0;
    state.winReason = 'score';
  } else if (s1 > s0) {
    state.winner = 1;
    state.winReason = 'score';
  } else {
    state.winner = 'draw';
    state.winReason = 'tie';
  }
  events.push({ type: 'match_end', winner: state.winner, scores: [s0, s1] });
  return true;
}

function triggerLaserCascade(state, geom, originCellId, seat, events, depth = 0) {
  if (depth >= 3) return 0;
  const origin = geom.cellMap[originCellId];
  if (!origin) return 0;

  let bonusClaims = 0;
  const r = origin.r;
  const c = origin.c;
  const n = geom.size;
  const directions = [
    { dr: 0, dc: -1, edgeType: 'v', beamDir: 'left' },
    { dr: 0, dc: 1, edgeType: 'v', beamDir: 'right' },
    { dr: -1, dc: 0, edgeType: 'h', beamDir: 'up' },
    { dr: 1, dc: 0, edgeType: 'h', beamDir: 'down' },
  ];

  const beams = [];
  const newlyCompleted = [];

  for (const dir of directions) {
    let cr = r + dir.dr;
    let cc = c + dir.dc;
    let hitEdge = null;
    let hitAction = null;

    // Step along axis, locking friendly edges and capturing/hijacking first eligible target
    while (cr >= 0 && cr < n && cc >= 0 && cc < n) {
      let edgeId;
      if (dir.beamDir === 'left') edgeId = `v:${cr}:${cc + 1}`;
      else if (dir.beamDir === 'right') edgeId = `v:${cr}:${cc}`;
      else if (dir.beamDir === 'up') edgeId = `h:${cr + 1}:${cc}`;
      else edgeId = `h:${cr}:${cc}`;

      const es = state.edges[edgeId];
      if (!es || es.collapsed) break;

      if (es.owner === seat) {
        if (!es.locked) {
          es.locked = true;
          events.push({ type: 'edge_lock', edgeId, seat });
        }
      } else if (es.owner === null) {
        es.owner = seat;
        es.locked = true;
        hitEdge = edgeId;
        hitAction = 'capture';
        events.push({ type: 'laser_capture', edgeId, seat });
        // Check if this completed a new box
        for (const adjCid of geom.edgeMap[edgeId].cells) {
          const ac = state.cells[adjCid];
          if (ac && ac.owner === null && isCellComplete(state, geom, adjCid)) {
            ac.owner = seat;
            const pts = ac.value || 1;
            state.players[seat].score += pts;
            state.players[seat].boxes += 1;
            bonusClaims++;
            newlyCompleted.push(adjCid);
            events.push({ type: 'cell_claim', cellId: adjCid, seat, value: pts, source: 'laser' });
          }
        }
        break;
      } else if (es.owner === 1 - seat && !es.locked) {
        // Beam hijack if at least one adjacent cell is still unclaimed
        const canHijack = geom.edgeMap[edgeId].cells.some((cid) => state.cells[cid]?.owner === null);
        if (canHijack) {
          es.owner = seat;
          es.locked = true;
          hitEdge = edgeId;
          hitAction = 'hijack';
          events.push({ type: 'laser_hijack', edgeId, seat });
          for (const adjCid of geom.edgeMap[edgeId].cells) {
            const ac = state.cells[adjCid];
            if (ac && ac.owner === null && isCellComplete(state, geom, adjCid)) {
              ac.owner = seat;
              const pts = ac.value || 1;
              state.players[seat].score += pts;
              state.players[seat].boxes += 1;
              bonusClaims++;
              newlyCompleted.push(adjCid);
              events.push({ type: 'cell_claim', cellId: adjCid, seat, value: pts, source: 'laser' });
            }
          }
          break;
        }
      }

      cr += dir.dr;
      cc += dir.dc;
    }

    const endR = Math.max(0, Math.min(n - 1, cr));
    const endC = Math.max(0, Math.min(n - 1, cc));
    beams.push({
      fromCell: originCellId,
      toX: endC + 0.5,
      toY: endR + 0.5,
      dir: dir.beamDir,
      hitEdge,
      hitAction,
    });
  }

  events.push({ type: 'laser_fire', cellId: originCellId, seat, beams });

  for (const nextCid of newlyCompleted) {
    bonusClaims += triggerLaserCascade(state, geom, nextCid, seat, events, depth + 1);
  }
  return bonusClaims;
}

function triggerBombBox(state, geom, cellId, seat, events) {
  const cg = geom.cellMap[cellId];
  if (!cg) return;
  const shattered = [];
  // Gather adjacent perpendicular edges around the bomb box
  const candidates = new Set();
  for (const eid of cg.edgeIds) {
    for (const adj of getPerpendicularAdjacentEdges(geom, eid)) {
      if (!cg.edgeIds.includes(adj)) candidates.add(adj);
    }
  }
  const pool = [...candidates].filter((eid) => {
    const es = state.edges[eid];
    return es && !es.collapsed && !es.locked && es.owner !== null;
  });
  // Shuffle deterministically
  pool.sort(() => nextRand(state) - 0.5);
  const toShatter = pool.slice(0, 3);
  for (const eid of toShatter) {
    state.edges[eid].owner = null;
    state.edges[eid].shield = 0;
    shattered.push(eid);
  }
  events.push({ type: 'bomb_blast', cellId, seat, shatteredEdges: shattered });
}

function triggerGridCollapse(state, geom, poppedCells, seat, events) {
  const n = geom.size;
  const colsTouched = new Set(poppedCells.map((cid) => geom.cellMap[cid].c));

  for (const col of colsTouched) {
    // Find popped rows in this column (bottom-up)
    const poppedRows = poppedCells
      .filter((cid) => geom.cellMap[cid].c === col)
      .map((cid) => geom.cellMap[cid].r)
      .sort((a, b) => b - a);

    for (const targetRow of poppedRows) {
      // Shift cell metadata downward in this column
      for (let r = targetRow; r > 0; r--) {
        const dstId = `b:${r}:${col}`;
        const srcId = `b:${r - 1}:${col}`;
        state.cells[dstId] = { ...state.cells[srcId] };
        // Keep horizontal edge colors shifting cleanly with the falling cell
        const dstTop = `h:${r}:${col}`;
        const srcTop = `h:${r - 1}:${col}`;
        if (state.edges[dstTop] && state.edges[srcTop]) {
          state.edges[dstTop].owner = state.edges[srcTop].owner;
        }
      }

      // Top cell: refill from deck with surprise node or reset blank
      const topId = `b:0:${col}`;
      if (state.refillRemaining > 0) {
        state.refillRemaining -= 1;
        const roll = nextRand(state);
        const type = roll < 0.25 ? 'x2' : roll < 0.42 ? 'bomb' : 'normal';
        state.cells[topId] = {
          owner: null,
          type,
          value: type === 'x2' ? 2 : 1,
          collapsed: false,
        };
        // Clear top horizontal edge so new box is fresh
        state.edges[`h:0:${col}`].owner = null;
        state.edges[`h:1:${col}`].owner = null;
        events.push({ type: 'collapse_drop', col, row: targetRow, spawnedType: type });
      } else {
        // Sudden-death shrink: clear owner so it can't be scored again, mark collapsed
        state.cells[topId] = { owner: null, type: 'normal', value: 1, collapsed: true };
        events.push({ type: 'collapse_shrink', col, cellId: topId });
      }
    }
  }
}

/**
 * Applies a player action (edge draw or ability) to a state copy and returns { state, events, error }.
 */
export function applyMove(currentState, action) {
  const state = cloneState(currentState);
  const geom = buildGeometry(state.mode, state.gridSize);
  const events = [];

  if (state.status !== 'playing') {
    return { error: 'Match is not active', state: currentState, events };
  }

  const seat = action.seat !== undefined ? action.seat : state.turn;
  if (seat !== state.turn) {
    return { error: 'Not your turn', state: currentState, events };
  }

  const player = state.players[seat];
  const abilityId = action.abilityId || null;
  const edgeId = action.edgeId || action.targetId;

  if (!edgeId || !state.edges[edgeId] || !geom.edgeMap[edgeId]) {
    return { error: 'Invalid edge', state: currentState, events };
  }

  const edgeState = state.edges[edgeId];
  if (edgeState.collapsed) {
    return { error: 'Edge is collapsed', state: currentState, events };
  }

  // ---- ABILITY: EMP CUT ----
  if (abilityId === 'empCut') {
    if (!isLegalAbilityTarget(state, geom, seat, 'empCut', edgeId)) {
      return { error: 'Invalid EMP target', state: currentState, events };
    }
    player.abilities.empCut -= 1;
    edgeState.owner = null;
    edgeState.shield = 0;
    events.push({ type: 'emp_cut', edgeId, seat });
    state.activeAbility = null;
    state.turnNumber += 1;
    state.turn = 1 - seat;
    player.chainStreak = 0;
    state.turnDeadline = state.timerSec > 0 ? Date.now() + state.timerSec * 1000 : null;
    state.lastAction = { seat, abilityId: 'empCut', edgeId, events };
    return { state, events };
  }

  // ---- ABILITY: DOUBLE DRAW (activate + place 1st edge) ----
  if (abilityId === 'doubleDraw') {
    if (player.abilities.doubleDraw <= 0) {
      return { error: 'Double Draw already used', state: currentState, events };
    }
    player.abilities.doubleDraw -= 1;
    state.doubleDrawRemaining = 2;
    events.push({ type: 'ability_activated', abilityId: 'doubleDraw', seat });
  }

  // ---- ABILITY: BOMB LINE ----
  let isBombLine = false;
  if (abilityId === 'bombLine') {
    if (!isLegalAbilityTarget(state, geom, seat, 'bombLine', edgeId)) {
      return { error: 'Invalid Bomb Line target', state: currentState, events };
    }
    player.abilities.bombLine -= 1;
    isBombLine = true;
  }

  // ---- STANDARD EDGE DRAW ----
  if (edgeState.owner !== null) {
    return { error: 'Edge already claimed', state: currentState, events };
  }

  // Shield check (takes 2 turns to claim)
  if (edgeState.shield > 0 && !isBombLine) {
    edgeState.shield -= 1;
    events.push({ type: 'shield_crack', edgeId, seat });
    state.turnNumber += 1;
    if (state.doubleDrawRemaining > 1) {
      state.doubleDrawRemaining -= 1;
      events.push({ type: 'extra_turn', seat, reason: 'double_draw' });
    } else {
      state.doubleDrawRemaining = 0;
      player.chainStreak = 0;
      state.turn = 1 - seat;
    }
    state.turnDeadline = state.timerSec > 0 ? Date.now() + state.timerSec * 1000 : null;
    state.lastAction = { seat, edgeId, events };
    return { state, events };
  }

  edgeState.owner = seat;
  edgeState.shield = 0;
  events.push({ type: 'draw_edge', edgeId, seat });

  // Bomb Line blasts up to 2 perpendicular adjacent edges
  if (isBombLine) {
    const adjIds = getPerpendicularAdjacentEdges(geom, edgeId).filter((eid) => {
      const es = state.edges[eid];
      return es && !es.collapsed && !es.locked;
    });
    const toBlast = adjIds.filter((eid) => state.edges[eid].owner === 1 - seat).slice(0, 2);
    if (toBlast.length < 2) {
      for (const eid of adjIds) {
        if (toBlast.length >= 2) break;
        if (!toBlast.includes(eid) && state.edges[eid].owner === null) {
          // Shatter enemy shield or claim empty bonus? Clear enemy first, otherwise spark blast
          toBlast.push(eid);
        }
      }
    }
    const shattered = [];
    for (const eid of toBlast) {
      if (state.edges[eid].owner !== null) {
        state.edges[eid].owner = null;
        state.edges[eid].shield = 0;
        shattered.push(eid);
      } else {
        state.edges[eid].shield = 0;
        shattered.push(eid);
      }
    }
    events.push({ type: 'bomb_line', edgeId, seat, shatteredEdges: shattered });
  }

  // ---- CHECK NEWLY COMPLETED CELLS ----
  const claimedCells = [];
  for (const cid of geom.edgeMap[edgeId].cells) {
    const cell = state.cells[cid];
    if (!cell || cell.owner !== null || cell.collapsed) continue;
    if (isCellComplete(state, geom, cid)) {
      cell.owner = seat;
      const pts = cell.value || 1;
      player.score += pts;
      player.boxes += 1;
      if (pts > 1) player.bonusPoints += pts - 1;
      claimedCells.push(cid);
      events.push({ type: 'cell_claim', cellId: cid, seat, value: pts, cellType: cell.type });
    }
  }

  // ---- MODE-SPECIFIC POST-CLAIM EFFECTS ----
  if (state.mode === 'power_grid') {
    for (const cid of claimedCells) {
      if (state.cells[cid].type === 'bomb') {
        triggerBombBox(state, geom, cid, seat, events);
      }
    }
  } else if (state.mode === 'hexa_link') {
    // Chain surge bonus on consecutive hex captures in the same streak
    if (claimedCells.length > 0) {
      if (player.chainStreak >= 1) {
        const surgeBonus = Math.min(2, player.chainStreak);
        player.score += surgeBonus;
        player.bonusPoints += surgeBonus;
        events.push({ type: 'chain_surge', seat, bonus: surgeBonus, cellId: claimedCells[0] });
      }
    }
    // Check teleport dot linkage activation
    const edgeGeom = geom.edgeMap[edgeId];
    for (const pair of state.portalPairs) {
      if (pair.used) continue;
      const hitIdx = pair.dots.indexOf(edgeGeom.d1) !== -1
        ? pair.dots.indexOf(edgeGeom.d1)
        : pair.dots.indexOf(edgeGeom.d2);
      if (hitIdx !== -1) {
        const twinDot = pair.dots[1 - hitIdx];
        const twinCandidates = getEdgesAtDot(geom, twinDot).filter(
          (eid) => state.edges[eid] && state.edges[eid].owner === null
        );
        if (twinCandidates.length > 0) {
          const jumpEdge = twinCandidates[Math.floor(nextRand(state) * twinCandidates.length)];
          pair.used = true;
          state.edges[jumpEdge].owner = seat;
          events.push({
            type: 'portal_jump',
            portalId: pair.id,
            fromDot: pair.dots[hitIdx],
            toDot: twinDot,
            edgeId: jumpEdge,
            seat,
          });
          for (const jcid of geom.edgeMap[jumpEdge].cells) {
            const jc = state.cells[jcid];
            if (jc && jc.owner === null && isCellComplete(state, geom, jcid)) {
              jc.owner = seat;
              const jpts = jc.value || 1;
              player.score += jpts;
              player.boxes += 1;
              claimedCells.push(jcid);
              events.push({ type: 'cell_claim', cellId: jcid, seat, value: jpts, source: 'portal' });
            }
          }
        }
      }
    }
  } else if (state.mode === 'grid_collapse' && claimedCells.length > 0) {
    events.push({ type: 'collapse_pop', cells: claimedCells, seat });
    triggerGridCollapse(state, geom, claimedCells, seat, events);
  } else if (state.mode === 'laser_duel' && claimedCells.length > 0) {
    for (const cid of claimedCells) {
      triggerLaserCascade(state, geom, cid, seat, events, 0);
    }
  }

  // ---- TURN / EXTRA TURN / END LOGIC ----
  state.turnNumber += 1;
  state.activeAbility = null;

  if (finalizeIfMatchOver(state, geom, events)) {
    state.lastAction = { seat, edgeId, abilityId, events };
    return { state, events };
  }

  if (claimedCells.length > 0) {
    player.chainStreak += claimedCells.length;
    player.maxChain = Math.max(player.maxChain, player.chainStreak);
    if (state.doubleDrawRemaining > 0) state.doubleDrawRemaining -= 1;
    events.push({ type: 'extra_turn', seat, reason: 'claim' });
    state.turn = seat;
  } else if (state.doubleDrawRemaining > 1) {
    state.doubleDrawRemaining -= 1;
    events.push({ type: 'extra_turn', seat, reason: 'double_draw' });
    state.turn = seat;
  } else {
    state.doubleDrawRemaining = 0;
    player.chainStreak = 0;
    state.turn = 1 - seat;
  }

  state.turnDeadline = state.timerSec > 0 ? Date.now() + state.timerSec * 1000 : null;
  state.lastAction = { seat, edgeId, abilityId, events };
  return { state, events };
}

export function applyTimeoutMove(currentState) {
  const geom = buildGeometry(currentState.mode, currentState.gridSize);
  const legal = getLegalEdges(currentState, geom, currentState.turn);
  if (legal.length === 0) return { state: currentState, events: [] };
  const pick = legal[Math.floor(Math.random() * legal.length)];
  return applyMove(currentState, { seat: currentState.turn, edgeId: pick });
}
