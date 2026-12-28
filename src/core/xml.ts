// A small XML tree that writes back everything it does not touch: comments, CDATA, DOCTYPE,
// whitespace and attribute order. For files an app owns and we change a few values in.
export interface XmlElement { tag: string; attrs: Record<string, string>; children: XmlNode[] }
/** Text is kept escaped; raw covers CDATA, comments, declarations. */
export type XmlNode = XmlElement | { text: string } | { raw: string };

export const isElement = (n: XmlNode): n is XmlElement => "tag" in n;

export const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\t\n\r]/g, (c) => `&#${c.charCodeAt(0)};`);
export const unescapeXml = (s: string) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/gi, (_, hex, dec, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[String(name).toLowerCase()]!);

export function parseXml(src: string): XmlNode[] {
  const root: XmlElement = { tag: "", attrs: {}, children: [] }, stack = [root];
  let i = 0;
  const until = (end: string) => {
    const e = src.indexOf(end, i);
    if (e < 0) throw new Error(`Broken XML: "${end}" is missing.`);
    const s = src.slice(i, e + end.length);
    i = e + end.length;
    return s;
  };
  while (i < src.length) {
    const top = stack[stack.length - 1];
    if (src[i] !== "<") {
      const e = src.indexOf("<", i), text = e < 0 ? src.slice(i) : src.slice(i, e);
      i += text.length;
      top.children.push({ text });
    } else if (src.startsWith("<!--", i)) top.children.push({ raw: until("-->") });
    else if (src.startsWith("<![CDATA[", i)) top.children.push({ raw: until("]]>") });
    else if (src.startsWith("<?", i)) top.children.push({ raw: until("?>") });
    else if (src.startsWith("<!", i)) top.children.push({ raw: until(">") });
    else if (src.startsWith("</", i)) {
      const tag = until(">").slice(2, -1).trim();
      if (stack.length < 2 || top.tag !== tag) throw new Error(`Broken XML: </${tag}> closes <${top.tag}>.`);
      stack.pop();
    } else {
      const m = /<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
      m.lastIndex = i;
      const hit = m.exec(src);
      if (!hit) throw new Error(`Broken XML at character ${i}.`);
      i = m.lastIndex;
      const el: XmlElement = { tag: hit[1], attrs: {}, children: [] };
      for (const a of hit[2].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) el.attrs[a[1]] = unescapeXml(a[2] ?? a[3]);
      top.children.push(el);
      if (!hit[3]) stack.push(el);
    }
  }
  if (stack.length > 1) throw new Error(`Broken XML: <${stack[stack.length - 1].tag}> is never closed.`);
  return root.children;
}

export function writeXml(nodes: XmlNode[]): string {
  let out = "";
  for (const n of nodes) {
    if ("text" in n) out += n.text;
    else if ("raw" in n) out += n.raw;
    else {
      out += `<${n.tag}${Object.entries(n.attrs).map(([k, v]) => ` ${k}="${escapeXml(v)}"`).join("")}`;
      out += n.children.length ? `>${writeXml(n.children)}</${n.tag}>` : "/>";
    }
  }
  return out;
}

export function el(tag: string, attrs: Record<string, string | number | boolean> = {}, ...children: XmlNode[]): XmlElement {
  return { tag, attrs: Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, String(v)])), children };
}
export const kids = (e: XmlElement, tag?: string) => e.children.filter((c): c is XmlElement => isElement(c) && (!tag || c.tag === tag));
export const kid = (e: XmlElement, tag: string, where: Record<string, string> = {}) =>
  kids(e, tag).find((c) => Object.entries(where).every(([k, v]) => c.attrs[k] === v));
export const cdata = (s: string): XmlNode => ({ raw: `<![CDATA[${s}]]>` });
/** An element's own text, CDATA included. */
export const textOf = (e: XmlElement | undefined) =>
  (e?.children ?? []).map((c) => ("text" in c ? unescapeXml(c.text) : "raw" in c && c.raw.startsWith("<![CDATA[") ? c.raw.slice(9, -3) : "")).join("").trim();
export function setText(e: XmlElement, s: string) { e.children = [{ text: escapeXml(s) }]; }
/** Every element with this tag, at any depth. */
export function findAll(e: XmlElement | XmlNode[], tag: string, out: XmlElement[] = []): XmlElement[] {
  for (const c of Array.isArray(e) ? e : e.children) if (isElement(c)) { if (c.tag === tag) out.push(c); findAll(c, tag, out); }
  return out;
}
