# SO-ARM100 model: provenance and changes

The files in this directory (`so_arm100.xml`, `assets/*.stl`, `LICENSE`,
`README.md`, `CHANGELOG.md`) are copied unmodified from
[MuJoCo Menagerie](https://github.com/google-deepmind/mujoco_menagerie),
directory `trs_so_arm100`, commit `c78175e250ba36b0c131b8886bdce64eb77bb22a`,
and are licensed under the Apache License 2.0 (see `LICENSE`). The upstream
`scene.xml` and `so_arm100.png` were not copied.

benchtop modifies the model **in memory at load time** (`src/sim/robot.ts`,
`patchRobotXml`). The changes are:

1. The `<keyframe>` block is removed (its qpos size no longer matches once
   blocks are added to the scene).
2. The `Base` body gets `pos="-0.0452 0 0" quat="0.70710678 0 0 0.70710678"`
   so the base-rotation axis is at the world origin and the arm reaches along +X.
3. `gravcomp="1"` is added to the six moving bodies so the position servos
   track without sagging.
4. A `tcp` site (grasp point between the jaw pads) and a `wrist` camera are
   added to the `Fixed_Jaw` body.

`assets/ik-seeds.json` (one directory up) is generated from the patched model by
`scripts/gen-ik-seeds.ts`.
