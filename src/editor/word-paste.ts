/**
 * Word puts a very specific HTML flavour on the clipboard: Office namespaces,
 * `Mso*` classes and pseudo-lists made of paragraphs instead of <ul>/<ol>.
 * ProseMirror parses the text but drops the list structure, so normalize the
 * common cases before handing the HTML to the editor.
 */

export function isWordHtml(html: string): boolean {
  return /urn:schemas-microsoft-com:office:word|MsoListParagraph|MsoHeading|mso-list/i.test(
    html,
  );
}

function wrapContents(element: Element, tag: string): void {
  const document = element.ownerDocument;
  const wrapper = document.createElement(tag);
  while (element.firstChild) wrapper.appendChild(element.firstChild);
  element.appendChild(wrapper);
}

function isListParagraph(paragraph: HTMLElement): boolean {
  return (
    /mso-list/i.test(paragraph.getAttribute('style') ?? '') ||
    /MsoListParagraph/i.test(paragraph.className)
  );
}

function listMarker(paragraph: HTMLElement): { ordered: boolean; start: number } {
  const markerSpan = paragraph.querySelector<HTMLElement>('[style*="mso-list"]');
  const raw = (markerSpan?.textContent ?? paragraph.textContent ?? '').trim().slice(0, 12);
  const numbered = /^(\d+)[.)]/.exec(raw);
  if (numbered) return { ordered: true, start: Number(numbered[1]) };
  if (/^[a-zA-Z][.)]/.test(raw)) return { ordered: true, start: 1 };
  return { ordered: false, start: 1 };
}

function removeListMarker(paragraph: HTMLElement): void {
  let removed = false;
  paragraph.querySelectorAll<HTMLElement>('[style*="mso-list"]').forEach((node) => {
    if (/ignore/i.test(node.getAttribute('style') ?? '')) {
      node.remove();
      removed = true;
    }
  });
  if (removed) return;

  // Some Word versions leave the marker as plain text instead of a span.
  const walker = paragraph.ownerDocument.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  const first = walker.nextNode();
  if (first?.nodeValue) {
    first.nodeValue = first.nodeValue.replace(
      /^\s*(?:\d+[.)]|[a-zA-Z][.)]|[•·▪◦§])\s*/,
      '',
    );
  }
}

/**
 * Word list paragraphs are consecutive siblings. Group each run into a real
 * list; nesting levels are flattened because Markdown pasting two levels deep
 * is worse than a correct flat list.
 */
function convertFlatLists(body: HTMLElement): void {
  const document = body.ownerDocument;
  let current: HTMLElement | null = null;
  let currentType: 'ul' | 'ol' | null = null;
  let currentParent: Node | null = null;

  body.querySelectorAll<HTMLElement>('p').forEach((paragraph) => {
    if (!isListParagraph(paragraph)) {
      current = null;
      currentType = null;
      currentParent = null;
      return;
    }

    const { ordered, start } = listMarker(paragraph);
    const type = ordered ? 'ol' : 'ul';
    const parent = paragraph.parentElement;
    if (!parent) return;

    if (!current || currentType !== type || currentParent !== parent) {
      const list = document.createElement(type);
      if (ordered && start > 1) list.setAttribute('start', String(start));
      parent.insertBefore(list, paragraph);
      current = list;
      currentType = type;
      currentParent = parent;
    }

    removeListMarker(paragraph);
    const item = document.createElement('li');
    item.innerHTML = paragraph.innerHTML;
    current.appendChild(item);
    paragraph.remove();
  });
}

export function normalizeWordHtml(html: string): string {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const body = parsed.body;

  // Office-only wrappers and metadata carry no document content.
  body
    .querySelectorAll('style, xml, script, meta, link, title, iframe, object, embed, o\\:p')
    .forEach((node) => node.remove());

  // Word often encodes headings as <p class="MsoHeading1"> rather than <h1>.
  body.querySelectorAll<HTMLElement>('p').forEach((paragraph) => {
    const heading = /MsoHeading\s*([1-6])/i.exec(paragraph.className);
    const level = heading?.[1] ?? (/MsoTitle/i.test(paragraph.className) ? '1' : null);
    if (!level) return;
    const element = parsed.createElement(`h${level}`);
    element.innerHTML = paragraph.innerHTML;
    paragraph.replaceWith(element);
  });

  // Lists need the Word styles, so convert them before styles are stripped.
  convertFlatLists(body);

  // TipTap understands semantic tags better than Office style spans.
  body.querySelectorAll<HTMLElement>('[style]').forEach((element) => {
    const style = (element.getAttribute('style') ?? '').toLowerCase();
    if (/font-weight\s*:\s*(bold|[6-9]\d{2})/.test(style)) wrapContents(element, 'strong');
    if (/font-style\s*:\s*italic/.test(style)) wrapContents(element, 'em');
    if (/text-decoration[^;]*line-through/.test(style)) wrapContents(element, 's');
    element.removeAttribute('style');
  });

  body.querySelectorAll<HTMLElement>('[class]').forEach((element) => {
    element.removeAttribute('class');
  });
  body.querySelectorAll<HTMLElement>('[lang]').forEach((element) => {
    element.removeAttribute('lang');
  });

  // Clipboard HTML is not sanitized by the OS; drop active content.
  body.querySelectorAll<HTMLElement>('*').forEach((element) => {
    for (const attribute of Array.from(element.attributes)) {
      if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name);
    }
  });
  body.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((anchor) => {
    if (/^javascript:/i.test(anchor.getAttribute('href') ?? '')) {
      anchor.removeAttribute('href');
    }
  });

  // Local file references from Word cannot be read by the WebView. Embedded
  // pictures are appended separately from the clipboard's image items.
  body.querySelectorAll<HTMLImageElement>('img').forEach((image) => {
    if (/^(file:|cid:)/i.test(image.getAttribute('src') ?? '')) image.remove();
  });

  return body.innerHTML;
}
