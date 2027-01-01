import { translate } from '../i18n/translate.ts';
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(str: string): string {
  return escapeHtml(str).replace(/`/g, '&#96;');
}

export function safeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^mailto:/i.test(trimmed)) return trimmed;
  return null;
}

export function isBigEmoji(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const stripped = trimmed.replace(/\s+/g, '');
  try {
    return /^(\p{Extended_Pictographic}(\u200d\p{Extended_Pictographic}|\ufe0f|\p{Emoji_Modifier})*){1,3}$/u.test(
      stripped
    );
  } catch {
    return false;
  }
}

const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus']);
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv']);

function urlExt(url: string): string {
  const clean = url.split(/[?#]/)[0];
  const dot = clean.lastIndexOf('.');
  if (dot < 0) return '';
  return clean.slice(dot + 1).toLowerCase();
}

interface ExtractedMedia {
  audios: { url: string; label?: string }[];
  images: { url: string; label?: string }[];
  videos: { url: string; label?: string }[];
  remainingText: string;
}

export function extractMediaFromText(raw: string): ExtractedMedia {
  const audios: { url: string; label?: string }[] = [];
  const images: { url: string; label?: string }[] = [];
  const videos: { url: string; label?: string }[] = [];
  if (!raw) return { audios, images, videos, remainingText: '' };

  const seen = new Set<string>();
  const addMedia = (url: string, label?: string) => {
    const safe = safeHref(url);
    // CSP only allows https media; keep http/media links clickable in the text.
    if (!safe || !/^https:\/\//i.test(safe) || seen.has(safe)) return false;
    const ext = urlExt(safe);
    if (AUDIO_EXTS.has(ext)) {
      seen.add(safe);
      audios.push({ url: safe, label });
      return true;
    }
    if (IMAGE_EXTS.has(ext)) {
      seen.add(safe);
      images.push({ url: safe, label });
      return true;
    }
    if (VIDEO_EXTS.has(ext)) {
      seen.add(safe);
      videos.push({ url: safe, label });
      return true;
    }
    return false;
  };

  // First extract markdown links pointing to media
  let text = raw.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label: string, url: string) => {
    return addMedia(url, label) ? '' : full;
  });

  // Then extract bare media URLs
  text = text.replace(/(https?:\/\/[^\s<>"']+)/g, (url) => {
    return addMedia(url) ? '' : url;
  });

  const remainingText = text
    .split('\n')
    .map((l) => l.replace(/[ \t]{2,}/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { audios, images, videos, remainingText };
}

function mediaLinkHTML(url: string, label: string): string {
  const safe = safeHref(url);
  if (!safe) return escapeHtml(label || url);
  return `<a href="${escapeAttr(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
}

function applyEmoticons(text: string): string {
  if (!text) return text;
  return text.replace(
    /(:دی(?![A-Za-z\u0600-\u06FF])|:دي(?![A-Za-z\u0600-\u06FF])|:پی(?![A-Za-z\u0600-\u06FF])|:پي(?![A-Za-z\u0600-\u06FF])|=[)]+|=[(]+|:[)]{2,}|:\({2,}|:-\)(?![A-Za-z\u0600-\u06FF0-9])|:-D(?![A-Za-z\u0600-\u06FF0-9])|:-P(?![A-Za-z\u0600-\u06FF0-9])|:-p(?![A-Za-z\u0600-\u06FF0-9])|:-O(?![A-Za-z\u0600-\u06FF0-9])|:-o(?![A-Za-z\u0600-\u06FF0-9])|:-\((?![A-Za-z\u0600-\u06FF0-9])|:-\/(?![/\w])|:-\|(?![A-Za-z\u0600-\u06FF0-9])|:'\)(?![A-Za-z\u0600-\u06FF0-9])|:'\(|:\((?![A-Za-z\u0600-\u06FF])|:\)(?![A-Za-z\u0600-\u06FF])|:\|(?![A-Za-z\u0600-\u06FF])|:\/(?![/\w])|:O(?![A-Za-z\u0600-\u06FF])|:o(?![A-Za-z\u0600-\u06FF])|:D(?![A-Za-z\u0600-\u06FF])|:d(?![A-Za-z\u0600-\u06FF])|;-\)(?![A-Za-z\u0600-\u06FF])|;\)(?![A-Za-z\u0600-\u06FF])|B\)(?![A-Za-z\u0600-\u06FF])|8\)(?![A-Za-z\u0600-\u06FF])|D:(?![A-Za-z\u0600-\u06FF])|>:(?![A-Za-z\u0600-\u06FF])|:\*(?![A-Za-z\u0600-\u06FF])|:x(?![A-Za-z\u0600-\u06FF])|:p(?![A-Za-z\u0600-\u06FF])|:P(?![A-Za-z\u0600-\u06FF])|:s(?![A-Za-z\u0600-\u06FF])|:S(?![A-Za-z\u0600-\u06FF])|:@(?![A-Za-z\u0600-\u06FF0-9])|:3(?![A-Za-z\u0600-\u06FF0-9])|:>(?![A-Za-z\u0600-\u06FF0-9])|:<(?![A-Za-z\u0600-\u06FF0-9])|=D(?![A-Za-z\u0600-\u06FF0-9])|=P(?![A-Za-z\u0600-\u06FF0-9])|=p(?![A-Za-z\u0600-\u06FF0-9])|XD(?![A-Za-z\u0600-\u06FF0-9])|xD(?![A-Za-z\u0600-\u06FF0-9])|T_T(?![A-Za-z\u0600-\u06FF0-9])|-_-(?![A-Za-z\u0600-\u06FF0-9])|>_<(?![A-Za-z\u0600-\u06FF0-9])|>\.<(?![A-Za-z\u0600-\u06FF0-9])|\^-\^(?![A-Za-z\u0600-\u06FF0-9])|o\.O(?![A-Za-z\u0600-\u06FF0-9])|O\.o(?![A-Za-z\u0600-\u06FF0-9])|\^_\^|o_O|O_o|<3|&lt;3)/g,
    (m) => {
      if (m === ':دی' || m === ':دي') return '😁';
      if (m === ':پی' || m === ':پي') return '😝';
      if (m.startsWith('=(')) return '☹️';
      if (m.startsWith('=)')) return '🤣'.repeat(Math.ceil((m.length - 1) / 2));
      if (m.startsWith(':)') && m.length > 2) return '😂'.repeat(Math.ceil((m.length - 1) / 2));
      if (m.startsWith(':(') && m.length > 2) return '😭'.repeat(Math.min(3, Math.ceil((m.length - 1) / 2)));
      switch (m) {
        case ':)': return '🙂';
        case ':-)': return '🙂';
        case ':(': return '☹️';
        case ':-(': return '☹️';
        case ":'(": return '😢';
        case ":')": return '😢';
        case ':|': return '😐';
        case ':-|': return '😐';
        case ':/': return '😕';
        case ':-/': return '😕';
        case ':O':
        case ':o':
        case ':-O':
        case ':-o': return '😮';
        case ':D':
        case ':d':
        case ':-D': return '😁';
        case ';-)':
        case ';)': return '😉';
        case 'B)':
        case '8)': return '😎';
        case 'D:': return '😨';
        case '>:': return '😠';
        case ':x': return '🙈';
        case ':*': return '😘';
        case ':p':
        case ':P':
        case ':-p':
        case ':-P': return '😝';
        case ':s':
        case ':S': return '😖';
        case ':@': return '😠';
        case ':3': return '😊';
        case ':>': return '😏';
        case ':<': return '😞';
        case '=D': return '😁';
        case '=P':
        case '=p': return '😜';
        case 'XD':
        case 'xD': return '😆';
        case 'T_T': return '😭';
        case '-_-': return '😐';
        case '>_<': return '😣';
        case '>.<': return '😖';
        case '^-^': return '😊';
        case 'o.O':
        case 'O.o': return '🤨';
        case '^_^': return '😊';
        case 'o_O':
        case 'O_o': return '🤨';
        case '<3':
        case '&lt;3': return '❤️';
      }
      return m;
    }
  );
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

function decodeEntitiesWithMap(source: string): {
  text: string;
  starts: number[];
  ends: number[];
} {
  let text = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  while (i < source.length) {
    if (source[i] === '&') {
      const match = /^&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/.exec(source.slice(i));
      if (match) {
        let decoded: string | null = null;
        if (match[1]) {
          const code = Number(match[1]);
          if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
            decoded = String.fromCodePoint(code);
          }
        } else if (match[2]) {
          const code = parseInt(match[2], 16);
          if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
            decoded = String.fromCodePoint(code);
          }
        } else if (match[3]) {
          decoded = HTML_ENTITIES[match[3].toLowerCase()] ?? null;
        }
        if (decoded !== null) {
          text += decoded;
          for (let j = 0; j < decoded.length; j++) {
            starts.push(i);
            ends.push(i + match[0].length);
          }
          i += match[0].length;
          continue;
        }
      }
    }
    text += source[i];
    starts.push(i);
    ends.push(i + 1);
    i += 1;
  }
  return { text, starts, ends };
}

function highlightTextPart(part: string, query: string): string {
  const decoded = decodeEntitiesWithMap(part);
  const haystack = decoded.text.toLowerCase();
  const needle = query.toLowerCase();
  if (!haystack || !needle) return part;
  let cursor = 0;
  let out = '';
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, pos);
    if (found < 0) break;
    const endIndex = found + needle.length - 1;
    const sourceStart = decoded.starts[found];
    const sourceEnd = decoded.ends[endIndex];
    out += part.slice(cursor, sourceStart);
    out += `<mark class="search-hl">${part.slice(sourceStart, sourceEnd)}</mark>`;
    cursor = sourceEnd;
    pos = found + needle.length;
  }
  out += part.slice(cursor);
  return out;
}

function highlightText(html: string, query: string): string {
  const q = query.trim();
  if (!q) return html;
  return html
    .split(/(<[^>]+>)/g)
    .map((part) => (part.startsWith('<') && part.endsWith('>') ? part : highlightTextPart(part, q)))
    .join('');
}

export function renderRichText(
  raw: string,
  options: { richText?: boolean; highlightQuery?: string } = {}
): string {
  if (!raw) return '';
  const rich = options.richText !== false;
  const q = options.highlightQuery ?? '';

  if (!rich) {
    const plain = escapeHtml(raw).replace(/\n/g, '<br>');
    return q ? highlightText(plain, q) : plain;
  }

  // Extract fenced code blocks first so their contents stay untouched
  const blocks: string[] = [];
  let text = raw.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_, lang: string, code: string) => {
    const idx = blocks.length;
    const safeLang = lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : '';
    const safeCode = escapeHtml(code.replace(/\n$/, ''));
    blocks.push(
      `<div class="code-block">` +
        `<div class="code-header">${safeLang}<button type="button" class="copy-code-btn" data-copy-code="1" aria-label="${translate('richText.copyCodeAria')}">${translate('richText.copy')}</button></div>` +
        `<pre><code>${safeCode}</code></pre>` +
      `</div>`
    );
    return `\u0000BLOCK_${idx}\u0000`;
  });

  // Inline code spans
  const inlines: string[] = [];
  text = text.replace(/`([^`\n]+)`/g, (_, code: string) => {
    const idx = inlines.length;
    inlines.push(`<code class="inline-code">${escapeHtml(code)}</code>`);
    return `\u0000INLINE_${idx}\u0000`;
  });

  // Safe HTML subset (preserved before escaping)
  const safeTags: string[] = [];
  const ALLOWED_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'del', 'code', 'pre', 'blockquote']);
  text = text.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)(\s[^>]*)?>/g, (full, slash: string, rawTag: string) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return full;
    const idx = safeTags.length;
    safeTags.push(`<${slash ? '/' : ''}${tag}>`);
    return `\u0000TAG_${idx}\u0000`;
  });

  text = applyEmoticons(text);
  text = escapeHtml(text);

  // Markdown links: [label](https://...)
  const mdLinks: string[] = [];
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label: string, rawUrl: string) => {
    const href = safeHref(rawUrl.replace(/&amp;/g, '&'));
    if (!href) return full;
    const idx = mdLinks.length;
    mdLinks.push(mediaLinkHTML(href, label));
    return `\u0000MDLINK_${idx}\u0000`;
  });

  // Bare links (http/https only)
  text = text.replace(
    /(https?:\/\/[^\s<>"']+)/g,
    (url) => mediaLinkHTML(url.replace(/&amp;/g, '&'), url)
  );

  // Basic markdown formatting
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');

  // Unordered markdown lists (- item / * item)
  text = text.replace(/(?:^|\n)((?:[-*] [^\n]+(?:\n|$))+)/g, (_, block: string) => {
    const items = block
      .trim()
      .split('\n')
      .map((line) => `<li>${line.replace(/^[-*] /, '')}</li>`)
      .join('');
    return `<ul>${items}</ul>`;
  });

  // Blockquotes (lines starting with &)gt;
  text = text.replace(/(^|\n)&gt; ?([^\n]*)/g, '$1<blockquote>$2</blockquote>');

  // Newlines
  text = text.replace(/\n/g, '<br>');

  // Restore placeholders
  text = text.replace(/\u0000MDLINK_(\d+)\u0000/g, (_, i: string) => mdLinks[Number(i)] ?? '');
  text = text.replace(/\u0000TAG_(\d+)\u0000/g, (_, i: string) => safeTags[Number(i)] ?? '');
  text = text.replace(/\u0000INLINE_(\d+)\u0000/g, (_, i: string) => inlines[Number(i)] ?? '');
  text = text.replace(/\u0000BLOCK_(\d+)\u0000/g, (_, i: string) => blocks[Number(i)] ?? '');

  if (q) {
    text = highlightText(text, q);
  }

  return text;
}
