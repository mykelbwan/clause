import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

const KEYWORDS = new Set([
  'contract',
  'param',
  'const',
  'state',
  'policy',
  'call',
  'when',
  'require',
  'ensures',
  'let',
  'if',
  'else',
  'true',
  'false'
]);

const TYPES = new Set(['u64', 'bool', 'address']);

const BUILTINS = new Set([
  'old',
  'min',
  'max',
  'height',
  'fee',
  'payout',
  'retained',
  'input_amount',
  'before_deadline',
  'after_deadline',
  'terminal',
  'has_payout',
  'zero',
  'one',
  'input_creation_id',
  'input_slot',
  'retained_slot',
  'payout_slot',
  'payout_owner0',
  'payout_owner1',
  'payout_owner2',
  'payout_owner3'
]);

const POLICY_FIELDS = new Set([
  'claim_authority',
  'recovery_authority',
  'claim_recipient',
  'recovery_recipient',
  'deadline_height',
  'max_fee_micronoid',
  'max_payout_micronoid',
  'min_retained_micronoid',
  'claim_can_continue',
  'claim_can_close',
  'recovery_can_continue',
  'recovery_can_close',
  'unrestricted_payout_recipient'
]);

export const pruvStreamLanguage = StreamLanguage.define({
  name: 'pruv',
  token(stream) {
    if (stream.eatSpace()) return null;

    if (stream.match('//')) {
      stream.skipToEnd();
      return 'lineComment';
    }

    if (stream.match(/"([^"\\]|\\.)*"/)) {
      return 'string';
    }

    if (stream.match(/\d+/)) {
      return 'number';
    }

    if (stream.match(/[a-zA-Z_][a-zA-Z0-9_]*/)) {
      const word = stream.current();
      if (KEYWORDS.has(word)) return 'keyword';
      if (TYPES.has(word)) return 'typeName';
      if (BUILTINS.has(word)) return 'variableName.special';
      if (POLICY_FIELDS.has(word)) return 'propertyName';
      return 'variableName';
    }

    if (stream.match(/[+\-*/=!<>]=?|&&|\|\||!|[{}();:,]/)) {
      return 'operator';
    }

    stream.next();
    return null;
  }
});

export const clauseHighlightStyle = syntaxHighlighting(
  HighlightStyle.define([
    { tag: t.keyword, color: '#F59E0B', fontWeight: '500' },
    { tag: t.typeName, color: '#38BDF8' },
    { tag: t.special(t.variableName), color: '#C084FC' },
    { tag: t.propertyName, color: '#E2E8F0' },
    { tag: t.variableName, color: '#CBD5E1' },
    { tag: t.number, color: '#34D399' },
    { tag: t.string, color: '#34D399' },
    { tag: t.lineComment, color: '#5B677D', fontStyle: 'italic' },
    { tag: t.operator, color: '#7D8B9F' }
  ])
);
