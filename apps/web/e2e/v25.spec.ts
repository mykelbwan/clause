import { expect, test } from '@playwright/test';

test.describe('Clause V2.5 Polish & Packaging E2E', () => {
  test.beforeEach(async ({ page }) => {
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  });

  test('Mobile (390×844): no blocker, zero horizontal overflow, pane switcher, slide-over drawer, symbol bar & auto-disabled inlay hints', async ({
    browser
  }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true
    });
    const page = await context.newPage();
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());

    await page.goto('/');

    // No Desktop Required gate
    await expect(page.getByText('Desktop Required')).toHaveCount(0);
    await expect(page.getByTestId('pruv-editor')).toBeVisible();
    await expect(page.getByTestId('mobile-pane-switcher')).toBeVisible();

    // Auto-disabled inlay hints on coarse touch pointer (still manually toggleable)
    const hintsBtn = page.getByTestId('btn-toggle-inlays');
    await expect(hintsBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.cm-inlay-badge')).toHaveCount(0);

    // Quick-symbol bar inserts text into CodeMirror editor
    await expect(page.getByTestId('touch-symbol-bar')).toBeVisible();
    await page.locator('.cm-content').click();
    await page.getByTestId('sym-<=').click();
    await page.getByTestId('sym-u64').click();
    await expect(page.locator('.cm-content')).toContainText('<=u64');

    // Manually toggling Hints enables inline badges
    await hintsBtn.click();
    await expect(hintsBtn).toHaveAttribute('aria-pressed', 'true');

    // Check zero horizontal overflow on Editor pane
    const checkOverflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    expect(await checkOverflow(), 'overflow on mobile editor').toBe(true);

    // Switch panes cleanly
    await page.getByTestId('pane-tab-opcodes').click();
    await expect(page.getByTestId('opcodes-z3-pane')).toBeVisible();
    expect(await checkOverflow(), 'overflow on mobile opcodes & Z3').toBe(true);

    await page.getByTestId('pane-tab-params').click();
    await expect(page.getByTestId('params-pane')).toBeVisible();
    expect(await checkOverflow(), 'overflow on mobile params').toBe(true);

    // Slide-over Workspace Drawer
    await page.getByTestId('btn-mobile-workspace').click();
    await expect(page.getByTestId('mobile-workspace-drawer')).toBeVisible();
    await page.getByTestId('btn-workspace-toggle').last().click();
    await expect(page.getByTestId('mobile-workspace-drawer')).toBeHidden();

    // Navigate all 4 top-level mobile tabs with zero horizontal overflow
    await page.getByTestId('mobile-nav-debugger').click();
    await expect(page.getByTestId('dbg-verdict-card')).toBeVisible();
    expect(await checkOverflow(), 'overflow on mobile debugger').toBe(true);

    await page.getByTestId('mobile-nav-decompiler').click();
    await expect(page.getByTestId('decomp-byte-count')).toBeVisible();
    expect(await checkOverflow(), 'overflow on mobile decompiler').toBe(true);

    await page.getByTestId('mobile-nav-export').click();
    await expect(page.getByTestId('cli-snippet')).toBeVisible();
    expect(await checkOverflow(), 'overflow on mobile export').toBe(true);

    await context.close();
  });

  test('Custom API URL & privacy popover: validates URL, shows privacy note, and tests /api/health', async ({
    page
  }) => {
    await page.route('**/api/health', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          pruvAvailable: true,
          z3Available: true,
          encoderAvailable: true,
          pruvVersion: 'pruv 0.1.0',
          z3Version: 'Z3 4.12',
          abiVersion: 3
        })
      })
    );

    await page.goto('/');
    await page.getByTestId('btn-api-pill').click();
    await expect(page.getByTestId('api-popover')).toBeVisible();

    await expect(page.getByTestId('api-privacy-note')).toContainText('Stateless compiler API');
    await expect(page.getByTestId('api-privacy-note')).toContainText('http://127.0.0.1:8787');

    // Invalid URL scheme rejected
    await page.getByTestId('api-base-url-input').fill('javascript:alert(1)');
    await page.getByTestId('btn-api-save').click();
    await expect(page.getByTestId('api-url-error')).toBeVisible();

    // Local Docker preset & health check
    await page.getByTestId('btn-api-local-docker').click();
    await expect(page.getByTestId('api-base-url-input')).toHaveValue('http://127.0.0.1:8787');
    await expect(page.getByTestId('api-health-results')).toContainText('pruv');
    await expect(page.getByTestId('api-health-results')).toContainText('z3');
    await expect(page.getByTestId('api-health-results')).toContainText('encoder');
  });

  test('GitHub Import modal: parses URLs, previews mocked .pruv files, and imports into workspace', async ({
    page
  }) => {
    await page.route('https://api.github.com/repos/demo/contracts', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ default_branch: 'main' })
      })
    );
    await page.route('https://api.github.com/repos/demo/contracts/git/trees/main?recursive=1', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          tree: [
            { path: 'examples/escrow_gh.pruv', type: 'blob', size: 120 },
            { path: 'examples/escrow_gh.params.json', type: 'blob', size: 42 },
            { path: 'examples/README.md', type: 'blob', size: 20 }
          ]
        })
      })
    );
    await page.route('https://raw.githubusercontent.com/demo/contracts/main/examples/escrow_gh.pruv', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/plain',
        body: 'contract EscrowGh {\n  state remaining: u64 = 100;\n}'
      })
    );
    await page.route(
      'https://raw.githubusercontent.com/demo/contracts/main/examples/escrow_gh.params.json',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ budget: '9999999' })
        })
    );

    await page.goto('/');
    await page.getByTestId('btn-open-github-import').click();
    await expect(page.getByTestId('github-import-modal')).toBeVisible();

    await page.getByTestId('gh-repo-input').fill('demo/contracts/examples');
    await page.getByTestId('btn-gh-fetch').click();

    await expect(page.getByTestId('gh-preview-box')).toBeVisible();
    await expect(page.getByTestId('gh-check-escrow_gh.pruv')).toBeChecked();
    await expect(page.getByTestId('gh-check-escrow_gh.params.json')).toBeChecked();
    await expect(page.getByTestId('gh-preview-box')).not.toContainText('README.md');

    await page.getByTestId('btn-gh-import-selected').click();
    await expect(page.getByTestId('github-import-modal')).toBeHidden();
    await expect(page.getByTestId('ws-file-escrow_gh.pruv')).toBeVisible();
    await expect(page.getByTestId('editor-header-filename')).toHaveText('escrow_gh.pruv');
  });
});
