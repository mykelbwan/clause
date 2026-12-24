export type MarkdownInlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'code'; text: string };

export type MarkdownBlock =
  | { kind: 'paragraph'; runs: MarkdownInlineToken[] }
  | { kind: 'ul'; items: MarkdownInlineToken[][] }
  | { kind: 'ol'; items: MarkdownInlineToken[][] }
  | { kind: 'code'; language: string; code: string };

const FENCE_OPEN_RE = /^```([a-zA-Z0-9_+-]*)\s*$/;
const FENCE_CLOSE_RE = /^```\s*$/;
const UL_ITEM_RE = /^\s*[-*]\s+(.*)$/;
const OL_ITEM_RE = /^\s*\d+\.\s+(.*)$/;

function pushText(tokens: MarkdownInlineToken[], text: string): void {
  if (!text) return;
  const prev = tokens[tokens.length - 1];
  if (prev && prev.kind === 'text') {
    prev.text += text;
  } else {
    tokens.push({ kind: 'text', text });
  }
}

/**
 * Pure-TS inline markdown tokenizer supporting `inline code` and **bold**.
 * Raw HTML tags (e.g. `<script>`, `<img onerror=...>`) are never interpreted
 * and always remain literal `text` tokens.
 */
export function parseInlineMarkdown(input: string): MarkdownInlineToken[] {
  if (!input) return [];

  const tokens: MarkdownInlineToken[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    // Inline code span: `...` (does not cross newlines)
    if (ch === '`') {
      const end = input.indexOf('`', i + 1);
      if (end !== -1 && end > i + 1) {
        const inner = input.slice(i + 1, end);
        if (!inner.includes('\n')) {
          tokens.push({ kind: 'code', text: inner });
          i = end + 1;
          continue;
        }
      }
      pushText(tokens, '`');
      i += 1;
      continue;
    }

    // Bold span: **...** (does not cross newlines)
    if (ch === '*' && input[i + 1] === '*') {
      const end = input.indexOf('**', i + 2);
      if (end !== -1 && end > i + 2) {
        const inner = input.slice(i + 2, end);
        if (!inner.includes('\n')) {
          tokens.push({ kind: 'bold', text: inner });
          i = end + 2;
          continue;
        }
      }
      pushText(tokens, '**');
      i += 2;
      continue;
    }

    // Scan ahead to next potential marker for efficiency
    let next = i + 1;
    while (
      next < input.length &&
      input[next] !== '`' &&
      !(input[next] === '*' && input[next + 1] === '*')
    ) {
      next += 1;
    }
    pushText(tokens, input.slice(i, next));
    i = next;
  }

  return tokens;
}

/**
 * Pure-TS block markdown tokenizer for safe native Svelte rendering (zero `{@html}`).
 * Supports paragraphs, `-` / `*` bullet lists, `1.` numbered lists, `**bold**`,
 * `` `inline code` ``, and fenced code blocks.
 */
export function parseMarkdown(input: string): MarkdownBlock[] {
  if (!input) return [];

  const normalized = input.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;

    // Skip blank lines
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = FENCE_OPEN_RE.exec(line.trimStart());
    if (fenceMatch) {
      const language = (fenceMatch[1] ?? '').trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE_CLOSE_RE.test(lines[i]!.trimStart())) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length && FENCE_CLOSE_RE.test(lines[i]!.trimStart())) {
        i += 1;
      }
      blocks.push({
        kind: 'code',
        language,
        code: codeLines.join('\n')
      });
      continue;
    }

    // Unordered list
    if (UL_ITEM_RE.test(line)) {
      const items: MarkdownInlineToken[][] = [];
      while (i < lines.length) {
        const match = UL_ITEM_RE.exec(lines[i]!);
        if (!match) break;
        items.push(parseInlineMarkdown(match[1] ?? ''));
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    // Ordered list
    if (OL_ITEM_RE.test(line)) {
      const items: MarkdownInlineToken[][] = [];
      while (i < lines.length) {
        const match = OL_ITEM_RE.exec(lines[i]!);
        if (!match) break;
        items.push(parseInlineMarkdown(match[1] ?? ''));
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    // Paragraph (consecutive non-blank lines that don't start a fence or list)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!;
      if (
        cur.trim() === '' ||
        FENCE_OPEN_RE.test(cur.trimStart()) ||
        UL_ITEM_RE.test(cur) ||
        OL_ITEM_RE.test(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({
        kind: 'paragraph',
        runs: parseInlineMarkdown(paraLines.join('\n'))
      });
    }
  }

  return blocks;
}
