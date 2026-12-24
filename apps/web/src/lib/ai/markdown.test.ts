import { describe, expect, it } from 'vitest';
import { parseInlineMarkdown, parseMarkdown } from './markdown.js';

describe('parseInlineMarkdown', () => {
  it('parses bold and inline code spans while preserving surrounding plain text', () => {
    expect(
      parseInlineMarkdown('Set **max_fee** to `1000000` (μNOID) for **safety**.')
    ).toEqual([
      { kind: 'text', text: 'Set ' },
      { kind: 'bold', text: 'max_fee' },
      { kind: 'text', text: ' to ' },
      { kind: 'code', text: '1000000' },
      { kind: 'text', text: ' (μNOID) for ' },
      { kind: 'bold', text: 'safety' },
      { kind: 'text', text: '.' }
    ]);
  });

  it('keeps markdown markers literal inside inline code and when unclosed', () => {
    expect(parseInlineMarkdown('Use `**not bold**` and **unclosed bold with `unclosed')).toEqual([
      { kind: 'text', text: 'Use ' },
      { kind: 'code', text: '**not bold**' },
      { kind: 'text', text: ' and **unclosed bold with `unclosed' }
    ]);
  });

  it('leaves raw HTML and script payloads as plain literal text tokens (zero XSS)', () => {
    const xss = '<script>alert(1)</script> and <img src=x onerror=alert(2)>';
    const tokens = parseInlineMarkdown(xss);
    expect(tokens).toEqual([{ kind: 'text', text: xss }]);
  });
});

describe('parseMarkdown', () => {
  it('parses paragraphs, bullet lists (- and *), numbered lists, and fenced code blocks', () => {
    const input = [
      'Here is a **summary** of `deadline_height`:',
      '',
      '- Before deadline: **claim** authority acts',
      '* At or after deadline: `recovery` authority can sweep',
      '',
      '1. Check `max_fee` ceiling',
      '2. Verify **postconditions** with Z3',
      '',
      '```smt2',
      '(assert (>= height deadline))',
      '(check-sat)',
      '```',
      '',
      'All checks complete.'
    ].join('\n');

    expect(parseMarkdown(input)).toEqual([
      {
        kind: 'paragraph',
        runs: [
          { kind: 'text', text: 'Here is a ' },
          { kind: 'bold', text: 'summary' },
          { kind: 'text', text: ' of ' },
          { kind: 'code', text: 'deadline_height' },
          { kind: 'text', text: ':' }
        ]
      },
      {
        kind: 'ul',
        items: [
          [
            { kind: 'text', text: 'Before deadline: ' },
            { kind: 'bold', text: 'claim' },
            { kind: 'text', text: ' authority acts' }
          ],
          [
            { kind: 'text', text: 'At or after deadline: ' },
            { kind: 'code', text: 'recovery' },
            { kind: 'text', text: ' authority can sweep' }
          ]
        ]
      },
      {
        kind: 'ol',
        items: [
          [
            { kind: 'text', text: 'Check ' },
            { kind: 'code', text: 'max_fee' },
            { kind: 'text', text: ' ceiling' }
          ],
          [
            { kind: 'text', text: 'Verify ' },
            { kind: 'bold', text: 'postconditions' },
            { kind: 'text', text: ' with Z3' }
          ]
        ]
      },
      {
        kind: 'code',
        language: 'smt2',
        code: '(assert (>= height deadline))\n(check-sat)'
      },
      {
        kind: 'paragraph',
        runs: [{ kind: 'text', text: 'All checks complete.' }]
      }
    ]);
  });

  it('keeps raw HTML injection payloads as plain literal text tokens across blocks', () => {
    const input = [
      '<script>alert("xss")</script>',
      '',
      '- <img src=x onerror=alert(1)>',
      '1. <svg onload=alert(2)>',
      '',
      '```html',
      '<script>alert("code")</script>',
      '```'
    ].join('\n');

    expect(parseMarkdown(input)).toEqual([
      {
        kind: 'paragraph',
        runs: [{ kind: 'text', text: '<script>alert("xss")</script>' }]
      },
      {
        kind: 'ul',
        items: [[{ kind: 'text', text: '<img src=x onerror=alert(1)>' }]]
      },
      {
        kind: 'ol',
        items: [[{ kind: 'text', text: '<svg onload=alert(2)>' }]]
      },
      {
        kind: 'code',
        language: 'html',
        code: '<script>alert("code")</script>'
      }
    ]);
  });

  it('handles empty input, CRLF line endings, and unclosed fenced blocks gracefully', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown('   \n\t  ')).toEqual([]);
    expect(parseMarkdown('Line 1\r\nLine 2\r\n\r\n```json\r\n{"a": "1"}')).toEqual([
      {
        kind: 'paragraph',
        runs: [{ kind: 'text', text: 'Line 1\nLine 2' }]
      },
      {
        kind: 'code',
        language: 'json',
        code: '{"a": "1"}'
      }
    ]);
  });
});
