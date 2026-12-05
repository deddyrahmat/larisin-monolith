export const ALLOWED_RICHTEXT_TAGS: ReadonlySet<string> = new Set([
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'code',
  'pre',
  'span',
  'div',
  'a',
  'hr',
]);

const VOID_TAGS: ReadonlySet<string> = new Set(['br', 'hr']);
const VOID_DANGEROUS_TAGS: ReadonlySet<string> = new Set(['embed']);
const SELF_CLOSING_DANGEROUS_TAGS: ReadonlySet<string> = new Set(['svg', 'math']);
const DANGEROUS_TAGS: ReadonlySet<string> = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'style',
  'svg',
  'math',
  'form',
  'textarea',
  'template',
  'noscript',
]);
const NESTED_DANGEROUS_TAG_REGEX =
  /<([a-z]+)<(script|iframe|object|embed|style|svg|math|form|textarea|template|noscript)\b[^>]*>([a-z]*)>[\s\S]*?<\/([a-z]+)<\/\2\s*>([a-z]*)>/gi;
const SAFE_HREF_REGEX = /^(?:https?:\/\/|\/(?!\/)|mailto:)/i;
const NAMED_URI_ENTITIES: Record<string, string> = {
  amp: '&',
  colon: ':',
  newline: '\n',
  tab: '\t',
};

interface HtmlTagToken {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attributes: string;
  end: number;
}

function parseTag(raw: string, start: number): HtmlTagToken | null | 'malformed' {
  let cursor = start + 1;
  let closing = false;
  if (raw[cursor] === '/') {
    closing = true;
    cursor += 1;
  }

  if (!/[a-z]/i.test(raw[cursor] ?? '')) return null;
  const nameStart = cursor;
  while (/[a-z0-9:-]/i.test(raw[cursor] ?? '')) cursor += 1;
  const name = raw.slice(nameStart, cursor).toLowerCase();
  const attributesStart = cursor;
  let quote = '';

  while (cursor < raw.length) {
    const character = raw[cursor];
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      const attributes = raw.slice(attributesStart, cursor);
      return {
        name,
        closing,
        selfClosing: /\/\s*$/.test(attributes),
        attributes,
        end: cursor + 1,
      };
    }
    cursor += 1;
  }

  return 'malformed';
}

function decodeUriEntities(value: string): string {
  return value.replace(
    /&(?:#x([0-9a-f]{1,8})|#([0-9]{1,8})|([a-z][a-z0-9]+));?/gi,
    (match, hex: string | undefined, decimal: string | undefined, named: string | undefined) => {
      if (hex || decimal) {
        const codePoint = Number.parseInt(hex ?? decimal ?? '', hex ? 16 : 10);
        return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : '\ufffd';
      }
      if (named) return NAMED_URI_ENTITIES[named.toLowerCase()] ?? match;
      return match;
    },
  );
}

function readHref(attributes: string): string | null {
  let cursor = 0;
  while (cursor < attributes.length) {
    while (/[\s/]/.test(attributes[cursor] ?? '')) cursor += 1;
    const nameStart = cursor;
    while (cursor < attributes.length && !/[\s=/>]/.test(attributes[cursor])) cursor += 1;
    if (cursor === nameStart) {
      cursor += 1;
      continue;
    }

    const name = attributes.slice(nameStart, cursor).toLowerCase();
    while (/\s/.test(attributes[cursor] ?? '')) cursor += 1;
    let value = '';
    if (attributes[cursor] === '=') {
      cursor += 1;
      while (/\s/.test(attributes[cursor] ?? '')) cursor += 1;
      const quote = attributes[cursor] === '"' || attributes[cursor] === "'"
        ? attributes[cursor++]
        : '';
      const valueStart = cursor;
      if (quote) {
        while (cursor < attributes.length && attributes[cursor] !== quote) cursor += 1;
        value = attributes.slice(valueStart, cursor);
        cursor += Number(cursor < attributes.length);
      } else {
        while (cursor < attributes.length && !/\s/.test(attributes[cursor])) cursor += 1;
        value = attributes.slice(valueStart, cursor);
      }
    }

    if (name === 'href') return value;
  }
  return null;
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function stripAsciiControls(value: string): string {
  return value.replace(/[\s\S]/g, (character) => {
    const codePoint = character.charCodeAt(0);
    return codePoint <= 0x1f || codePoint === 0x7f ? '' : character;
  });
}

function stripNestedDangerousTags(raw: string): string {
  let current = raw;
  for (let pass = 0; pass < 5; pass += 1) {
    const next = current.replace(
      NESTED_DANGEROUS_TAG_REGEX,
      (match, openPrefix: string, innerTag: string, openSuffix: string, closePrefix: string, closeSuffix: string) => {
        const tag = innerTag.toLowerCase();
        const reconstructedOpen = `${openPrefix}${openSuffix}`.toLowerCase();
        const reconstructedClose = `${closePrefix}${closeSuffix}`.toLowerCase();
        return reconstructedOpen === tag && reconstructedClose === tag ? '' : match;
      },
    );
    if (next === current) break;
    current = next;
  }
  return current;
}

function safeHref(attributes: string): string | null {
  const rawHref = readHref(attributes);
  if (!rawHref) return null;
  const normalized = stripAsciiControls(decodeUriEntities(rawHref)).trim();
  return SAFE_HREF_REGEX.test(normalized) ? escapeAttribute(normalized) : null;
}

function skipDangerousElement(raw: string, openingTag: HtmlTagToken): number {
  if (
    VOID_DANGEROUS_TAGS.has(openingTag.name) ||
    (openingTag.selfClosing && SELF_CLOSING_DANGEROUS_TAGS.has(openingTag.name))
  ) {
    return openingTag.end;
  }

  const allowsNestedSameTag = SELF_CLOSING_DANGEROUS_TAGS.has(openingTag.name);
  let depth = 1;
  let cursor = openingTag.end;
  while (cursor < raw.length) {
    const nextTag = raw.indexOf('<', cursor);
    if (nextTag < 0) return raw.length;
    if (raw.startsWith('<!--', nextTag)) {
      const commentEnd = raw.indexOf('-->', nextTag + 4);
      if (commentEnd < 0) return raw.length;
      cursor = commentEnd + 3;
      continue;
    }

    const token = parseTag(raw, nextTag);
    if (token === 'malformed') return raw.length;
    if (!token) {
      cursor = nextTag + 1;
      continue;
    }
    if (token.name === openingTag.name) {
      if (token.closing) depth -= 1;
      else if (allowsNestedSameTag && !token.selfClosing) depth += 1;
      if (depth === 0) return token.end;
    }
    cursor = token.end;
  }
  return raw.length;
}

export function sanitizeProductDescriptionHtml(raw: string | undefined | null): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';

  const normalizedRaw = stripNestedDangerousTags(raw);
  let output = '';
  let cursor = 0;
  while (cursor < normalizedRaw.length) {
    const nextTag = normalizedRaw.indexOf('<', cursor);
    if (nextTag < 0) {
      output += normalizedRaw.slice(cursor);
      break;
    }
    output += normalizedRaw.slice(cursor, nextTag);

    if (normalizedRaw.startsWith('<!--', nextTag)) {
      const commentEnd = normalizedRaw.indexOf('-->', nextTag + 4);
      if (commentEnd < 0) break;
      cursor = commentEnd + 3;
      continue;
    }

    const token = parseTag(normalizedRaw, nextTag);
    if (token === 'malformed') break;
    if (!token) {
      output += '&lt;';
      cursor = nextTag + 1;
      continue;
    }

    if (DANGEROUS_TAGS.has(token.name) && !token.closing) {
      cursor = skipDangerousElement(normalizedRaw, token);
      continue;
    }

    if (ALLOWED_RICHTEXT_TAGS.has(token.name)) {
      if (VOID_TAGS.has(token.name)) {
        if (!token.closing) output += `<${token.name}>`;
      } else if (token.closing) {
        output += `</${token.name}>`;
      } else if (token.name === 'a') {
        const href = safeHref(token.attributes);
        output += href
          ? `<a href="${href}" rel="noopener noreferrer" target="_blank">`
          : '<a>';
      } else {
        output += `<${token.name}>`;
      }
    }
    cursor = token.end;
  }

  return output.trim();
}
