# AM Template Studio

Web template editor for Alight Motion project packages. Paste an `alight.link` / Alight Motion share link (or open a `.zip` / `.xml`), preview the project on a canvas timeline, replace any image layer from the Media panel, and download the edited package with the new pictures embedded.

## Run

```bash
bun run build          # bundles src/main.ts -> public/app.js (minified)
bun server.ts          # serves http://localhost:8000 + link resolver proxy
```

Package as a systemd service or container for production. `PORT` overrides 8000.

## How it maps to AbsentMotion

The upstream repo (`Comett1225/AbsentMotion`) is a full Kotlin + C++/Skia editor for Android, iOS, desktop and web-less platforms. A full APK-to-WASM recompilation is not practical:

- Existing "APK in the browser" projects are emulators or decompilers, not source ports: `Aditya1404Sal/wasmdroid` (full Android emulator in WASM, multi-GB, heavy), `felix021/wasmany` (clean-room runtime for iOS/Android binaries), `jiusanzhou/apkman` (DEX/manifest tooling), `mtrofin/wasm-android-demo` (NDK Skia sample). None compiles an APK to a browser app.
- AbsentMotion's renderer depends on native Skia, JNI and Android media stacks, so the useful approach is a focused web port of the pieces needed for template preview and media swap.

What was ported / reused directly:

- **Renderer → CanvasKit (Skia/WASM)**: `public/ck/canvaskit.js` + `canvaskit.wasm` (CanvasKit 0.42, Skia compiled to WebAssembly) back `src/ckrender.ts`. Layers use Skia paths, clips, `saveLayer` with `ColorFilter.MakeMatrix` / `ImageFilter.MakeBlur` / `MakeDropShadow`, linear/radial gradient shaders, `drawImageRect`, and `Font`/`drawText` with bundled DejaVu fallback fonts (`public/fonts`). `src/render.ts` remains as an automatic Canvas 2D fallback if CanvasKit fails to load.
- **Effect definitions → SkSL runtime**: `public/effects/` contains AbsentMotion's `foreign.json` and all 197 effect definitions (JSON params + SkSL shaders) plus their lookup images (`public/effects/*.png`). `src/effectdefs.ts` converts raw Alight Motion XML parameters into each definition's parameter space; `src/ckrender.ts` compiles the SkSL with `CanvasKit.RuntimeEffect` and runs multi-pass `makeShaderWithChildren` image filters. This covers swirl/twirl, bulge, wavewarp, clouds, starfield, lightning, kaleidoscope, spherize, box/cube/tunnel, displacement maps, glass, grain/bumpmap and the rest of the Alight effect keys, including `blurred`/`backdrop`/palette/threshold child shaders. Volumetric Clouds maps onto the Clouds shader with its own coverage/light/shadow parameters.
- **Fonts**: Google Fonts (`googlefonts?name=...&weight=...`) are fetched on demand through `/api/font` (server proxy to Google Fonts CSS/TTF, cached) and loaded into CanvasKit as real typefaces; fonts bundled inside a project `.zip` (`.ttf`/`.otf`) are registered for `imported?name=...` text layers. Bundled DejaVu faces remain the fallback.
- **3D camera, tilt, lights and models**: layers use 4×4 world matrices with inherited parent tilt and `location` Z. Camera layers (`<camera>`) drive perspective or orthographic projection with animated FOV, rotation and position, `ignoreCamera` overrides, depth sorting (`depthOrder`), focus blur and fog. `light` layers illuminate model layers (`light` types ambient/directional/point with color, intensity and falloff). `model` layers load `.obj` and `.gltf`/`.glb` files from the project `.zip` (`src/models.ts`), apply node transforms, normalize to unit bounding radius, render with a UV texture atlas and per-face lighting through Skia `drawVertices`, `spin`, `size` and material tints.
- **Layer effects & text effects**: native motion/filter effects read parameters through the `foreign.json` converter (`effectParamScalar`/`effectParamColor`) so Alight parameter names and scales match AbsentMotion's math. Complex spatial/color effects with ported SkSL (`flip` 3D, spin/zoom blur, stretch, `hsl`/`hueshift`, `colorize`, `threshold`, `posterize`, `lensblur`, etc.) run directly through the SkSL pipeline; `wipe`, `tile` and standard color/blur/shadow filters use native Skia paths. `parenthelper` handles locked/weighted parent scale/rotation and auto-rotate rolling; `backdrop`/`lift` (Copy Background) fills layers from the pre-layer surface snapshot respecting `mix` and `mask` before later effects run; `volumetricclouds` maps onto the Clouds shader.
- **HarfBuzz text shaping & animation**: SkParagraph (`ParagraphBuilder` + `TypefaceFontProvider`) shapes text with ligatures, contextual Arabic/complex-script forms, RTL runs and script fallback fonts while preserving glyph IDs for per-glyph effects. Text effects include `textpath` (cubic, circle, or layer guide below via `pathLayer`), `textshake`, `textblips`, `textprogress` (cursor cut and classic appearances), `texttransform`, `textspacing` (em units), `fontweight` (variable font axes plus loaded Google weights), `counter`, `timecode` and `textrandomizer`.
- **Text physics**: `src/textphysics.ts` runs a deterministic 120 Hz impulse-based 2D rigid-body simulation mirroring `TextPhysics.kt`: solid compound word until first impact then shatter with kicks, restitution, Coulomb friction, spin, floor (`colliderMode` 0), collider layer polygons (mode 1), screen walls (mode 2), extra `collider2d` shapes from sibling layers, impact fade and cached snapshots.
- **Layer structure features**: value links (`<valueLink>` with multiply/add/delay, cycle guard), clipping masks (`clippingMask`), path masks and true glyph-alpha text masks (`DstIn` offscreen masks), `<border>` and `<shadow>` edges, `<gradient>` (linear/radial/sweep), `<path-stroke>` flags, freehand `<drawing>` strokes (pressure bands, fill and eraser tools, drawing progress and stroke color) and `<paint>` brush overlays, `applyToChildren` effect inheritance, `pathLayer` for move-along-path, and group retiming (`stretch`, `loop`, `loop-stretch`, `frame` animation, `retimeIn`/`retimeOut`/`retimeLength`/`speedMap`).
- **Particles**: `particles.cpp` simulation (continuous/burst/beat emission, gravity, wind, drag, swirl, depth perspective, paper confetti flipping, colour modes) is ported into `src/ckrender.ts` with CanvasKit-drawn snow/sparks/confetti/bubbles/dust/hearts/stars/petals/layer particles.
- **Easing core → wasm32**: `wasm/easing_min.cpp` is a freestanding port of `shared/cpp/easing.cpp` (`ParseEasing`/`Ease`: cubicBezier, bounce, elastic, cyclic, random/simplex, step, elasticStep, reverse). Compiled to a 6.9 KB `public/easing.wasm` with clang `--target=wasm32 -nostdlib`; JS imports `Math.cos`/`Math.pow`/`Math.sin`/`fmod`. The frontend calls it for every keyframe interpolation, plus motion noise/wave/displacement.
- **Link resolution**: `server.ts` mirrors `shared/kotlin/.../ProjectLink.kt`: `alight.link` → `alight.page.link` → `alightcreative.com/am/share/u/<uid>/p/<pid>` → `firebasestorage.googleapis.com/.../share%2Fu%2F<uid>%2Fp%2F<pid>%2Fprojectfiles.zip?alt=media`. The browser cannot fetch Firebase directly (no CORS), so `/api/resolve` proxies it with host/size/timeout checks.
- **Scene semantics**: `src/amxml.ts` follows `shared/cpp/scene.cpp`: normalized keyframe time (`(t - start)/(end - start)`), layer transform fields (`location`, `scale`, `rotation`, `opacity`, `pivot`, `skew`), parent chains, media fill modes, color parsing (`#aarrggbb`), text wrapping.
- **Media package layout**: `amproj:<filename>` URIs map to files in the zip root; `manifest.txt` SHA-1 lines are refreshed on export.

## Architecture (small on purpose)

- `src/zip.ts` — ~120-line ZIP reader (stored + deflate via `DecompressionStream`) and stored ZIP writer. No dependencies.
- `src/amxml.ts` — AM XML parser + animation evaluator.
- `src/ckrender.ts` — Skia/CanvasKit renderer (primary): 2D/4×4 transforms, camera projection and lights, parent composition, nested groups with retiming, path and glyph-alpha masks, blend modes, media cover/fit/stretch/crop, vector shapes and SVG outlines/strokes, SkParagraph text shaping + per-glyph effects/physics/text-on-path, motion blur, color/blur/shadow filters, gradients, vignette, chroma/luma key, pixelate/mosaic, tile/repeat/scatter/path motion, drawing progress, freehand drawings, freehand paint, borders/edges, backdrop/lift, echo, particles and generic SkSL effects. Snapshot wrappers are always deleted before their owning surfaces (CanvasKit pixel-buffer ownership rule).
- `src/models.ts` — OBJ and glTF/GLB mesh loader with node transforms, material colors/textures and unit-radius normalization.
- `src/textphysics.ts` — deterministic 120 Hz rigid-body text physics simulation.
- `src/effectdefs.ts` — effect definition loader, `foreign.json` conversion for both generic SkSL and native effects, parameter caches and support reporting.
- `src/render.ts` — Canvas 2D fallback renderer if CanvasKit fails to load.
- `src/ck.ts` — CanvasKit loader, DejaVu fallback typefaces, Google/imported font cache, `TypefaceFontProvider` for SkParagraph, and one-time SkSL speed calibration (`skslPerf` budget tier).
- `src/main.ts` — UI state, link/file loading, model & font loading, media replacement, export, playback loop.
- `public/easing.wasm` — compiled easing core.
- `server.ts` — Bun static server + `/api/resolve` link proxy + `/api/font` Google Fonts TTF proxy (validated family/weight, cached, CORS enabled).

Output bundle is ~210 KB JS + 6.9 KB easing wasm + CanvasKit wasm (7.3 MB, cached by the browser) + ~2.1 MB fallback fonts + ~1.7 MB effect JSONs (fetched per scene) + ~9 MB effect lookup images (fetched on demand). Rendering is on-demand (no rAF loop while paused), images are decoded once and cached as `ImageBitmap` / CanvasKit `Image`, DPR capped at 2, playback skips work below 0.001 opacity, and tile grids cull offscreen cells in canvas CTM space (motion-blur sample counts drop from 6–8 to 3–4 on slow WASM). Project loads carry a monotonic `loadVersion` so a newer file/link/demo always cancels superseded in-flight loads cleanly instead of disposing shared surfaces. The CanvasKit surface is software raster (`MakeSWCanvasSurface`) so it renders consistently in headless/remote browsers; generic SkSL layers render at display-scaled resolution up to 1400 px, and one-time startup calibration scales per-pass SkSL pixel budgets down on slow/interpreted WASM runtimes (e.g. software-only remote browsers) so single passes stay well under long-task timeouts.

## Limitations

- Video layers draw frames when the browser can decode them (synchronized by seeking the HTMLVideoElement). `<audio>` tracks (MP3/WAV/M4A and audio tracks inside MP4 containers) play in preview through `src/audio.ts`, synced to transport play/pause, seek, loop wrap, layer start/end windows, trim (`inTime`/`outTime`), `speed`, and `<gain>` volume envelopes; audio DSP effects are kept in XML/export but not applied in preview. All 288 Alight effect mappings in `foreign.json` are rendered natively or through SkSL; original XML effect entries are preserved unchanged in exports.
- Generic SkSL effects run on CPU Skia raster (up to 1400 px offscreen on fast browsers, down to an 80×80 pass cap on ultra-slow WASM interpreters detected at startup), so dense stacks of expensive shaders are heavier than GPU playback in the mobile app and previews on slow WASM runtimes trade SkSL raster resolution for responsiveness. Palette and threshold child textures are synthesized from effect parameters rather than AbsentMotion's full palette/threshold matrices; `extents`/`glyphs` child shaders receive simple synthetic helper textures.
- Backdrop/lift uses a snapshot of the main surface taken before the layer draws; palette/masked groups and complex effect stacks approximate AbsentMotion's multi-pass layer graph. Text physics uses an in-house impulse solver matching `TextPhysics.kt` parameters rather than dyn4j itself. Skinned 3D models render their bind/node pose (bone dynamics are not simulated). Google Fonts require network access to `fonts.googleapis.com`/`fonts.gstatic.com` via `/api/font`; offline or missing font files fall back to bundled DejaVu. Imported fonts load when `.ttf`/`.otf` files are inside the project `.zip`.
- If CanvasKit cannot load, the app automatically falls back to the Canvas 2D renderer (`src/render.ts`), which does not support the full SkSL/3D/model feature set. The layout is responsive for phones (single-column view, sticky header, 40px touch controls).
- Export replaces media bytes in place under the original filename (and updates `manifest.txt` hashes); the XML is unchanged. For XML-only uploads with `content://` URIs, replaced media is added under its filename, which may need relinking in Alight Motion.
- The `/api/resolve` proxy allows public http(s) only, blocks private/local hosts, caps downloads at 256 MB and follows at most a handful of redirects.

## Tests

```bash
bun test               # zip + easing parser + wasm core parity
node test/e2e.mjs      # browser e2e (requires server on :8000, chromium, network for the sample link)
node test/check-link.mjs  # renders the multi-group preset at several timestamps
node test/mobile.mjs   # mobile layout overflow and touch-target check
node test/features-xml.mjs # fonts, tilt, parenthelper, backdrop, clouds, text effects
node test/camera-xml.mjs   # 3D camera, depth, focus blur, inherited tilt
node test/xml-features2.mjs # value links, clipping masks, gradients, borders, guide-layer path, loop retiming
node test/textmask-xml.mjs # glyph-alpha text masks (pixel checked)
node test/shaping-xml.mjs  # HarfBuzz Arabic/ligatures, fontweight, em spacing, cursor textprogress
node test/native-params.mjs # foreign parameter conversion for native/SkSL effects and motion
node test/model-draw.mjs   # OBJ model lighting, drawing layers, brush paint overlays
node test/model-texture.mjs # UV texture atlas and drawVertices material textures
node test/physics.test.ts  # text physics unit tests (via bun test)
node test/ck-compile-all.mjs # compiles all 197 SkSL definitions in CanvasKit
node test/race-load.mjs      # concurrent boot + immediate file upload race guard
```
