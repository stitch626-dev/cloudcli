import type { Element as HastElement, ElementContent, Root } from 'hast';
import { SKIP, visit } from 'unist-util-visit';

function imageNode(image: Element): HastElement {
  const properties: HastElement['properties'] = {};
  for (const attr of ['src', 'alt', 'title', 'width', 'height']) {
    const value = image.getAttribute(attr);
    if (value !== null) properties[attr] = value;
  }
  return { type: 'element', tagName: 'img', properties, children: [] };
}

// Use an inert template to decode HTML entities and quoted attributes. Only rebuild
// the supported nodes and attributes, never insert the template into the live DOM.
function readPreviewFragment(html: string, prefix: string, anchors: Map<string, string>) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const nodes: ElementContent[] = [];
  const names: string[] = [];
  for (const child of template.content.childNodes) {
    if (child.nodeType === Node.TEXT_NODE && !child.textContent?.trim()) {
      nodes.push({ type: 'text', value: child.textContent || '' });
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) return null;
    const element = child as Element;
    switch (element.localName) {
      case 'br':
        nodes.push({ type: 'element', tagName: 'br', properties: {}, children: [] });
        break;
      case 'img':
        nodes.push(imageNode(element));
        break;
      case 'a': {
        const name = element.getAttribute('id') || element.getAttribute('name');
        const href = element.getAttribute('href');
        if (name && !element.childNodes.length) {
          names.push(name);
          nodes.push({ type: 'element', tagName: 'span', properties: { id: prefix + name }, children: [] });
        } else if (href && element.children.length === 1 && element.firstElementChild?.localName === 'img' && !element.textContent?.trim()) {
          nodes.push({ type: 'element', tagName: 'a', properties: { href }, children: [imageNode(element.firstElementChild)] });
        } else {
          return null;
        }
        break;
      }
      default:
        return null;
    }
  }
  for (const name of names) anchors.set(name, prefix + name);
  return nodes.length ? nodes : null;
}

/** Used by MarkdownPreview for document anchors, line breaks and linked HTML thumbnails. */
export function rehypePreviewHtml(prefix: string) {
  return (tree: Root) => {
    const anchors = new Map<string, string>();
    visit(tree, 'raw', (node, index, parent) => {
      if (!parent || index === undefined || !/^<(?:br|img|a)\b/i.test(node.value)) return;
      // Inline Markdown splits a linked thumbnail into three raw siblings, whereas a
      // standalone HTML block can contain the whole thumbnail in one node.
      let html = node.value;
      let end = index + 1;
      if (/^<br\s*\/?\s*>$/i.test(html)) {
        parent.children[index] = { type: 'element', tagName: 'br', properties: {}, children: [] };
        return;
      }
      if (/^<a\s/i.test(html) && !/<\/a\s*>/i.test(html)) {
        while (end < parent.children.length) {
          const next = parent.children[end];
          if (next.type === 'raw' && /^<\/a\s*>$/i.test(next.value)) {
            html += next.value;
            end++;
            break;
          }
          if (!(next.type === 'raw' && /^<img\b/i.test(next.value)) &&
              !(next.type === 'text' && !next.value.trim())) return;
          html += next.value;
          end++;
        }
        if (!/<\/a\s*>$/i.test(html)) return;
      }
      const replacement = readPreviewFragment(html, prefix, anchors);
      if (replacement) {
        parent.children.splice(index, end - index, ...replacement);
        return index + replacement.length;
      }
    });

    // Give standalone workspace images the same full-size action as an authored
    // thumbnail link. Skip entire link subtrees to preserve their original destination.
    visit(tree, 'element', (node, index, parent) => {
      if (node.tagName === 'a') return SKIP;
      const src = node.properties.src;
      if (node.tagName !== 'img' || typeof src !== 'string' || !parent || index === undefined ||
          /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(src)) return;
      parent.children[index] = { type: 'element', tagName: 'a', properties: { href: src }, children: [node] };
      return SKIP;
    });

    // Links can precede the named anchors and multiple previews can have the same IDs.
    visit(tree, 'element', (node) => {
      const href = node.properties.href;
      if (node.tagName !== 'a' || typeof href !== 'string' || !href.startsWith('#')) return;
      try {
        const id = anchors.get(decodeURIComponent(href.slice(1)));
        if (id) node.properties.href = '#' + encodeURIComponent(id);
      } catch {
        // An invalid percent escape is not a named anchor.
      }
    });
  };
}
