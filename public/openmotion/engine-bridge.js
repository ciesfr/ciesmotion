(function () {
  const AL = window.AMLinkPackageImporter;
  const loadedFonts = new Map();
  let assetSeq = 0;
  let sourceToIds = new Map();
  let lastInfo = null;

  window.omsPreviewRasterCap = function (layer) {
    const stack = layer && layer.effectStack ? layer.effectStack : [];
    for (const fx of stack) {
      if (!fx || fx.enabled === false) continue;
      const id = String(fx.specId || (fx.amEffect && fx.amEffect.id) || '');
      if (/(?:pagecurl|bendwarp|magnifybg)$/.test(id)) return 0.25;
    }
    return 1;
  };
  try { if (typeof window.toast === 'function') window.toast = function () {}; } catch (e) {}
  try { if (typeof persistentStore !== 'undefined' && persistentStore) persistentStore.saveCurrent = function () { return Promise.resolve(); }; } catch (e) {}
  try { if (typeof autosave !== 'undefined' && autosave) { if (autosave.stop) autosave.stop(); if (autosave.clear) autosave.clear(); } } catch (e) {}


  function fontMapFor(raw) {
    if (!raw || !String(raw).startsWith('imported?')) return null;
    const m = String(raw).match(/[?&]name=([^&]+)/);
    if (!m) return null;
    let stem = m[1];
    try { stem = decodeURIComponent(stem); } catch (e) {}
    stem = stem.replace(/\.ttf$/i, '').toLowerCase();
    if (/script|westay/.test(stem)) return { family: 'Dancing Script', weight: 600 };
    if (/extenda|condens|narrow|tall/.test(stem)) return { family: 'Antonio', weight: 700 };
    if (/philadelphia/.test(stem)) return { family: 'Playfair Display', weight: 600 };
    if (/jimmy|collins/.test(stem)) return { family: 'Caveat', weight: 600 };
    if (/cool/.test(stem)) return { family: 'Permanent Marker', weight: 400 };
    if (/happytime/.test(stem)) return { family: 'Luckiest Guy', weight: 400 };
    if (/helveticaneue|helvetica|arial/.test(stem)) return { family: 'Inter', weight: /light|thin/.test(stem) ? 300 : 600 };
    return { family: 'Inter', weight: 600 };
  }

  const importedFontCache = new Map();

  function importedFontAlias(fname) {
    let h = 5381;
    const s = String(fname).toLowerCase();
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return 'amfont_' + h.toString(36);
  }

  function ensureImportedFont(fname, files, style) {
    const key = String(fname).toLowerCase() + '|' + (style || 'normal');
    if (importedFontCache.has(key)) return importedFontCache.get(key);
    const p = (async () => {
      const alias = importedFontAlias(fname);
      try {
        let buf = null;
        const want = String(fname).split(/[\\/]/).pop().toLowerCase();
        for (const item of files || []) {
          const base = String(item.name || '').split(/[\\/]/).pop().toLowerCase();
          if (base && base === want && item.data && item.data.byteLength > 1000) { buf = item.data; break; }
        }
        if (!buf && !/^(?:happytime|helveticaneue)/i.test(want)) {
          const res = await fetch('/api/fontfile?name=' + encodeURIComponent(fname));
          if (res.ok) buf = await res.arrayBuffer();
        }
        if (buf && buf.byteLength > 1000) {
          const face = new FontFace(alias, buf, { weight: '100 900', style: style === 'italic' ? 'italic' : 'normal' });
          await face.load();
          document.fonts.add(face);
          return { family: alias, real: true };
        }
      } catch (e) {}
      const fallback = fontMapFor('imported?name=' + fname);
      if (fallback) { await ensureFont(fallback); return { family: fallback.family, real: false }; }
      return { family: 'sans-serif', real: false };
    })();
    importedFontCache.set(key, p);
    return p;
  }

  function ensureFont(mapped) {
    const key = mapped.family + '|' + mapped.weight;
    if (loadedFonts.has(key)) return loadedFonts.get(key);
    const p = (async () => {
      try {
        const res = await fetch('/api/font?family=' + encodeURIComponent(mapped.family) + '&weight=' + mapped.weight + '&italic=0');
        if (!res.ok) return false;
        const buf = await res.arrayBuffer();
        const face = new FontFace(mapped.family, buf, { weight: '100 900', style: 'normal' });
        await face.load();
        document.fonts.add(face);
        return true;
      } catch (e) { return false; }
    })();
    loadedFonts.set(key, p);
    return p;
  }

  function muteOmAudio() {
    for (const l of window.model.layers || []) {
      if (l.type === 'audio') {
        l.volume = 0;
        if (l.audio) { try { l.audio.muted = true; l.audio.volume = 0; } catch (e) {} }
      }
    }
  }

  function clearGpuCache() {
    try {
      const st = window.omsAMGPU.state(window.renderer);
      window.omsAMGPU.clearLayerCache(st);
    } catch (e) {}
  }

  async function waitVideoFrames(timeoutMs) {
    try {
      const model = window.model;
      if (!model || !Array.isArray(model.layers)) return false;
      const t = Number(model.time) || 0;
      const active = model.layers.filter((l) => {
        if (!l || !(l.type === 'video' || l.video) || !l.video || l.hidden) return false;
        if (typeof model.layerActiveAt === 'function') return model.layerActiveAt(l, t);
        const s = Number(l.start) || 0;
        const d = Number(l.duration) || 0;
        return t >= s - 0.001 && t <= s + d + 0.001;
      });
      if (!active.length) return false;
      const ready = () => active.every((l) => {
        const v = l.video;
        if (!v || v.readyState < 2 || v.seeking) return false;
        if (!l.frameCacheReady) return false;
        return Math.abs((Number(l.frameCacheTime) || 0) - (Number(v.currentTime) || 0)) <= 0.12;
      });
      if (ready()) return false;
      const deadline = performance.now() + Math.max(0, timeoutMs || 0);
      while (!ready() && performance.now() < deadline) {
        for (const l of active) {
          const v = l.video;
          if (!v || v.readyState < 2 || v.seeking) continue;
          if (l.frameCacheReady && Math.abs((Number(l.frameCacheTime) || 0) - (Number(v.currentTime) || 0)) <= 0.12) continue;
          try { l.cacheVideoFrame?.(false); } catch (e) {}
        }
        if (ready()) break;
        await new Promise((resolve) => setTimeout(resolve, 24));
      }
      return true;
    } catch (e) { return false; }
  }

  function applyPreviewPerf(value) {
    const q = Number(value) || 1;
    try {
      if (window.omsMotionBlur && window.omsMotionBlur.limits) {
        window.omsMotionBlur.limits.previewSamples = q >= 0.999 ? 64 : q >= 0.5 ? 32 : 16;
      }
    } catch (e) {}
  }

  window.OMBridge = {
    info() { return lastInfo; },

    async load(xmlText, files, xmlName) {
      const __t = {}; let __mark = performance.now(); const __tick = (k) => { const n = performance.now(); __t[k] = Math.round(n - __mark); __mark = n; };
      try { applyPreviewPerf(localStorage.getItem('oms_preview_quality') || '1'); } catch (e) {}
      try {
        if (window.ui && typeof window.ui.rebuildAll === 'function') window.ui.rebuildAll = function () {};
        if (window.timeline && typeof window.timeline.rebuild === 'function') window.timeline.rebuild = function () {};
        if (window.omsEditorAmbient && typeof window.omsEditorAmbient.nudge === 'function') window.omsEditorAmbient.nudge = function () {};
      } catch (e) {}
      try { if (window.clock && window.clock.stop) window.clock.stop(); } catch (e) {}
      for (const l of window.model.layers || []) {
        try { if (l.video) l.video.pause(); if (l.audio) l.audio.pause(); } catch (e) {}
      }
      const scene = window.XMLBridge.parse(xmlText, xmlName || 'project.xml');
      __tick('parse');
      if (!scene.layers || !scene.layers.length) throw new Error('Project XML produced no layers');

      const needed = new Set(scene.layers.filter(l => l.sourceRef).map(l => AL.fileName(l.sourceRef)));
      const groups = AL.mediaAliasGroups(scene, needed);
      const byKey = new Map();
      let assetIdx = 0;
      for (const item of files || []) {
        if (!item || !item.data || !item.data.byteLength) continue;
        const blob = new Blob([new Uint8Array(item.data)], { type: item.type || 'application/octet-stream' });
        const base = String(item.name || '').split('/').pop();
        const asset = {
          entry: { name: item.name, filename: item.name, uri: item.name.indexOf('amproj:') === 0 ? item.name : 'amproj:' + item.name },
          blob,
          id: 'asset_' + (++assetIdx) + '_' + Math.random().toString(36).slice(2, 8),
        };
        const tokens = AL.mediaTokens(asset.entry);
        for (const k of AL.mediaKeys(asset.entry)) byKey.set(k, asset);
        byKey.set(item.name, asset);
        byKey.set(base, asset);
        for (const [name, group] of groups) {
          if ([...group].some(t => tokens.has(t))) {
            byKey.set(name, asset);
            for (const alias of group) byKey.set(alias, asset);
          }
        }
      }
      AL.attachMedia(scene, { byKey });

      const fontById = new Map();
      const fontJobs = [];
      sourceToIds = new Map();
      const radiusById = new Map();
      try {
        const xdoc = new DOMParser().parseFromString(xmlText, 'application/xml');
        for (const el of Array.from(xdoc.querySelectorAll('shape'))) {
          const cr = Array.from(el.children).find(c => c.tagName === 'property' && c.getAttribute('name') === 'cornerRadius');
          if (!cr) continue;
          let v = parseFloat(cr.getAttribute('value'));
          if (!Number.isFinite(v)) { const kf = cr.querySelector('kf'); v = kf ? parseFloat(kf.getAttribute('v')) : NaN; }
          const sz = Array.from(el.children).find(c => c.tagName === 'property' && c.getAttribute('name') === 'size');
          const dims = sz ? (sz.getAttribute('value') || '').split(/[\s,]+/).map(Number) : [];
          if (Number.isFinite(v)) radiusById.set(el.getAttribute('id'), { r: v, w: (dims[0] || 0) * 2 });
        }
      } catch (e) {}
      for (const l of scene.layers) {
        if (l.type === 'shape' && l.amImport && l.amImport.sourceId) {
          const rr = radiusById.get(l.amImport.sourceId);
          if (rr && (!rr.w || Math.abs((+l.w || 0) - rr.w) < 4)) { l.radius = rr.r; if (l.kf) delete l.kf.radius; }
        }
        l._amPlayErrorShown = true;
        if (l.type === 'audio') l.volume = 0;
        if (l.sourceRef) {
          const arr = sourceToIds.get(l.sourceRef) || [];
          arr.push(l.id);
          sourceToIds.set(l.sourceRef, arr);
        }
        const rawFont = (l.amImport && l.amImport.font) || l.fontFamily || '';
        if (l.type === 'text' && typeof rawFont === 'string' && rawFont.startsWith('imported?')) {
          const m = rawFont.match(/[?&]name=([^&]+)/);
          let fname = m ? m[1] : '';
          try { fname = decodeURIComponent(fname); } catch (e) {}
          if (fname) {
            const wm = rawFont.match(/[?&]weight=(\d+)/);
            if (wm) l.fontWeight = Number(wm[1]) || 400;
            else if (!l.fontWeight) l.fontWeight = 400;
            const style = l.fontStyle === 'italic' ? 'italic' : 'normal';
            fontJobs.push(ensureImportedFont(fname, files || [], style).then(res => {
              l.fontFamily = res.family;
              fontById.set(l.id, res.family);
            }));
          }
        } else if (l.type === 'text' && l.fontFamily) {
          const fam = String(l.fontFamily).trim();
          if (fam && !/^(sans-serif|serif|monospace|system-ui)$/i.test(fam)) {
            fontJobs.push(ensureFont({ family: fam, weight: l.fontWeight || 400 }));
          }
        }
      }
      const fontsPromise = Promise.all(fontJobs);
      const gpuPromise = window.omsAMGPU.prepare(window.renderer, scene.layers);
      await fontsPromise;
      clearGpuCache();
      __tick('fonts');

      __tick('beforeGpu');
      const gpuState = await gpuPromise;
      __tick('gpuPrepare');
      const usedIds = window.omsAMGPU.requiredEffects(scene.layers);
      const failedEffects = [...(gpuState.engine.failedEffects || [])].filter(id => usedIds.has(id));

      if (window.clock && window.clock.stop) window.clock.stop();
      window.model.restore(scene, { timeOverride: 0 });
      __tick('restore');
      window.model.playing = false;
      for (const l of window.model.layers) {
        l._amPlayErrorShown = true;
        if (fontById.has(l.id)) l.fontFamily = fontById.get(l.id);
        if (l.type === 'audio') l.volume = 0;
      }
      try { window.renderer.clearNativeExportTarget(); } catch (e) {}

      const toWarm = window.model.layers.filter(l => l.type === 'image' || l.type === 'video');
      const failures = [];
      const waitLayerMedia = async (l) => {
        try {
          try { if (window.model && typeof window.model.hydratePreviewLayer === 'function') window.model.hydratePreviewLayer(l, { all: true }); } catch (e) {}
          if (l.type === 'image') {
            const img = l.img;
            if (!img) return;
            if (img.complete && img.naturalWidth > 0) return;
            await new Promise((resolve) => {
              if (img.complete && img.naturalWidth > 0) return resolve();
              let done = false;
              const ok = () => { if (!done) { done = true; resolve(); } };
              img.addEventListener('load', ok, { once: true });
              img.addEventListener('error', ok, { once: true });
              setTimeout(ok, 3000);
            });
          } else if (l.type === 'video') {
            if (window.OMSAMVideoSource && typeof window.OMSAMVideoSource.ensure === 'function') {
              try { await window.OMSAMVideoSource.ensure(l); } catch (e) {}
            }
            const v = l.video;
            if (v && v.readyState < 2) {
              await new Promise((resolve) => {
                let done = false;
                const ok = () => { if (!done) { done = true; resolve(); } };
                v.addEventListener('loadeddata', ok, { once: true });
                v.addEventListener('error', ok, { once: true });
                setTimeout(ok, 3000);
              });
            }
          }
        } catch (e) {
          failures.push(String((e && e.message) || e));
        }
      };
      await Promise.all(toWarm.map(waitLayerMedia));
      __tick('warmMedia');
      muteOmAudio();
      clearGpuCache();
      window.model.time = 0;
      window.media.sync(0, false, true, { forceSeek: true });
      muteOmAudio();
      await waitVideoFrames(4000);
      window.renderer.render();
      __tick('firstRender');
      lastInfo = {
        timings: __t,
        programCount: gpuState.engine.programs.size,
        title: scene.project.name,
        layers: window.model.layers.length,
        groups: window.model.layers.filter(l => l.type === 'group').length,
        width: scene.project.width,
        height: scene.project.height,
        failedEffects,
        failures,
      };
      return lastInfo;
    },

    _render(tSec, playing, forceSeek) {
      window.model.time = tSec;
      if (window.clock) window.clock.time = tSec;
      window.model.playing = !!playing;
      if (playing && !forceSeek) {
        if (window.media.tick) window.media.tick(tSec, true);
        else window.media.sync(tSec, true, true, { forceSeek: false });
      } else {
        window.media.sync(tSec, !!playing, true, { forceSeek: true, interactiveScrub: !playing });
      }
      muteOmAudio();
      const r = window.renderer;
      const wasExporting = r.exporting;
      if (r._nativeExportTarget) r.exporting = true;
      try { r.render(); } finally { r.exporting = wasExporting; }
      return true;
    },

    async renderAt(tSec, playing, forceSeek) {
      const r = window.renderer;
      if (r && r._nativeExportTarget) r.clearNativeExportTarget();
      this._render(tSec, playing, forceSeek);
      if (!playing && await waitVideoFrames(1500)) {
        this._render(tSec, playing, forceSeek);
      }
      return true;
    },

    async setMediaBytes(uri, bytes, type) {
      let ids = sourceToIds.get(uri) || [];
      if (!ids.length) {
        const tokens = AL.mediaTokens({ name: uri });
        ids = window.model.layers.filter(l => l.sourceRef && [...AL.mediaTokens({ name: l.sourceRef })].some(t => tokens.has(t))).map(l => l.id);
      }
      const idSet = new Set(ids);
      const targets = window.model.layers.filter(l => idSet.has(l.id));
      if (!targets.length) return 0;
      const blob = new Blob([new Uint8Array(bytes)], { type: type || 'image/png' });
      const url = URL.createObjectURL(blob);
      const assetId = 'rep_asset_' + (++assetSeq) + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
      try {
        window.mediaAssets.blobs.set(assetId, blob);
        window.mediaAssets.sources.set(assetId, url);
        window.mediaAssets.objectUrls && window.mediaAssets.objectUrls.set(assetId, url);
      } catch (e) {}
      const videoTargets = targets.filter(l => l.type === 'video' || l.video);
      if (videoTargets.length) {
        try { if (window.media && window.media.exitSharedPlaybackMode) window.media.exitSharedPlaybackMode({ restore: true }); } catch (e) {}
        try { if (window.media && window.media.clearSharedVideoGroups) window.media.clearSharedVideoGroups({ keepProxies: false }); } catch (e) {}
        for (const l of videoTargets) {
          try { if (window.model && window.model.disposeLayerRuntime) window.model.disposeLayerRuntime(l); } catch (e) {}
          l.assetId = assetId;
          l.dataUrl = url;
          l.frameCacheReady = false;
          l.frameCacheTime = -1;
          l._disposed = false;
          try { window.model.hydrateLayer(l); } catch (e) {}
          try { window.renderer.disposeTexture(l.id); } catch (e) {}
          const texEntry = window.renderer.textures && window.renderer.textures.get(l.id);
          if (texEntry) { texEntry.signature = null; texEntry.amSignature = null; texEntry._directImg = null; texEntry._gpuFastVideoSample = null; }
          l.amEffectsRevision = (l.amEffectsRevision || 0) + 1;
        }
        const waitVid = (v) => new Promise((resolve) => {
          if (!v || v.readyState >= 2) return resolve();
          let done = false;
          const ok = () => { if (!done) { done = true; resolve(); } };
          ['loadeddata', 'canplay', 'error'].forEach(t => v.addEventListener(t, ok, { once: true }));
          setTimeout(ok, 6000);
          try { v.load(); } catch (e) { ok(); }
        });
        await Promise.all(videoTargets.map(l => waitVid(l.video)));
        try { if (window.media && window.media.sync) window.media.sync(window.model.time || 0, false, true, { forceSeek: true }); } catch (e) {}
        const refreshVideo = () => {
          for (const l of videoTargets) {
            try { window.renderer.disposeTexture(l.id); } catch (e) {}
            try { if (l.video && typeof l.cacheVideoFrame === 'function') l.cacheVideoFrame(true); } catch (e) {}
          }
          clearGpuCache();
          window.OMBridge._render(window.model.time || 0, false, true);
        };
        refreshVideo();
        for (const l of videoTargets) {
          if (l.video) l.video.addEventListener('seeked', refreshVideo, { once: true });
        }
        setTimeout(refreshVideo, 80);
        return targets.length;
      }
      const img = new Image();
      img.decoding = 'sync';
      img.src = url;
      await img.decode();
      for (const l of targets) {
        l.assetId = assetId;
        l.dataUrl = url;
        l.img = img;
        const texEntry = window.renderer.textures && window.renderer.textures.get(l.id);
        if (texEntry) { texEntry.signature = null; texEntry.amSignature = null; texEntry._directImg = null; }
        l.amEffectsRevision = (l.amEffectsRevision || 0) + 1;
      }
      clearGpuCache();
      window.renderer.render();
      return targets.length;
    },

    setPreviewQuality(value) {
      if (typeof window.omsSetPreviewQuality !== 'function') return false;
      applyPreviewPerf(value);
      window.omsSetPreviewQuality(String(value));
      if (window.renderer && typeof window.renderer.render === 'function') window.renderer.render();
      return true;
    },

    setText(xmlId, occurrence, text) {
      const matches = window.model.layers.filter(l => l.type === 'text' && l.amImport && String(l.amImport.sourceId) === String(xmlId));
      const ordered = matches.slice().reverse();
      const idx = Math.max(0, Math.floor(Number(occurrence) || 0));
      const targets = ordered[idx] ? [ordered[idx]] : (matches.length === 1 ? matches : []);
      if (!targets.length) return 0;
      for (const l of targets) {
        l.text = text;
        if (l.amImport) l.amImport.text = text;
        delete l._omsAMTextLayout;
        try { window.renderer.disposeTexture(l.id); } catch (e) {}
        l.amEffectsRevision = (l.amEffectsRevision || 0) + 1;
      }
      clearGpuCache();
      if (window.renderer && typeof window.renderer.render === 'function') window.renderer.render();
      return targets.length;
    },
  };

  const omRpcCanvas = document.createElement('canvas');
  const omRpcCtx = omRpcCanvas.getContext('2d', { willReadFrequently: true });
  window.addEventListener('message', async (ev) => {
    if (ev.origin !== location.origin) return;
    const d = ev.data;
    if (!d || typeof d !== 'object' || d.ciesOmRpc !== 1 || !ev.source) return;
    const src = ev.source;
    const reply = (ok, result, error, transfer) => {
      try { src.postMessage(Object.assign({ ciesOmReply: 1, reqId: d.reqId, ok }, result !== undefined ? { result } : {}, error ? { error: String(error) } : {}), location.origin, transfer || []); } catch (e) {}
    };
    try {
      if (d.op === 'load') {
        const info = await window.OMBridge.load(String(d.xmlText || ''), Array.isArray(d.files) ? d.files : [], String(d.xmlName || 'project.xml'));
        reply(true, info);
      } else if (d.op === 'renderAt') {
        await window.OMBridge.renderAt(Number(d.tSec) || 0, !!d.playing, !!d.forceSeek);
        reply(true, { rendered: true });
      } else if (d.op === 'setMediaBytes') {
        const n = await window.OMBridge.setMediaBytes(String(d.uri || ''), new Uint8Array(d.bytes || []), d.type);
        reply(true, { count: n });
      } else if (d.op === 'setText') {
        const n = window.OMBridge.setText(String(d.xmlId || ''), Number(d.occurrence) || 0, String(d.text ?? ''));
        reply(true, { count: n });
      } else if (d.op === 'setPreviewQuality') {
        const ok = window.OMBridge.setPreviewQuality(String(d.value || '1'));
        reply(true, { ok });
      } else if (d.op === 'captureRaw' || d.op === 'capture') {
        const tSec = Number(d.tSec) || 0;
        const w = Math.max(1, Math.round(Number(d.w) || 540)), h = Math.max(1, Math.round(Number(d.h) || 540));
        const r = window.renderer;
        const cur = r && r._nativeExportTarget;
        const target = cur && cur.width === w && cur.height === h
          ? { ok: true }
          : (r && r.setNativeExportTarget ? r.setNativeExportTarget(w, h) : { ok: false });
        if (!target.ok && r && r._nativeExportTarget) r.clearNativeExportTarget();
        window.OMBridge._render(tSec, false, true);
        if (await waitVideoFrames(3000)) window.OMBridge._render(tSec, false, true);
        const glCanvas = r.canvas;
        omRpcCanvas.width = w; omRpcCanvas.height = h;
        omRpcCtx.setTransform(1, 0, 0, 1, 0, 0);
        omRpcCtx.globalAlpha = 1; omRpcCtx.globalCompositeOperation = 'source-over';
        omRpcCtx.clearRect(0, 0, w, h);
        omRpcCtx.drawImage(glCanvas, 0, 0, w, h);
        if (d.op === 'captureRaw') {
          const data = omRpcCtx.getImageData(0, 0, w, h).data;
          reply(true, { pixels: data.buffer, w, h }, undefined, [data.buffer]);
        } else {
          reply(true, { png: omRpcCanvas.toDataURL('image/png') });
        }
      } else {
        reply(false, undefined, 'Unknown OM RPC op');
      }
    } catch (err) {
      reply(false, undefined, String((err && err.message) || err) + ' | ' + String((err && err.stack) || '').slice(0, 900));
    }
  });
})();
