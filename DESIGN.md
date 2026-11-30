# Design note — Railsim: Class 88 Driver

## Stack

TypeScript 5.6, Three.js r169, Vite 5.4, Vitest 2. Browser WebGL2, 1080p target, no backend,
accounts or networking. The brief's browser option gives the shortest path to a simulator a
reader can run and inspect. Three.js is only a renderer: `src/sim` is plain TypeScript with no
engine types and runs unchanged under Node for the tests and the headless drive check.

## Architecture

`src/sim` — units, track, forces, air brake, consist dynamics, signalling, safety, scoring,
scenario, save/load, world. `src/data` — editable JSON (vehicles, traction/dynamic curves, route)
and a validating loader. `src/render` — route, environment, train, cab, cameras. `src/ui` — HUD,
menus, debug, help. `src/app` — fixed-step loop, input, audio, scenarios.

The application runs a fixed 240 Hz accumulator, calling `world.step(1/240)` a whole step at a time;
rendering interpolates car positions and runs at the display rate. Simulation is therefore
deterministic and independent of frame rate, and a slow frame cannot change the physics — it only
undersamples the picture.

## The model

**Consist.** One Class 88 (84 t, λ = 1.08) and six Mk3a coaches (42 t each, λ = 1.04): 336 t,
160 m. Each car is a 1-DOF point on the track spline, state = arc length and speed. Couplers are
spring-dampers with free slack: k = 20 MN/m, c = 0.6 MN·s/m, ±20 mm slack, 1.5 MN cap. Per car:

```
(λ·m)·a = F_tractive − F_brake − F_Davis − F_curve − F_grade − F_coupler
```

λ multiplies inertial mass only; gravity and adhesion use true mass. Semi-implicit Euler at 240 Hz
plus a reduce-toward-zero friction clamp, so a braked train holds a grade at rest without creep or
jitter. Slack action is an emergent result of the drawgear, not an animation.

**Traction.** The tractive-effort curve is a data table: 180 kN to 40 km/h, constant power
(2.0 MW: 60 kN at 120 km/h), 44 kN at 158 km/h and zero at 165 km/h (160 km/h equipment limit).
Adhesion available is `F = μ·m·g` with μ = 0.30 dry, 0.18 rain, 0.24 fog, 0.30 clear night,
0.11 leaf film. If demanded effort exceeds the limit, the rail force collapses to
`0.86 − 0.28·severity` of the limit with a 3.1 Hz stick–slip term: the loss is real force, audible,
and flagged. The controller handle is rate-limited (1.2/s; ~1.5 s to full power).

**Braking.** Automatic air brake: brake pipe 500 kPa released, 350 kPa full service. Every car has
a 70 L auxiliary reservoir and 28 L brake cylinder, lumped isothermal `pV`; the triple valve applies
when `p_aux − p_pipe > 25 kPa` and only releases when the pipe has been restored above the
reservoir. Pipe propagation is a first-order lag with `τ = L_car / c`, c = 180 m/s normal and
250 m/s emergency. Measured front-to-rear application lag: **0.862 s**. Emergency vents each car's
pipe locally and needs 35 s, pipe > 490 kPa and all reservoirs > 485 kPa to recover. The main
reservoir is 800 kPa; auxiliary reservoirs recharge through a defined conductance, so ten rapid full
applications reduce brake force to **33%** (measured) and 120 s of recharge restores it to 100%.
Independent brake: 90 kN direct on the loco. Dynamic brake: table, 130 kN peak at 60 km/h, fading to
zero below 4 km/h. Full service from 110 km/h stops in **487.7 m / 30.8 s** (0.957 m/s², 10.7% of
train weight).

**Route and resistance.** 26.1 km, five stations, 24 signals, a 1.05 km tunnel, a level crossing,
minimum radius 350 m, grades +1.43% / −1.08%. Gradient is smoothed over a 20 m baseline and a 60 m
box, curvature over 16 m; `F_grade = −m·g·sin θ`. Davis resistance per kN of vehicle weight:
loco `1.4 + 0.012v + 0.0004v²`, coach `1.6 + 0.020v + 0.00055v²` (v in km/h). Curve resistance uses
Röckl's `6.3/(R−55)` N/kN — 0.021 N/kN at 350 m — which agrees with the brief's
`0.0005·wheelbase/R` approximation within 15%.

**Signalling and safety.** Absolute block, three aspects, route setting by scenario. A block
occupied by any car of the train or by scripted traffic is danger; the block before it is caution.
AWS magnets sit 190 m before each signal; a vigilance timer runs while moving. Unacknowledged AWS,
vigilance expiry, sustained overspeed or a SPAD applies a penalty (full emergency) brake; safety is
configurable off for assisted difficulty. Permanent limits and temporary speed restrictions come
from route/scenario data, with a warning before the penalty threshold.

## Deliberate simplifications

- One train; other traffic is scripted block occupancy, not simulated vehicles.
- Lumped isothermal air volumes: no pipe friction, leakage, compressor cycling or brake rigging
  geometry. Brake force is linear in cylinder pressure.
- Longitudinal dynamics only: no lateral/vertical motion, suspension travel, wheel–rail creep or
  flange contact; the cab is rigid. Slack action is longitudinal.
- Weather changes adhesion and visibility at scenario start; there is no rail-wetting transient.
- The signalling is a demonstration interlocking (no flank protection, overlaps or approach locking).
- Energy is measured at the rail: traction / 0.88 drive efficiency + 60 kW auxiliary; regeneration
  is credited at 65%.
- Scenery is placed by hand and instanced; no procedural world generation.
