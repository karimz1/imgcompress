import { test, expect } from '@playwright/test';

const commit = '9db1e75049562d315e06eec95252c0e515b8c52a';
const metadata = {
  schemaVersion: 1, version: '0.9.0', baseVersion: '0.9.0', channel: 'nightly',
  commit, builtAt: '2026-10-09T11:00:00.000Z',
  buildId: '0.9.0-nightly.20261009110000+9db1e75', ref: 'refs/heads/main',
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('imgcompress_locale', 'en'));
  await page.route('**/release-notes.md', (route) => route.fulfill({
    contentType: 'text/markdown', body: '## v0.9.0 — 2026-08-22\n- Stable release',
  }));
  await page.route('**/repos/karimz1/imgcompress/releases/latest', (route) => route.fulfill({
    json: { tag_name: 'release_0.9.0' },
  }));
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`nightly details fit ${viewport.width}px and link the installed source`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.route('**/build-info.json', (route) => route.fulfill({ json: metadata }));
    await page.goto('/');
    const trigger = page.getByTestId('build-details-trigger');
    await expect(trigger).toHaveText('Version 0.9.0-nightly-20261009110000');
    await trigger.click();
    const dialog = page.getByTestId('build-details-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(metadata.buildId);
    await expect(dialog.getByRole('link', { name: '9db1e75' })).toHaveAttribute('href', `https://github.com/karimz1/imgcompress/commit/${commit}`);
    await dialog.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
    const box = await dialog.boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
  });
}

test('an RC shows its actual version instead of the previous stable notes', async ({ page }) => {
  await page.route('**/build-info.json', (route) => route.fulfill({ json: {
    ...metadata, version: '0.10.0-rc.1', channel: 'rc', buildId: '0.10.0-rc.1-rc.20261009110000+9db1e75',
  } }));
  await page.goto('/');
  await expect(page.getByTestId('build-details-trigger')).toHaveText('Version 0.10.0-rc.1');
  await page.getByTestId('build-details-trigger').click();
  await expect(page.getByTestId('build-details-dialog')).toContainText('Release candidate');
  await expect(page.getByText('Update available', { exact: false })).not.toBeVisible();
});

test('update checks use the installed RC even when the notes describe an older version', async ({ page }) => {
  await page.route('**/build-info.json', (route) => route.fulfill({ json: {
    ...metadata, version: '0.10.0-rc.1', channel: 'rc',
  } }));
  await page.route('**/repos/karimz1/imgcompress/releases/latest', (route) => route.fulfill({
    json: { tag_name: 'release_0.9.1' },
  }));
  await page.goto('/');
  await expect(page.getByTestId('build-details-trigger')).toContainText('Version 0.10.0-rc.1');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Update available', { exact: false })).not.toBeVisible();
});

test('an installed RC offers its stable release even if the notes already list that release', async ({ page }) => {
  await page.route('**/build-info.json', (route) => route.fulfill({ json: {
    ...metadata, version: '0.10.0-rc.1', channel: 'rc',
  } }));
  await page.route('**/release-notes.md', (route) => route.fulfill({
    contentType: 'text/markdown', body: '## v0.10.0 — 2026-10-10\n- Stable release',
  }));
  await page.route('**/repos/karimz1/imgcompress/releases/latest', (route) => route.fulfill({
    json: { tag_name: 'release_0.10.0' },
  }));
  await page.goto('/');
  await expect(page.getByTestId('build-details-trigger')).toContainText('Version 0.10.0-rc.1');
  await expect(page.getByText('Update available', { exact: false })).toContainText('0.10.0');
});

test('missing metadata retains the version and release-notes link', async ({ page }) => {
  await page.route('**/build-info.json', (route) => route.fulfill({ status: 404, body: '' }));
  await page.goto('/');
  await expect(page.locator('footer').getByText('Version 0.9.0', { exact: true })).toBeVisible();
  await expect(page.getByTestId('build-details-trigger')).not.toBeVisible();
  await expect(page.locator('footer').getByRole('link', { name: 'Release Notes' })).toBeVisible();
});

test('copy details includes the installed build and its source link', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('**/build-info.json', (route) => route.fulfill({ json: metadata }));
  await page.goto('/');
  await page.getByTestId('build-details-trigger').click();
  await page.getByRole('button', { name: 'Copy details', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(metadata.buildId);
  expect(copied).toContain(metadata.builtAt);
  expect(copied).toContain(`https://github.com/karimz1/imgcompress/commit/${commit}`);
});

test('copy details works over plain http, where the clipboard API is missing (iPhone on a .lan address)', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'isSecureContext', { configurable: true, get: () => false });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, get: () => undefined });
    const copies: string[] = [];
    (window as unknown as { copies: string[] }).copies = copies;
    document.addEventListener('copy', (event) => copies.push((event.target as HTMLTextAreaElement).value ?? ''));
  });
  await page.route('**/build-info.json', (route) => route.fulfill({ json: metadata }));
  await page.goto('/');
  await page.getByTestId('build-details-trigger').click();
  await page.getByRole('button', { name: 'Copy details', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  await expect(page.getByText('Could not copy', { exact: false })).toHaveCount(0);
  const copies = await page.evaluate(() => (window as unknown as { copies: string[] }).copies);
  expect(copies.join('\n')).toContain(metadata.buildId);
  await expect(page.getByTestId('build-details-dialog')).toBeVisible();
});

test('a stable release shows its version with a stable tag', async ({ page }) => {
  const buildId = '0.9.0-stable.20261009110000+9db1e75';
  await page.route('**/build-info.json', (route) => route.fulfill({ json: {
    ...metadata, channel: 'stable', buildId, ref: 'release_0.9.0',
  } }));
  await page.goto('/');
  const trigger = page.getByTestId('build-details-trigger');
  await expect(trigger).toHaveText('Version 0.9.0Stable');
  await expect(trigger.getByText('Stable', { exact: true })).toBeVisible();
  await trigger.click();
  await expect(page.getByTestId('build-details-dialog')).toContainText(buildId);
});

test('a local build without a commit shows no source link', async ({ page }) => {
  await page.route('**/build-info.json', (route) => route.fulfill({ json: {
    ...metadata, channel: 'local', commit: null, ref: null, buildId: '0.9.0-local.20261009110000',
  } }));
  await page.goto('/');
  await expect(page.getByTestId('build-details-trigger')).toHaveText('Version 0.9.0-local-20261009110000');
  await page.getByTestId('build-details-trigger').click();
  const dialog = page.getByTestId('build-details-dialog');
  await expect(dialog).toContainText('Local build');
  await expect(dialog.getByRole('link')).toHaveCount(0);
});

test('without notes or metadata the version row stays hidden', async ({ page }) => {
  await page.route('**/release-notes.md', (route) => route.fulfill({ status: 404, body: '' }));
  await page.route('**/build-info.json', (route) => route.fulfill({ status: 404, body: '' }));
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('footer').getByRole('link', { name: 'Docs' })).toBeVisible();
  await expect(page.locator('footer').getByText(/Version/)).toHaveCount(0);
  await expect(page.locator('footer').getByRole('link', { name: 'Release Notes' })).toHaveCount(0);
});

for (const enabled of [false, true]) {
  test(`build details identify this instance and public API mode (${enabled})`, async ({ page }) => {
    await page.route('**/build-info.json', (route) => route.fulfill({ json: metadata }));
    await page.route('**/api/v1/info', (route) => route.fulfill({ json: { public_api_enabled: enabled } }));
    await page.goto('/');
    await expect(page.locator('footer').getByText(/Public API/)).toHaveCount(0);
    await page.getByTestId('build-details-trigger').click();
    const status = page.getByTestId('build-details-dialog').getByTestId('build-api-status');
    await expect(status).toContainText(enabled ? 'Public API enabled' : 'Public API off');
    await expect(status).toContainText(new URL(page.url()).origin);
    const docs = status.getByRole('link', { name: 'Local API documentation' });
    if (enabled) await expect(docs).toHaveAttribute('href', '/api/v1/docs');
    else await expect(docs).toHaveCount(0);
  });
}
