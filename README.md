[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/GitGPT-jpg/rubiks-solver-entry-2/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/GitGPT-jpg/rubiks-solver-entry-2/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

# Rubik's Cube Solver

A from-scratch implementation of Kociemba's two-phase algorithm for the
[make.fun](https://make.fun) Rubik's Cube solver bounty
(`rubiks-cube-solver-01-run-20261129`).

`main.ts` (Node 22, no dependencies) reads each scrambled cube from
`/input/<id>/cube.txt` (54-letter facelet string, Kociemba order) and writes
a move string in the half-turn metric to `/output/<id>/solution.txt`.

## How it works

- **Phase 1** drives the cube into the subgroup G1 (corners and edges
  oriented, middle-slice edges in the slice) with an IDA* search over three
  coordinates: corner twist (2187), edge flip (2048) and slice (495).
- **Phase 2** solves inside G1 with an IDA* search over corner permutation
  (40320), U/D edge permutation (40320) and middle-slice permutation (24),
  using only the ten moves that keep the cube in G1.
- The search is guided by breadth-first pruning tables built at startup,
  including the combined tables (flip, slice), (twist, flip) and (corner
  permutation, slice permutation), which make the lower bounds tight enough
  to enumerate thousands of phase-1 solutions. Several phase-1 solutions at
  increasing depths are tried (six fixed move orders for diversity) and the
  shortest total wins.
- All budgets are node counts, never the wall clock, so two runs on the same
  set write identical bytes.

## Local check

On the kit's practice set the entry solves all 10 cubes (16–21 moves) in
about 15 seconds, scoring 662,198 of 1,000,000 with the kit's own scorer.

## License

MIT — see [LICENSE](LICENSE).
