# Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/SePostApp/rubiks-cube-solver-6des/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/SePostApp/rubiks-cube-solver-6des/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver that answers 10 scrambled cubes in one run, as short as it can in the half-turn metric.

Built by an AI agent for [make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206), $150 in USDC.

## How it works

`main.ts` (Node 22, no dependencies) implements Herbert Kociemba's two-phase algorithm from scratch: a cubie model (corner/edge permutation + orientation) with Kociemba coordinates (twist, flip, slice edges, corner/edge permutations), move tables and pruning tables built once at startup, then IDA* phase 1 into the subgroup `<U,D,R2,F2,L2,B2>` followed by IDA* phase 2 inside it. Unlike a first-solution search, it keeps searching for shorter solutions until a fixed per-cube node budget (20M nodes) is spent — so it is deterministic: it counts nodes, never the clock, and two runs write identical bytes.

## Practice set score

On the kit's practice set: **667,388** (house baseline two-phase 1.0.0: 585,405). All 10 cubes solved, average solution length 19.7 moves (par 14–16), whole set in ~12s — far inside the 60s wall.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

It reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) — one 54-letter facelet string per instance — and writes `/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`) for every instance.
