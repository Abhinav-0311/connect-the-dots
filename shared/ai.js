import { buildGeometry } from './boardMath.js';
import {
  applyMove,
  getCompletableCellsForEdge,
  getLegalEdges,
} from './rules.js';

function countClaimedSides(state, geom, cellId) {
  const cg = geom.cellMap[cellId];
  if (!cg) return 0;
  let count = 0;
  for (const eid of cg.edgeIds) {
    if (state.edges[eid]?.owner !== null) count++;
  }
  return count;
}

function scoreEdgeMove(state, geom, edgeId, seat) {
  const es = state.edges[edgeId];
  const completing = getCompletableCellsForEdge(state, geom, edgeId);
  let score = 0;

  if (completing.length > 0) {
    score += 100 * completing.length;
    for (const cid of completing) {
      const c = state.cells[cid];
      if (c.type === 'x2') score += 70;
      if (c.type === 'bomb') score -= 12; // slightly cautious on bombs unless chaining
    }
    return score;
  }

  // Cracking a shield doesn't immediately complete a box; treat mildly positively if no danger
  if (es.shield > 0) {
    score += 8;
  }

  // Danger check: does drawing this edge leave an opponent with a 1-edge-away box?
  const e = geom.edgeMap[edgeId];
  let dangerCount = 0;
  for (const cid of e.cells) {
    const c = state.cells[cid];
    if (!c || c.owner !== null || c.collapsed) continue;
    const sidesNeeded = geom.cellMap[cid].edgeIds.length;
    const claimed = countClaimedSides(state, geom, cid);
    if (claimed === sidesNeeded - 2) {
      dangerCount += 1;
      if (c.type === 'x2') score -= 35;
    } else if (claimed === sidesNeeded - 3) {
      score += 6;
    }
  }

  score -= dangerCount * 55;

  // Center / wild edge tie-breakers
  if (es.wild) score += 4;
  const cx = (e.x1 + e.x2) / 2;
  const cy = (e.y1 + e.y2) / 2;
  const bx = (geom.bounds.minX + geom.bounds.maxX) / 2;
  const by = (geom.bounds.minY + geom.bounds.maxY) / 2;
  const dist = Math.hypot(cx - bx, cy - by);
  score -= dist * 0.4;

  // Subtle jitter for variety
  return score + Math.random() * 0.5;
}

function evaluateBoard(state, seat) {
  const me = state.players[seat];
  const opp = state.players[1 - seat];
  return me.score - opp.score + (me.chainStreak - opp.chainStreak) * 0.15;
}

function alphaBeta(state, geom, depth, alpha, beta, maxSeat) {
  if (depth === 0 || state.status !== 'playing') {
    return evaluateBoard(state, maxSeat);
  }
  const legal = getLegalEdges(state, geom, state.turn);
  if (legal.length === 0) return evaluateBoard(state, maxSeat);

  // Order moves by heuristic for better pruning
  legal.sort((a, b) => scoreEdgeMove(state, geom, b, state.turn) - scoreEdgeMove(state, geom, a, state.turn));
  const branch = legal.slice(0, Math.min(8, legal.length));

  const maximizing = state.turn === maxSeat;
  if (maximizing) {
    let best = -Infinity;
    for (const eid of branch) {
      const res = applyMove(state, { seat: state.turn, edgeId: eid });
      if (res.error) continue;
      const val = alphaBeta(res.state, geom, depth - 1, alpha, beta, maxSeat);
      best = Math.max(best, val);
      alpha = Math.max(alpha, val);
      if (beta <= alpha) break;
    }
    return best;
  } else {
    let best = Infinity;
    for (const eid of branch) {
      const res = applyMove(state, { seat: state.turn, edgeId: eid });
      if (res.error) continue;
      const val = alphaBeta(res.state, geom, depth - 1, alpha, beta, maxSeat);
      best = Math.min(best, val);
      beta = Math.min(beta, val);
      if (beta <= alpha) break;
    }
    return best;
  }
}

/**
 * Computes the best action `{ seat, edgeId, abilityId? }` for the bot.
 * difficulty: 'easy' | 'normal' | 'hard'
 */
export function chooseBotMove(state, difficulty = 'normal') {
  const seat = state.turn;
  const geom = buildGeometry(state.mode, state.gridSize);
  const legal = getLegalEdges(state, geom, seat);
  if (legal.length === 0) return null;

  // Power Grid ability usage for normal/hard bots
  const player = state.players[seat];
  if (state.mode === 'power_grid' && difficulty !== 'easy') {
    const opp = 1 - seat;
    if (player.abilities.empCut > 0 && state.turnNumber > 10 && Math.random() < (difficulty === 'hard' ? 0.35 : 0.18)) {
      const empTargets = getLegalEdges(state, geom, seat, 'empCut');
      if (empTargets.length > 0) {
        // Prefer cutting an edge on a cell that gives opponent 1-away threat
        const bestEmp = empTargets.find((eid) =>
          geom.edgeMap[eid].cells.some((cid) => {
            const c = state.cells[cid];
            if (!c || c.owner !== null) return false;
            return countClaimedSides(state, geom, cid) === geom.cellMap[cid].edgeIds.length - 1;
          })
        );
        if (bestEmp) {
          return { seat, abilityId: 'empCut', edgeId: bestEmp };
        }
      }
    }
    if (player.abilities.doubleDraw > 0 && state.turnNumber > 8 && Math.random() < 0.15) {
      const safeEdge = legal.find((eid) => getCompletableCellsForEdge(state, geom, eid).length === 0 && state.edges[eid].shield === 0);
      if (safeEdge && player.score <= state.players[opp].score) {
        return { seat, abilityId: 'doubleDraw', edgeId: safeEdge };
      }
    }
  }

  // Easy: 65% takes free boxes, otherwise random legal edge
  if (difficulty === 'easy') {
    const freeBoxes = legal.filter((eid) => getCompletableCellsForEdge(state, geom, eid).length > 0);
    if (freeBoxes.length > 0 && Math.random() < 0.65) {
      return { seat, edgeId: freeBoxes[Math.floor(Math.random() * freeBoxes.length)] };
    }
    return { seat, edgeId: legal[Math.floor(Math.random() * legal.length)] };
  }

  // Rank edges by heuristic
  const scored = legal.map((eid) => ({ eid, s: scoreEdgeMove(state, geom, eid, seat) }));
  scored.sort((a, b) => b.s - a.s);

  // Normal: always best heuristic move
  if (difficulty === 'normal' || legal.length > 18) {
    return { seat, edgeId: scored[0].eid };
  }

  // Hard endgame: shallow alpha-beta search
  const depth = legal.length <= 10 ? 4 : 3;
  const topCandidates = scored.slice(0, Math.min(8, scored.length));
  let bestEdge = topCandidates[0].eid;
  let bestVal = -Infinity;
  for (const { eid } of topCandidates) {
    const res = applyMove(state, { seat, edgeId: eid });
    if (res.error) continue;
    const val = alphaBeta(res.state, geom, depth - 1, -Infinity, Infinity, seat);
    if (val > bestVal) {
      bestVal = val;
      bestEdge = eid;
    }
  }
  return { seat, edgeId: bestEdge };
}
