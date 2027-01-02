import { expect, test } from '@playwright/test';
import path from 'path';
import sharp from 'sharp';

const LOGO_PATH = path.resolve(__dirname, '../../public/logo_transparent.png');

async function createTexturedImageWithLogo(): Promise<{ clean: Buffer; withLogo: Buffer }> {
  const width = 480;
  const height = 360;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const wave = Math.round(18 * Math.sin(x / 16) + 14 * Math.cos(y / 14));
      raw[idx] = Math.max(0, Math.min(255, 85 + wave));
      raw[idx + 1] = Math.max(0, Math.min(255, 110 + wave));
      raw[idx + 2] = Math.max(0, Math.min(255, 138 + wave));
    }
  }
  const clean = await sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
  const smallLogo = await sharp(LOGO_PATH)
    .resize(96, 96, { fit: 'inside' })
    .ensureAlpha()
    .png()
    .toBuffer();

  // Place the project's own logo in the top-left (16, 16) so setting width/height from (0, 0) covers it cleanly.
  const withLogo = await sharp(clean)
    .composite([{ input: smallLogo, left: 16, top: 16 }])
    .png()
    .toBuffer();
  return { clean, withLogo };
}

test('AI Remove: presets, loading spinner with disabled controls, and logo removed in downloaded PNG', async ({ page }) => {
  const { clean, withLogo } = await createTexturedImageWithLogo();

  const formats = page.waitForResponse(response => response.url().includes('/api/v1/formats') && response.ok());
  await page.goto('/');
  await (await formats).finished();
  await expect(page.getByTestId('supported-formats-count')).toBeVisible();
  await expect(async () => {
    await page.getByTestId('dropzone-input').setInputFiles({
      name: 'imgcompress-logo-test.png',
      mimeType: 'image/png',
      buffer: withLogo,
    });
    await expect(page.getByTestId('dropzone-crop-file-btn').first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });

  await page.getByTestId('dropzone-crop-file-btn').first().click();
  await expect(page.getByTestId('crop-dialog')).toBeVisible();
  await expect(page.getByTestId('crop-widget')).toBeVisible();
  await expect(page.getByTestId('crop-tab-crop')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('ai-remove-section')).toHaveCount(0);
  const originalCrop = await page.getByTestId('crop-dims-label').textContent();

  await page.getByTestId('crop-tab-remove').click();
  await expect(page.getByTestId('crop-tab-remove')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('ai-remove-section')).toBeVisible();
  await expect(page.getByTestId('ai-remove-steps').locator('li')).toHaveCount(3);
  await expect(page.getByTestId('ai-remove-empty')).toBeVisible();
  await expect(page.getByTestId('ai-remove-run-btn')).toBeDisabled();

  // Draw a box over the logo without changing the separate crop selection.
  const canvas = page.getByTestId('ai-remove-canvas');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + box!.width * 8 / 480, box!.y + box!.height * 8 / 360);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 124 / 480, box!.y + box!.height * 124 / 360, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId('ai-remove-selection')).toBeVisible();
  await expect(page.getByTestId('ai-remove-empty')).toHaveCount(0);

  // Verify all presets are visible and selectable.
  for (const preset of ['logo', 'watermark', 'text', 'object', 'person']) {
    await expect(page.getByTestId(`ai-remove-preset-${preset}`)).toBeVisible();
  }
  await page.getByTestId('ai-remove-preset-watermark').click();
  await expect(page.getByTestId('ai-remove-preset-watermark')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('ai-remove-preset-logo').click();
  await expect(page.getByTestId('ai-remove-preset-logo')).toHaveAttribute('aria-checked', 'true');

  // Hold the response briefly so the loading spinner and disabled controls are reliably asserted,
  // while still hitting the real backend container.
  let seenPreset = '';
  let releaseResponse: () => void = () => {};
  const holdPromise = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });

  await page.route('**/api/v1/editor/remove', async (route) => {
    const body = route.request().postDataBuffer()?.toString('utf8') || '';
    const match = body.match(/name="preset"\r\n\r\n([^\r\n]+)/);
    seenPreset = match ? match[1] : '';
    await holdPromise;
    // Forward the original upload unchanged to the backend.
    await route.continue();
  });

  const runBtn = page.getByTestId('ai-remove-run-btn');
  await expect(runBtn).toBeEnabled();
  await runBtn.click();

  await expect(page.getByTestId('ai-remove-loading')).toBeVisible();
  await expect(page.getByTestId('ai-remove-selection-loading')).toBeVisible();
  for (const preset of ['logo', 'watermark', 'text', 'object', 'person']) {
    await expect(page.getByTestId(`ai-remove-preset-${preset}`)).toBeDisabled();
  }
  await expect(runBtn).toBeDisabled();
  await expect(page.getByTestId('ai-remove-clear')).toBeDisabled();
  await expect(page.getByTestId('crop-tab-crop')).toBeDisabled();
  await expect(page.getByTestId('ai-remove-cancel')).toBeVisible();

  releaseResponse();

  await expect(page.getByTestId('ai-remove-result')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('ai-remove-preview')).toBeVisible();
  expect(seenPreset).toBe('logo');

  // Download the edited PNG and verify the logo area moved much closer to the clean original.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('ai-remove-download').click(),
  ]);
  const downloadedPath = await download.path();
  expect(downloadedPath).toBeTruthy();

  const [cleanRaw, dirtyRaw, editedRaw] = await Promise.all([
    sharp(clean).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(withLogo).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
    sharp(downloadedPath!).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  expect(editedRaw.info.width).toBe(480);
  expect(editedRaw.info.height).toBe(360);

  let dirtyErr = 0;
  let editedErr = 0;
  let count = 0;
  for (let y = 16; y < 112; y++) {
    for (let x = 16; x < 112; x++) {
      for (let c = 0; c < 3; c++) {
        const idx = (y * 480 + x) * 3 + c;
        dirtyErr += Math.abs(cleanRaw.data[idx] - dirtyRaw.data[idx]);
        editedErr += Math.abs(cleanRaw.data[idx] - editedRaw.data[idx]);
        count++;
      }
    }
  }
  // Mean absolute error against the clean original drops sharply after logo removal.
  expect(editedErr / count).toBeLessThan((dirtyErr / count) * 0.5);

  await page.getByTestId('crop-tab-crop').click();
  await expect(page.getByTestId('crop-selection')).toBeVisible();
  await expect(page.getByTestId('crop-dims-label')).toHaveText(originalCrop ?? '');
  await expect(page.getByTestId('ai-remove-section')).toHaveCount(0);
});
