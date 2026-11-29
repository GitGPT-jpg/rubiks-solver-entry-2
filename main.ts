// Rubik's Cube solver: Kociemba's two-phase algorithm, written from scratch.
//
// One program answers all 10 instances of a set in a single run (node
// main.ts, Node 22). Each instance is a 54-letter facelet string in
// Kociemba order (faces U, R, F, D, L, B); the answer is a move string in
// the half-turn metric, written to /output/<id>/solution.txt.
//
// Phase 1 drives the cube into the subgroup G1 (all corners and edges
// oriented, the four middle-slice edges inside the middle slice) with an
// IDA* search over three small coordinates (corner twist 2187, edge flip
// 2048, slice 495). Phase 2 solves inside G1 with an IDA* search over
// corner permutation (40320), U/D edge permutation (40320) and middle-slice
// permutation (24), using only the ten moves that keep the cube in G1.
// Several phase-1 solutions are tried and the shortest total wins. All
// search budgets are node counts, never the wall clock, so two runs on the
// same set write the same bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model

const FACES = 'URFDLB';

// The six clockwise face turns, as cubie permutations and orientation
// deltas (the cube's own move definition: a move sends the cubie at
// position m.cp[to] to position to, twisting it by m.co[to] / m.eo[to]).
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB,
// DR, DF, DL, DB, FR, FL, BL, BR.
const BASIC_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// All 18 moves: move m = face * 3 + power, power 0 quarter, 1 half,
// 2 counter-quarter. Built by composing the face turn with itself.
interface CubieMove { cp: number[]; co: number[]; ep: number[]; eo: number[]; }
function composeMove(a: CubieMove, b: CubieMove): CubieMove {
  // Apply a, then b: new[to] = a applied at b's source.
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    cp[to] = a.cp[from];
    co[to] = (a.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    ep[to] = a.ep[from];
    eo[to] = (a.eo[from] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}
const MOVES: CubieMove[] = [];
for (let f = 0; f < 6; f++) {
  const base: CubieMove = { cp: BASIC_CP[f], co: BASIC_CO[f], ep: BASIC_EP[f], eo: BASIC_EO[f] };
  MOVES.push(base);
  MOVES.push(composeMove(base, base));
  MOVES.push(composeMove(MOVES[MOVES.length - 1], base));
}
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The facelet positions of each cubie (facelet indices into the 54-letter
// string, faces in U, R, F, D, L, B order, nine facelets each).
const f = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface CubeState { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

/** A facelet string as a cubie state, or null when it names no cube. */
function cubeFromFacelets(s: string): CubeState | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

/** Applies move m to a cubie state, in place. */
function applyMove(c: CubeState, m: number): void {
  const mv = MOVES[m];
  const ncp = new Array<number>(8);
  const nco = new Array<number>(8);
  const nep = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    const from = mv.cp[to];
    ncp[to] = c.cp[from];
    nco[to] = (c.co[from] + mv.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = mv.ep[to];
    nep[to] = c.ep[from];
    neo[to] = (c.eo[from] + mv.eo[to]) % 2;
  }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}

// ------------------------------------------------------------- coordinates

const FACT: number[] = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3: number[] = [1, 3, 9, 27, 81, 243, 729, 2187];
const POW2: number[] = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array<number>(13).fill(0));
  for (let k = 0; k <= n; k++) CNK[n][k] = k === 0 || k === n ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const cnk = (n: number, k: number): number => (n < 0 || k < 0 || k > n ? 0 : CNK[n][k]);

// Corner twist: co[0..6] as a base-3 number (co[7] is fixed by the sum).
function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[6 - i];
  return t;
}
function twistToCo(t: number, co: number[]): void {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = (t / POW3[6 - i]) | 0;
    t -= co[i] * POW3[6 - i];
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
}

// Edge flip: eo[0..10] as bits (eo[11] is fixed by the parity).
function flipOf(eo: number[]): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v += eo[i] * POW2[10 - i];
  return v;
}
function flipToEo(v: number, eo: number[]): void {
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = (v / POW2[10 - i]) | 0;
    v -= eo[i] * POW2[10 - i];
    sum += eo[i];
  }
  eo[11] = sum % 2;
}

// Slice: positions of the four middle-slice edges (ep >= 8) among the 12
// edge positions, ranked in the combinatorial number system. Positions are
// counted from the D end so the solved cube (slice edges at FR, FL, BL,
// BR, positions 8..11) has index 0.
function sliceOf(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  const a = 11 - pos[3];
  const b = 11 - pos[2];
  const c = 11 - pos[1];
  const d = 11 - pos[0];
  return cnk(a, 1) + cnk(b, 2) + cnk(c, 3) + cnk(d, 4);
}
function sliceToPos(s: number, pos: number[]): void {
  const rev = new Array<number>(4);
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (cnk(n + 1, k) <= s) n++;
    rev[k - 1] = n;
    s -= cnk(n, k);
  }
  pos[0] = 11 - rev[3];
  pos[1] = 11 - rev[2];
  pos[2] = 11 - rev[1];
  pos[3] = 11 - rev[0];
}

// Permutation coordinates as Lehmer codes.
function permOf(p: number[], n: number): number {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function permTo(p: number[], n: number, idx: number): void {
  const used = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    let seen = -1;
    for (let v = 0; v < n; v++) {
      if (!used[v]) {
        seen++;
        if (seen === d) { p[i] = v; used[v] = true; break; }
      }
    }
  }
}
const cornerPermOf = (cp: number[]): number => permOf(cp, 8);
const udEdgePermOf = (ep: number[]): number => permOf(ep.slice(0, 8), 8);
const slicePermOf = (ep: number[]): number => permOf(ep.slice(8, 12).map((e) => e - 8), 4);

// ------------------------------------------------------------ move tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CPERM = 40320;
const N_EPERM = 40320;
const N_SPERM = 24;

// Phase-2 moves: the ten moves that keep a G1 cube in G1.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

let twistMove: Uint16Array;
let flipMove: Uint16Array;
let sliceMove: Uint16Array;
let cpMove: Uint16Array;   // [coord * 10 + p2]
let epMove: Uint16Array;   // [coord * 10 + p2]
let spMove: Uint8Array;    // [coord * 10 + p2]

let twistDepth: Uint8Array;
let flipDepth: Uint8Array;
let sliceDepth: Uint8Array;
let cpDepth: Uint8Array;
let epDepth: Uint8Array;
let spDepth: Uint8Array;
// Combined pruning tables: (flip, slice) and (twist, flip) for phase 1,
// (corner perm, slice perm) for phase 2. A joint distance is a far
// tighter lower bound than the max of the separate ones, which is what
// makes the IDA* searches fast enough to enumerate many solutions.
let flipSliceDepth: Uint8Array;
let twistFlipDepth: Uint8Array;
let cpSliceDepth: Uint8Array;

function buildMoveTables(): void {
  const co = new Array<number>(8);
  const eo = new Array<number>(12);
  const pos = new Array<number>(4);
  const perm = new Array<number>(12);

  twistMove = new Uint16Array(N_TWIST * 18);
  for (let t = 0; t < N_TWIST; t++) {
    twistToCo(t, co);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const nc = new Array<number>(8);
      for (let to = 0; to < 8; to++) nc[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
      twistMove[t * 18 + m] = twistOf(nc);
    }
  }
  flipMove = new Uint16Array(N_FLIP * 18);
  for (let v = 0; v < N_FLIP; v++) {
    flipToEo(v, eo);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const ne = new Array<number>(12);
      for (let to = 0; to < 12; to++) ne[to] = (eo[mv.ep[to]] + mv.eo[to]) % 2;
      flipMove[v * 18 + m] = flipOf(ne);
    }
  }
  sliceMove = new Uint16Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    sliceToPos(s, pos);
    const inSlice = new Array<boolean>(12).fill(false);
    for (const p of pos) inSlice[p] = true;
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const npos: number[] = [];
      for (let to = 0; to < 12; to++) if (inSlice[mv.ep[to]]) npos.push(to);
      sliceMove[s * 18 + m] = cnk(11 - npos[3], 1) + cnk(11 - npos[2], 2) + cnk(11 - npos[1], 3) + cnk(11 - npos[0], 4);
    }
  }
  cpMove = new Uint16Array(N_CPERM * 10);
  for (let c = 0; c < N_CPERM; c++) {
    permTo(perm, 8, c);
    for (let pi = 0; pi < 10; pi++) {
      const mv = MOVES[P2_MOVES[pi]];
      const np = new Array<number>(8);
      for (let to = 0; to < 8; to++) np[to] = perm[mv.cp[to]];
      cpMove[c * 10 + pi] = permOf(np, 8);
    }
  }
  epMove = new Uint16Array(N_EPERM * 10);
  for (let e = 0; e < N_EPERM; e++) {
    permTo(perm, 8, e);
    for (let pi = 0; pi < 10; pi++) {
      const mv = MOVES[P2_MOVES[pi]];
      const np = new Array<number>(8);
      for (let to = 0; to < 8; to++) np[to] = perm[mv.ep[to]];
      epMove[e * 10 + pi] = permOf(np, 8);
    }
  }
  spMove = new Uint8Array(N_SPERM * 10);
  for (let s = 0; s < N_SPERM; s++) {
    permTo(perm, 4, s);
    for (let pi = 0; pi < 10; pi++) {
      const mv = MOVES[P2_MOVES[pi]];
      const np = new Array<number>(4);
      for (let k = 0; k < 4; k++) np[k] = perm[mv.ep[8 + k] - 8];
      spMove[s * 10 + pi] = permOf(np, 4);
    }
  }
}

/** Breadth-first depths from 0 over a move table with `nMoves` columns. */
function bfsDepths(n: number, nMoves: number, table: Uint16Array | Uint8Array): Uint8Array {
  const depth = new Uint8Array(n);
  depth.fill(255);
  depth[0] = 0;
  const queue = new Uint32Array(n);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = depth[cur] + 1;
    const base = cur * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nxt = table[base + m];
      if (depth[nxt] === 255) {
        depth[nxt] = d;
        queue[tail++] = nxt;
      }
    }
  }
  return depth;
}

function buildPruningTables(): void {
  twistDepth = bfsDepths(N_TWIST, 18, twistMove);
  flipDepth = bfsDepths(N_FLIP, 18, flipMove);
  sliceDepth = bfsDepths(N_SLICE, 18, sliceMove);
  cpDepth = bfsDepths(N_CPERM, 10, cpMove);
  epDepth = bfsDepths(N_EPERM, 10, epMove);
  spDepth = bfsDepths(N_SPERM, 10, spMove);

  // (flip, slice): 2048 * 495 states, 18 moves.
  {
    const n = N_FLIP * N_SLICE;
    const depth = new Uint8Array(n);
    depth.fill(255);
    depth[0] = 0;
    const queue = new Uint32Array(n);
    let head = 0;
    let tail = 0;
    queue[tail++] = 0;
    while (head < tail) {
      const cur = queue[head++];
      const f = (cur / N_SLICE) | 0;
      const s = cur - f * N_SLICE;
      const d = depth[cur] + 1;
      const fb = f * 18;
      const sb = s * 18;
      for (let m = 0; m < 18; m++) {
        const nxt = flipMove[fb + m] * N_SLICE + sliceMove[sb + m];
        if (depth[nxt] === 255) {
          depth[nxt] = d;
          queue[tail++] = nxt;
        }
      }
    }
    flipSliceDepth = depth;
  }
  // (twist, flip): 2187 * 2048 states, 18 moves.
  {
    const n = N_TWIST * N_FLIP;
    const depth = new Uint8Array(n);
    depth.fill(255);
    depth[0] = 0;
    const queue = new Uint32Array(n);
    let head = 0;
    let tail = 0;
    queue[tail++] = 0;
    while (head < tail) {
      const cur = queue[head++];
      const t = (cur / N_FLIP) | 0;
      const f = cur - t * N_FLIP;
      const d = depth[cur] + 1;
      const tb = t * 18;
      const fb = f * 18;
      for (let m = 0; m < 18; m++) {
        const nxt = twistMove[tb + m] * N_FLIP + flipMove[fb + m];
        if (depth[nxt] === 255) {
          depth[nxt] = d;
          queue[tail++] = nxt;
        }
      }
    }
    twistFlipDepth = depth;
  }
  // (corner perm, slice perm): 40320 * 24 states, 10 phase-2 moves.
  {
    const n = N_CPERM * N_SPERM;
    const depth = new Uint8Array(n);
    depth.fill(255);
    depth[0] = 0;
    const queue = new Uint32Array(n);
    let head = 0;
    let tail = 0;
    queue[tail++] = 0;
    while (head < tail) {
      const cur = queue[head++];
      const cp = (cur / N_SPERM) | 0;
      const sp = cur - cp * N_SPERM;
      const d = depth[cur] + 1;
      const cb = cp * 10;
      const sb = sp * 10;
      for (let pi = 0; pi < 10; pi++) {
        const nxt = cpMove[cb + pi] * N_SPERM + spMove[sb + pi];
        if (depth[nxt] === 255) {
          depth[nxt] = d;
          queue[tail++] = nxt;
        }
      }
    }
    cpSliceDepth = depth;
  }
}

// Phase-1 lower bound: flip and slice together, or twist and flip together.
const heuristic1 = (t: number, f: number, s: number): number => {
  const a = flipSliceDepth[f * N_SLICE + s];
  const b = twistFlipDepth[t * N_FLIP + f];
  return a > b ? a : b;
};
// Phase-2 lower bound: U/D edge permutation alone, or corner and slice
// permutations together.
const heuristic2 = (cp: number, ep: number, sp: number): number => {
  const a = epDepth[ep];
  const b = cpSliceDepth[cp * N_SPERM + sp];
  return a > b ? a : b;
};

// ------------------------------------------------------------------ search

const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of each face
const P1_PATH: number[] = new Array<number>(24).fill(0);
const P2_PATH: number[] = new Array<number>(24).fill(0);

// Fixed move orders for phase-1 enumeration passes. One pass's solutions
// cluster around the same prefixes, so several passes with rotated orders
// sample the phase-1 solution set far more diversely than one long pass.
const P1_ORDERS: number[][] = [0, 3, 6, 9, 12, 15].map((shift) => {
  const order: number[] = [];
  for (let i = 0; i < 18; i++) order.push((i + shift) % 18);
  return order;
});

interface Budget { used: number; cap: number; aborted: boolean; }
const newBudget = (cap: number): Budget => ({ used: 0, cap, aborted: false });

/**
 * Enumerates phase-1 solutions of exactly `target` moves into `out`
 * (at most `maxCollect`), stopping when the node budget runs out.
 * A phase-1 solution reaches twist = flip = slice = 0.
 */
function enumPhase1(
  depth: number, target: number, t: number, f: number, s: number,
  lastFace: number, out: number[][], maxCollect: number, budget: Budget,
  order: number[],
): void {
  if (budget.aborted || out.length >= maxCollect) return;
  if (++budget.used > budget.cap) { budget.aborted = true; return; }
  const h = heuristic1(t, f, s);
  if (h === 0) {
    if (depth === target) out.push(P1_PATH.slice(0, depth));
    return;
  }
  if (depth + h > target) return;
  for (const m of order) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && OPP[face] === lastFace && face < lastFace) continue;
    P1_PATH[depth] = m;
    enumPhase1(
      depth + 1, target,
      twistMove[t * 18 + m], flipMove[f * 18 + m], sliceMove[s * 18 + m],
      face, out, maxCollect, budget, order,
    );
    if (budget.aborted || out.length >= maxCollect) return;
  }
}

/** One depth-limited phase-2 pass; returns the move list (P2 indices) or null. */
function dfsPhase2(
  depth: number, limit: number, cp: number, ep: number, sp: number,
  lastFace: number, budget: Budget,
): number[] | null {
  if (budget.aborted) return null;
  if (++budget.used > budget.cap) { budget.aborted = true; return null; }
  const h = heuristic2(cp, ep, sp);
  if (h === 0) return P2_PATH.slice(0, depth);
  if (depth + h > limit) return null;
  for (let pi = 0; pi < 10; pi++) {
    const m = P2_MOVES[pi];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && OPP[face] === lastFace && face < lastFace) continue;
    P2_PATH[depth] = pi;
    const found = dfsPhase2(
      depth + 1, limit,
      cpMove[cp * 10 + pi], epMove[ep * 10 + pi], spMove[sp * 10 + pi],
      face, budget,
    );
    if (found !== null) return found;
    if (budget.aborted) return null;
  }
  return null;
}

/** Shortest phase-2 solution (as move numbers) up to `maxLen`, or null. */
function solvePhase2(cp: number, ep: number, sp: number, maxLen: number, budget: Budget): number[] | null {
  const h0 = heuristic2(cp, ep, sp);
  for (let limit = h0; limit <= maxLen; limit++) {
    const found = dfsPhase2(0, limit, cp, ep, sp, -1, budget);
    if (found !== null) return found.map((pi) => P2_MOVES[pi]);
    if (budget.aborted) return null;
  }
  return null;
}

// Search budgets, in nodes (deterministic: never the wall clock).
const CUBE_NODE_CAP = 100_000_000;
const P1_LEVEL_NODE_CAP = 18_000_000;
const P1_SOLUTIONS_PER_LEVEL = 3000;
const P2_ATTEMPT_NODE_CAP = 2_000_000;
const P2_MAX_LEN = 18;

/** Solves one cube; returns the move numbers, shortest found. */
function solveCube(cube: CubeState): number[] {
  const t0 = twistOf(cube.co);
  const f0 = flipOf(cube.eo);
  const s0 = sliceOf(cube.ep);
  const h1 = heuristic1(t0, f0, s0);
  const budget = newBudget(CUBE_NODE_CAP);
  let best: number[] | null = null;

  // Try one phase-1 depth: enumerate its solutions and run phase 2 on each.
  const tryLevel = (d1: number): number[][] => {
    const sols: number[][] = [];
    const perPass = Math.ceil(P1_SOLUTIONS_PER_LEVEL / P1_ORDERS.length);
    // Each order gets its own node share, so one pass cannot starve the
    // others: diversity across orders is what finds short phase-2 states.
    const perPassNodes = Math.max(1, Math.floor(P1_LEVEL_NODE_CAP / P1_ORDERS.length));
    for (const order of P1_ORDERS) {
      if (sols.length >= P1_SOLUTIONS_PER_LEVEL || budget.used >= budget.cap) break;
      const passBudget = newBudget(Math.min(perPassNodes, budget.cap - budget.used));
      const passSols: number[][] = [];
      enumPhase1(0, d1, t0, f0, s0, -1, passSols, perPass, passBudget, order);
      budget.used += passBudget.used;
      for (const s of passSols) sols.push(s);
    }
    for (const p1 of sols) {
      if (budget.aborted) break;
      const mid: CubeState = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
      for (const m of p1) applyMove(mid, m);
      const maxLen2 = best === null ? P2_MAX_LEN : best.length - 1 - d1;
      const cpC = cornerPermOf(mid.cp);
      const epC = udEdgePermOf(mid.ep);
      const spC = slicePermOf(mid.ep);
      const h2 = heuristic2(cpC, epC, spC);
      if (maxLen2 < h2) continue;
      const attempt = newBudget(Math.min(P2_ATTEMPT_NODE_CAP, budget.cap - budget.used));
      const p2 = solvePhase2(cpC, epC, spC, maxLen2, attempt);
      budget.used += attempt.used;
      if (p2 !== null) {
        const total = p1.concat(p2);
        if (best === null || total.length < best.length) best = total;
        if (best.length <= 17) return sols;
      }
      if (budget.used >= budget.cap) break;
    }
    return sols;
  };

  // Phase 1's lower bound is weak, so deepen from it until solutions appear.
  let d1min = -1;
  for (let d1 = h1; d1 <= 14 && !budget.aborted; d1++) {
    const sols = tryLevel(d1);
    if (sols.length > 0) { d1min = d1; break; }
    if (best !== null && best.length <= 17) break;
  }
  if (d1min < 0) return best ?? [];
  // A longer phase 1 can pay for a shorter phase 2: try deeper levels
  // while the best total is still worth improving.
  if (best === null || best.length > 17) tryLevel(d1min + 1);
  if ((best === null || best.length > 18) && !budget.aborted) tryLevel(d1min + 2);
  if ((best === null || best.length > 19) && !budget.aborted) tryLevel(d1min + 3);
  if ((best === null || best.length > 20) && !budget.aborted) tryLevel(d1min + 4);
  return best ?? [];
}

// --------------------------------------------------------------------- main

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();

for (const id of readdirSync(INPUT_DIR).sort()) {
  const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = cubeFromFacelets(text);
  const moves = cube === null ? [] : solveCube(cube);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}

