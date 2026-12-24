import { SAMPLE_ADDRESSES, encodeOpeningHex, getTemplateById } from '@clause/abi3';
import { expect, test, type Page } from '@playwright/test';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const AI_STORAGE_KEY = 'clause.ai.settings.v1';

const MOCK_COMPILED_DEFINITION = {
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
};

async function readEditorText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const lines = Array.from(document.querySelectorAll('.cm-line'));
    return lines
      .map((line) => {
        const clone = line.cloneNode(true) as HTMLElement;
        clone.querySelectorAll('.cm-inlay-badge, .cm-widgetBuffer').forEach((el) => el.remove());
        return clone.textContent ?? '';
      })
      .join('\n');
  });
}

function openRouterResponse(content: string, model = 'anthropic/claude-sonnet-4') {
  return {
    id: 'chatcmpl-e2e-mock',
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop'
      }
    ],
    usage: { prompt_tokens: 120, completion_tokens: 80 }
  };
}

test.describe('Clause BYOK AI Assistant E2E (Offline Mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
    await page.route('**/api/health', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, pruvAvailable: true, z3Available: true, abiVersion: 3 })
      })
    );
    await page.route(OPENROUTER_MODELS_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            { id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', context_length: 200000 },
            { id: 'openai/gpt-4o', name: 'GPT-4o', context_length: 128000 }
          ]
        })
      })
    );
  });

  test('1. Zero-bloat lazy loading: AI chunk is not fetched until AI toggle is clicked', async ({
    page
  }) => {
    const jsBodies: Array<{ url: string; hasAiBundle: boolean }> = [];
    const pendingReads: Array<Promise<void>> = [];

    page.on('response', (res) => {
      const url = res.url();
      if (!/\.js(\?|$)/.test(url)) return;
      const p = (async () => {
        try {
          const text = await res.text();
          const hasAiBundle =
            text.includes(AI_STORAGE_KEY) || text.includes('data-testid="ai-drawer"');
          jsBodies.push({ url, hasAiBundle });
        } catch {
          // Ignore aborted or opaque responses.
        }
      })();
      pendingReads.push(p);
    });

    await page.goto('/');
    await expect(page.getByTestId('pruv-editor')).toBeVisible();

    // Switch to Tab 3 (Decompiler) — must still not load the lazy AI chunk
    await page.getByTestId('nav-decompiler').click();
    await expect(page.getByTestId('decomp-byte-count')).toContainText('699 / 699 bytes');
    await expect(page.getByTestId('btn-decomp-explain-ai')).toBeVisible();

    await Promise.all(pendingReads);

    await expect(page.getByTestId('ai-drawer')).toHaveCount(0);
    await expect(page.getByTestId('ai-drawer-loading')).toHaveCount(0);
    expect(
      jsBodies.filter((entry) => entry.hasAiBundle),
      'Lazy AI chunk must NOT be fetched before clicking AI'
    ).toHaveLength(0);

    // Explicitly click top-bar AI toggle -> lazy chunk fetches and drawer renders
    await page.getByTestId('btn-ai-toggle').click();
    await expect(page.getByTestId('ai-drawer')).toBeVisible();
    await expect(page.getByTestId('ai-settings-panel')).toBeVisible();
    await expect(page.getByTestId('ai-prompt-input')).toBeVisible();

    await Promise.all(pendingReads);
    expect(
      jsBodies.filter((entry) => entry.hasAiBundle).length,
      'Lazy AI chunk should load once AI drawer is opened'
    ).toBeGreaterThan(0);
  });

  test('2. Key hygiene & permalink secret isolation', async ({ page }) => {
    const sentinel = 'sk-e2e-clause-never-leak-9876';

    await page.goto('/');
    await expect(page.getByTestId('pruv-editor')).toBeVisible();

    await page.getByTestId('btn-ai-toggle').click();
    await expect(page.getByTestId('ai-drawer')).toBeVisible();
    await expect(page.getByTestId('ai-settings-panel')).toBeVisible();

    // Default: Remember key unchecked -> sentinel stays strictly in memory
    await expect(page.getByTestId('ai-remember-key')).not.toBeChecked();
    await page.getByTestId('ai-api-key-input').fill(sentinel);

    const beforeRemember = await page.evaluate((key) => {
      const entries: Record<string, string | null> = {};
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k) entries[k] = localStorage.getItem(k);
      }
      return { aiRaw: localStorage.getItem(key), entries };
    }, AI_STORAGE_KEY);
    expect(beforeRemember.aiRaw ?? '').not.toContain(sentinel);
    expect(JSON.stringify(beforeRemember.entries)).not.toContain(sentinel);

    // Check Remember key -> sentinel persisted ONLY under clause.ai.settings.v1
    await page.getByTestId('ai-remember-key').check();
    const afterRemember = await page.evaluate((key) => {
      const otherKeys: Record<string, string | null> = {};
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k !== key) otherKeys[k] = localStorage.getItem(k);
      }
      return { aiRaw: localStorage.getItem(key), otherKeys };
    }, AI_STORAGE_KEY);
    expect(afterRemember.aiRaw ?? '').toContain(sentinel);
    expect(JSON.stringify(afterRemember.otherKeys)).not.toContain(sentinel);

    // Generate shareable permalink (#s=z.… / #s=r.…) and verify secret never leaks
    await page.getByTestId('btn-close-ai-drawer').click();
    await expect(page.getByTestId('ai-drawer')).toHaveCount(0);

    await page.getByTestId('btn-share').click();
    await expect(page).toHaveURL(/#s=[zr]\./);
    const shareUrl = page.url();
    expect(shareUrl).not.toContain(sentinel);
    expect(new URL(shareUrl).hash).not.toContain(sentinel);

    // Re-open AI drawer and click Forget Key -> clears input and localStorage
    await page.getByTestId('btn-ai-toggle').click();
    await expect(page.getByTestId('ai-api-key-input')).toHaveValue(sentinel);
    await page.getByTestId('btn-ai-forget-key').click();

    await expect(page.getByTestId('ai-api-key-input')).toHaveValue('');
    await expect(page.getByTestId('ai-remember-key')).not.toBeChecked();

    const afterForget = await page.evaluate(() => {
      const all: Record<string, string | null> = {};
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k) all[k] = localStorage.getItem(k);
      }
      return JSON.stringify(all);
    });
    expect(afterForget).not.toContain(sentinel);
  });

  test('3. Verify-repair loop with Verification Trail, safe Apply Diff, and exact Revert', async ({
    page
  }) => {
    const budget = getTemplateById('budget');
    const flawedPatch = `${budget.source}\n// e2e-flawed-attempt-0`;
    const validPatch = budget.source.replace(
      'ensures calls >= old(calls);',
      'ensures calls >= old(calls);\n    ensures fee <= max_fee; // e2e-verified-patch'
    );
    expect(validPatch).not.toBe(budget.source);

    let llmAttempt = 0;
    await page.route(OPENROUTER_URL, (route) => {
      llmAttempt += 1;
      if (llmAttempt === 1) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            openRouterResponse(
              `Initial candidate proposal.\n\n\`\`\`pruv\n${flawedPatch}\n\`\`\``
            )
          )
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          openRouterResponse(
            `Repaired candidate with fee ceiling postcondition.\n\n\`\`\`pruv\n${validPatch}\n\`\`\``
          )
        )
      });
    });

    let verifyAttempt = 0;
    await page.route('**/api/verify', (route) => {
      verifyAttempt += 1;
      if (verifyAttempt === 1) {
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
            counterexample: { payout: '1000000', fee: '1500000' },
            rawModel: '(model)',
            smt: '(check-sat)',
            durationMs: 25,
            rawOutput: 'sat\nsat'
          })
        });
      }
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
          durationMs: 19,
          rawOutput: 'sat\nunsat'
        })
      });
    });

    await page.route('**/api/compile', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          definition: MOCK_COMPILED_DEFINITION,
          instructions: [],
          state: ['50000000', '0'],
          opCount: 3,
          stateUsed: 2,
          scratchUsed: 1,
          postconditions: 3,
          diagnostics: [],
          durationMs: 11,
          rawOutput: 'ok'
        })
      })
    );

    await page.setViewportSize({ width: 1280, height: 1080 });
    await page.goto('/');
    await expect(page.getByTestId('pruv-editor')).toBeVisible();
    const initialEditorText = await readEditorText(page);
    expect(initialEditorText).toContain('ensures calls >= old(calls);');

    await page.getByTestId('btn-ai-toggle').click();
    await expect(page.getByTestId('ai-drawer')).toBeVisible();
    await page.getByTestId('ai-api-key-input').fill('sk-e2e-mock-repair-key');
    await page.getByTestId('ai-model-input').fill('anthropic/claude-sonnet-4');
    await page.getByTestId('ai-prompt-input').fill('Add a fee <= max_fee postcondition.');
    await page.getByTestId('btn-ai-send').click();

    await expect(page.getByTestId('ai-diff-card')).toBeVisible();
    await expect(page.getByTestId('ai-badge-compile')).toHaveText('Compiled');
    await expect(page.getByTestId('ai-badge-z3')).toHaveText('Z3 Proved');
    await expect(page.getByTestId('btn-ai-toggle-trail')).toContainText('Verification Trail (2 attempts)');
    expect(llmAttempt).toBe(2);
    expect(verifyAttempt).toBe(2);

    // Editor MUST NOT be mutated before explicit Apply Diff
    expect(await readEditorText(page)).toBe(initialEditorText);

    // Inspect trail expands cleanly
    await page.getByTestId('btn-ai-toggle-trail').click();
    await expect(page.getByTestId('ai-diff-card')).toContainText('Attempt 0 (initial)');
    await expect(page.getByTestId('ai-diff-card')).toContainText('Repair 1/1');

    // Apply Diff updates editor to the verified patch
    await page.getByTestId('btn-ai-apply-diff').click();
    await expect(page.getByTestId('ai-applied-badge')).toHaveText('Applied');
    const appliedText = await readEditorText(page);
    expect(appliedText).toContain('e2e-verified-patch');
    expect(appliedText).not.toBe(initialEditorText);

    // Revert restores exact original .pruv source
    await page.getByTestId('btn-ai-revert-patch').click();
    await expect(page.getByTestId('ai-applied-badge')).toHaveCount(0);
    expect(await readEditorText(page)).toBe(initialEditorText);
  });

  test('4. Mid-flight cancel aborts pending LLM request without mutating editor', async ({
    page
  }) => {
    let releaseHungRequest: (() => void) | null = null;
    let hungTimer: ReturnType<typeof setTimeout> | null = null;

    await page.route(OPENROUTER_URL, async (route) => {
      await new Promise<void>((resolve) => {
        releaseHungRequest = resolve;
        hungTimer = setTimeout(resolve, 15_000);
      });
      try {
        await route.abort('aborted');
      } catch {
        // Route already aborted by client cancel.
      }
    });

    await page.goto('/');
    await expect(page.getByTestId('pruv-editor')).toBeVisible();
    const initialEditorText = await readEditorText(page);

    await page.getByTestId('btn-ai-toggle').click();
    await page.getByTestId('ai-api-key-input').fill('sk-e2e-mock-cancel-key');
    await page.getByTestId('ai-model-input').fill('anthropic/claude-sonnet-4');
    await page.getByTestId('ai-prompt-input').fill('Draft a slow change I will cancel.');
    await page.getByTestId('btn-ai-send').click();

    await expect(page.getByTestId('ai-progress-banner')).toBeVisible();
    await expect(page.getByTestId('btn-ai-cancel')).toBeVisible();

    await page.getByTestId('btn-ai-cancel').click();
    await expect(page.getByTestId('ai-cancelled-entry')).toBeVisible();
    await expect(page.getByTestId('ai-cancelled-entry')).toContainText('Cancelled by user');
    await expect(page.getByTestId('ai-progress-banner')).toHaveCount(0);
    expect(await readEditorText(page)).toBe(initialEditorText);

    if (hungTimer) clearTimeout(hungTimer);
    releaseHungRequest?.();
  });

  test('5. Tab 3 Decompiler: Explain with AI sends decoded NOIDOBJ3 context and renders explanation', async ({
    page
  }) => {
    const vault = getTemplateById('timelocked_vault');
    const vaultOpeningHex = encodeOpeningHex(vault.defaultOpening);

    let capturedBody: { messages?: Array<{ role: string; content: string }>; system?: string } | null =
      null;
    let llmCalls = 0;

    await page.route(OPENROUTER_URL, async (route) => {
      llmCalls += 1;
      capturedBody = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          openRouterResponse(
            'Plain-English Opening Summary: Recovery authority activates at the deadline height and can close the contract safely.'
          )
        )
      });
    });

    await page.goto('/');
    await page.getByTestId('nav-decompiler').click();
    await expect(page.getByTestId('decomp-byte-count')).toContainText('699 / 699 bytes');

    // Invalid hex hides Explain with AI
    await page.getByTestId('decomp-input').fill('deadbeef');
    await page.getByTestId('btn-decode-hex').click();
    await expect(page.getByTestId('decomp-error')).toBeVisible();
    await expect(page.getByTestId('btn-decomp-explain-ai')).toHaveCount(0);

    // Load valid 699-byte NOIDOBJ3 opening
    await page.getByTestId('decomp-input').fill(vaultOpeningHex);
    await page.getByTestId('btn-decode-hex').click();
    await expect(page.getByTestId('decomp-error')).toBeHidden();
    await expect(page.getByTestId('decomp-byte-count')).toContainText('699 / 699 bytes');
    await expect(page.getByTestId('btn-decomp-explain-ai')).toBeVisible();

    // Open AI drawer via Decompiler action — must NOT auto-send
    await page.getByTestId('btn-decomp-explain-ai').click();
    await expect(page.getByTestId('ai-drawer')).toBeVisible();
    await expect(page.getByTestId('ai-mode-explain_opening')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByTestId('ai-ctx-includeOpening')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByTestId('ai-ctx-includeDiagnostics')).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    await expect(page.getByTestId('ai-ctx-includeZ3')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('ai-prompt-input')).not.toHaveValue('');
    expect(llmCalls).toBe(0);

    await page.getByTestId('ai-api-key-input').fill('sk-e2e-mock-opening-key');
    await page.getByTestId('ai-model-input').fill('anthropic/claude-sonnet-4');
    await page.getByTestId('btn-ai-send').click();

    await expect(page.getByTestId('ai-prose-entry')).toContainText(
      'Plain-English Opening Summary: Recovery authority activates at the deadline height'
    );
    expect(llmCalls).toBe(1);

    const serializedBody = JSON.stringify(capturedBody);
    expect(serializedBody).toContain('Decoded NOIDOBJ3 Opening');
    expect(serializedBody).toContain(`Deadline Height: ${vault.defaultOpening.deadline.toString(10)}`);
    expect(serializedBody).toContain(`Max Fee (μNOID): ${vault.defaultOpening.rules.maxFee.toString(10)}`);
    expect(serializedBody).toContain(`Max Payout (μNOID): ${vault.defaultOpening.rules.maxPayout.toString(10)}`);
    expect(serializedBody).toContain(`Min Retained (μNOID): ${vault.defaultOpening.rules.minRetained.toString(10)}`);
    expect(serializedBody).toContain(`recovery_can_close=${vault.defaultOpening.rules.recoveryCanClose}`);
    expect(serializedBody).toContain('16-Slot Disassembly:');
    expect(serializedBody).toContain('[00]');
    expect(serializedBody).toContain(vault.defaultOpening.recoveryAuthority);
  });

  test('6. Dynamic model discovery populates picker and updates stale UI labels', async ({
    page
  }) => {
    let modelFetchCalls = 0;
    await page.route(OPENROUTER_MODELS_URL, async (route) => {
      modelFetchCalls += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: [
            { id: 'openai/gpt-4o', name: 'GPT-4o', context_length: 128000 },
            { id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', context_length: 200000 },
            { id: 'google/gemini-2.5-pro', name: 'Gemini 2.5 Pro', context_length: 1000000 }
          ]
        })
      });
    });

    await page.goto('/');
    await expect(page).toHaveTitle('Clause — Parano1d ABI 3 Contract IDE');
    await expect(page.getByTestId('preset-select').locator('option[value="budget"]')).toHaveText(
      'budget.pruv — Spending Budget'
    );

    await page.getByTestId('btn-ai-toggle').click();
    await expect(page.getByTestId('ai-drawer')).toBeVisible();
    await expect(page.getByTestId('ai-model-input')).toHaveValue('');

    await page.getByTestId('btn-ai-fetch-models').click();
    await expect(page.getByTestId('ai-model-count')).toHaveText('3 models');
    await expect(page.getByTestId('ai-model-select')).toBeVisible();
    expect(modelFetchCalls).toBe(1);

    // Auto-selects first sorted model when current model is empty
    await expect(page.getByTestId('ai-model-input')).toHaveValue('anthropic/claude-sonnet-4');

    // Picking a returned model updates both select and manual input
    await page.getByTestId('ai-model-select').selectOption('google/gemini-2.5-pro');
    await expect(page.getByTestId('ai-model-input')).toHaveValue('google/gemini-2.5-pro');
  });
});
