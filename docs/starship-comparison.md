# Starship full-page comparison — 2026-12-02

## Revision boundary and scope

- Reference: `92a7e33fac1c5e00459a7db2362bc8cb36f4b9e3`.
- Regression baseline: `be50bd98397a4c9efd1083f4efc911db32ec08cb`.
- Candidate: that baseline plus the scoped CSS, contract tests and probe in the
  commit containing this report. Raw runs identify baseline HEAD **and a dirty
  worktree**, not an already-committed candidate; `final-source-identities.txt`
  records the tested file SHA-256s.
- Raw evidence remains outside Git at
  `/root/.hermes/tasks/starship-fullpage-compare/evidence/` (filenames below are
  relative to that directory). No deployment or push is part of this comparison.

## Source and asset facts

| Contract | Reference | Baseline | Candidate |
| --- | --- | --- | --- |
| Desktop `.starship-gltf-stage` | Absolute, `inset: 0`, `100%` width/height | Upper-right `4vh`/`3vw`, `36vw` × `30vw`, capped at 560 × 460 px; compact overrides through 900 px | Full-page again; competing desktop overrides/caps removed; compact rule limited to the existing skipped-mobile range, ≤720 px |
| Canvas / layering | Independent Three.js canvas over Cesium Earth | Still independent | `100%` canvas; stage `pointer-events: none`, `z-index: 7`; fixed wrapper `z-index: 5` retained |
| Homepage model | `/globe/xinjian1.glb?v=20260728`, no fallback | `/globe/xinjian1-opt.glb?v=20260909`, fallback to original URL | Baseline URLs and one-shot fallback unchanged |
| Mobile | Independent renderer skipped at ≤720 px in `src/main.js` | Skip in `src/modules/serverTable.js` | Skip unchanged; no GLB import/mount required |

Both revisions pass `enableStarship: false` to Cesium. The reference homepage
wiring is in `frontend-vite/src/main.js`; baseline wiring moved to
`frontend-vite/src/modules/serverTable.js`. This fix changes neither renderer
JavaScript nor GLBs, camera, pose, drag/rotate/scale/flip handlers or lifecycle
guards. It restores renderer coverage, not a centered or viewport-filling ship.

GLB v2 JSON/accessor counts and embedded-image headers were inspected directly
from Git objects (`inspect-starship-artifacts.mjs`, `final-asset-inventory.json`):

| Artifact fact | Reference original = baseline fallback | Baseline optimized primary |
| --- | --- | --- |
| Bytes | 55,576,056 | 5,386,236 |
| SHA-256 | `dafe8499e2715a9d2649ee3f947e0bc3367183abff2062ba9c99bcee20423322` | `edb6fbe3e2ad989d0349204871217b5dd4015fe6e87f07cacd3c6cf74999f2c6` |
| Meshes / primitives / nodes | 211 / 211 / 472 | 38 / 38 / 44 |
| Summed POSITION accessor entries / triangles | 1,132,683 / 1,265,414 | 671,961 / 482,055 |
| Materials / textures / images | 48 / 25 / 25 | 32 / 26 / 26 |
| Embedded image bytes | 6,759,379 | 535,940 |
| Largest images | 4096 × 4096 PNG | 1536 × 1536 WebP, plus a 64 × 4 palette |
| Required extensions | None | `EXT_meshopt_compression`, `EXT_texture_webp`, `KHR_mesh_quantization` |

Accessor sums are per primitive, not unique scene/world-space vertices. Both
artifacts retain a `Scene` animation with two Bussard channels. The original's
bytes/hash are identical across the two revisions; the optimized model is a
different artifact, not merely the same file with a new URL.

**Why detail may look reduced:** the default model now has fewer triangles and
lower-resolution, differently encoded panel textures, while the compact stage
also changed the projection/raster area. These are concrete source/artifact
differences, not proof of perceived fidelity or its exact cause in any screenshot.
Restoring stage geometry deliberately does not replace the optimized asset.

## Material, texture and FX paths

The reference's monolithic `StarshipShowcase.js` became the baseline renderer
plus `starship/EngineFX.js`, `BussardFX.js`, `ShipMaterials.js`, `NavLights.js` and
`ShipLabel.js`. The last two are material classifiers, not replacement light or
label renderers. Registry maps, native navigation-light policy, metallic hull
adjustments and blue warp/orange Bussard treatment remain represented.

Token comparison records `_rehydrateGltfTextures`, `_normalizeUserModel`,
`_safeSetRendererSize`, `resize`, `_makeGlowTexture` and
`_addBussardCollectorFidelity` as unchanged across extraction. Some EngineFX
methods and interaction-handler installation differ; extraction alone is not
evidence of visual identity. Baseline adds meshopt decoding, a one-shot original
fallback and async-destroy/resource guards. Both revisions use desktop renderer
pixel ratio 1.25, exposure 0.82, ACES filmic/sRGB and a RoomEnvironment path;
there is no source evidence here of those settings being newly degraded.

The rehydrator reads core `texture.source`, whereas all optimized textures use
`EXT_texture_webp.source`; the optimized runtime consequently records 63
rehydration attempts and zero attachments. This is **not** evidence that all
textures are missing: GLTFLoader already supplied mapped materials. The desktop
runtime reports 40/40 cloned model materials with maps, no normal maps, 16 with
emissive maps; the probe traversal includes FX and counts 44 unique materials and
27 unique textures. Exhaust and both Bussard collector effects exist and are
visible; synthetic registry/glow/window rigs are absent. Runtime existence flags
do not establish the visual strength or quality of an effect.

## Regression and runtime evidence

- Original RED: `npm run test:unit -- test/unit/starshipStage.test.js` exited 1,
  five desktop geometry failures / six passes (`focused-red.txt`). The failures
  show actual `36vw`/`48vw` geometry, not a missing-token assertion.
- Original GREEN: stage + lifecycle tests, 19 passes (`focused-green.txt`).
- Final focused command:
  `npm run test:unit -- test/unit/starshipStage.test.js test/unit/starshipLifecycle.test.js test/unit/starshipRuntimeProbe.test.js`
  exited 0: three files, 29 tests (`final-focused.txt`). The stage tests inspect
  the production CSS cascade at 721/900/901/1440/2560 px, including loaded state,
  caps, pointer passthrough and stacking; three compact-stage mutations must fail.
  Mobile tests execute the mount guard at 360/720 px. Probe verdict tests reject
  loaded-but-compact stages/canvases, unknown assets, silent fallback and mobile
  GLB requests or missing skip markers.
- Fresh Chromium at 1440 × 900 and 800 × 900, DPR 1: stage, ship canvas, Earth
  host and Earth canvas all at `(0, 0)` and exactly the viewport's CSS dimensions;
  verdict `desktop-fullpage`, exit 0 (`final-desktop/`, `final-narrow-desktop/`).
  Renderer backing buffers are 1800 × 1125 and 1000 × 1125 respectively. Both
  fetched the optimized asset with the exact byte count/hash above, no fallback.

## Reproduce and close visual acceptance

From `frontend-vite`, with Node supporting global WebSocket and Chromium installed:

```sh
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
node scripts/probe-starship-runtime.mjs 'http://127.0.0.1:5173/?globe=1' /tmp/starship-desktop 1440 900
node scripts/probe-starship-runtime.mjs 'http://127.0.0.1:5173/?globe=1' /tmp/starship-mobile 390 844
node scripts/probe-starship-runtime.mjs 'http://127.0.0.1:5173/?globe=1' /tmp/starship-fallback 1440 900 fallback
```

The probe only accepts loopback URLs, uses a fresh profile with cache/service
worker bypass, and saves `runtime.json`, `viewport.png` and `chromium.txt`. It
records revision/dirty state, GLB requests/responses and response-byte SHA-256,
final model URL/fallback, material/texture inventory, FX flags, pose and geometry.
Exit 0 distinguishes **desktop full-page success** from **intentional mobile
skip**, which requires the explicit `skipped-mobile` marker, no ship/canvas and no
GLB requests. Forced-fallback mode must load the reported fallback asset. Network
and runtime errors remain in the JSON; a geometry pass is not an error-free app
or a complete visual acceptance result.

**Unverified visual evidence:** current-revision screenshots exist, but no
same-viewport screenshot from `92a7e33` exists in this task's evidence. No visual
parity, restored original detail, cross-revision pixel comparison or interactive
gesture acceptance is claimed. To close this gap, serve an isolated export of
the reference (without resetting this worktree), run this probe against both
revisions at 1440 × 900 with the same browser/GPU/DPR, capture final URL/hash and
pose, control Earth camera/date and animation time, and inspect paired screenshots
for panel/registry readability, specular lighting and engine/Bussard FX. Comparing
candidate normal and forced fallback isolates asset choice from stage coverage;
it does not substitute for a reference-revision screenshot.
