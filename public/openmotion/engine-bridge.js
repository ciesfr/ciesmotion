(function () {
  const AL = window.AMLinkPackageImporter;
  const loadedFonts = new Map();
  let assetSeq = 0;
  let sourceToIds = new Map();
  let lastInfo = null;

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
    return { family: 'Inter', weight: 600 };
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

  window.OMBridge = {
    info() { return lastInfo; },

    async load(xmlText, files, xmlName) {
      const __t = {}; let __mark = performance.now(); const __tick = (k) => { const n = performance.now(); __t[k] = Math.round(n - __mark); __mark = n; };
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
      for (const l of scene.layers) {
        l._amPlayErrorShown = true;
        if (l.type === 'audio') l.volume = 0;
        if (l.sourceRef) {
          const arr = sourceToIds.get(l.sourceRef) || [];
          arr.push(l.id);
          sourceToIds.set(l.sourceRef, arr);
        }
        const mapped = fontMapFor(l.amImport && l.amImport.font);
        if (mapped) {
          fontById.set(l.id, mapped.family);
          l.fontFamily = mapped.family;
          fontJobs.push(ensureFont(mapped));
        }
      }
      await Promise.all(fontJobs);
      __tick('fonts');

      __tick('beforeGpu');
      const gpuState = await window.omsAMGPU.prepare(window.renderer, scene.layers);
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

      const toWarm = window.model.layers.filter(l => l.type === 'image' || l.type === 'video');
      const failures = [];
      for (let i = 0; i < toWarm.length; i += 6) {
        await Promise.all(toWarm.slice(i, i + 6).map(l => AL.prepareLayer(l).catch(e => failures.push(String((e && e.message) || e)))));
      }
      __tick('warmMedia');
      muteOmAudio();
      clearGpuCache();
      window.model.time = 0;
      window.media.sync(0, false, true, { forceSeek: true });
      muteOmAudio();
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

    renderAt(tSec, playing, forceSeek) {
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
      window.renderer.render();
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
      const img = new Image();
      img.decoding = 'sync';
      img.src = url;
      await img.decode();
      for (const l of targets) {
        const assetId = 'rep_asset_' + (++assetSeq) + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
        l.assetId = assetId;
        l.dataUrl = url;
        l.img = img;
        try { window.mediaAssets.blobs.set(assetId, blob); window.mediaAssets.sources.set(assetId, url); window.mediaAssets.objectUrls && window.mediaAssets.objectUrls.set(assetId, url); } catch (e) {}
        const texEntry = window.renderer.textures && window.renderer.textures.get(l.id);
        if (texEntry) { texEntry.signature = null; texEntry.amSignature = null; texEntry._directImg = null; }
        l.amEffectsRevision = (l.amEffectsRevision || 0) + 1;
      }
      clearGpuCache();
      window.renderer.render();
      return targets.length;
    },
  };
})();
