# ciesmotion

`ciesmotion` is a browser editor for Alight Motion template packages. Open an `alight.link` link, an Alight Motion share link, a `.zip` project zip, or a `.xml` file. Preview the project on a timeline, play synced audio, replace images in the Media panel, and download an edited `.zip` with the new image bytes embedded and the XML unchanged.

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
2. Press Space or the play button to play the preview and audio tracks. Drag the timeline slider to seek.
3. In the Media panel, click Replace on an image card to pick a replacement image. Click Reset on a card to restore its original bytes.
4. Click Export project or Download edited .zip to download the edited `.zip`.

## Preview engines

Two renderers are available and chosen per file:

- Alight Motion projects (XML with `amver` or `amplatform`, including share links and Alight `.zip` downloads) use the Open Motion WebGL engine. `src/omengine.ts` hosts Open Motion in an isolated same-origin iframe from `public/openmotion/` and places its WebGL canvas in the stage. Effects run as compiled WebGL shaders with layer and group result caching. If the WebGL context fails or a required effect shader fails to compile, `ciesmotion` falls back to CanvasKit.
- Other XML files use the CanvasKit Skia renderer in `src/ckrender.ts`. It draws Skia paths, filters, gradients, masks, 3D cameras, models, particles, text shaped by HarfBuzz and SkParagraph, and 197 AbsentMotion SkSL effect definitions. If CanvasKit fails to load, `src/render.ts` draws with Canvas 2D.

`src/effectdefs.ts` converts Alight parameter names and ranges through AbsentMotion's `foreign.json` for the CanvasKit renderer. All 288 Alight keys in `foreign.json` map to a native or SkSL path.

## Audio playback

`src/audio.ts` plays top-level `<audio>` tracks during preview. Each track uses its own `<audio>` element backed by a blob URL from the project zip bytes. This works for MP3, WAV, and M4A files and for audio tracks inside MP4 files.

Audio behavior follows these rules:

- Each track plays between `startTime` and `endTime`. `inTime` and `outTime` trim the source clip, `speed` sets playback rate, and `<gain>` sets volume with optional keyframes.
- Position is set when a track enters its window or when you seek or jump on the timeline. During steady playback the browser's audio clock runs without position rewrites, which avoids seek stalls.
- Open Motion's own audio elements stay muted, so tracks never play twice.
- Audio inside nested group scenes is not scheduled on the main timeline. Audio effects such as equalizers stay in XML and export but are not applied in preview.

## Image replacement and export

Replacing an image updates the image resource in our project model and pushes the new bytes to the WebGL layer instances for that media URI. Layer texture caches clear and the current frame redraws immediately.

Export uses the input zip entries, not the preview renderer:

- Replaced media entries are overwritten under their original filenames.
- SHA-1 lines in `manifest.txt` are recomputed for replaced files.
- Project XML is exported byte-for-byte unchanged.

## Fonts on WebGL previews

Open Motion renders text with Canvas 2D fonts on WebGL layers. For `imported?name=` fonts missing from the project zip, the engine bridge maps known names to close Google Fonts loaded through `/api/font`:

- `Extenda` maps to `Antonio`
- `WestayScript` maps to `Dancing Script`
- `The Philadelphia Story` maps to `Playfair Display`
- `Cool` maps to `Permanent Marker`
- `Jimmy Collins` maps to `Caveat`
- Other missing imported fonts map to `Inter`

Installing real TTF files with the same names into the project zip is not required for preview, but Alight Motion itself will use the original fonts on the device.

## Performance behavior

- Alight projects render on WebGL instead of CPU Skia raster. Layer and group outputs are cached by `AMEffectGPU` between frames.
- `server.ts` gzip-compresses static HTML, JS, CSS, JSON, and WASM files larger than 4 KB. The Open Motion engine HTML drops from 10.4 MB uncompressed to about 4 MB over the network, and shaders compile once per page session.
- On software-only WebGL adapters such as SwiftShader, `public/openmotion/index.html` sets preview quality to `0.5` at startup. Hardware GPUs use Open Motion's auto quality setting.
- On the CanvasKit path, a one-time SkSL speed benchmark lowers per-pass offscreen resolution on slow WebAssembly interpreters. Tile grids cull offscreen cells and motion blur uses fewer samples there.
- Every project load checks a monotonic `loadVersion` counter, and `OmEngine.cancelPending()` invalidates queued WebGL loads. A slow project load cannot mount over a newer project you opened after it.

## Code layout

- `server.ts` serves static files with optional gzip and two proxy endpoints. `/api/resolve` resolves Alight links to project zips while blocking private hosts and capping downloads at 256 MB. `/api/font` fetches and caches Google Fonts TTF files.
- `src/main.ts` owns UI state, loading, the transport loop, image replacement, audio lifecycle, and zip export.
- `src/omengine.ts` wraps the Open Motion WebGL iframe and mounts its canvas safely across project swaps.
- `public/openmotion/engine-bridge.js` is our bridge script inside the Open Motion iframe. It loads XML and zip media offline, maps missing fonts, mutes Open Motion audio, renders frames, and swaps image textures.
- `src/ckrender.ts` is the CanvasKit renderer. `src/ck.ts` loads CanvasKit and fonts.
- `src/effectdefs.ts` loads effect JSON and SkSL definitions and converts parameters.
- `src/amxml.ts` parses scene XML and evaluates keyframes and value links.
- `src/audio.ts` manages preview audio elements and pure timing math.
- `src/models.ts` loads OBJ and glTF meshes. `src/textphysics.ts` runs the text rigid body solver.
- `src/render.ts` is the Canvas 2D fallback. `src/zip.ts` reads and writes ZIP files with no dependencies.

## Known limits

- Audio inside nested group scenes does not play. Sound starts only after a user gesture because of browser autoplay rules. Browser builds compiled without an audio stack reject playback and the preview continues silently. Audio-less remote builds such as `blood-browser`'s current build have no `AudioContext` and reject even WAV playback.
- Open Motion's WebGL preview uses Open Motion's layer model. Effects Open Motion cannot compile trigger automatic fallback to CanvasKit.
- On a machine with no hardware GPU, headless browsers use SwiftShader (CPU-emulated WebGL), which runs far below hardware GPU frame rates. Real GPUs run the WebGL passes in hardware.
- In the CanvasKit path, palette and threshold child textures are synthesized from parameters. Complex backdrop stacks can differ from Alight Motion's multi-pass graph. Text physics uses its own impulse solver, not dyn4j. Skinned models render in bind pose.
- Exported XML keeps original `sig` attributes. Alight Motion's own importer was not tested here. If Alight Motion rejects replaced media on import, re-link media inside Alight Motion.

## Tests

`bun test` runs unit tests for ZIP parsing, easing parity, physics, audio timing, UTF-8 offset conversion, and `polar` parameter conversion.

Browser tests use `playwright-core` and Chromium at `/usr/bin/chromium`. Start `bun server.ts` on port 8000 before running them:

```bash
node test/om-preview.mjs       # WebGL preview, audio play, live replace pixels, lossless zip export
node test/audio-play.mjs       # CanvasKit path WAV playback, trim, gain, boundaries, seek, pause
node test/native-color.mjs     # CanvasKit color filter matrix offsets (pixel checked)
node test/race-load.mjs        # overlapping project loads
node test/stress-memory.mjs    # WASM memory stability across 80 renders
node test/features-xml.mjs     # CanvasKit fonts, tilt, clouds, text effects
node test/shaping-xml.mjs      # CanvasKit Arabic and ligature shaping, font weight, spacing
node test/native-params.mjs    # foreign.json parameter conversion
node test/effects-xml.mjs      # CanvasKit effect stack rendering
node test/xml-features2.mjs    # masks, gradients, borders, retiming, value links
node test/textmask-xml.mjs     # glyph-alpha text masks
node test/camera-xml.mjs       # 3D camera and focus blur
node test/model-draw.mjs       # model lighting and brush overlays
node test/model-texture.mjs    # model UV textures
node test/ck-compile-all.mjs   # compiles all 197 SkSL definitions
node test/check-link.mjs       # renders live Alight share links on WebGL (needs network)
node test/mobile.mjs           # phone layout and touch target sizes (needs network and sample file)
node test/e2e.mjs              # link load, image replace, zip download (needs network and sample fixtures)
```

## Credits and license

This combined work is distributed under the GNU General Public License v3.0 because it includes Open Motion code. See `LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.txt`, and `LICENSES/Apache-2.0.txt`.

WebGL Alight preview engine and iframe bundle come from Open Motion by Hada45, https://github.com/Hada45/Open-Motion, licensed under GPL-3.0. Third-party libraries bundled inside Open Motion are listed in `THIRD_PARTY_NOTICES.txt`.

AbsentMotion
Copyright 2026 The AbsentMotion authors

Based on AbsentMotion by the AbsentMotion authors, https://github.com/Comett1225/AbsentMotion

Effect definitions, `foreign.json`, easing and noise math, motion math, and particle formulas derive from AbsentMotion and remain under the Apache License 2.0. The CanvasKit renderer uses CanvasKit 0.42 (Skia and HarfBuzz) and bundled DejaVu fallback fonts.
