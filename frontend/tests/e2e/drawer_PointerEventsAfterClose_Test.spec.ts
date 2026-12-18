import { expect, test, type Page } from '@playwright/test';
import {
  assertCloseDrawerBtnClickAsync,
  assertFilesPresentInDropzoneAsync,
  clickConversionButtonAsync,
  setOutputFormatAsync,
  uploadFilesToDropzoneAsync,
} from './utls/helpers';
import { ImageFileDto } from './utls/ImageFileDto';

const SAMPLE = new ImageFileDto('pexels-pealdesign-28594392.jpg');

async function compressSampleAsync(page: Page): Promise<void> {
  await page.goto('/');
  await setOutputFormatAsync(page, 'JPEG');
  await uploadFilesToDropzoneAsync(page, [SAMPLE]);
  await assertFilesPresentInDropzoneAsync(page, [SAMPLE]);
  await clickConversionButtonAsync(page);
  await expect(page.getByTestId('compressed-files-drawer-close-btn')).toBeVisible();
}

async function expectPageAcceptsClicksAsync(page: Page): Promise<void> {
  // Radix modal layers disable pointer events on <body> while open and restore
  // them when the last layer closes. If a stale value is restored, <body> keeps
  // `pointer-events: none` and every click on the page lands on <html> instead.
  await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).not.toBe('none');
  const formatTrigger = page.locator('#outputFormat');
  await formatTrigger.click({ timeout: 10_000 });
  await expect(page.locator('[role="listbox"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="listbox"]')).toHaveCount(0);
}

// The results drawer (vaul) is built on @radix-ui/react-dialog, and so are the
// app dialogs and alert dialogs. When those resolve to different copies of
// Radix Dialog, each copy tracks the body pointer-events state on its own, and
// closing the drawer can restore `pointer-events: none` on <body>.
test.describe('page stays clickable after the results drawer closes', () => {
  test('after closing the drawer with its close button', async ({ page }) => {
    await compressSampleAsync(page);
    await assertCloseDrawerBtnClickAsync(page);
    await expectPageAcceptsClicksAsync(page);
  });

  test('after closing the drawer with Escape', async ({ page }) => {
    await compressSampleAsync(page);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('compressed-files-drawer-close-btn')).toBeHidden();
    await expectPageAcceptsClicksAsync(page);
  });

  test('after closing and reopening the drawer twice', async ({ page }) => {
    await compressSampleAsync(page);
    for (let i = 0; i < 2; i++) {
      await assertCloseDrawerBtnClickAsync(page);
      await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).not.toBe('none');
      await page.getByRole('button', { name: /Show Compressed/i }).click({ timeout: 10_000 });
      await expect(page.getByTestId('compressed-files-drawer-close-btn')).toBeVisible();
    }
    await assertCloseDrawerBtnClickAsync(page);
    await expectPageAcceptsClicksAsync(page);
  });
});
