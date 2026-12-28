export function escapeXmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function replaceTextContent(xmlText: string, textIndex: number, content: string): string {
  if (!Number.isInteger(textIndex) || textIndex < 0) return xmlText;
  const escaped = escapeXmlText(content);
  const tagRe = /<text(?=[\s/>])[^>]*>/g;
  let ordinal = 0;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(xmlText))) {
    if (ordinal++ !== textIndex) continue;
    const open = match[0];
    const start = match.index;
    if (open.endsWith('/>')) {
      const selfClosed = open.slice(0, -2) + '>';
      return xmlText.slice(0, start) + selfClosed + `<content>${escaped}</content></text>` + xmlText.slice(start + open.length);
    }
    const innerStart = start + open.length;
    const close = xmlText.indexOf('</text>', innerStart);
    if (close < 0) return xmlText;
    const inner = xmlText.slice(innerStart, close);
    const contentRe = /<content(?=[\s/>])([^>]*?)(?:\/>|>([\s\S]*?)<\/content>)/;
    const cm = contentRe.exec(inner);
    let nextInner: string;
    if (cm) {
      const attrs = cm[1];
      const replacement = `<content${attrs}>${escaped}</content>`;
      nextInner = inner.slice(0, cm.index) + replacement + inner.slice(cm.index + cm[0].length);
    } else {
      nextInner = inner + `<content>${escaped}</content>`;
    }
    return xmlText.slice(0, innerStart) + nextInner + xmlText.slice(close);
  }
  return xmlText;
}
