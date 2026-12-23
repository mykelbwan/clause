import { expect, test } from '@playwright/test';

test.describe('Clause V2 Live E2E (Real pruv + z3 + clause-encoder)', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  });

  test('1. Workbench: real compile + verify, live CodeMirror lint squiggle, and real Z3 counterexample', async ({
    page
  }) => {
    await page.goto('/');
    await expect(page.getByTestId('pruv-editor')).toBeVisible();

    // Real POST /api/compile + POST /api/verify on budget.pruv
    await page.getByTestId('btn-compile-verify').click();
    await expect(page.getByTestId('z3-verified-box')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('z3-verdict-badge')).toContainText('UNSAT · VERIFIED');
    await expect(page.getByTestId('z3-panel')).toContainText('SAT');

    // Type a syntax error in CodeMirror and assert live lint diagnostic/squiggle appears
    const editorContent = page.locator('.cm-content');
    await editorContent.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('\n@@@syntax_error');
    await expect(page.locator('.cm-lintRange-error').first()).toBeVisible({ timeout: 10_000 });

    // Restore clean contract by reloading preset, then inject bug for real Z3 counterexample
    await page.getByTestId('preset-select').selectOption('timelocked_vault');
    await page.getByTestId('preset-select').selectOption('budget');
    await page.getByTestId('btn-inject-bug').click();
    await expect(page.getByTestId('z3-counterexample-box')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('z3-verdict-badge')).toContainText('COUNTEREXAMPLE');
  });

  test('2. Workspace & Lifecycle: create second .pruv file, switch back and forth, and run Lifecycle Timeline', async ({
    page
  }) => {
    await page.goto('/');
    await expect(page.getByTestId('workspace-drawer')).toBeVisible();

    // Create a second file
    await page.getByTestId('btn-workspace-new-file').click();
    await page.getByTestId('input-new-file-name').fill('second_vault.pruv');
    await page.getByTestId('btn-confirm-new-file').click();
    await expect(page.getByTestId('ws-file-second_vault.pruv')).toBeVisible();

    // Switch back and forth
    await page.getByTestId('ws-file-budget.pruv').click();
    await page.getByTestId('ws-file-second_vault.pruv').click();

    // Switch to Tab 2 -> Lifecycle Timeline
    await page.getByTestId('nav-debugger').click();
    await page.getByTestId('btn-mode-lifecycle').click();
    await expect(page.getByTestId('lifecycle-timeline')).toBeVisible();
    await expect(page.getByTestId('lifecycle-summary-badge')).toContainText('CHAIN OK');
    await expect(page.getByTestId('lifecycle-step-0')).toContainText('PASS');
    await expect(page.getByTestId('lifecycle-step-1')).toContainText('PASS');
    await expect(page.getByTestId('lifecycle-step-2')).toContainText('PASS');
  });

  test('3. Offline Encode -> Decompile -> Debug with real o1 address and 699-byte opening_hex', async ({
    page
  }) => {
    await page.goto('/');
    await page.getByTestId('btn-compile-verify').click();
    await expect(page.getByTestId('workbench-encoded-bar')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('workbench-o1-address')).toContainText(/^o1[023456789acdefghjklmnpqrstuvwxyz]+$/);

    // Send to Decompiler
    await page.getByTestId('btn-wb-send-decompiler').click();
    await expect(page.getByTestId('decomp-byte-count')).toContainText('699 / 699 bytes');
    await expect(page.getByTestId('decomp-card-rights')).toContainText('NOIDOBJ3 · ABI 3');

    // Open in Step Debugger
    await page.getByTestId('btn-decomp-to-debugger').click();
    await expect(page.getByTestId('dbg-verdict-card')).toBeVisible();
  });

  test('4. Security Auditor: runs all boundary checks cleanly and opens a case in debugger', async ({
    page
  }) => {
    await page.goto('/');
    await page.getByTestId('btn-run-audit').click();
    await expect(page.getByTestId('security-audit-drawer')).toBeVisible();
    await expect(page.getByTestId('audit-overall-badge')).toBeVisible();
    await expect(page.getByTestId('audit-finding-deadline-exact')).toBeVisible();
    await expect(page.getByTestId('audit-finding-fee-over-max')).toBeVisible();
    await expect(page.getByTestId('audit-finding-recovery-reachability')).toBeVisible();
    await expect(page.getByTestId('audit-finding-terminal-close-semantics')).toBeVisible();

    await page.getByTestId('btn-audit-debug-deadline-exact').click();
    await expect(page.getByTestId('dbg-verdict-card')).toBeVisible();
  });

  test('5. Export & Local Owner Guard: CLI snippet, non-loopback rejection, and permalink reload', async ({
    page
  }) => {
    await page.goto('/');
    await page.getByTestId('preset-select').selectOption('recurring_payment');
    await page.getByTestId('btn-share').click();
    await expect(page).toHaveURL(/#s=/);

    const shareUrl = page.url();
    await page.goto('about:blank');
    await page.goto(shareUrl);
    await expect(page.getByTestId('preset-select')).toHaveValue('recurring_payment');

    await page.getByTestId('nav-export').click();
    await expect(page.getByTestId('cli-snippet')).toContainText(
      'parano1d-cli contract create definition.json --out object.json'
    );
    await expect(page.getByTestId('btn-download-shared-contract')).toBeVisible();

    // Verify downloaded shared contract matches parano1d-contract v1 exact 5-key schema
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('btn-download-shared-contract').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('recurring_payment.contract.json');
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    const fs = await import('node:fs/promises');
    const downloadedRaw = await fs.readFile(downloadPath!, 'utf-8');
    const downloadedJson = JSON.parse(downloadedRaw) as Record<string, unknown>;
    expect(Object.keys(downloadedJson).sort()).toEqual([
      'format',
      'name',
      'opening_hex',
      'proof',
      'version'
    ]);
    expect(downloadedJson.format).toBe('parano1d-contract');
    expect(downloadedJson.version).toBe(1);
    expect(downloadedJson.name).toBe('recurring_payment');
    expect(downloadedJson.proof).toBeNull();
    expect(typeof downloadedJson.opening_hex).toBe('string');

    // Non-loopback URL must be strictly blocked from Local Owner Mode
    await page.getByTestId('rpc-url-input').fill('https://rpc.example.com:9601');
    await page.getByTestId('toggle-local-owner-mode').click();
    await expect(page.getByTestId('toggle-local-owner-mode')).not.toBeChecked();
    await expect(page.getByTestId('owner-mode-error')).toContainText('not loopback');

    // Round-trip downloaded parano1d-contract JSON into Decompiler Load .json
    await page.getByTestId('nav-decompiler').click();
    await page.getByTestId('decomp-load-json').setInputFiles({
      name: download.suggestedFilename(),
      mimeType: 'application/json',
      buffer: Buffer.from(downloadedRaw, 'utf-8')
    });
    await expect(page.getByTestId('decomp-error')).toBeHidden();
    await expect(page.getByTestId('decomp-byte-count')).toContainText('699 / 699 bytes');
    await expect(page.getByTestId('decomp-card-rights')).toContainText('NOIDOBJ3 · ABI 3');

    // Legacy parano1d-shared-contract object must fail closed with an inline error
    const legacyShared = {
      format: 'parano1d-shared-contract',
      abi_version: 3,
      name: 'legacy_budget',
      address: null,
      code_id: null,
      opening_hex: downloadedJson.opening_hex,
      definition: {}
    };
    await page.getByTestId('decomp-load-json').setInputFiles({
      name: 'legacy.shared-contract.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(legacyShared), 'utf-8')
    });
    await expect(page.getByTestId('decomp-error')).toBeVisible();
    await expect(page.getByTestId('decomp-error')).toContainText(/Unexpected contract file field|Unsupported contract file format/i);
  });
});
