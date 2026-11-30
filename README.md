# Railsim — Class 88 Driver

**Live:** <https://hrw233.github.io/railsim-class-88/> · **Source:** <https://github.com/HRW233/railsim-class-88>

An authenticity-first UK electric train simulator: a 1-D longitudinal train model with real air
brakes, adhesion, block signalling and a hand-authored 26.1 km route, driven from a modelled cab in
the browser. TypeScript + Three.js, no backend.

![Cab at Ashfield](artifacts/cab-check.png)

## Run it

Node 20+ and a browser with WebGL2.

```bash
npm install
npm run dev          # http://localhost:5173
npm test             # 26 physics/systems tests
npm run typecheck
npm run build
```

Other checks:

```bash
npm run route:check    # validates the route and writes docs/route-map.svg
npm run drive:check    # headless autopilot drives the whole 4-stop service
npx tsx scripts/bench.ts
```

To start a scenario, pick a card on the title screen. The tutorial is selected by default.
F5 saves to `localStorage`, F9 loads, Esc pauses. A saved run can be resumed from the title screen.

## Controls

| Key | Control |
| --- | --- |
| `W` / `S` | Master controller up / down (held) |
| `A` / `D` | Automatic (train) brake apply / release (held) |
| `Q` / `E` | Independent (loco) brake apply / release (held) |
| `C` / `V` | Dynamic / regenerative brake up / down (held) |
| `R` | Reverser: forward → neutral → reverse |
| `P` | Pantograph up / down (only at standstill) |
| `B` | Main circuit breaker open / close |
| `L` | Headlights: off → marker → full |
| `J` | Wipers |
| `H` | Horn (hold) |
| `Space` | AWS acknowledge; vigilance reset if no AWS warning |
| `T` | Vigilance reset |
| `F` | Driver's reminder appliance (DRA) |
| `X` | Emergency brake (full pipe dump) |
| `1` / `2` / `3` | Cab / exterior ride / trackside camera |
| `F1` / `F2` | Keybinding help / physics debug overlay |
| `F5` / `F9` | Save / load |
| `Esc` | Pause and settings |

Every cab control also works with the mouse: **drag** a lever (master, automatic brake, independent
brake, dynamic brake, reverser), **click** a button. Drag empty space to look around the cab. The HUD
is click-through; only its buttons take the pointer.

## Scenarios

1. **First Departure** (tutorial, assisted) — start-up prompts, depart Ashfield, stop at Millbrook.
2. **09:00 to Cranmoor** (standard) — four station calls against the timetable, scored on
   punctuality, stopping accuracy (target ±0.5 m), discipline and traction energy.
3. **Night Rain** (standard) — rain and darkness, a 40 km/h TSR at 23 km, leaf contamination in the
   cutting after Millbrook and a failed unit holding the block beyond Hollow Vale.

## What is modelled

- **Consist:** per-car mass/length/spline position, spring-damper couplers with 40 mm total slack,
  rotational inertia factors 1.08 (loco) / 1.04 (coaches), smoothed gradient, Davis and Röckl curve
  resistance. The drawgear makes starting and stopping visibly run out.
- **Traction:** data-table tractive effort, 2.0 MW constant power, weather-dependent adhesion,
  force-reducing wheel slip with audible slip and an indicator, rate-limited notches.
- **Brakes:** automatic air with per-car pipe, auxiliary reservoir, triple valve and cylinder;
  propagation lag visible in the debug table; independent loco brake; dynamic brake with low-speed
  fade; emergency with local venting and a recharge interlock; reservoir depletion and brake fade.
- **Signalling:** absolute block, clear/caution/danger, route setting, permanent and temporary
  speed restrictions, AWS magnets, vigilance timer, penalty brakes (configurable).
- **Route:** 26.1 km, five stations with 180 m platforms, a tunnel, a level crossing, 350 m minimum
  radius, 1.43% grades, 24 signals, 14 trackside cameras, instanced OLE, fencing and vegetation.
- **Cab:** master controller, train/independent/dynamic brakes, reverser, horn, headlights, wipers,
  DRA, vigilance, pantograph, MCB; live speedometer, brake pipe/cylinder/main reservoir, traction
  effort and limit repeater; free-look, ride and trackside cameras.
- **Audio:** WebAudio graph driven by simulation state — traction hum from actual tractive effort and
  speed, rail-joint clatter from distance events, brake squeal from cylinder pressure at low speed,
  air hiss on pipe changes, horn with tunnel reverb.
- **Scoring:** transparent breakdown of punctuality (40), stopping (30), discipline (20) and
  efficiency (10), with a per-stop table and energy used/regenerated.

## Data files

| File | Contents |
| --- | --- |
| `src/data/vehicles.json` | Loco and coach mass, length, λ, Davis coefficients, brake equipment, adhesion fraction |
| `src/data/tractive-effort.json` | Tractive-effort and dynamic-brake tables (editable) |
| `src/data/route.json` | Alignment, elevation, limits, stations, signals, crossings, tunnel, cameras, scenery |

The loader in `src/data/index.ts` validates every table at start-up and throws a readable error on a
bad edit.

## Architecture

```
src/sim/      pure simulation: units, mathx, track, forces, airbrake, consist,
              signalling, safety, scoring, scenario, world, save
src/data/     editable JSON + validating loader (createWorld, routeStats)
src/render/   environment, track scene, train, cab, view (cameras, picking, signals)
src/ui/       HUD, menus, settings, help, debug, results
src/app.ts    fixed-step loop, input, audio, scenarios, save/resume
```

The simulation layer imports no Three.js types. The renderer reads simulation state; no rendering
value ever feeds back into the physics.

## Verified results

All numbers below are from this checkout; raw output is in `docs/`.

- **26/26 tests pass** (`docs/test-output.txt`).
- Equilibrium: analytic 145.56 km/h, simulated **145.55 km/h** at notch 8, residual 10 N.
- 1% grade, brakes released: **−0.782 m/s after 10 s**, 3.91 m rollback.
- Full service from 110 km/h: **487.7 m / 30.8 s**, mean 0.957 m/s², brake force 352,985 N
  (10.7% of train weight).
- Pipe propagation: front car reaches 50 kPa cylinder at 1.104 s, rear at 1.967 s — **0.862 s lag**.
- Depletion: ten rapid applications take brake force from 353 kN to **116 kN (33%)**; 120 s recharge
  returns 100%.
- Leaf-fall slip: adhesion limit 90.6 kN vs 180 kN demanded; actual rail force **51.3 kN**.
- Headless drive of the full service: 23.2 min, all four stops called, **86.9/100**
  (`docs/drive-output.txt`).
- Simulation cost: **≈6 µs per 240 Hz step**, about 650–700× real time on this VM (`docs/bench-output.txt`).
- Render load at 1080p-class resolution: **300 draw calls, 0.79 M triangles**.

**Frame rate.** The cloud development VM has no GPU (software WebGL), so it renders at roughly 12 fps
at 1920×1200; that is not a valid measurement of the 60 fps target on mid-range hardware, and no such
hardware was available here. The draw-call and triangle budget is the relevant evidence: it is modest
for a 1080p GPU. The 240 Hz simulation itself is measured separately and has ample headroom.

## Known limitations

- No GPU performance measurement in this environment (see above).
- Audio is generated and mixed from real simulation state, but was not audibly verified here (the
  cloud browser has no audio output).
- The signalling is a demonstration interlocking, not a full route-locking system.
- The cab is a low-poly model with canvas instruments; it is readable and operable rather than
  photoreal.
- The exterior is deliberately stylised low-poly with instanced scenery, not photogrammetry.
- Mouse picking was exercised on the pantograph button and all five levers; at 1920×1080 every
  lever's pick box projects inside the frame (x 502–1723, y 833).

## Documents

- [Design note](DESIGN.md) — stack, architecture, equations, constants, simplifications.
- [Acceptance checklist](docs/ACCEPTANCE.md) — each criterion with evidence.
- [Route report](docs/route-report.txt) and [route map](docs/route-map.svg).
- [Test output](docs/test-output.txt), [drive output](docs/drive-output.txt),
  [benchmark](docs/bench-output.txt).
