# ciesmotion

`ciesmotion` is a browser editor for Alight Motion template packages. Open an `alight.link` link, an Alight Motion share link, a `.zip` project zip, or a `.xml` file. Preview the project on a timeline with Full, Half, or Quarter preview quality, play synced audio, replace images and videos in the Media panel, edit text layers in the Text panel, download an edited `.zip` with the new media and text embedded, or export the video as an `.mp4` file.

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
3. In the Media panel, click Replace on an image or video card to swap that asset. Click Reset on a card to restore its original bytes. Edit any text layer in the Text panel under the media list. Use the Preview quality buttons in the Project panel to switch between Full, Half, and Quarter quality for the preview only.
4. Click Export project or Download edited .zip to download the edited `.zip`.
5. Click Export MP4 to download the rendered video as `.mp4`. Pick resolution, frame rate (30 fps by default for faster export, project fps up to 60 fps available), and whether to include the audio track. Click Start export and keep the tab open until the file downloads.

## Preview engines

Two renderers are available and chosen per file:

- Alight Motion projects (XML with `amver` or `amplatform`, including share links and Alight `.zip` downloads) use the Open Motion WebGL engine. `src/omengine.ts` hosts Open Motion in a same-origin iframe from `public/openmotion/` and sends it load, render, media replacement, and capture commands over `postMessage` RPC. Sending buffers by structured clone keeps all arrays and bridge calls inside the Open Motion iframe realm, and a coalesced render queue drops stale frames instead of backing up messages. Effects run as compiled WebGL shaders with layer and group result caching. If the WebGL context fails or a required effect shader fails to compile, `ciesmotion` shows a notice, records the reason on `document.body`'s `data-webgl-error` attribute, and falls back to CanvasKit.
- Other XML files use the CanvasKit Skia renderer in `src/ckrender.ts`. It draws Skia paths, filters, gradients, masks, 3D cameras, models, particles, text shaped by HarfBuzz and SkParagraph, and 197 AbsentMotion SkSL effect definitions. If CanvasKit fails to load, `src/render.ts` draws with Canvas 2D.

`src/effectdefs.ts` converts Alight parameter names and ranges through AbsentMotion's `foreign.json` for the CanvasKit renderer. All 288 Alight keys in `foreign.json` map to a native or SkSL path.

## MP4 video export

Export MP4 renders the timeline offline frame by frame instead of recording playback in real time, so slow GPUs or software WebGL do not drop frames or change playback speed. Video frames are encoded with WebCodecs `VideoEncoder` to H.264 (`avc1`, High profile preferred, falling back through Main and Baseline profiles when supported) and muxed with `mp4-muxer` into a standard `isom` MP4 with fast-start metadata.

- For WebGL projects each frame is rendered inside the Open Motion iframe via `renderAt` and read back as raw RGBA pixels over `postMessage` with a transferable `ArrayBuffer`. CanvasKit projects draw the current frame onto a 2D canvas in the page.
- Audio tracks are decoded with `AudioContext.decodeAudioData` and mixed offline into 48 kHz stereo PCM (`mixPcmTracks` in `src/mp4export.ts`), using the same `audioSpecForLayer` and `computeAudioFrame` rules as preview playback: clip windows, `inTime`/`outTime`, `speed`, `gain` curves, looping, and a 2 ms fade at clip edges. The mix is encoded with `AudioEncoder` to AAC (`mp4a.40.2`) when the browser supports AAC encoding, and to Opus in MP4 (`opus` track) when AAC encoding is unavailable, for example on open-source Linux Chromium builds. Chrome, Edge, Firefox, and VLC play both. If the browser supports neither AAC nor Opus encoding, the MP4 is exported without an audio track.
- Cancellation stops between frames or during encoder queue waits, closes encoders cleanly, and restores the previous preview timestamp.
- `mp4-muxer` (MIT, Copyright (c) 2023 Vanilagy) is bundled into `public/app.js`. Its license text is in `THIRD_PARTY_NOTICES.txt`.

## Audio playback

`src/audio.ts` plays top-level `<audio>` tracks during preview. Each track uses its own `<audio>` element backed by a blob URL from the project zip bytes. This works for MP3, WAV, and M4A files and for audio tracks inside MP4 files.

Audio behavior follows these rules:

- Each track plays between `startTime` and `endTime`. `inTime` and `outTime` trim the source clip, `speed` sets playback rate, and `<gain>` sets volume with optional keyframes.
- Position is set when a track enters its window or when you seek or jump on the timeline. During steady playback the browser's audio clock runs without position rewrites, which avoids seek stalls.
- Open Motion's own audio elements stay muted, so tracks never play twice.
- Audio inside nested group scenes is not scheduled on the main timeline. Audio effects such as equalizers stay in XML and export but are not applied in preview.

## Media and text editing and export

Replacing an image or video updates the media resource in our project model and pushes the new bytes to the WebGL layer instances for that media URI. Video layers are rehydrated with the new source, texture and frame caches clear, and the current frame redraws immediately. Editing a text layer updates the matching preview layer and re-renders it.

Export uses the input zip entries, not the preview renderer:

- Replaced image and video entries are overwritten under their original filenames.
- Edited text layers rewrite only their `<content>` element in the project XML. Duplicate layer IDs are matched by occurrence order. When no text is edited, the XML is exported byte-for-byte unchanged.
- SHA-1 lines in `manifest.txt` are recomputed for replaced media and an edited project XML when listed.
- Preview quality (Full, Half, Quarter) affects the live preview only. MP4 export and comparison captures always render at full quality.

## Fonts on WebGL previews and reference renders

For `font="imported?name=..."` text layers, both the WebGL engine bridge and the reference renderer load the actual font file through `/api/fontfile?name=`:

1. If the project zip bundles a font file with the same filename, its bytes are used directly.
2. Otherwise `server.ts` resolves the font on demand. It checks a small map of exact author packages on DaFont for common Alight fonts, then searches DaFont and downloads the matching package zip. It picks the entry matching the requested filename or stem and verifies TrueType or OpenType magic bytes. An OnlineWebFonts lookup runs only if DaFont finds nothing.
3. Resolved font bytes are cached in server memory (up to 64 files) and served with CORS and cache headers. Browsers load them into `FontFace` under a per-filename family alias with weight range `100 900`.

Font files are fetched at runtime and never committed to this repository. Many Alight fonts are demo or personal-use licenses that restrict redistribution, so bundling them would break their terms. If a specific font cannot be fetched, the bridge falls back to a close Google Font from `/api/font` so text still renders.

Text weight defaults to 400 unless the XML `weight` attribute or `font` `weight=` parameter sets it. This matches Open Motion's `importAppearance` behavior. Standard non-imported font family names load through `/api/font`.

## Reference vs website comparison

Open `/compare.html` (or click Compare in the editor header) to compare a reference render against the live website preview at exact timestamps. It loads `somebody to you - @prstfaiz` by default, and you can paste another share link or open a `.zip` or `.xml` file. Pass `?url=` to preload a specific share link.

The page shows three canvases and a per-layer table:

- Reference (`src/refrender.ts`): Canvas 2D renderer using Alight XML timing and transform rules. It uses normalized `localTime`, destination-keyframe easing through `easing.wasm`, `LeadIn` on early location keyframes, conjugated-pivot transforms, parent composition, group inner-center mapping and group retiming, bottom-to-top XML paint order, `mask` (`destination-in`) and `exclude` (`destination-out`) blending, `clippingMask` runs, half-extent `size` rectangles, rounded corners, media cover fit, text wrapping, and the real font files loaded through `/api/fontfile`.
- Website preview: the live editor loaded in a same-origin iframe. Each capture seeks and renders the project inside that iframe and returns a PNG data URL over `postMessage`, so cross-realm canvas or DOM transfers never occur.
- Difference: pixel heatmap with red boxes and IDs for missing layers and orange boxes for wrong content.

Each row in the table gives a layer's XML ID, tag, label or text, status, owned pixel count, non-background share on reference and website (website non-background is checked within 6 px so thin glyph strokes do not false-flag), color match share (best match within 3 px), and screen bounding box in output pixels. Status values are `missing` (reference has content and website draws almost nothing near it), `wrong` (website content is nearby but matches under 20 percent of pixels), `partial`, `ok`, and `not-visible`.

Use the time slider, exact millisecond input, Play comparison, or Scan whole timeline. The Missing / wrong only checkbox filters the table.

To generate a static report and PNG pairs from the command line with Playwright and Chromium at `/usr/bin/chromium`, run with `server.ts` on port 8000:

```bash
bun run compare
node tools/compare-preset.mjs comparison-out "883,900,950,1000,1300,6500"
```

Set `COMPARE_URL` to point at a different server. The script writes `ref-*.png`, `site-*.png`, `diff-*.png`, `report.html`, and `summary.json` to `comparison-out/` (gitignored).

The reference does not simulate SkSL blur, distortion, shake, motion blur, or text-transform shaders pixel for pixel. Use `missing` to find elements absent from the website, and inspect `wrong` and `partial` rows against the side-by-side images.

## Performance behavior

- Alight projects render on WebGL instead of CPU Skia raster. Layer and group outputs are cached by `AMEffectGPU` between frames.
- `server.ts` gzip-compresses static HTML, JS, CSS, JSON, and WASM files larger than 4 KB. The Open Motion engine HTML drops from 10.4 MB uncompressed to about 4 MB over the network, and shaders compile once per page session.
- Preview quality can be switched between Full (100%), Half (50%), and Quarter (25%) in the Project panel. Low-memory or touch phones start at Half (Quarter on 2 GB devices), desktop starts at Full. The choice is stored locally and only affects the live preview. Preview canvas and raster resolution scale with the setting. MP4 export and comparison captures force full quality.
- CanvasKit (7.3 MB WASM) and AbsentMotion effect definitions load lazily only when a non-Alight XML project or the CanvasKit fallback needs them. WebGL projects skip them at startup.
- On WebGL projects the main page keeps lightweight media thumbnails and defers full image and video decoding to the WebGL iframe or to the CanvasKit fallback. Full-resolution media is decoded on demand only if WebGL fails.
- The versioned OpenMotion engine document is cached immutably, so repeat visits skip the gzipped download. Its 2.8 MB of inline graph textures and 0.5 MB camera tracker WASM now load on demand from `public/openmotion/assets/`, and the 5.95 MB main script is minified to 4.66 MB. The document dropped from 10.49 MB raw / 4.09 MB gzip to 5.48 MB raw / 1.35 MB gzip.
- The hidden engine iframe is preloaded from the page HTML and reused by `OmEngine`, overlapping engine load with app boot. Hidden editor UI rebuilds are disabled in the engine bridge, and preview motion blur sample counts scale with preview quality while export and compare captures keep full samples.

### Measured performance

Run `TMPDIR=/tmp node tools/bench-preview.mjs` with the server on port 8000 and `/tmp/preset-pkg.zip` present. The profile uses a 390x844 touch viewport, 2 GB device memory, and 4x CPU throttling.

Two back-to-back old (commit `798dc17`) versus new runs on the same machine:

- Demo cold first preview: 10.2s to 8.0s in the first pair. The second pair was noisy under shared CPU load (10.3s to 12.6s), so treat cold timing as dominated by parsing and compiling OpenMotion's 4.66 MB inline script plus font and WebGL setup, not network bytes.
- Transferred preview bytes: 4.40 MB to 1.67 MB, a consistent 62 percent reduction.
- OpenMotion load phase profile: `restore` dropped from about 8.7s to 2.0s after disabling hidden UI rebuilds; fonts and GPU preparation now run concurrently.
- Full quality preset frame median: 245ms to 52ms in the first pair and 263ms to 113ms in the second. Half quality median: 41ms to 22ms. Quarter quality stays around 23 to 35ms median.
- True ceiling: 100x is not physically reachable with this engine architecture. On the weak-phone profile, a Quarter frame already spends about 23 to 35ms in the software WebGL renderer, so 100x would require under 0.3ms per frame. Cold load is limited by parsing and executing OpenMotion's inline script and shader setup. The landed win is 62 percent less payload, about 4x faster OpenMotion restore, and roughly 2x to 5x faster full quality frame medians with all rendering, effects, editing, and export behavior intact.
- On the CanvasKit path, a one-time SkSL speed benchmark lowers per-pass offscreen resolution on slow WebAssembly interpreters. Tile grids cull offscreen cells and motion blur uses fewer samples there.
- Every project load checks a monotonic `loadVersion` counter, and `OmEngine.cancelPending()` invalidates queued WebGL loads. A slow project load cannot mount over a newer project you opened after it.

## Code layout

- `server.ts` serves static files with optional gzip and three proxy endpoints. `/api/resolve` resolves Alight links to project zips while blocking private hosts and capping downloads at 256 MB. `/api/font` fetches and caches Google Fonts TTF files. `/api/fontfile` fetches and caches imported font files by filename.
- `src/main.ts` owns UI state, loading, the transport loop, image replacement, audio lifecycle, and zip export.
- `src/omengine.ts` wraps the Open Motion WebGL iframe and talks to it over `postMessage` RPC. Renders are coalesced so only the newest pending frame is queued.
- `public/openmotion/engine-bridge.js` is our bridge script inside the Open Motion iframe. It loads XML and zip media, loads real imported fonts via `/api/fontfile`, applies `cornerRadius` properties to rounded rectangles, mutes Open Motion audio, renders frames, swaps image textures, and answers RPC messages.
- `src/ckrender.ts` is the CanvasKit renderer. `src/ck.ts` loads CanvasKit and fonts.
- `src/effectdefs.ts` loads effect JSON and SkSL definitions and converts parameters.
- `src/amxml.ts` parses scene XML and evaluates keyframes and value links.
- `src/audio.ts` manages preview audio elements and pure timing math.
- `src/models.ts` loads OBJ and glTF meshes. `src/textphysics.ts` runs the text rigid body solver.
- `src/render.ts` is the Canvas 2D fallback. `src/zip.ts` reads and writes ZIP files with no dependencies.
- `src/mp4export.ts` handles MP4 encoding (`mp4-muxer`, WebCodecs H.264 and AAC or Opus) and offline audio mixing.
- `src/refrender.ts` implements the independent reference renderer for comparison frames.
- `src/compare.ts` and `public/compare.html` drive the side-by-side comparison page. `tools/compare-preset.mjs` writes frame PNGs and an HTML report from the command line.
- `src/main.ts` also listens for same-origin `postMessage` commands (`ciesMsg`) for zip or XML loading and frame capture. It replies with `postMessage` strings so callers never pass DOM nodes or cross-realm typed arrays across windows.

## Known limits

- Audio inside nested group scenes does not play. Sound starts only after a user gesture because of browser autoplay rules. Browser builds compiled without an audio stack reject playback and the preview continues silently. Audio-less remote builds such as `blood-browser`'s current build have no `AudioContext` and reject even WAV playback.
- Open Motion's WebGL preview uses Open Motion's layer model. Effects Open Motion cannot compile trigger automatic fallback to CanvasKit. The CanvasKit fallback can misplace or omit grouped and masked Alight layers. Check `data-webgl-error` on `document.body` when that happens.
- On a machine with no hardware GPU, headless browsers use SwiftShader (CPU-emulated WebGL), which runs far below hardware GPU frame rates. Real GPUs run the WebGL passes in hardware.
- In the CanvasKit path, palette and threshold child textures are synthesized from parameters. Complex backdrop stacks can differ from Alight Motion's multi-pass graph. Text physics uses its own impulse solver, not dyn4j. Skinned models render in bind pose.
- MP4 audio is Opus in MP4 on browsers without WebCodecs AAC encoding. Players that reject Opus inside MP4 (some Apple native players) can still play AAC MP4s exported from Safari or Chrome with AAC support, or play the file in Chrome or VLC. Export renders every frame with a seek, so exports take longer than real-time playback on software WebGL. MP4 export on browsers without `VideoEncoder` H.264 support reports an error instead of downloading a broken file.
- Exported XML keeps original `sig` attributes. Alight Motion's own importer was not tested here. If Alight Motion rejects replaced media on import, re-link media inside Alight Motion.

## Tests

`bun test` runs unit tests for ZIP parsing, easing parity, physics, audio timing, UTF-8 offset conversion, and `polar` parameter conversion.

Browser tests use `playwright-core` and Chromium at `/usr/bin/chromium`. Start `bun server.ts` on port 8000 before running them:

```bash
node test/om-preview.mjs       # WebGL preview, audio play, live replace pixels, lossless zip export
node test/preview-quality.mjs  # preview quality levels, effects active, native-resolution capture
node test/edit-media-text.mjs  # text edits, duplicate IDs, video replacement, exported XML and manifest
node test/mp4-export.mjs       # MP4 export dialog, H.264 and audio tracks, decoded video pixels and audio peak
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
