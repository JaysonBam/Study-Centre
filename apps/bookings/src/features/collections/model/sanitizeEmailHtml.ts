const ALLOWED_TAGS = new Set([
  'A',
  'B',
  'BLOCKQUOTE',
  'BR',
  'DIV',
  'EM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HR',
  'I',
  'LI',
  'MARK',
  'OL',
  'P',
  'S',
  'SPAN',
  'STRONG',
  'SUB',
  'SUP',
  'TABLE',
  'TBODY',
  'TD',
  'TH',
  'THEAD',
  'TR',
  'U',
  'UL',
]);

const DROP_SUBTREE_TAGS = new Set([
  'APPLET',
  'AUDIO',
  'BASE',
  'BUTTON',
  'CANVAS',
  'EMBED',
  'FORM',
  'FRAME',
  'FRAMESET',
  'HEAD',
  'IFRAME',
  'IMG',
  'INPUT',
  'LINK',
  'MARQUEE',
  'MATH',
  'META',
  'NOSCRIPT',
  'OBJECT',
  'OPTION',
  'PICTURE',
  'PORTAL',
  'SCRIPT',
  'SELECT',
  'SOURCE',
  'STYLE',
  'SVG',
  'TEMPLATE',
  'TEXTAREA',
  'TITLE',
  'VIDEO',
  'XMP',
]);

const ALLOWED_STYLE_PROPERTIES = new Set([
  'background-color',
  'color',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'line-height',
  'margin',
  'margin-bottom',
  'margin-left',
  'margin-right',
  'margin-top',
  'padding',
  'padding-bottom',
  'padding-left',
  'padding-right',
  'padding-top',
  'text-align',
  'text-decoration',
]);

const ALLOWED_CLASSES = new Set(['email-signature', 'email-signature-break']);

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const UNSAFE_CSS_VALUE_PATTERN =
  /(?:url\s*\(|expression\s*\(|@import|javascript:|vbscript:|behavior\s*:|-moz-binding|\/\*|\*\/|[\\{}<>])/i;

export const sanitizeEmailHref = (raw: string): string | null => {
  if (!raw || CONTROL_CHAR_PATTERN.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:' && parsed.protocol !== 'mailto:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
};

export const sanitizeEmailStyle = (raw: string): string | null => {
  if (!raw || CONTROL_CHAR_PATTERN.test(raw)) return null;
  const safeDeclarations: string[] = [];
  for (const declaration of raw.split(';')) {
    const colonIndex = declaration.indexOf(':');
    if (colonIndex <= 0) continue;
    const property = declaration.slice(0, colonIndex).trim().toLowerCase();
    const value = declaration.slice(colonIndex + 1).trim();
    if (!ALLOWED_STYLE_PROPERTIES.has(property) || !value || UNSAFE_CSS_VALUE_PATTERN.test(value)) {
      continue;
    }
    safeDeclarations.push(`${property}: ${value}`);
  }
  return safeDeclarations.length > 0 ? safeDeclarations.join('; ') : null;
};

const copySanitizedChildren = (source: Node, target: Node, ownerDocument: Document): void => {
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === 3) {
      target.appendChild(ownerDocument.createTextNode(child.textContent ?? ''));
      continue;
    }
    if (child.nodeType !== 1) continue;

    const sourceElement = child as Element;
    const tagName = sourceElement.tagName.toUpperCase();
    if (DROP_SUBTREE_TAGS.has(tagName) || sourceElement.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
      continue;
    }

    if (!ALLOWED_TAGS.has(tagName)) {
      copySanitizedChildren(sourceElement, target, ownerDocument);
      continue;
    }

    const cleanElement = ownerDocument.createElement(tagName.toLowerCase());

    if (tagName === 'A') {
      const safeHref = sanitizeEmailHref(sourceElement.getAttribute('href') ?? '');
      if (safeHref) {
        cleanElement.setAttribute('href', safeHref);
        cleanElement.setAttribute('target', '_blank');
        cleanElement.setAttribute('rel', 'noopener noreferrer');
      }
    }

    const safeStyle = sanitizeEmailStyle(sourceElement.getAttribute('style') ?? '');
    if (safeStyle) {
      cleanElement.setAttribute('style', safeStyle);
    }

    const rawClass = sourceElement.getAttribute('class') ?? '';
    const safeClasses = rawClass.split(/\s+/).filter((className) => ALLOWED_CLASSES.has(className));
    if (safeClasses.length > 0) {
      cleanElement.setAttribute('class', safeClasses.join(' '));
    }

    copySanitizedChildren(sourceElement, cleanElement, ownerDocument);
    target.appendChild(cleanElement);
  }
};

export const sanitizeEmailHtml = (html: string): string => {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const container = parsed.createElement('div');
  copySanitizedChildren(parsed.body, container, parsed);
  return container.innerHTML;
};
