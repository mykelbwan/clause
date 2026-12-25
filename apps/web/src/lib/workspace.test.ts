import {
  PROGRAM_STEPS,
  SAMPLE_ADDRESSES,
  TEMPLATES,
  countActiveInstructions,
  decodeOpeningHex,
  encodeOpeningHex
} from '@clause/abi3';
import { describe, expect, it } from 'vitest';
import {
  CUSTOM_PRESET_ID,
  addContractFile,
  buildEmptyCustomOpening,
  buildNewContractSkeleton,
  createDefaultWorkspace,
  deriveContractNameFromFilename,
  parseParamDefsFromSource
} from './workspace';

const VALID_ADDRESS_RE = /^o1[023456789acdefghjklmnpqrstuvwxyz]{20,80}$/;

describe('deriveContractNameFromFilename', () => {
  it('converts filenames to valid PascalCase identifiers', () => {
    expect(deriveContractNameFromFilename('incrementer.pruv')).toBe('Incrementer');
    expect(deriveContractNameFromFilename('my-vault_2.pruv')).toBe('MyVault2');
    expect(deriveContractNameFromFilename('myVault.pruv')).toBe('MyVault');
    expect(deriveContractNameFromFilename('FOO_BAR.pruv')).toBe('FooBar');
    expect(deriveContractNameFromFilename('dir/sub/escrow_v2.pruv')).toBe('EscrowV2');
    expect(deriveContractNameFromFilename('counter')).toBe('Counter');
  });

  it('falls back to CustomContract for empty, numeric-leading, or punctuation-only names', () => {
    expect(deriveContractNameFromFilename('')).toBe('CustomContract');
    expect(deriveContractNameFromFilename('.pruv')).toBe('CustomContract');
    expect(deriveContractNameFromFilename('---.pruv')).toBe('CustomContract');
    expect(deriveContractNameFromFilename('123.pruv')).toBe('CustomContract');
    expect(deriveContractNameFromFilename('2fast.pruv')).toBe('CustomContract');
  });
});

describe('buildNewContractSkeleton', () => {
  it('produces a clean empty contract shell with no boilerplate', () => {
    const skel = buildNewContractSkeleton('incrementer.pruv');
    expect(skel.source).toBe('contract Incrementer {\n    \n}');
    expect(skel.source).not.toContain('SpendingBudget');
    expect(skel.source).not.toContain('param ');
    expect(skel.source).not.toContain('state ');
    expect(skel.source).not.toContain('policy {');
    expect(skel.source).not.toContain('call {');
    expect(skel.source).not.toContain('ensures ');
  });

  it('places cursorOffset on the indented blank line inside the contract block', () => {
    const skel = buildNewContractSkeleton('my-vault_2.pruv');
    expect(skel.source).toBe('contract MyVault2 {\n    \n}');
    const inserted = `${skel.source.slice(0, skel.cursorOffset)}param step: u64;${skel.source.slice(skel.cursorOffset)}`;
    expect(inserted).toBe('contract MyVault2 {\n    param step: u64;\n}');
  });

  it('returns empty defaultParams for an empty contract shell', () => {
    const skel = buildNewContractSkeleton('incrementer.pruv');
    expect(parseParamDefsFromSource(skel.source)).toEqual([]);
    expect(skel.defaultParams).toEqual({});
  });
});

describe('parseParamDefsFromSource', () => {
  it('reuses template labels and units when matching and ignores comments', () => {
    const budgetTpl = TEMPLATES[0]!;
    const defs = parseParamDefsFromSource(
      `${budgetTpl.source}\n// param ignored: u64;\n    param extra_step: u64;`,
      budgetTpl.paramDefs
    );

    expect(defs.find((d) => d.name === 'budget')?.unit).toBe('μNOID');
    expect(defs.find((d) => d.name === 'ignored')).toBeUndefined();
    expect(defs.find((d) => d.name === 'extra_step')).toEqual({
      name: 'extra_step',
      label: 'Extra Step',
      type: 'u64',
      unit: undefined
    });
  });
});

describe('buildEmptyCustomOpening', () => {
  it('creates an encodable 699-byte NOIDOBJ3 opening with 0 active ops from empty params', () => {
    const skel = buildNewContractSkeleton('incrementer.pruv');
    const opening = buildEmptyCustomOpening(skel.defaultParams);

    expect(opening.program).toHaveLength(PROGRAM_STEPS);
    expect(countActiveInstructions(opening.program)).toBe(0);
    expect(opening.state).toEqual([0n, 0n]);
    expect(opening.claimAuthority).toBe(SAMPLE_ADDRESSES.spending);
    expect(opening.claimRecipient).toBe(SAMPLE_ADDRESSES.recipient);
    expect(opening.deadline).toBe(450_000n);
    expect(opening.rules.maxFee).toBe(1_000_000n);
    expect(opening.rules.maxPayout).toBe(10_000_000n);

    const hex = encodeOpeningHex(opening);
    const decoded = decodeOpeningHex(hex);
    expect(decoded.activeInstructionCount).toBe(0);
  });

  it('safely falls back when custom params are empty or invalid', () => {
    const opening = buildEmptyCustomOpening({
      authority: 'not-an-address',
      deadline: '-1',
      max_fee: '1.5'
    });
    expect(opening.claimAuthority).toMatch(VALID_ADDRESS_RE);
    expect(opening.deadline).toBe(450_000n);
    expect(opening.rules.maxFee).toBe(1_000_000n);
  });
});

describe('addContractFile with CUSTOM_PRESET_ID', () => {
  it('does not leak previous file params into any profile of a new custom file', () => {
    const ws = createDefaultWorkspace();
    const skel1 = buildNewContractSkeleton('incrementer.pruv');
    const first = addContractFile(
      ws,
      'incrementer.pruv',
      skel1.source,
      CUSTOM_PRESET_ID,
      skel1.defaultParams
    );

    const firstProfiles = first.workspace.profiles.filter((p) => p.contractId === first.fileId);
    expect(firstProfiles.length).toBeGreaterThan(0);
    for (const prof of firstProfiles) {
      expect(prof.params).toEqual({});
      expect(prof.params).not.toHaveProperty('budget');
      expect(prof.params).not.toHaveProperty('max_payment');
      expect(prof.params).not.toHaveProperty('authority');
    }

    // Mutate first custom file param and ensure second custom file starts clean
    const mutatedWs = {
      ...first.workspace,
      profiles: first.workspace.profiles.map((p) =>
        p.contractId === first.fileId ? { ...p, params: { ...p.params, extra_flag: '999' } } : p
      )
    };
    const skel2 = buildNewContractSkeleton('counter.pruv');
    const second = addContractFile(
      mutatedWs,
      'counter.pruv',
      skel2.source,
      CUSTOM_PRESET_ID,
      skel2.defaultParams
    );
    const secondProfiles = second.workspace.profiles.filter((p) => p.contractId === second.fileId);
    for (const prof of secondProfiles) {
      expect(prof.params).toEqual({});
      expect(prof.params).not.toHaveProperty('extra_flag');
    }
  });
});
