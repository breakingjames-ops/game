# Astralis physics audit

Source revision `dfc3fb66cbe427791bd2d19bea2b963e7c7d9ce6` for #5 / KAN-15. The shipped browser entry point is exactly the audited source. Claude authored the test harness through the installed supervisor. The worker hit its five-minute deadline, so the coordinator recovered and reviewed the saved test, verified the native process tree had stopped, and wrote this evidence.

## Results

Run `node --test tests/physics.test.mjs` with Node 22 or newer. All 38 tests passed on the Windows host in 1.042 s. The harness reads the actual inline game script, seeds its random number generator, isolates browser/audio dependencies and checks each preset, trajectory, one-step/paused behavior, and collisions.

- Constant motion matched the exact toy case within 1e-12. Symmetric and asymmetric no-collision cases preserved linear momentum within 1e-9 times the summed momentum scale plus a small absolute floor.
- Merge preserved total mass and linear momentum. The survivor retains the primary body's center, and the engine resolves one collision pair per substep. Shatter removes both colliding bodies. These are current gameplay rules and do not claim a physical conservation model for every mode.
- Relative softened energy drift over 3,000 frames was 1.159e-8 for the seeded binary preset and 4.129e-11 for solar. These are characterization measurements for those inputs.
- The allocation probe counted four Float64Array constructions per step with two bodies, confirming the allocation gap already documented in the feature assignments.
- Trajectory statuses follow the preview's thresholds. A straight line in an empty world can carry the default BOUND ORBIT label. This label does not certify a physical orbital classification.

## Browser observation

The standalone command below starts Chrome headless with a separate temporary profile. It tests the exact HTML file locally. At a 1244×615 canvas, three Binary bodies and 18 Chaos bodies rendered. Pause and resume passed, with zero captured page errors. The headless check took 4.819 s including browser startup. Sampled display counters were 14 fps and 60 fps respectively. The program started amid another local workload, so these samples do not establish comparative or device performance.

```powershell
node tools/browser-smoke.mjs $chromeExecutable (Resolve-Path index.html) $scratchDirectory
```

The native timeout receipt remains part of the record. Coordinator verification is complete for these cases. The installed Hydrogen review scope excludes this repository, so the requested named-model review remains pending.

## Follow-up repairs

The follow-up began from draft revision `9e4ed4dd365bfb92887853ca73a5d3a59edf874c`. Claude's repair `969d4563efd329346c0582ec507a19d679bcabc0` reuses acceleration arrays and aligns preview overlap with the simulation's geometric rule. A preview that reaches its horizon now says TRAJECTORY. The draft incorporates the reviewed HTML changes for paused debris and narrow controls from [#1](https://github.com/breakingjames-ops/game/pull/1) and [#3](https://github.com/breakingjames-ops/game/pull/3).

Hydrogen repaired the clock to advance on elapsed browser time. The coordinator reproduced one more exact-boundary rounding error and fixed it by accumulating milliseconds. The clock clamps each RAF interval to 100 ms and discards elapsed pause time when playback resumes. Drawing can continue while paused without aging or moving debris.

The old source failed four focused regressions. The final candidate passed 46 Node tests, including matched simulation at 30, 60, 120 and 144 Hz at exact frame boundaries. Chrome smoke passed for Binary, Chaos and pause/resume. All 13 controls were inside the viewport and reachable at 320×568, 390×844, 720×720 and 1280×720. The 4.474-second headless run reported zero page errors. Physical Chromebook and hosted release checks are tracked separately.
