import { describe, expect, test } from 'bun:test';
import { utf8ByteToUtf16 } from '../src/amxml';
import { getEffectDef, prefetchSceneEffects, resolveEffectParams } from '../src/effectdefs';

describe('text offset and parameter conversions', () => {
  test('maps UTF-8 byte offsets to UTF-16 code-unit indices', () => {
    const m = utf8ByteToUtf16('éa😀b');
    expect(m[0]).toBe(0);
    expect(m[2]).toBe(1);
    expect(m[3]).toBe(2);
    expect(m[6]).toBe(2);
    expect(m[7]).toBe(4);
    expect(m[8]).toBe(5);
  });

  test('polar conversion emits one scaled angle component into angle target', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: any) => {
      const url = String(input?.url ?? input);
      if (url.endsWith('/effects/foreign.json') || url.endsWith('/effects/box.json')) {
        const name = url.split('/').pop()!;
        return new Response(Bun.file(`public/effects/${name}`));
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;
    try {
      const mk = (x: number, y: number) => ({
        id: 'com.alightcreative.effects.box', hidden: false, applyToChildren: false,
        props: { lightDir: { value: [x, y], keys: [], loop: 0, loopPause: 0 } },
      });
      const e = mk(1, -1) as any;
      await prefetchSceneEffects({ layers: [{ id: 'l1', effects: [e] }] } as any);
      const def = getEffectDef('box');
      expect(def).toBeTruthy();
      const out = resolveEffectParams(e, 0, def!);
      expect(out.get('light')?.length).toBe(1);
      expect(out.get('light')![0]).toBeCloseTo(45, 3);
      const e2 = mk(0, 2) as any;
      expect(resolveEffectParams(e2, 0, def!).get('light')![0]).toBeCloseTo(-90, 3);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
