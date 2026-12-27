# ciesmotion

`ciesmotion` is a browser editor for Alight Motion template packages. Open an `alight.link` link, an Alight Motion share link, a `.zip` project zip, or a `.xml` file. Preview the project on a timeline, replace images in the Media panel, and download an edited `.zip` with the new image bytes embedded.

Rendering runs on CanvasKit (Skia compiled to WebAssembly) in software raster mode so it works in headless and remote browsers. If CanvasKit fails to load, `src/render.ts` draws with Canvas 2D instead.

## Run locally

Install Bun, then run:

```bash
bun install
bun run build
bun server.ts
```

The server listens on `http://localhost:8000`. Set `PORT` to change the port. Run `bun run build` after editing files in `src/`. The server serves `public/app.js`, so rebuild before testing browser changes.

To rebuild `public/easing.wasm`, install a clang toolchain with the `wasm32` target and run:

```bash
CLANG=/path/to/clang++ bun run build:wasm
```

## How to use

1. Paste a share link and click Load template, or open a `.zip` or `.xml` file. Drop a file anywhere on the page to load it.
2. Press Space or the play button to play the preview and audio tracks. Use the timeline slider to seek.
3. In the Media panel, click Replace on an image card to pick a replacement image. Click Reset on a card to restore its original bytes.
4. Click Export project or Download edited .zip to download the edited `.zip`.

## What the preview supports

- Layers and groups: transforms, parent chains, nested group retiming, blend modes, borders, drop shadows, linear and radial and sweep gradients, clipping masks, shape masks, and text masks built from glyph alpha.
- 3D and camera: 4×4 transforms, tilt, Z position, `<camera>` perspective and orthographic projection, depth sorting, focus blur, fog, and lights.
- Models: `.obj` and `.gltf` and `.glb` files from the project zip, loaded by `src/models.ts` with node transforms, material colors, UV textures, and per-face lighting.
- Text: SkParagraph and HarfBuzz shaping with ligatures, Arabic and RTL runs, and fallback fonts. Google Fonts load on demand through `/api/font`. Fonts bundled in the project zip (`.ttf` or `.otf`) load for `imported?name=` references. Bundled DejaVu fonts cover missing font files.
- Text effects and physics: text on a path, text shake, blips, cursor and classic progress reveals, spacing, font weight, counters, timecode, and rigid body shatter simulation at 120 Hz (`src/textphysics.ts`).
- Effects: all 197 effect definitions from AbsentMotion are included in `public/effects/`. `src/effectdefs.ts` converts Alight parameter names and ranges through `foreign.json`. Effects run either as native Skia draws or through SkSL `CanvasKit.RuntimeEffect` shaders. All 288 Alight keys in `foreign.json` map to a native or SkSL path.
- Particles and motion: snow, sparks, confetti, bubbles, dust, hearts, stars, and petals, plus shake, swing, oscillate, spin, stretch, jitter, and echo motion effects.

## Audio playback

`src/audio.ts` plays `<audio>` tracks during preview. Each track gets its own `<audio>` element backed by a blob URL made from the file bytes in the project zip. This works for MP3, WAV, and M4A files, and for audio tracks inside MP4 files.

Audio sync follows the transport:

- Pressing play starts active tracks. Pressing pause stops them.
- Seeking the timeline moves track positions. Loop wrap resets them.
- Each track plays between its `startTime` and `endTime`. `inTime` and `outTime` trim the source clip. `speed` sets playback rate. `<gain>` sets volume and supports keyframes.

## Export rules

- Export copies the input zip entries and overwrites replaced media entries under their original names.
- Export recomputes SHA-1 lines in `manifest.txt` for replaced files.
- Export leaves the project XML unchanged. Effect parameters and media URIs in XML are not rewritten.

## Performance behavior

- Rendering is on demand. No animation frame loop runs while playback is paused.
- CanvasKit draws to a software canvas (`MakeSWCanvasSurface`) and pools offscreen buffers to avoid repeated pixel allocations.
- SkSL passes render at display-scaled resolution, capped at 1400 px on fast browsers.
- At startup, `src/ck.ts` times a small SkSL draw once. Slow WebAssembly interpreters get a smaller per-pass pixel budget (80 px maximum side) so no single shader pass triggers a long-task kill.
- Tile grids cull cells outside the viewport. Motion blur uses fewer samples on slow interpreters.
- A monotonic load counter cancels superseded loads when you open a second project before the first one finishes.

## Code layout

- `server.ts` serves static files and proxies two endpoints. `/api/resolve` resolves Alight short links to project zip downloads. It blocks private hosts and caps downloads at 256 MB. `/api/font` fetches Google Fonts CSS and TTF files and caches them.
- `src/amxml.ts` parses scene XML into `Scene` and `Layer` types and evaluates keyframes and value links.
- `src/ckrender.ts` is the primary CanvasKit renderer.
- `src/ck.ts` loads CanvasKit, fonts, the font provider, and the SkSL speed calibration.
- `src/effectdefs.ts` loads effect JSON and SkSL definitions and converts parameters.
- `src/audio.ts` manages preview audio elements and timing math.
- `src/models.ts` loads OBJ and glTF meshes.
- `src/textphysics.ts` runs the text rigid body solver.
- `src/render.ts` is the Canvas 2D fallback renderer.
- `src/zip.ts` reads and writes ZIP files with no dependencies.

## Known limits

- Audio inside nested group scenes is not scheduled on the main timeline. Audio effects such as equalizers are kept in XML and export but are not applied in preview. Sound starts only after a user gesture because of browser autoplay rules. Browser builds compiled without an audio stack reject playback and the preview continues silently.
- Palette and threshold child textures are generated from parameters rather than AbsentMotion's full matrices. The `extent` and `glyphs` child shaders use synthetic helper images.
- Backdrop snapshots copy the main canvas before a layer draws. Complex backdrop stacks can differ from multi-pass layer graphs in Alight Motion.
- Text physics uses its own impulse solver with parameters matching `TextPhysics.kt`, not dyn4j. Skinned models render in their bind pose.
- Exported XML keeps original `sig` attributes. Alight Motion's own importer was not tested here. If Alight Motion rejects replaced media on import, re-link media inside Alight Motion.
- If CanvasKit fails to load, the Canvas 2D fallback does not draw SkSL shaders, 3D cameras, models, or particles.

## Tests

`bun test` runs unit tests for ZIP parsing, easing parity, physics, audio timing, UTF-8 offset conversion, and `polar` parameter conversion.

Browser tests use `playwright-core` and Chromium at `/usr/bin/chromium`. Start `bun server.ts` on port 8000 before running them:

```bash
node test/native-color.mjs     # color filter matrix offsets (pixel checked)
node test/audio-play.mjs       # WAV playback, trim, gain, boundaries, seek, pause
node test/race-load.mjs        # overlapping project loads
node test/stress-memory.mjs    # WASM memory stability across 80 renders
node test/features-xml.mjs     # fonts, tilt, clouds, text effects
node test/shaping-xml.mjs      # Arabic and ligature shaping, font weight, spacing
node test/native-params.mjs    # foreign.json parameter conversion
node test/effects-xml.mjs      # effect stack rendering
node test/xml-features2.mjs    # masks, gradients, borders, retiming, value links
node test/textmask-xml.mjs     # glyph-alpha text masks
node test/camera-xml.mjs       # 3D camera and focus blur
node test/model-draw.mjs       # model lighting and brush overlays
node test/model-texture.mjs    # model UV textures
node test/ck-compile-all.mjs   # compiles all 197 SkSL definitions
node test/check-link.mjs       # renders a live Alight share link (needs network)
node test/mobile.mjs           # phone layout and touch target sizes
node test/e2e.mjs              # link load, image replace, zip download (needs network and sample fixtures)
```

## Credits and license

This project is licensed under the Apache License 2.0. See `LICENSE` and `NOTICE`.

AbsentMotion
Copyright 2026 The AbsentMotion authors

Based on AbsentMotion by the AbsentMotion authors, https://github.com/Comett1225/AbsentMotion

Effect definitions, `foreign.json`, the `foreign` parameter rules, easing and noise math, motion math, and particle formulas derive from AbsentMotion. Text shaping uses SkParagraph and HarfBuzz through CanvasKit 0.42. Bundled fallback fonts are DejaVu fonts. Google Fonts are served from Google under their respective font licenses.
