import { SAMPLE_ADDRESSES } from '@clause/abi3';
import { expect, test } from '@playwright/test';

test.describe('QA Regression Suite (Bugs 3, 4, 5, 6, 7)', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  });

  test('Bug 3: Open Case in Debugger hydrates fee-over-max (1000001 / FEE_LIMIT) and deadline-minus-1 (449999)', async ({
    page
  }) => {
    await page.goto('/');
    // Fresh mount from Workbench
    await page.getByTestId('btn-run-audit').click();
    await expect(page.getByTestId('security-audit-drawer')).toBeVisible();
    await page.getByTestId('btn-audit-debug-fee-over-max').click();

    await expect(page.getByTestId('dbg-fee')).toHaveValue('1000001');
    await expect(page.getByTestId('dbg-preflight-banner')).toContainText('FEE_LIMIT');
    await expect(page.getByTestId('dbg-verdict-card')).toContainText('CALL REJECTED');

    // Already mounted in Step Debugger
    await page.getByTestId('btn-debugger-run-audit').click();
    await expect(page.getByTestId('security-audit-drawer')).toBeVisible();
    await page.getByTestId('btn-audit-debug-deadline-minus-1').click();

    await expect(page.getByTestId('dbg-height')).toHaveValue('449999');
    await expect(page.getByTestId('dbg-branch-badge')).toContainText('BEFORE DEADLINE');
  });

  test('Bug 4: Template dropdown creates/switches workspace file without clobbering budget.pruv params', async ({
    page
  }) => {
    await page.goto('/');
    await expect(page.getByTestId('ws-file-budget.pruv')).toBeVisible();

    await page.getByTestId('preset-select').selectOption('timelocked_vault');
    await expect(page.getByTestId('editor-header-filename')).toHaveText('timelocked_vault.pruv');
    await expect(page.getByTestId('param-owner')).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('preset-select')).toHaveValue('timelocked_vault');
    await expect(page.getByTestId('editor-header-filename')).toHaveText('timelocked_vault.pruv');
    await expect(page.getByTestId('param-owner')).toBeVisible();

    // Verify budget.pruv retained its original source and params
    await page.getByTestId('ws-file-budget.pruv').click();
    await expect(page.getByTestId('preset-select')).toHaveValue('budget');
    await expect(page.getByTestId('param-budget')).toHaveValue('50000000');
    await expect(page.locator('.cm-content')).toContainText('contract SpendingBudget');
  });

  test('Bug 5: Tampered receipt fails closed; offline sample never claims merkle_valid', async ({
    page
  }) => {
    await page.goto('/');
    await page.getByTestId('nav-export').click();

    await page.getByTestId('receipt-input').fill(
      '{"version":1,"type":"contract_call","txid":"0000000000000000000000000000000000000000000000000000000000000000","amount":999999,"tampered":true}'
    );
    await page.getByTestId('btn-verify-receipt').click();
    await expect(page.getByTestId('receipt-error')).toContainText('tampered');
    await expect(page.getByTestId('receipt-result')).toHaveCount(0);

    await page.getByTestId('btn-load-sample-receipt').click();
    await page.getByTestId('btn-verify-receipt').click();
    await expect(page.getByTestId('badge-merkle')).toContainText(
      'Format valid (proof not cryptographically verified offline)'
    );
    await expect(page.getByTestId('badge-merkle')).not.toContainText('merkle_valid');
  });

  test('Bug 6 & 7: Line 38 fits at 1440x900, header spaces correct, toast clears on failed compile, hashchange hydrates', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route('**/api/health', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          pruvAvailable: true,
          z3Available: true,
          abiVersion: 3,
          localRpcProxyAvailable: false
        })
      })
    );

    let compileCall = 0;
    await page.route('**/api/compile', (route) => {
      compileCall += 1;
      if (compileCall === 1) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            definition: {
              kind: 'custom_program',
              definition: {
                state: ['50000000', '0'],
                program: [],
                claim_authority: 'o1pvc9275lcn5suv6c0k3v0mq3xedcpfw2au2rjh5r4rxly9euvxrqqadrjq',
                recovery_authority: 'o1zcakppd2el6pj0nr3zka9acug9nghvx4lg05g6vwk0v06gj8djgsz08v4r',
                claim_recipient: 'o1y9rxhy94mtljgjtwjwud6q38f3cedwlqq54y7ayehm3sst2jw7wqy8rp3g',
                recovery_recipient: 'o1zcakppd2el6pj0nr3zka9acug9nghvx4lg05g6vwk0v06gj8djgsz08v4r',
                deadline_height: '450000',
                max_fee_micronoid: '1000000',
                max_payout_micronoid: '10000000',
                min_retained_micronoid: '0',
                claim_can_continue: true,
                claim_can_close: false,
                recovery_can_continue: false,
                recovery_can_close: true,
                unrestricted_payout_recipient: false
              }
            },
            instructions: [],
            state: ['50000000', '0'],
            opCount: 0,
            stateUsed: 2,
            scratchUsed: 0,
            postconditions: 2,
            diagnostics: [],
            durationMs: 10,
            rawOutput: 'ok',
            address: 'o15n6kuv68lwuhz4n6kt78jmr3n4fjqgnxwpyxgmh0l2lw6g3g5xnsfw5x6f',
            opening_hex: '4e4f49444f424a33' + '00'.repeat(691),
            code_id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
          })
        });
      }
      return route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: 'syntax error', diagnostics: [{ line: 1, column: 1, message: 'bad syntax' }] })
      });
    });

    await page.route('**/api/verify', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          feasible: true,
          verified: true,
          verdict: 'Verified',
          query1: 'sat',
          query2: 'unsat',
          counterexample: null,
          rawModel: null,
          smt: '(check-sat)',
          durationMs: 92,
          rawOutput: 'sat\nunsat'
        })
      })
    );

    await page.goto('/');
    await expect(page.getByTestId('pruv-editor')).toBeVisible();

    // Bug 6: all 38 lines fit without vertical clipping at 1440x900
    const fit = await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const scroller = document.querySelector('.cm-scroller');
      const lines = Array.from(document.querySelectorAll('.cm-line'));
      const lastLine = lines[lines.length - 1];
      if (!scroller || !lastLine) return { ok: false, reason: 'missing editor elements' };
      const sr = scroller.getBoundingClientRect();
      const lr = lastLine.getBoundingClientRect();
      return {
        ok: scroller.scrollHeight <= scroller.clientHeight + 1 && lr.bottom <= sr.bottom + 1,
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        lastLineText: lastLine.textContent,
        lineCount: lines.length,
        lastBottom: lr.bottom,
        scrollerBottom: sr.bottom
      };
    });
    expect(fit.ok, JSON.stringify(fit)).toBe(true);

    // Bug 7: header spaces
    await expect(page.locator('text=Compiled ABI 3 Instructions')).toBeVisible();
    await expect(page.locator('text=Z3 Formal Verification')).toBeVisible();

    // Bug 7: toast appears at top-center (not bottom-right over witness, not top-right over drawer/header) and clears on compile failure
    await page.getByTestId('btn-compile-verify').click();
    await expect(page.getByTestId('toast')).toContainText('Verified by Z3 in 92ms');
    const toastBox = await page.getByTestId('toast').boundingBox();
    expect(toastBox && toastBox.y < 140).toBe(true);
    expect(toastBox && toastBox.x + toastBox.width < 1140).toBe(true);

    // Export tab renders compiled code_id returned by /api/compile
    await page.getByTestId('nav-export').click();
    await expect(page.getByTestId('export-code-id')).toContainText(
      'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
    );
    await page.getByTestId('nav-workbench').click();

    await page.getByTestId('btn-compile-verify').click();
    await expect(page.getByTestId('instructions-stale-banner')).toBeVisible();
    await expect(page.getByTestId('toast')).toHaveCount(0);

    // Bug 7: hashchange hydrates between distinct #s=z.… permalinks without reload
    await page.getByTestId('preset-select').selectOption('timelocked_vault');
    await page.getByTestId('btn-share').click();
    await expect(page).toHaveURL(/#s=/);
    const vaultHash = new URL(page.url()).hash;

    await page.getByTestId('preset-select').selectOption('budget');
    await page.getByTestId('btn-share').click();
    await expect(page).toHaveURL(/#s=/);
    const budgetHash = new URL(page.url()).hash;
    expect(budgetHash).not.toBe(vaultHash);

    await page.evaluate((h) => {
      window.location.hash = h;
    }, vaultHash);
    await expect(page.getByTestId('preset-select')).toHaveValue('timelocked_vault');
    await expect(page.getByTestId('ws-shared-snapshot')).toBeVisible();

    await page.evaluate((h) => {
      window.location.hash = h;
    }, budgetHash);
    await expect(page.getByTestId('preset-select')).toHaveValue('budget');
    await expect(page.getByTestId('ws-shared-snapshot')).toBeVisible();
  });

  test('+ File creates clean empty contract shell, focuses inside {}, syncs TopBar/Params/Opcodes/Z3, and preserves edits across switches', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.getByTestId('ws-file-budget.pruv')).toBeVisible();

    // Start from another tab to verify + File switches back to Tab 1
    await page.getByTestId('nav-decompiler').click();
    await expect(page.getByTestId('nav-decompiler')).toHaveAttribute('aria-selected', 'true');

    // Open mobile/desktop drawer already visible on 1440x900
    await page.getByTestId('nav-workbench').click();
    await page.getByTestId('btn-workspace-new-file').click();
    await page.getByTestId('input-new-file-name').fill('incrementer.pruv');
    await page.getByTestId('btn-confirm-new-file').click();

    await expect(page.getByTestId('ws-file-incrementer.pruv')).toBeVisible();
    await expect(page.getByTestId('editor-header-filename')).toHaveText('incrementer.pruv');

    // Editor shows clean empty Incrementer shell, NOT SpendingBudget or boilerplate
    const initialLines = await page.locator('.cm-line').allTextContents();
    expect(initialLines).toEqual(['contract Incrementer {', '    ', '}']);

    // TopBar selector shows custom label instead of budget.pruv — Spending Budget
    const selectedOptionText = await page
      .getByTestId('preset-select')
      .evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent?.trim() ?? '');
    expect(selectedOptionText).toBe('incrementer.pruv — Custom');

    // PARAMETERS dock shows empty-params note (no leaked template params)
    await expect(page.getByTestId('params-empty-note')).toContainText(
      'No param declarations found in incrementer.pruv.'
    );
    await expect(page.getByTestId('param-authority')).toHaveCount(0);
    await expect(page.getByTestId('param-budget')).toHaveCount(0);
    await expect(page.getByTestId('param-max_payment')).toHaveCount(0);

    // Right-hand ABI 3 preview and meters reflect empty custom shell (00 / 16 ops, 0 / 2 state)
    await expect(page.getByTestId('meter-ops')).toHaveText('00 / 16');
    await expect(page.getByTestId('meter-state')).toHaveText('0 / 2');
    await expect(page.getByTestId('z3-panel')).toContainText('CUSTOM CONTRACT');
    await expect(page.getByTestId('z3-panel')).not.toContainText('remaining <= old(remaining)');
    await expect(page.getByTestId('workbench-encoded-bar')).toHaveCount(0);
    await expect(page.getByTestId('btn-inject-bug')).toBeDisabled();

    // Auto-focused CodeMirror editor with cursor inside { ... } — typing a param updates PARAMETERS live
    await expect(page.locator('.cm-content')).toBeFocused();
    await page.keyboard.type('param step: u64;');
    await expect(page.locator('.cm-line')).toHaveText([
      'contract Incrementer {',
      '    param step: u64;',
      '}'
    ]);
    await expect(page.getByTestId('param-step')).toBeVisible();
    await expect(page.getByTestId('params-empty-note')).toHaveCount(0);

    // Switch to timelocked_vault via TopBar dropdown
    await page.getByTestId('preset-select').selectOption('timelocked_vault');
    await expect(page.getByTestId('editor-header-filename')).toHaveText('timelocked_vault.pruv');
    await expect(page.locator('.cm-content')).toContainText('contract TimelockedVault {');
    await expect(page.getByTestId('param-owner')).toBeVisible();
    await expect(page.getByTestId('param-step')).toHaveCount(0);

    // Switch back to budget.pruv — preserves SpendingBudget source & params
    await page.getByTestId('ws-file-budget.pruv').click();
    await expect(page.getByTestId('editor-header-filename')).toHaveText('budget.pruv');
    await expect(page.locator('.cm-content')).toContainText('contract SpendingBudget {');
    await expect(page.getByTestId('preset-select')).toHaveValue('budget');
    await expect(page.getByTestId('param-budget')).toHaveValue('50000000');
    await expect(page.getByTestId('meter-ops')).toHaveText('03 / 16');

    // Switch to incrementer.pruv from another tab — switches to Tab 1, restores edits & focuses editor
    await page.getByTestId('nav-export').click();
    await page.getByTestId('nav-workbench').click();
    await page.getByTestId('ws-file-incrementer.pruv').click();
    await expect(page.getByTestId('editor-header-filename')).toHaveText('incrementer.pruv');
    await expect(page.locator('.cm-content')).toContainText('param step: u64;');
    await expect(page.locator('.cm-content')).toBeFocused();
    await expect(page.getByTestId('param-step')).toBeVisible();
    await expect(page.getByTestId('param-budget')).toHaveCount(0);
    await expect(page.getByTestId('meter-ops')).toHaveText('00 / 16');
  });

  test('Stale diagnostics clear and re-sync when params change or Compile & Verify succeeds', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route('**/api/health', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          pruvAvailable: true,
          z3Available: true,
          abiVersion: 3,
          localRpcProxyAvailable: false
        })
      })
    );

    let compileRequests = 0;
    await page.route('**/api/compile', async (route) => {
      compileRequests += 1;
      const body = route.request().postDataJSON() as { params?: Record<string, string | boolean> };
      const spendingKey = String(body?.params?.spending_key ?? '');
      const valid = /^o1[023456789acdefghjklmnpqrstuvwxyz]{20,80}$/.test(spendingKey);
      if (!valid) {
        return route.fulfill({
          status: 422,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            error: 'invalid address format',
            diagnostics: [
              {
                line: 2,
                column: 11,
                message: 'invalid address format (expected bech32m o1…)'
              }
            ]
          })
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          definition: {
            kind: 'custom_program',
            definition: {
              state: ['50000000', '0'],
              program: [],
              claim_authority: SAMPLE_ADDRESSES.spending,
              recovery_authority: SAMPLE_ADDRESSES.recovery,
              claim_recipient: SAMPLE_ADDRESSES.recipient,
              recovery_recipient: SAMPLE_ADDRESSES.recovery,
              deadline_height: '450000',
              max_fee_micronoid: '1000000',
              max_payout_micronoid: '10000000',
              min_retained_micronoid: '0',
              claim_can_continue: true,
              claim_can_close: false,
              recovery_can_continue: false,
              recovery_can_close: true,
              unrestricted_payout_recipient: false
            }
          },
          instructions: [],
          state: ['50000000', '0'],
          opCount: 0,
          stateUsed: 2,
          scratchUsed: 0,
          postconditions: 2,
          diagnostics: [],
          durationMs: 10,
          rawOutput: 'ok',
          address: SAMPLE_ADDRESSES.spending,
          opening_hex: '4e4f49444f424a33' + '00'.repeat(691),
          code_id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'
        })
      });
    });

    await page.route('**/api/verify', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          feasible: true,
          verified: true,
          verdict: 'Verified',
          query1: 'sat',
          query2: 'unsat',
          counterexample: null,
          rawModel: null,
          smt: '(check-sat)',
          durationMs: 25,
          rawOutput: 'sat\nunsat'
        })
      })
    );

    await page.goto('/');
    await expect(page.getByTestId('pruv-editor')).toBeVisible();

    // 1. Enter invalid address param — debounced live check must show banner + line error + lint gutter marker
    const spendingInput = page.getByTestId('param-spending_key');
    await spendingInput.fill('bad_addr');
    await expect(page.getByTestId('editor-diagnostics-panel')).toContainText(
      'L2:11: invalid address format (expected bech32m o1…)'
    );
    await expect(page.locator('.cm-line.diagnostic-error')).toHaveCount(1);
    await expect(page.locator('.cm-lint-marker-error')).toHaveCount(1);
    const reqsAfterError = compileRequests;

    // 2. Fix address param in PARAMETERS WITHOUT touching .pruv source or clicking Check / Compile & Verify
    await spendingInput.fill(SAMPLE_ADDRESSES.spending);
    await expect(page.getByTestId('editor-diagnostics-panel')).toHaveCount(0);
    await expect(page.locator('.cm-line.diagnostic-error')).toHaveCount(0);
    await expect(page.locator('.cm-lint-marker-error')).toHaveCount(0);
    await expect(page.locator('.cm-lintRange-error')).toHaveCount(0);
    expect(compileRequests).toBeGreaterThan(reqsAfterError);

    // 3. Break address again, trigger Compile & Verify failure, then fix + click Compile & Verify
    await spendingInput.fill('bad_addr_2');
    await expect(page.getByTestId('editor-diagnostics-panel')).toContainText(
      'L2:11: invalid address format (expected bech32m o1…)'
    );
    await expect(page.locator('.cm-lint-marker-error')).toHaveCount(1);

    await page.getByTestId('btn-compile-verify').click();
    await expect(page.getByTestId('instructions-stale-banner')).toBeVisible();
    await expect(page.getByTestId('editor-diagnostics-panel')).toContainText(
      'L2:11: invalid address format (expected bech32m o1…)'
    );

    // Fix address and click Compile & Verify immediately — must clear stale banner & markers cleanly
    await spendingInput.fill(SAMPLE_ADDRESSES.spending);
    await page.getByTestId('btn-compile-verify').click();
    await expect(page.getByTestId('z3-verified-box')).toBeVisible();
    await expect(page.getByTestId('editor-diagnostics-panel')).toHaveCount(0);
    await expect(page.locator('.cm-line.diagnostic-error')).toHaveCount(0);
    await expect(page.locator('.cm-lint-marker-error')).toHaveCount(0);
    await expect(page.locator('.cm-lintRange-error')).toHaveCount(0);

    // Wait past live-lint debounce to confirm stale diagnostics do not re-appear
    await page.waitForTimeout(600);
    await expect(page.getByTestId('editor-diagnostics-panel')).toHaveCount(0);
    await expect(page.locator('.cm-line.diagnostic-error')).toHaveCount(0);
    await expect(page.locator('.cm-lint-marker-error')).toHaveCount(0);
  });
});
