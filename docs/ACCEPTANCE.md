# Acceptance checklist

Every claim below is tied to a test, a measured run, or a code path. Raw outputs are in this
directory. "Met" means evidenced here; "partial" means implemented but not fully verified in this
environment.

| # | Criterion | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Train accelerates, cruises and stops using physically coherent forces | **Met** | Equilibrium test: analytic 145.56 km/h vs simulated 145.55 km/h at notch 8, residual 10 N. Full service 110→0 in 487.7 m / 30.8 s (0.957 m/s², 352,985 N = 10.7% of weight). Bench run reaches 117.7 km/h and 112.3 kWh. `tests/physics.test.ts`, `docs/bench-output.txt`. |
| 2 | Brake application is progressive and propagates along the train | **Met** | Triple-valve model with per-car pipe lag. Front car reaches 50 kPa at 1.104 s, rear at 1.967 s: **0.862 s lag**, with the full per-car table printed. The F2 debug overlay shows BP/AR/BC per car live. `[propagation]` in `docs/test-output.txt`. |
| 3 | Brakes recharge; repeated applications can exhaust the air | **Met** | Ten consecutive full applications: brake force 353 → 116 kN (**33%**), AR 457 → 385 kPa, low-air flag set; 120 s recharge returns 353 kN (100%). `[depletion]`. |
| 4 | Wheel slip is possible and has consequences | **Met** | At μ = 0.11 the adhesion limit is 90.6 kN against 180 kN demanded; actual rail force falls to **51.3 kN** (severity 0.99), with the 3.1 Hz stick-slip term, a HUD indicator and an audible slip layer. `[slip]`. Dry rail: 247.1 kN limit, 180 kN demanded, no slip. |
| 5 | Grades affect motion in both directions | **Met** | 1% grade, brakes released: −0.782 m/s after 10 s, 3.91 m rollback. Coasting from 30 km/h for 20 s: uphill 21.7, level 28.3, downhill 34.9 km/h. Gradient is smoothed (20 m + 60 m windows). `[grade]`, `[grades]`. |
| 6 | Signals enforce movement authority; penalty brake works | **Met** | Block propagation test (traffic in H3 → H1 clear, H2 caution, H3 danger); held route stays red; train's own block protected; a red signal produces SPAD + penalty. Overspeed, AWS and vigilance each produce a penalty; safety is configurable off. `tests/systems.test.ts`. |
| 7 | One complete route is drivable end to end with at least 4 stations | **Met** | `npm run drive:check` drives the timetabled service 26.1 km from Ashfield to Cranmoor: **4/4 stops called**, finished, **86.9/100** (punctuality 33.5, stopping 24.7, discipline 20.0, efficiency 8.7), 23.2 min, no overspeeds/SPADs/penalties. `docs/drive-output.txt`. |
| 8 | All cab controls work by mouse and keyboard | **Met** | Every control has a key (README table) and a pickable mesh. Keyboard: P/B/R advanced the tutorial to step 3 and set pantograph/MCB/reverser. Mouse: at 1920×1080 all five lever pick boxes project inside the frame (x 502–1723, y 833); a synthetic drag on each moved master 0 → 0.53, automatic brake 1 → 0, independent 0 → 0.53, dynamic 0 → 0.53 and reverser 0 → forward, also verified at 1024×768. The pantograph button click raised the pantograph and advanced the tutorial. The default cab view is pitched down 0.22 rad so the desk and levers are in frame at 16:9 and 4:3. |
| 9 | Audio responds to real simulation state | **Partial** | WebAudio layers are driven by tractive force/speed, distance-based rail-joint events, brake-cylinder pressure, pipe-pressure deltas and the tunnel flag; `AudioEngine.handle()` is now called with each frame's physics events before they are cleared, so joint clatter, brake hiss, AWS chime, slip squeal and buzzers are wired. The audio context starts on the first gesture. Not audibly verified: this cloud browser has no audio output. Code path: `src/audio/engine.ts`. |
| 10 | Scenario scoring is shown with a breakdown | **Met** | Scorer test prints total 65.2/100 with punctuality/stopping/discipline/efficiency and the raw counts. The results panel was rendered in the running app (total, per-stop rows, energy text); the drive check prints the same breakdown. `tests/systems.test.ts`, `docs/drive-output.txt`. |
| 11 | Physics tests pass and their output is included | **Met** | `npx vitest run`: **26 passed / 26**. Full output in `docs/test-output.txt`. Tests were not weakened; the numbers above are the asserted values. The added tests cover the independent brake in the brake summary, a latched penalty released when safety is disabled, the emergency hold release (BC 0, BP 500 after 35 s) and zero-energy efficiency. |
| 12 | Runs at a stable frame rate; report measured performance | **Partial** | The 240 Hz sim costs ≈6 µs/step (650–700× real time). The render is 300 draw calls / 0.79 M triangles. This VM has software WebGL only and measured ~12 fps at 1920×1200; no GPU was available to verify the 60 fps target on mid-range hardware. Reported honestly rather than claimed. |

## Failure modes avoided

- No `speed = throttle × maxSpeed`: forces are integrated per car, and equilibrium is an emergent
  result that only approximately matches the analytic balance (10 N residual).
- No instant braking: the pipe propagates at 180/250 m/s and the triple valve charges the cylinder
  through a conductance; a full application takes ~1.2 s to reach 50 kPa.
- No camera shake for suspension: slack action comes from the drawgear, and the cab is rigid.
- No procedural terrain: the alignment, stations, signals, tunnel, crossing and scenery are authored
  in `route.json`; vegetation/OLE are placed along the authored alignment and instanced.
- No scope creep: no multiplayer, open world, editor or monetisation.

## Audit pass 1 — fixes applied and checked

| Finding | Fix | Check |
| --- | --- | --- |
| Audio event layers were never called | `applyAudio()` now runs before `processEvents()` clears the frame events and calls `audio.handle()` | Code path inspected; typecheck/build/tests pass |
| No cab control or force display for the dynamic brake | Added a fifth `DYN` lever, `ControlId`/drag mapping, and the traction gauge now reads regenerative force as a negative value | Mouse drag on the projected lever moved it 0 → 0.533 |
| Independent brake invisible; HUD said RELEASED | `brakeSummary().maxCylinderPa` now includes the independent cylinder, so HUD/cab gauge/debug show the real brake state | Browser: independent full → BC 420 kPa, HUD `APPLIED`; new test asserts 420 kPa / 104 kN |
| Safety off left a latched penalty | `SafetySystem.setEnabled(false)` clears penalty, reason and reset flag | New test |
| Zero-energy run scored 10/10 efficiency | Efficiency requires >0.5 kWh of real work | New assertion in the scoring test |
| R-key cycle could diverge from a mouse reverser | Reverser drag syncs the cycle index; restore syncs it too | Typecheck + inspection |
| No difficulty control in the pause menu; saved difficulty was overwritten | Added a difficulty select to the pause menu; the selected scenario default is only applied on a first visit | Build + inspection |
| Tutorial claimed ±0.5 m but accepted 3 m | Tutorial completion predicate is now ±0.5 m | Tests/build |
| Levers sat below the 1080p frame; no cab fit check | Default cab view pitched down 0.22 rad; dynamic lever returned to z −0.3 | At 1920×1080 all five pick boxes are inside the frame and every lever answers a drag; screenshot at 1024×768 |
| Safety off cleared the flag but left the 35 s emergency hold | `releaseSafetyHold()` clears the latch/hold and is called when safety is disabled | New test: hold false, BC 357 → 0 kPa, BP → 500 kPa |
| "APPLIED %" was a fraction of a gauge range | Now the percentage of nominal full-service brake force | Browser/inspection |
| Per-car debug table had no independent brake | Added an IND column and `independentCylinderPa` to `debugCars()` | Build/inspection |

## Audit pass 3 — fixes applied and checked

| Finding | Fix | Check |
| --- | --- | --- |
| Reverser cycle survived a restart (first R could select reverse) | `startRun()` resets the cycle index from the new controls, like restore and drag | Typecheck/build/tests |
| Title difficulty select silently overwritten by a scenario-card click | Card selection no longer writes the difficulty; the title/menu select is the single authority | Typecheck/build; select paths inspected |
| Tutorial card promised advisory safety even when Expert was selected | Copy now says the title-screen difficulty sets the penalties | Build |
| Dead scaffolding (`setAspect`, unused gauge fields, `void head`, `void effectiveDynamic`, empty coach branch, empty audio method) | Removed | Typecheck/build/26 tests |
| Audio event layers wired but never called | Already fixed in pass 1; re-verified by the audit | 26 tests, code path |

## Known gaps

1. **60 fps and LOD not demonstrated on hardware.** The VM is software-rendered and the scenery is
   instanced/chunked but has no discrete LOD meshes. A mid-range GPU test and a real LOD pass are
   required to close this item.
2. **Audio not heard.** The graph is state-driven, but there is no audio device in the cloud browser.
3. **Cab/exterior are stylised.** Low-poly, hand-modelled, readable; not photoreal. The lever label
   plates are small and read at an angle on the desk.
4. **Signal interlocking is a demonstration.** No flank protection, overlaps or approach locking.
5. **The next signal is shown in the HUD, not on a dedicated in-cab instrument.** The HUD block carries
   the aspect, signal name, distance, next limit and next stop; there is no separate cab repeater.
6. **Ballast type is not per-segment.** Rail type (jointed/welded) is per segment; the ballast material
   is uniform along the route. The other per-segment properties (limit, gradient, curvature, tunnel)
   are present and used.
