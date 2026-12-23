import { describe, expect, it } from 'vitest';
import {
  addContractFile,
  addParamProfile,
  createDefaultWorkspace,
  deleteContractFile,
  duplicateContractFile,
  exportWorkspaceBundle,
  importWorkspaceBundle,
  renameContractFile,
  saveOpeningArtifact
} from '../src/lib/workspace';

describe('V2-2 Workspace State & Bundle Round-Trip', () => {
  it('supports create, rename, duplicate, delete, profiles, and opening artifacts', () => {
    let ws = createDefaultWorkspace();
    expect(ws.files).toHaveLength(1);

    const added = addContractFile(ws, 'vault', 'contract Vault {}', 'timelocked_vault', {
      deadline_height: '500000'
    });
    ws = added.workspace;
    expect(ws.files).toHaveLength(2);
    expect(ws.activeFileId).toBe(added.fileId);

    ws = renameContractFile(ws, added.fileId, 'vault_v2');
    expect(ws.files.find((f) => f.id === added.fileId)?.name).toBe('vault_v2.pruv');

    ws = addParamProfile(ws, added.fileId, 'mainnet', { deadline_height: '900000' });
    expect(ws.profiles.some((p) => p.contractId === added.fileId && p.name === 'mainnet')).toBe(true);

    ws = duplicateContractFile(ws, added.fileId);
    expect(ws.files).toHaveLength(3);

    ws = saveOpeningArtifact(ws, 'vault_v2', '00'.repeat(699), { address: 'o1test', codeId: 'abc' });
    expect(ws.artifacts[0]?.name).toBe('vault_v2.opening.json');

    ws = deleteContractFile(ws, added.fileId);
    expect(ws.files).toHaveLength(2);

    // Prevent deleting last file
    const onlyOne = deleteContractFile(ws, ws.files[0]!.id);
    expect(onlyOne.files).toHaveLength(1);
    expect(deleteContractFile(onlyOne, onlyOne.files[0]!.id).files).toHaveLength(1);
  });

  it('round-trips workspace bundle JSON export and import losslessly', () => {
    let ws = createDefaultWorkspace();
    ws = addContractFile(ws, 'escrow.pruv', 'contract Escrow {}', 'escrow', {
      amount: '18446744073709551615'
    }).workspace;

    const json = exportWorkspaceBundle(ws);
    const restored = importWorkspaceBundle(json);
    expect(restored.files).toHaveLength(2);
    expect(restored.activeFileId).toBe(ws.activeFileId);
    const escrowProf = restored.profiles.find((p) => p.params.amount === '18446744073709551615');
    expect(escrowProf).toBeDefined();
    expect(escrowProf?.params.amount).toBe('18446744073709551615');
  });

  it('rejects malformed workspace bundles', () => {
    expect(() => importWorkspaceBundle('{"format":"wrong","version":1}')).toThrow(
      'Invalid Clause workspace bundle JSON'
    );
  });

  it('preserves existing param profiles (like mainnet) when creating a new .pruv file and across serialization', () => {
    let ws = createDefaultWorkspace();
    const budgetFile = ws.files[0]!;
    const budgetProfilesBefore = ws.profiles.filter((p) => p.contractId === budgetFile.id);
    expect(budgetProfilesBefore.map((p) => p.name)).toEqual(['dev', 'mainnet']);

    // Customize mainnet profile before creating a new file
    ws = addParamProfile(ws, budgetFile.id, 'mainnet', { budget: '99999999' });
    // Switch back to dev as active profile on budget
    const devProf = ws.profiles.find((p) => p.contractId === budgetFile.id && p.name === 'dev')!;
    ws = {
      ...ws,
      files: ws.files.map((f) => (f.id === budgetFile.id ? { ...f, activeProfileId: devProf.id } : f))
    };

    const added = addContractFile(ws, 'second_budget.pruv', budgetFile.source, budgetFile.presetId, {
      ...devProf.params,
      budget: '42000000'
    });
    ws = added.workspace;

    // Original file retains dev + customized mainnet
    const budgetProfilesAfter = ws.profiles.filter((p) => p.contractId === budgetFile.id);
    expect(budgetProfilesAfter.map((p) => p.name)).toEqual(['dev', 'mainnet']);
    expect(budgetProfilesAfter.find((p) => p.name === 'mainnet')?.params.budget).toBe('99999999');

    // New file also preserves dev + mainnet (no vanishing mainnet pill)
    const newProfiles = ws.profiles.filter((p) => p.contractId === added.fileId);
    expect(newProfiles.map((p) => p.name)).toEqual(['dev', 'mainnet']);
    expect(newProfiles.find((p) => p.name === 'dev')?.params.budget).toBe('42000000');
    expect(newProfiles.find((p) => p.name === 'mainnet')?.params.budget).toBe('99999999');

    // Upserting an existing profile name updates in-place without duplicates
    ws = addParamProfile(ws, added.fileId, 'mainnet', { budget: '123456789' });
    const afterUpsert = ws.profiles.filter((p) => p.contractId === added.fileId && p.name === 'mainnet');
    expect(afterUpsert).toHaveLength(1);
    expect(afterUpsert[0]?.params.budget).toBe('123456789');

    // Round-trip (simulating reload) preserves all profiles intact
    const reloaded = importWorkspaceBundle(exportWorkspaceBundle(ws));
    expect(
      reloaded.profiles.filter((p) => p.contractId === budgetFile.id && p.name === 'mainnet')[0]?.params.budget
    ).toBe('99999999');
    expect(
      reloaded.profiles.filter((p) => p.contractId === added.fileId && p.name === 'mainnet')[0]?.params.budget
    ).toBe('123456789');

    // Deleting the new file leaves original mainnet profile intact
    const afterDelete = deleteContractFile(reloaded, added.fileId);
    expect(
      afterDelete.profiles.filter((p) => p.contractId === budgetFile.id).map((p) => p.name)
    ).toEqual(['dev', 'mainnet']);
  });
});
