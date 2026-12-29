// Canonical square and axial-hex board topology & hit-testing.
// Shared identically by server GameRoom, browser P2P host, AI, Canvas renderer, and tests.

const SQRT3 = Math.sqrt(3);

function roundKey(x, y) {
  // Quantize to integer lattice units (scale 1000) so shared hex corners always match.
  const qx = Math.round(x * 1000);
  const qy = Math.round(y * 1000);
  return `${qx},${qy}`;
}

/**
 * Generates normalized board geometry in unit space (centered around 0,0 or [0..N]).
 * Returns:
 *   {
 *     type: 'square' | 'hex',
 *     size: number,
 *     dots: [{ id, x, y, r?, c? }],
 *     dotMap: { [dotId]: dot },
 *     edges: [{ id, d1, d2, x1, y1, x2, y2, orientation?, r?, c?, cells: string[] }],
 *     edgeMap: { [edgeId]: edge },
 *     cells: [{ id, centerX, centerY, edgeIds: string[], dotIds: string[], r?, c?, q? }],
 *     cellMap: { [cellId]: cell },
 *     bounds: { minX, minY, maxX, maxY, width, height }
 *   }
 */
export function buildSquareGeometry(boxCount = 5) {
  const n = Math.max(3, Math.min(8, Number(boxCount) || 5));
  const dots = [];
  const dotMap = {};
  for (let r = 0; r <= n; r++) {
    for (let c = 0; c <= n; c++) {
      const id = `d:${r}:${c}`;
      const dot = { id, r, c, x: c, y: r };
      dots.push(dot);
      dotMap[id] = dot;
    }
  }

  const edges = [];
  const edgeMap = {};

  // Horizontal edges
  for (let r = 0; r <= n; r++) {
    for (let c = 0; c < n; c++) {
      const id = `h:${r}:${c}`;
      const d1 = `d:${r}:${c}`;
      const d2 = `d:${r}:${c + 1}`;
      const adj = [];
      if (r > 0) adj.push(`b:${r - 1}:${c}`);
      if (r < n) adj.push(`b:${r}:${c}`);
      const edge = {
        id,
        d1,
        d2,
        x1: c,
        y1: r,
        x2: c + 1,
        y2: r,
        orientation: 'h',
        r,
        c,
        cells: adj,
      };
      edges.push(edge);
      edgeMap[id] = edge;
    }
  }

  // Vertical edges
  for (let r = 0; r < n; r++) {
    for (let c = 0; c <= n; c++) {
      const id = `v:${r}:${c}`;
      const d1 = `d:${r}:${c}`;
      const d2 = `d:${r + 1}:${c}`;
      const adj = [];
      if (c > 0) adj.push(`b:${r}:${c - 1}`);
      if (c < n) adj.push(`b:${r}:${c}`);
      const edge = {
        id,
        d1,
        d2,
        x1: c,
        y1: r,
        x2: c,
        y2: r + 1,
        orientation: 'v',
        r,
        c,
        cells: adj,
      };
      edges.push(edge);
      edgeMap[id] = edge;
    }
  }

  const cells = [];
  const cellMap = {};
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const id = `b:${r}:${c}`;
      const edgeIds = [`h:${r}:${c}`, `h:${r + 1}:${c}`, `v:${r}:${c}`, `v:${r}:${c + 1}`];
      const dotIds = [`d:${r}:${c}`, `d:${r}:${c + 1}`, `d:${r + 1}:${c + 1}`, `d:${r + 1}:${c}`];
      const cell = {
        id,
        r,
        c,
        centerX: c + 0.5,
        centerY: r + 0.5,
        edgeIds,
        dotIds,
      };
      cells.push(cell);
      cellMap[id] = cell;
    }
  }

  return {
    type: 'square',
    size: n,
    dots,
    dotMap,
    edges,
    edgeMap,
    cells,
    cellMap,
    bounds: { minX: 0, minY: 0, maxX: n, maxY: n, width: n, height: n },
  };
}

export function buildHexGeometry(radius = 2) {
  const R = Math.max(1, Math.min(3, Number(radius) || 2));
  const dotByKey = new Map();
  const dots = [];
  const dotMap = {};
  const edgeByKey = new Map();
  const edges = [];
  const edgeMap = {};
  const cells = [];
  const cellMap = {};

  const getOrCreateDot = (x, y) => {
    const k = roundKey(x, y);
    if (dotByKey.has(k)) return dotByKey.get(k);
    const id = `hd:${dots.length}`;
    const dot = { id, key: k, x, y, edgeIds: [] };
    dotByKey.set(k, dot);
    dots.push(dot);
    dotMap[id] = dot;
    return dot;
  };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  // Pointy-top axial coordinates (q, r) with hex edge length = 1.0
  for (let q = -R; q <= R; q++) {
    const r1 = Math.max(-R, -q - R);
    const r2 = Math.min(R, -q + R);
    for (let r = r1; r <= r2; r++) {
      const cx = SQRT3 * (q + r / 2);
      const cy = 1.5 * r;
      const cellId = `hx:${q}:${r}`;
      const cellDots = [];
      for (let i = 0; i < 6; i++) {
        const angle = (Math.PI / 180) * (60 * i - 30);
        const vx = cx + Math.cos(angle);
        const vy = cy + Math.sin(angle);
        minX = Math.min(minX, vx);
        minY = Math.min(minY, vy);
        maxX = Math.max(maxX, vx);
        maxY = Math.max(maxY, vy);
        cellDots.push(getOrCreateDot(vx, vy));
      }

      const cellEdgeIds = [];
      for (let i = 0; i < 6; i++) {
        const a = cellDots[i];
        const b = cellDots[(i + 1) % 6];
        const sortedKey = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        let edge = edgeByKey.get(sortedKey);
        if (!edge) {
          const edgeId = `he:${a.id.slice(3)}-${b.id.slice(3)}`;
          edge = {
            id: edgeId,
            d1: a.id,
            d2: b.id,
            x1: a.x,
            y1: a.y,
            x2: b.x,
            y2: b.y,
            cells: [],
            orientation: 'hex',
          };
          edgeByKey.set(sortedKey, edge);
          edges.push(edge);
          edgeMap[edgeId] = edge;
          a.edgeIds.push(edgeId);
          b.edgeIds.push(edgeId);
        }
        edge.cells.push(cellId);
        cellEdgeIds.push(edge.id);
      }

      const cell = {
        id: cellId,
        q,
        r,
        centerX: cx,
        centerY: cy,
        edgeIds: cellEdgeIds,
        dotIds: cellDots.map((d) => d.id),
      };
      cells.push(cell);
      cellMap[cellId] = cell;
    }
  }

  return {
    type: 'hex',
    size: R,
    dots,
    dotMap,
    edges,
    edgeMap,
    cells,
    cellMap,
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: maxX - minX,
      height: maxY - minY,
    },
  };
}

export function buildGeometry(mode, gridSize) {
  if (mode === 'hexa_link') {
    const r = gridSize === 3 ? 3 : 2;
    return buildHexGeometry(r);
  }
  const n = gridSize === 6 ? 6 : 5;
  return buildSquareGeometry(n);
}

/**
 * Returns the nearest edge within maxDist (in board pixel coordinates).
 */
export function findNearestEdge(geometry, px, py, toScreen, maxDistPx = 24) {
  let best = null;
  let bestDist = maxDistPx;
  for (const edge of geometry.edges) {
    const p1 = toScreen(edge.x1, edge.y1);
    const p2 = toScreen(edge.x2, edge.y2);
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) continue;
    let t = ((px - p1.x) * dx + (py - p1.y) * dy) / lenSq;
    t = Math.max(0.05, Math.min(0.95, t));
    const projX = p1.x + t * dx;
    const projY = p1.y + t * dy;
    const dist = Math.hypot(px - projX, py - projY);
    if (dist < bestDist) {
      bestDist = dist;
      best = edge;
    }
  }
  return best;
}

export function getPerpendicularAdjacentEdges(geometry, edgeId) {
  const edge = geometry.edgeMap[edgeId];
  if (!edge) return [];
  const results = [];
  for (const other of geometry.edges) {
    if (other.id === edgeId) continue;
    const sharesDot =
      other.d1 === edge.d1 ||
      other.d2 === edge.d1 ||
      other.d1 === edge.d2 ||
      other.d2 === edge.d2;
    if (!sharesDot) continue;
    if (geometry.type === 'square') {
      if (other.orientation !== edge.orientation) results.push(other.id);
    } else {
      results.push(other.id);
    }
  }
  return results;
}

export function getEdgesAtDot(geometry, dotId) {
  const dot = geometry.dotMap[dotId];
  if (dot && dot.edgeIds) return dot.edgeIds;
  return geometry.edges.filter((e) => e.d1 === dotId || e.d2 === dotId).map((e) => e.id);
}
