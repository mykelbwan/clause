import { SAMPLE_ADDRESSES } from '@clause/abi3';
import { expect, test } from '@playwright/test';

test.describe('Clause ABI 3 Workbench E2E', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  });

  test('Feature 4: switches presets, compiles via mocked API, injects bug & shows Z3 counterexample', async ({
    page
  }) => {
    await page.route('**/api/health', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, pruvAvailable: true, z3Available: true, abiVersion: 3 })
      })
    );

    let verifyCount = 0;
    await page.route('**/api/compile', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          definition: {
            kind: 'custom_program',
            definition: {
              state: ['50000000', '0'],
              program: [
                {
                  opcode: 'add',
                  destination: 'scratch0',
                  left: 'payout',
                  right: 'fee',
                  predicate: { source: 'terminal', inverted: true },
                  immediate: '0'
                },
                {
                  opcode: 'subtract',
                  destination: 'state0',
                  left: 'state0',
                  right: 'scratch0',
                  predicate: { source: 'terminal', inverted: true },
                  immediate: '0'
                },
                {
                  opcode: 'add',
                  destination: 'state1',
                  left: 'state1',
                  right: 'one',
                  predicate: { source: 'terminal', inverted: true },
                  immediate: '0'
                }
              ],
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
          opCount: 3,
          stateUsed: 2,
          scratchUsed: 1,
          postconditions: 2,
          diagnostics: [],
          durationMs: 12,
          rawOutput: 'ok'
        })
      })
    );

    await page.route('**/api/verify', (route) => {
      verifyCount += 1;
      if (verifyCount === 1) {
        return route.fulfill({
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
            durationMs: 35,
            rawOutput: 'sat\nunsat'
          })
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          feasible: true,
          verified: false,
          verdict: 'Counterexample',
          query1: 'sat',
          query2: 'sat',
          counterexample: { payout: '1000000', fee: '100', old_state0: '50000000' },
          rawModel: '(model)',
          smt: '(check-sat)',
          durationMs: 42,
          rawOutput: 'sat\nsat'
        })
      });
    });

    await page.goto('/');
    await expect(page.getByTestId('pruv-editor')).toBeVisible();
    await expect(page.getByTestId('meter-ops')).toHaveText('03 / 16');

    await page.getByTestId('preset-select').selectOption('timelocked_vault');
    await expect(page.getByTestId('meter-ops')).toHaveText('02 / 16');

    await page.getByTestId('preset-select').selectOption('budget');
    await page.getByTestId('btn-compile-verify').click();
    await expect(page.getByTestId('z3-verified-box')).toBeVisible();

    await page.getByTestId('btn-inject-bug').click();
    await expect(page.getByTestId('z3-counterexample-box')).toBeVisible();
    await expect(page.getByTestId('z3-verdict-badge')).toContainText('COUNTEREXAMPLE');
  });

  test('Feature 5: steps through all 5 scenarios in Step Debugger', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('nav-debugger').click();

    // valid
    await page.getByTestId('scenario-valid').click();
    await page.getByTestId('dbg-run').click();
    await expect(page.getByTestId('dbg-verdict-card')).toContainText('TRANSITION VALID');
    await expect(page.getByTestId('reg-state0')).toContainText('44,900,000');
    await expect(page.getByTestId('reg-state1')).toContainText('1');

    // underflow
    await page.getByTestId('scenario-underflow').click();
    await page.getByTestId('dbg-run').click();
    await expect(page.getByTestId('dbg-verdict-card')).toContainText('CALL REJECTED');
    await expect(page.getByTestId('dbg-verdict-card')).toContainText('SLOT 1');

    // expired
    await page.getByTestId('scenario-expired').click();
    await expect(page.getByTestId('dbg-preflight-banner')).toBeVisible();
    await expect(page.getByTestId('dbg-verdict-card')).toContainText('CALL REJECTED');

    // fee breach
    await page.getByTestId('scenario-fee_breach').click();
    await expect(page.getByTestId('dbg-preflight-banner')).toContainText('FEE_LIMIT');

    // terminal close
    await page.getByTestId('scenario-terminal_close').click();
    await expect(page.getByTestId('dbg-verdict-card')).toContainText('TRANSITION VALID');
    await expect(page.getByTestId('ctx-payout')).toHaveText('0');
    await expect(page.getByTestId('ctx-haspayout')).toHaveText('false');
  });

  test('Feature 6: decodes samples, rejects bad hex, and hydrates Step Debugger', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('nav-decompiler').click();

    await page.getByTestId('btn-load-sample-vault').click();
    await expect(page.getByTestId('decomp-card-rights')).toContainText('NOIDOBJ3 · ABI 3');

    await page.getByTestId('decomp-input').fill('deadbeef');
    await page.getByTestId('btn-decode-hex').click();
    await expect(page.getByTestId('decomp-error')).toContainText('Invalid opening length');

    await page.getByTestId('btn-load-sample-budget').click();
    await expect(page.getByTestId('decomp-byte-count')).toContainText('699 / 699 bytes');
    await page.getByTestId('btn-decomp-to-debugger').click();
    await expect(page.getByTestId('dbg-verdict-card')).toBeVisible();
  });

  test('Feature 7: restores permalink hash and handles mocked BYO-RPC + receipts', async ({ page }) => {
    await page.route('http://127.0.0.1:9601/', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { abi_version: 3, max_instructions: 16 }
        })
      })
    );

    await page.goto('/');
    await page.getByTestId('preset-select').selectOption('recurring_payment');
    await page.getByTestId('btn-share').click();
    await expect(page).toHaveURL(/#s=/);

    const shareUrl = page.url();
    await page.goto('about:blank');
    await page.goto(shareUrl);
    await expect(page.getByTestId('preset-select')).toHaveValue('recurring_payment');

    await page.getByTestId('nav-export').click();
    await page.getByTestId('btn-test-rpc').click();
    await expect(page.getByTestId('rpc-status-box')).toContainText('Connected');

    // Tampered JSON receipt fails closed (never shows merkle_valid)
    await page.getByTestId('receipt-input').fill(
      '{"version":1,"type":"contract_call","txid":"0000000000000000000000000000000000000000000000000000000000000000","amount":999999,"tampered":true}'
    );
    await page.getByTestId('btn-verify-receipt').click();
    await expect(page.getByTestId('receipt-error')).toContainText('tampered');
    await expect(page.getByTestId('badge-merkle')).toHaveCount(0);

    // Valid raw hex receipt verifies via mocked node RPC
    await page.getByTestId('receipt-input').fill('ab'.repeat(64));
    await page.getByTestId('btn-verify-receipt').click();
    await expect(page.getByTestId('badge-merkle')).toContainText('✕ merkle_invalid');
  });

  test('QA fixes: 1024×768 layout has zero overlaps or clipped labels, inlay hints, state meter, permalink sync, and UX polish', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 });

    await page.route('**/api/health', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, pruvAvailable: true, z3Available: true, abiVersion: 3 })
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
                program: [
                  {
                    opcode: 'add',
                    destination: 'scratch0',
                    left: 'payout',
                    right: 'fee',
                    predicate: { source: 'terminal', inverted: true },
                    immediate: '0'
                  },
                  {
                    opcode: 'subtract',
                    destination: 'state0',
                    left: 'state0',
                    right: 'scratch0',
                    predicate: { source: 'terminal', inverted: true },
                    immediate: '0'
                  },
                  {
                    opcode: 'add',
                    destination: 'state1',
                    left: 'state1',
                    right: 'one',
                    predicate: { source: 'terminal', inverted: true },
                    immediate: '0'
                  }
                ],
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
            opCount: 3,
            stateUsed: 2,
            scratchUsed: 1,
            postconditions: 2,
            diagnostics: [],
            durationMs: 12,
            rawOutput: 'ok'
          })
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: false,
          error: 'parse failed',
          diagnostics: [{ line: 12, column: 25, message: 'expected an expression' }]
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
          durationMs: 18,
          rawOutput: 'sat\nunsat'
        })
      })
    );

    await page.goto('/');
    await expect(page.getByText('Desktop Required')).toHaveCount(0);
    await expect(page.getByTestId('pruv-editor')).toBeVisible();

    // 1. Check header elements do not overlap and stay inside 1024px viewport
    const headerCheck = await page.evaluate(() => {
      const header = document.querySelector('header');
      if (!header) return { ok: false, reason: 'missing header' };
      const hb = header.getBoundingClientRect();
      const selectors = [
        '[data-testid="preset-select"]',
        '[data-testid="meter-ops"]',
        '[data-testid="meter-state"]',
        '[data-testid="meter-scratch"]',
        '[data-testid="btn-compile-verify"]',
        '[data-testid="btn-share"]',
        '[data-testid="btn-api-pill"]',
        '[data-testid="btn-node-pill"]'
      ];
      const boxes = selectors
        .map((sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { sel, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      for (const b of boxes) {
        if (b.left < hb.left - 1 || b.right > hb.right + 1 || b.top < hb.top - 1 || b.bottom > hb.bottom + 1) {
          return { ok: false, reason: `${b.sel} overflows header (${JSON.stringify(b)} vs ${hb.right})` };
        }
      }
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i]!;
          const b = boxes[j]!;
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > 1 && overlapY > 1) {
            return { ok: false, reason: `${a.sel} overlaps ${b.sel} by ${overlapX}x${overlapY}` };
          }
        }
      }
      return { ok: true, reason: '' };
    });
    expect(headerCheck.ok, headerCheck.reason).toBe(true);

    // 2. Key pane labels must be visible and not clipped at 1024px
    const labelCheck = await page.evaluate(() => {
      const checks = [
        { name: 'editor filename', el: document.querySelector('[data-testid="editor-header-filename"]') },
        { name: '16 Fixed Slots', el: Array.from(document.querySelectorAll('span')).find((s) => s.textContent?.trim() === '16 Fixed Slots') ?? null },
        { name: 'Run Security Audit', el: document.querySelector('[data-testid="btn-run-audit"]') },
        { name: 'PREDICATE header', el: Array.from(document.querySelectorAll('th')).find((th) => th.textContent?.trim() === 'Predicate') ?? null },
        { name: '!terminal cell', el: Array.from(document.querySelectorAll('td')).find((td) => td.textContent?.trim() === '!terminal') ?? null },
        { name: 'QF_BV label', el: Array.from(document.querySelectorAll('span')).find((s) => s.textContent?.trim() === 'QF_BV · u64 domain') ?? null }
      ];
      for (const c of checks) {
        if (!c.el) return { ok: false, reason: `missing ${c.name}` };
        const rect = c.el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return { ok: false, reason: `${c.name} has zero size` };
        if (rect.right > window.innerWidth + 1) return { ok: false, reason: `${c.name} clips viewport right` };
        const clipParent = c.el.closest('header, [data-testid="instructions-table-wrapper"], [data-testid="z3-panel"]') ?? c.el.parentElement;
        if (clipParent) {
          const pr = clipParent.getBoundingClientRect();
          if (rect.right > pr.right + 2) {
            return { ok: false, reason: `${c.name} clips container right (${rect.right} > ${pr.right})` };
          }
        }
      }
      return { ok: true, reason: '' };
    });
    expect(labelCheck.ok, labelCheck.reason).toBe(true);

    // 3. Inlay hints attach to exact statement lines
    const inlayCheck = await page.evaluate(() => {
      const lines = Array.from(document.querySelectorAll('.cm-line'));
      const payoutLine = lines.find((l) => l.textContent?.includes('remaining -= payout + fee;'));
      const callsLine = lines.find((l) => l.textContent?.includes('calls += 1;'));
      const whenLine = lines.find((l) => l.textContent?.includes('when !terminal {'));
      return {
        payoutBadge: payoutLine?.querySelector('.cm-inlay-op')?.textContent ?? null,
        callsBadge: callsLine?.querySelector('.cm-inlay-op')?.textContent ?? null,
        whenBadge: whenLine?.querySelector('.cm-inlay-op')?.textContent ?? null
      };
    });
    expect(inlayCheck).toEqual({
      payoutBadge: '+2 ops',
      callsBadge: '+1 op',
      whenBadge: null
    });

    // 4. Final lines of budget.pruv are reachable and unclipped when scrolled to bottom
    const bottomLineCheck = await page.evaluate(async () => {
      const scroller = document.querySelector('.cm-scroller');
      if (!scroller) return { ok: false, reason: 'missing scroller' };
      scroller.scrollTop = scroller.scrollHeight;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      scroller.scrollTop = scroller.scrollHeight;
      await new Promise((r) => requestAnimationFrame(r));
      const sr = scroller.getBoundingClientRect();
      const lines = Array.from(document.querySelectorAll('.cm-line'));
      const ensuresLine = lines.find((l) => l.textContent?.includes('ensures calls >= old(calls);'));
      const closeBrace = lines[lines.length - 1];
      if (!ensuresLine || !closeBrace) {
        return {
          ok: false,
          reason: `missing final lines (rendered=${lines.length}, last=${closeBrace?.textContent})`
        };
      }
      const er = ensuresLine.getBoundingClientRect();
      const br = closeBrace.getBoundingClientRect();
      return {
        ok: er.bottom <= sr.bottom + 1 && br.bottom <= sr.bottom + 1,
        reason: `ensures.bottom=${er.bottom}, brace.bottom=${br.bottom}, scroller.bottom=${sr.bottom}`
      };
    });
    expect(bottomLineCheck.ok, bottomLineCheck.reason).toBe(true);

    // 5. Compile & verify -> open SMT-LIB2 -> re-verify auto-switches back to verdict view -> compile fail marks table stale + diagnostic space
    await page.getByTestId('btn-compile-verify').click();
    await expect(page.getByTestId('z3-verified-box')).toBeVisible();

    await page.getByRole('button', { name: 'SMT-LIB2' }).click();
    await expect(page.getByTestId('z3-smt-view')).toBeVisible();

    await page.getByTestId('btn-compile-verify').click();
    await expect(page.getByTestId('z3-smt-view')).toBeHidden();
    await expect(page.getByTestId('instructions-stale-banner')).toContainText('Stale (compile failed)');
    await expect(page.getByTestId('editor-diagnostics-panel')).toContainText('L12:25: expected an expression');

    // 6. Live STATE meter reflects 3rd state declaration in red/error state immediately
    const editorContent = page.locator('.cm-content');
    await editorContent.click();
    await page.keyboard.press('ControlOrMeta+Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await page.keyboard.type('\n    state extra: u64 = 0;');
    await expect(page.getByTestId('meter-state')).toHaveText('3 / 2');
    await expect(page.getByTestId('meter-state')).toHaveClass(/text-crimsonErr/);

    // 7. Permalink hydration shows explicit Shared Snapshot and deselects unrelated IndexedDB file
    await page.getByTestId('btn-workspace-new-file').click();
    await page.getByTestId('input-new-file-name').fill('saved_local.pruv');
    await page.getByTestId('btn-confirm-new-file').click();
    await expect(page.getByTestId('ws-file-saved_local.pruv')).toBeVisible();

    // Generate permalink for recurring_payment
    await page.getByTestId('preset-select').selectOption('recurring_payment');
    await page.getByTestId('btn-share').click();
    await expect(page).toHaveURL(/#s=/);
    const permalinkUrl = page.url();

    await page.goto('about:blank');
    await page.goto(permalinkUrl);
    await expect(page.getByTestId('ws-shared-snapshot')).toBeVisible();
    await expect(page.getByTestId('editor-header-filename')).toHaveText('recurring_payment.pruv');
    await expect(page.locator('[data-testid="workspace-drawer"] [data-active="true"]')).toHaveCount(0);
  });
});
