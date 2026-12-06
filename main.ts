// Rubik's Cube solver — Herbert Kociemba's two-phase algorithm, written from scratch
// for make.fun's "Build the best Rubik's Cube solver" bounty.
//
// One program answers a whole set: it reads /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR)
// and writes /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR) for every instance.
// Each cube is a 54-letter facelet string (Kociemba order, faces U,R,F,D,L,B); the answer
// is a move string that solves it, as short as possible in the half-turn metric.
//
// Method: cubie model (corner/edge permutation + orientation) with Kociemba coordinates
// (twist, flip, slice edges, corner/edge permutations), move tables and pruning tables
// built once at startup, then IDA* phase 1 into the subgroup <U,D,R2,F2,L2,B2> followed
// by IDA* phase 2 inside it. Unlike a first-solution search, this keeps searching for
// shorter solutions until a fixed per-cube NODE budget is spent, so the result is
// deterministic: it counts nodes, never the clock, and two runs write identical bytes.
//
// Node 22 runs this file as-is (plain JavaScript, no imports beyond node:fs / node:path).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ the cube
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL DB
// FR FL BL BR (0..11). A basic move is the cubie permutation + orientation change of
// one clockwise quarter turn of a face, as seen looking at that face.
const FACES = 'URFDLB';
const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7, FR = 8, FL = 9, BL = 10, BR = 11;

// The six face turns (standard Kociemba cubie tables: cp, co, ep, eo).
const BASIC = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// A cube state: cp/co (8 corners), ep/eo (12 edges). Fresh = solved.
function freshCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// Applies one quarter turn of face f (0..5) to the state, in place.
function quarterTurn(s, f) {
  const m = BASIC[f];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = s.cp[from];
    co[to] = (s.co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = s.ep[from];
    eo[to] = (s.eo[from] + m.eo[to]) % 2;
  }
  s.cp = cp; s.co = co; s.ep = ep; s.eo = eo;
}

// Applies move number m (face * 3 + power: 0 quarter, 1 half, 2 counter-quarter).
function applyMove(s, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(s, f);
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ------------------------------------------------------- facelets <-> cubies
const fl = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FACELET = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The facelet string of a cubie state (the inverse of fromFacelets).
function toFacelets(s) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + s.co[i]) % 3]] = CORNER_COLOR[s.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + s.eo[i]) % 2]] = EDGE_COLOR[s.ep[i]][n];
  return out.join('');
}

// The cube a 54-letter facelet string names, or null when it names no cube.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = freshCube();
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------- coordinates
const Cnk = (n, k) => {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const fact = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };

// Twist: base-3 number of co[0..6] (co[7] follows from the orientation sum).
const twistGet = (s) => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + s.co[i]; return v; };
const twistSet = (s, v) => {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { const o = v % 3; v = (v / 3) | 0; s.co[i] = o; parity += o; }
  s.co[7] = (3 - (parity % 3)) % 3;
};
// Flip: base-2 number of eo[0..10] (eo[11] follows from the orientation sum).
const flipGet = (s) => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + s.eo[i]; return v; };
const flipSet = (s, v) => {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { const o = v % 2; v = (v / 2) | 0; s.eo[i] = o; parity += o; }
  s.eo[11] = (2 - (parity % 2)) % 2;
};

// A permutation coordinate: the pieces lo..hi among n positions, as
// index = combinationIndex * k! + lehmerCode, k = hi - lo + 1.
// Combination index (combinadic): sum over the subset pieces, in position order,
// of C(position, rank + 1) — or, with fromEnd, of C(n - 1 - position, rank + 1)
// counting from the far end, so that the solved arrangement indexes 0. Lehmer code:
// factorial number system of the pieces' order among themselves.
// The slice-edge coordinate uses fromEnd: the solved state has the slice edges in
// the last four positions, so only the from-end count makes it index 0 — and the
// pruning tables take their 0 from the solved state.
function permGet(perm, lo, hi, n, fromEnd = false) {
  const k = hi - lo + 1, kf = fact(k);
  let a = 0, seen = 0;
  const seq = [];
  if (fromEnd) {
    for (let j = n - 1; j >= 0; j--) {
      if (lo <= perm[j] && perm[j] <= hi) {
        a += Cnk(n - 1 - j, seen + 1);
        seq.unshift(perm[j]);
        seen++;
      }
    }
  } else {
    for (let j = 0; j < n; j++) {
      if (lo <= perm[j] && perm[j] <= hi) {
        a += Cnk(j, seen + 1);
        seq.push(perm[j]);
        seen++;
      }
    }
  }
  let b = 0;
  for (let i = 0; i < k; i++) {
    let smaller = 0;
    for (let j = 0; j < i; j++) if (seq[j] < seq[i]) smaller++;
    b = b * (k - i) + (seq[i] - lo - smaller);
  }
  return a * kf + b;
}
function permSet(perm, lo, hi, n, index, fromEnd = false) {
  const k = hi - lo + 1, kf = fact(k);
  let b = index % kf;
  let a = (index / kf) | 0;
  // Decode the combination into k ascending values v with a = sum C(v[i], i+1).
  const v = new Array(k);
  for (let i = k - 1; i >= 0; i--) {
    let p = i;
    while (Cnk(p + 1, i + 1) <= a) p++;
    a -= Cnk(p, i + 1);
    v[i] = p;
  }
  // The positions of the subset pieces, ascending: v itself, or, from the end,
  // mirrored (position = n - 1 - v, read in reverse).
  const pos = fromEnd ? v.map((q) => n - 1 - q).reverse() : v;
  // Decode the Lehmer code: the subset pieces in position order.
  const avail = [];
  for (let val = lo; val <= hi; val++) avail.push(val);
  const seq = new Array(k);
  for (let i = 0; i < k; i++) {
    const f = fact(k - 1 - i);
    const d = (b / f) | 0;
    b %= f;
    seq[i] = avail.splice(d, 1)[0];
  }
  for (let j = 0; j < n; j++) perm[j] = -1;
  for (let i = 0; i < k; i++) perm[pos[i]] = seq[i];
}

// Corner parity: inversions of cp, mod 2.
const cornerParity = (s) => {
  let inv = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (s.cp[j] > s.cp[i]) inv++;
  return inv % 2;
};

// The coordinates used below (sizes are the counts of distinct values).
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_SLICE2 = 24;
const N_FRTOBR = 11880;      // slice edges FR..BR among 12 positions: C(12,4) * 4!
const N_URFTODLF = 20160;    // corners URF..DLF among 8 positions: C(8,6) * 6!
const N_URTODF = 20160;      // edges UR..DF among the 8 U/D positions (subgroup only)
const N_URTOUL = 1320, N_UBTODF = 1320; // edges UR..UL / UB..DF among 12: C(12,3) * 3!
const coordGet = {
  twist: (s) => twistGet(s),
  flip: (s) => flipGet(s),
  frtobr: (s) => permGet(s.ep, FR, BR, 12, true),
  urftodlf: (s) => permGet(s.cp, URF, DLF, 8),
  urtodf: (s) => permGet(s.ep, UR, DF, 12),
  urtoul: (s) => permGet(s.ep, UR, UL, 12),
  ubtodf: (s) => permGet(s.ep, UB, DF, 12),
};
const coordSet = {
  twist: (s, v) => twistSet(s, v),
  flip: (s, v) => flipSet(s, v),
  frtobr: (s, v) => permSet(s.ep, FR, BR, 12, v, true),
  urftodlf: (s, v) => permSet(s.cp, URF, DLF, 8, v),
  urtodf: (s, v) => permSet(s.ep, UR, DF, 12, v),
  urtoul: (s, v) => permSet(s.ep, UR, UL, 12, v),
  ubtodf: (s, v) => permSet(s.ep, UB, DF, 12, v),
};

// --------------------------------------------------------------------- tables
// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
// Quarter turns flip the corner parity; half turns do not.
const parityAfter = (p, m) => (m % 3 === 1 ? p : p ^ 1);

// The moves allowed after a move of face f: no face twice running, and opposite
// faces only in the order U D, R L, F B (so D after U is fine, U after D is not).
function nextMoves(lastFace, phase2) {
  const out = [];
  const pool = phase2 ? MOVES2 : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  for (const m of pool) {
    const f = (m / 3) | 0;
    if (lastFace !== 6 && (f === lastFace || f === lastFace - 3)) continue;
    out.push(m);
  }
  return out;
}
const NEXT1 = Array.from({ length: 7 }, (_, last) => nextMoves(last, false));
const NEXT2 = Array.from({ length: 7 }, (_, last) => nextMoves(last, true));

const T = { ready: false };

// Move table for one coordinate: table[i * 18 + m] = the coordinate's value
// after move m from a state with value i.
function buildMoveTable(name, size) {
  const table = new Int32Array(size * 18);
  const s = freshCube();
  const get = coordGet[name], set = coordSet[name];
  for (let i = 0; i < size; i++) {
    set(s, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        quarterTurn(s, f);
        table[i * 18 + f * 3 + p] = get(s);
      }
      quarterTurn(s, f); // fourth turn restores the state
    }
  }
  return table;
}

// Pruning table by breadth-first search from 0: table[i] = the fewest moves
// from state i to 0 using `moves`, following `next`.
function buildPruneTable(size, moves, next) {
  const table = new Int16Array(size).fill(-1);
  const queue = [0];
  table[0] = 0;
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head];
    const d = table[i] + 1;
    for (const m of moves) {
      const j = next(i, m);
      if (table[j] === -1) {
        table[j] = d;
        queue.push(j);
      }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  T.twist = buildMoveTable('twist', N_TWIST);
  T.flip = buildMoveTable('flip', N_FLIP);
  T.frtobr = buildMoveTable('frtobr', N_FRTOBR);
  T.urftodlf = buildMoveTable('urftodlf', N_URFTODLF);
  T.urtodf = buildMoveTable('urtodf', N_URTODF);
  T.urtoul = buildMoveTable('urtoul', N_URTOUL);
  T.ubtodf = buildMoveTable('ubtodf', N_UBTODF);
  // Merge: the UR..DF coordinate from the UR..UL and UB..DF coordinates.
  // Both are subgroup coordinates (the pieces sit in the 8 U/D positions), so the
  // merge table is 336 x 336.
  T.merge = new Int32Array(336 * 336);
  const a = freshCube(), b = freshCube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      coordSet.urtoul(a, x);
      coordSet.ubtodf(b, y);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { bad = true; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = bad ? -1 : coordGet.urtodf(b);
    }
  }
  const all18 = Array.from({ length: 18 }, (_, m) => m);
  // Phase 1 pruning: (flip, slice) and (twist, slice); slice = frtobr / 24.
  const sliceAfter = (slice, m) => ((T.frtobr[slice * 24 * 18 + m] / 24) | 0);
  T.sliceFlip = buildPruneTable(N_FLIP * N_SLICE, all18, (i, m) => {
    const slice = i % N_SLICE, flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + sliceAfter(slice, m);
  });
  T.sliceTwist = buildPruneTable(N_TWIST * N_SLICE, all18, (i, m) => {
    const slice = i % N_SLICE, twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + sliceAfter(slice, m);
  });
  // Phase 2 pruning: (urtodf, sliceEdges, parity) and (urftodlf, sliceEdges, parity).
  // Inside the subgroup the slice edges sit in the slice, so frtobr is 0..23.
  T.sliceURtoDFParity = buildPruneTable(N_URTODF * N_SLICE2 * 2, MOVES2, (i, m) => {
    const parity = i % 2, fr = ((i / 2) | 0) % N_SLICE2, c = ((i / 48) | 0);
    return (T.urtodf[c * 18 + m] * N_SLICE2 + T.frtobr[fr * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.sliceURFtoDLFParity = buildPruneTable(N_URFTODLF * N_SLICE2 * 2, MOVES2, (i, m) => {
    const parity = i % 2, fr = ((i / 2) | 0) % N_SLICE2, c = ((i / 48) | 0);
    return (T.urftodlf[c * 18 + m] * N_SLICE2 + T.frtobr[fr * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.ready = true;
}

// --------------------------------------------------------------------- search
// Search nodes spent per cube: the whole determinism budget. 20M nodes is about
// 1s a cube on one core here, so 10 cubes stay far inside the 60s wall.
const NODES_PER_CUBE = 20000000;
const MAX_LENGTH = 22;

function solveCube(cube, nodesBudget) {
  initTables();
  const flip0 = coordGet.flip(cube);
  const twist0 = coordGet.twist(cube);
  const frtobr0 = coordGet.frtobr(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = coordGet.urftodlf(cube);
  const urtoul0 = coordGet.urtoul(cube);
  const ubtodf0 = coordGet.ubtodf(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = MAX_LENGTH + 1;
  let spent = 0;
  let stop = false;
  let firstOnly = false;

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[N_SLICE * flip + slice], T.sliceTwist[N_SLICE * twist + slice]);
  const dist2 = (urtodf, urftodlf, frtobr, parity) =>
    Math.max(
      T.sliceURtoDFParity[(N_SLICE2 * urtodf + frtobr) * 2 + parity],
      T.sliceURFtoDLFParity[(N_SLICE2 * urftodlf + frtobr) * 2 + parity],
    );

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodesBudget) { stop = true; return false; }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.urtodf[urtodf * 18 + m], T.urftodlf[urftodlf * 18 + m], T.frtobr[frtobr * 18 + m], parityAfter(parity, m), (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0, frtobr = frtobr0, parity = parity0;
    let urtoul = urtoul0, ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.urftodlf[urftodlf * 18 + m];
      frtobr = T.frtobr[frtobr * 18 + m];
      parity = parityAfter(parity, m);
      urtoul = T.urtoul[urtoul * 18 + m];
      ubtodf = T.ubtodf[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (firstOnly) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodesBudget) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], ((T.frtobr[slice * 24 * 18 + m] / 24) | 0), (m / 3) | 0);
      if (stop) return;
    }
  }

  // Phase 1 by iterative deepening; every phase-1 solution gets its phase 2, and
  // the search goes on for shorter totals until the node budget is spent.
  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  if (best === null) {
    // Fallback (never expected: a 22-move solution always exists for these cubes):
    // the first solution found, with no node limit.
    firstOnly = true;
    stop = false;
    spent = 0;
    for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return best;
}

// ------------------------------------------------------------------------ run
function run() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube, NODES_PER_CUBE);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
  }
}

if (process.argv[1] && /main\.(ts|mjs|js)$/.test(process.argv[1])) run();

export { solveCube, initTables, fromFacelets, toFacelets, moveName, applyMove, freshCube, coordGet, coordSet, permGet, permSet, NODES_PER_CUBE };
