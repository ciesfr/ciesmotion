import { describe, expect, test } from 'bun:test';
import { escapeXmlText, replaceTextContent } from '../src/xmledit';

const xml = `<?xml version="1.0"?><scene title="T" width="1080" height="1080" totalTime="1000" fps="30">
  <text id="1" label="A" startTime="0" endTime="1000"><transform><location value="540,540"/></transform><content>Hello &amp; bye</content></text>
  <embedScene id="2" startTime="0" endTime="1000"><scene width="1080" height="1080"><text id="1" label="B"><content>World</content></text></scene></embedScene>
  <text id="3"><content/></text>
</scene>`;

describe('replaceTextContent', () => {
  test('replaces the targeted duplicate id occurrence only', () => {
    const out = replaceTextContent(xml, 0, 'First <new> & text');
    expect(out).toContain('<content>First &lt;new&gt; &amp; text</content>');
    expect(out).toContain('<content>World</content>');
    expect(out).toContain('<text id="1" label="A"');
    expect(out).toContain('<text id="1" label="B"><content>World</content></text>');
  });

  test('replaces a nested occurrence and preserves the rest byte for byte', () => {
    const out = replaceTextContent(xml, 1, 'Changed');
    expect(out).toContain('<text id="1" label="A" startTime="0" endTime="1000"><transform><location value="540,540"/></transform><content>Hello &amp; bye</content></text>');
    expect(out).toContain('<text id="1" label="B"><content>Changed</content></text>');
    expect(out.length - xml.length).toBe('Changed'.length - 'World'.length);
  });

  test('fills self-closing content tags', () => {
    const out = replaceTextContent(xml, 2, 'Added');
    expect(out).toContain('<text id="3"><content>Added</content></text>');
  });

  test('returns input unchanged for out of range indexes', () => {
    expect(replaceTextContent(xml, 9, 'x')).toBe(xml);
    expect(replaceTextContent(xml, -1, 'x')).toBe(xml);
  });

  test('escapes XML text', () => {
    expect(escapeXmlText('a < b & c > d')).toBe('a &lt; b &amp; c &gt; d');
  });
});
