import { expect, test, type Page } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import sharp from "sharp";
import { readFile } from "node:fs/promises";
import { pdfPageDimensions, pdfPageSizeLabel } from "../../src/lib/pdfWorkspace";

test.afterEach(async ({ page }) => {
  // Detailed preview requests can still be in flight when a test closes the viewer.
  // Teardown of the optional local proxy must not report them against the next test.
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

async function pdfFile(name: string, sizes: [number, number][]) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  sizes.forEach((size, index) => pdf.addPage(size).drawText(`${name} page ${index + 1}`, { x: 20, y: 40, size: 12, font }));
  return { name, mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) };
}

async function imageFile(name = "photo.png") {
  return { name, mimeType: "image/png", buffer: await sharp({ create: { width: 120, height: 80, channels: 4, background: "#e74c3c" } }).png().toBuffer() };
}

async function start(page: Page) {
  await page.addInitScript(() => localStorage.setItem("imgcompress_locale", "en"));
  await page.route("**/config/runtime.json", (route) => route.fulfill({ json: { DISABLE_UPDATE_CHECK: "true", MAX_UPLOAD_SIZE_MB: "40" } }));
  if (process.env.PLAYWRIGHT_API_URL) {
    await page.route("**/api/**", async (route) => {
      const original = new URL(route.request().url());
      const response = await route.fetch({ url: `${process.env.PLAYWRIGHT_API_URL}${original.pathname}${original.search}` });
      await route.fulfill({ response });
    });
  }
  await page.goto("/");
  await expect(page.getByTestId("supported-formats-count")).toHaveText(/^[1-9]\d*$/);
  await page.locator("#outputFormat").click();
  await page.getByRole("option", { name: "PDF", exact: true }).click();
}

async function openFiles(page: Page, files: Awaited<ReturnType<typeof pdfFile>>[]) {
  await page.getByTestId("dropzone-input").setInputFiles(files);
  await expect(page.getByTestId("dropzone-added-file")).toHaveCount(files.length);
  await page.getByTestId("pdf-workspace-open").click();
  await expect(page.getByTestId("pdf-workspace-input")).toBeEnabled();
  // Coordinate-based gestures need the opening dialog animation to finish first.
  await page.getByTestId("pdf-workspace").evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => {})));
  });
}

async function createSavedPdf(page: Page) {
  await page.getByTestId("convert-btn").click();
  await expect(page.getByTestId("drawer-local-pdf-download")).toBeVisible();
}

async function createFromEditor(page: Page) {
  await page.getByTestId("pdf-workspace-save").click();
  await createSavedPdf(page);
  const downloading = page.waitForEvent("download");
  await page.getByTestId("drawer-local-pdf-download").click();
  return downloading;
}

test("combines images and PDF pages with exclusions, drag ordering and rotation", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await start(page);
  const workspace = page.getByTestId("pdf-workspace");
  await openFiles(page, [
    await pdfFile("first.pdf", [[300, 400], [320, 420], [340, 440]]),
    await pdfFile("second.pdf", [[500, 700]]),
    await imageFile(),
  ]);
  const cards = workspace.getByTestId("pdf-workspace-page");
  await expect(cards).toHaveCount(5);
  await expect(page.getByTestId("pdf-workspace-save")).toBeEnabled();
  const layoutPanel = (await workspace.getByTestId("pdf-workspace-layout-panel").boundingBox())!;
  const canvas = (await workspace.getByTestId("pdf-workspace-canvas").boundingBox())!;
  const actionsPanel = (await workspace.getByTestId("pdf-workspace-actions-panel").boundingBox())!;
  expect(layoutPanel.x).toBeLessThan(canvas.x);
  expect(actionsPanel.x).toBeGreaterThan(canvas.x);
  await expect.poll(async () => Math.round((await workspace.boundingBox())!.width)).toBe(page.viewportSize()!.width);
  await cards.nth(1).getByRole("checkbox").uncheck();
  const thumbnail = await cards.last().getByTestId("pdf-workspace-thumbnail").boundingBox();
  const target = await cards.first().getByTestId("pdf-workspace-thumbnail").boundingBox();
  await page.mouse.move(thumbnail!.x + thumbnail!.width / 2, thumbnail!.y + thumbnail!.height / 2);
  await page.mouse.down();
  await page.mouse.move(target!.x + target!.width / 2, target!.y + target!.height / 2, { steps: 24 });
  // The order changes while the pointer is held, rather than jumping only on drop.
  await expect(cards.first()).toContainText("photo.png");
  await page.mouse.up();
  await expect(cards.first()).not.toHaveClass(/opacity-20/);
  await cards.last().getByRole("button", { name: /^Rotate/ }).click();
  await expect(page.getByTestId("pdf-workspace-count")).toHaveText("4 of 5 pages included");
  await workspace.getByLabel("File name", { exact: true }).fill("combined");
  await workspace.screenshot({ path: info.outputPath("pdf-workspace-desktop.png") });
  const download = await createFromEditor(page);
  expect(download.suggestedFilename()).toBe("combined.pdf");
  const result = await PDFDocument.load(await readFile((await download.path())!));
  expect(result.getPageCount()).toBe(4);
  expect(result.getPages().map((item) => [item.getWidth(), item.getHeight()])).toEqual([[120, 80], [300, 400], [340, 440], [500, 700]]);
  expect(result.getPages()[3].getRotation().angle).toBe(90);
  await expect(page.getByTestId("pdf-selection-summary")).toContainText("4 pages");
  expect(errors).toEqual([]);
});

test("includes current imports, keeps edits on close, and supports removal with undo", async ({ page }) => {
  await start(page);
  await openFiles(page, [await pdfFile("source.pdf", [[300, 400], [320, 420], [340, 440]])]);
  const workspace = page.getByTestId("pdf-workspace");
  const cards = workspace.getByTestId("pdf-workspace-page");
  await expect(cards).toHaveCount(3);
  await workspace.getByRole("button", { name: "Deselect all", exact: true }).click();
  await expect(page.getByTestId("pdf-workspace-count")).toContainText("0 of 3");
  await workspace.getByRole("button", { name: "Select all", exact: true }).click();
  await cards.nth(1).getByRole("checkbox").uncheck();
  await workspace.getByRole("button", { name: "Remove excluded", exact: true }).click();
  await expect(cards).toHaveCount(2);
  await workspace.getByRole("button", { name: "Undo removal", exact: true }).click();
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(1).getByRole("checkbox")).not.toBeChecked();
  await cards.last().getByRole("button", { name: /^Delete/ }).click();
  await expect(cards).toHaveCount(2);
  await workspace.getByRole("button", { name: "Undo removal", exact: true }).click();
  await expect(cards).toHaveCount(3);
  await workspace.getByTestId("dialog-close").click();
  await page.getByTestId("pdf-workspace-open").click();
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(1).getByRole("checkbox")).not.toBeChecked();
  await cards.nth(1).getByRole("checkbox").check();
  const filename = workspace.getByRole("textbox", { name: "File name", exact: true });
  await filename.fill("unsaved");
  await workspace.getByTestId("pdf-workspace-preset").click();
  await page.getByRole("option", { name: "A4 Portrait", exact: true }).click();
  await expect(workspace.getByTestId("pdf-workspace-settings")).toContainText("A4 Portrait");
  const discard = workspace.getByRole("button", { name: "Discard edits", exact: true });
  const discardConfirmation = page.getByRole("alertdialog", { name: "Discard edits" });
  await discard.click();
  await discardConfirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(filename).toHaveValue("unsaved");
  await discard.click();
  await discardConfirmation.getByRole("button", { name: "Discard edits", exact: true }).click();
  await expect(cards.nth(1).getByRole("checkbox")).toBeChecked();
  await expect(workspace.getByTestId("pdf-workspace-settings")).toContainText("Original");
  await expect(filename).toHaveValue("merged");
  await expect(workspace).toBeVisible();
  const clear = workspace.getByRole("button", { name: "Clear workspace", exact: true });
  const confirmation = page.getByRole("alertdialog", { name: "Clear workspace" });
  await clear.click();
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(cards).toHaveCount(3);
  await clear.click();
  await confirmation.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(cards).toHaveCount(0);
  await expect(workspace).toBeVisible();
  await expect(page.getByTestId("pdf-workspace-save")).toBeDisabled();
});

for (const remaining of [1, 0]) {
  test(`discard restores all imported PDF pages with ${remaining} pages remaining`, async ({ page }) => {
    await start(page);
    await openFiles(page, [await pdfFile("restore.pdf", [[300, 400], [320, 420], [340, 440]])]);
    const workspace = page.getByTestId("pdf-workspace");
    const cards = workspace.getByTestId("pdf-workspace-page");
    await expect(cards).toHaveCount(3);
    await cards.first().getByRole("button", { name: /^Rotate/ }).click();
    for (let i = 0; i < 3 - remaining; i++) {
      await cards.last().getByRole("button", { name: /^Delete/ }).click();
    }
    await workspace.getByTestId("dialog-close").click();
    await page.getByTestId("pdf-workspace-open").click();
    await expect(cards).toHaveCount(remaining);
    const discard = workspace.getByRole("button", { name: "Discard edits", exact: true });
    const confirmation = page.getByRole("alertdialog", { name: "Discard edits" });
    await discard.click();
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(cards).toHaveCount(remaining);
    await discard.click();
    await confirmation.getByRole("button", { name: "Discard edits", exact: true }).click();
    await expect(workspace).toBeVisible();
    await expect(cards).toHaveCount(3);
    for (const [index, card] of (await cards.all()).entries()) {
      await expect(card.getByText(`Source page ${index + 1}`, { exact: true })).toBeVisible();
      await expect(card.getByRole("checkbox")).toBeChecked();
      await expect(card.locator("img")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
    }
  });
}

test("keeps valid pages after a bad import and permits retrying a failed export", async ({ page }) => {
  await start(page);
  await openFiles(page, [await imageFile()]);
  await expect(page.getByTestId("pdf-workspace-input")).toBeEnabled();
  await page.getByTestId("pdf-workspace-input").setInputFiles([
    { name: "broken.pdf", mimeType: "application/pdf", buffer: Buffer.from("Not a PDF") },
  ]);
  const workspace = page.getByTestId("pdf-workspace");
  await expect(workspace.getByRole("alert")).toContainText("broken.pdf");
  await expect(workspace.getByTestId("pdf-workspace-page")).toHaveCount(1);
  await page.getByTestId("pdf-workspace-input").setInputFiles(await pdfFile("valid.pdf", [[300, 400]]));
  await expect(workspace.getByTestId("pdf-workspace-page")).toHaveCount(2);
  await page.route("**/api/v1/pdf/merge", (route) => route.fulfill({ status: 500, json: { error: "Please retry" } }));
  await page.getByTestId("pdf-workspace-save").click();
  await page.getByTestId("convert-btn").click();
  await expect(page.getByTestId("pdf-export-error")).toContainText("Please retry");
  await expect(page.getByTestId("pdf-selection-summary")).toContainText("2 pages");
  await page.unroute("**/api/v1/pdf/merge");
  await createSavedPdf(page);
  const downloading = page.waitForEvent("download");
  await page.getByTestId("drawer-local-pdf-download").click();
  const result = await PDFDocument.load(await readFile((await (await downloading).path())!));
  expect(result.getPageCount()).toBe(2);
});

test("supports touch-sized layouts and enlarged previews", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await start(page);
  await openFiles(page, [
    await imageFile(), await pdfFile("mobile.pdf", [[300, 400]]),
  ]);
  const workspace = page.getByTestId("pdf-workspace");
  const cards = workspace.getByTestId("pdf-workspace-page");
  await expect(cards).toHaveCount(2);
  await expect(page.getByTestId("pdf-workspace-save")).toBeEnabled();
  await expect(workspace.getByRole("button", { name: /^Move .*(earlier|later)/ })).toHaveCount(0);
  await cards.last().getByRole("button", { name: /^Preview/ }).click();
  const preview = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "mobile.pdf", exact: true }) });
  await expect(preview.getByTestId("pdf-preview-page-image").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).not.toBeVisible();
  await expect(workspace).toBeVisible();
  await expect(async () => {
    const bounds = await workspace.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(391);
  }).toPass({ timeout: 3000 });
  expect(await workspace.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const canvas = (await workspace.getByTestId("pdf-workspace-canvas").boundingBox())!;
  const actions = (await workspace.getByTestId("pdf-workspace-actions-panel").boundingBox())!;
  expect(actions.y).toBeGreaterThan(canvas.y);
  await expect(page.getByTestId("pdf-workspace-save")).toBeInViewport();
  await workspace.screenshot({ path: info.outputPath("pdf-workspace-mobile.png") });
});

test("offers one PDF workflow and enables the workspace after importing files", async ({ page }) => {
  await start(page);
  await expect(page.getByRole("tab", { name: "Merge only", exact: true })).toHaveCount(0);
  await expect(page.locator("#pdfPreset")).toBeVisible();
  await expect(page.getByTestId("pdf-workspace-open")).toHaveCount(0);
  await page.getByTestId("dropzone-input").setInputFiles(await imageFile());
  await expect(page.getByTestId("pdf-workspace-open")).toBeEnabled();
  await expect(page.getByTestId("convert-btn")).toBeVisible();
  await page.locator("#outputFormat").click();
  await page.getByRole("option", { name: /^JPEG/ }).click();
  await expect(page.locator("#pdfPreset")).toHaveCount(0);
  await expect(page.getByTestId("pdf-workspace-open")).toHaveCount(0);
});

test("PDF preview uses the selected paper format and can return to original sizes", async ({ page }) => {
  await start(page);
  await page.locator("#pdfPreset").click();
  await page.getByRole("option", { name: "A4 Portrait", exact: true }).click();
  await page.getByTestId("pdfMarginInput").fill("12");
  await page.getByTestId("pdf-quality-select").click();
  await page.getByTestId("pdf-quality-option-small").click();
  await page.getByTestId("pdf-paginate-switch").click();
  const longImage = { name: "long.png", mimeType: "image/png", buffer: await sharp({ create: { width: 240, height: 1400, channels: 3, background: "#529adc" } }).png().toBuffer() };
  await openFiles(page, [longImage]);
  const workspace = page.getByTestId("pdf-workspace");
  const cards = workspace.getByTestId("pdf-workspace-page");
  await expect(cards).toHaveCount(4);
  await expect(page.getByTestId("pdf-workspace-settings")).toContainText("12 mm");
  await expect(page.getByTestId("pdf-workspace-settings")).toContainText("96 DPI");
  await cards.nth(1).getByRole("checkbox").uncheck();
  const download = await createFromEditor(page);
  const result = await PDFDocument.load(await readFile((await download.path())!));
  expect(result.getPageCount()).toBe(3);
  expect(result.getPages().map((item) => [item.getWidth(), item.getHeight()])).toEqual([[595, 842], [595, 842], [595, 842]]);
  await page.getByTestId("compressed-files-drawer-close-btn").click();
  await page.locator("#pdfPreset").click();
  await page.getByRole("option", { name: "Original (keep proportions)", exact: true }).click();
  await page.getByTestId("pdf-workspace-open").click();
  await expect(cards).toHaveCount(1);
  await expect(cards.first().getByRole("checkbox")).toBeChecked();
  await expect(page.getByTestId("pdf-workspace-settings")).toContainText("Original (keep proportions)");
});

for (const mode of ["initial import", "layout refresh", "full-size preview"] as const) {
  test(`closing during ${mode} cancels its pending render`, async ({ page }) => {
    const fullscreen = mode === "full-size preview";
    const initial = mode === "initial import";
    await page.addInitScript(() => {
      const fetchOriginal = window.fetch;
      window.fetch = (input, init) => {
        if (input === "/api/v1/pdf/preview" && init?.signal) {
          const token = new Headers(init.headers).get("X-PDF-Preview-Token");
          if (token) init.signal.addEventListener("abort", () => {
            document.documentElement.dataset.abortedPdfPreviews =
              `${document.documentElement.dataset.abortedPdfPreviews ?? ""} ${token}`;
          }, { once: true });
        }
        return fetchOriginal(input, init);
      };
    });
    await start(page);
    const files = [await pdfFile("cancel-preview.pdf", [[595, 842], [595, 842], [595, 842]])];
    if (initial) await page.getByTestId("dropzone-input").setInputFiles(files);
    else await openFiles(page, files);
    const workspace = page.getByTestId("pdf-workspace");
    let release!: () => void;
    const waitForClose = new Promise<void>((resolve) => { release = resolve; });
    const tokens = new Set<string>();
    const canceled = new Set<string>();
    await page.route("**/api/v1/pdf/preview", async (route) => {
      tokens.add((await route.request().headerValue("X-PDF-Preview-Token"))!);
      await waitForClose;
      await route.abort().catch(() => {});
    });
    await page.route("**/api/v1/pdf/preview/cancel", async (route) => {
      canceled.add((await route.request().headerValue("X-PDF-Preview-Token"))!);
      await route.fulfill({ status: 204 });
    });
    const dialog = fullscreen ? page.getByTestId("pdf-document-preview") : workspace;
    try {
      const rendering = page.waitForRequest((request) => request.url().endsWith("/api/v1/pdf/preview"));
      if (initial) await page.getByTestId("pdf-workspace-open").click();
      else if (fullscreen) await workspace.getByTestId("pdf-workspace-page").first().getByRole("button", { name: /^Preview/ }).click();
      else {
        await workspace.getByTestId("pdf-workspace-preset").click();
        await page.getByRole("option", { name: "A4 Portrait", exact: true }).click();
      }
      await rendering;
      await expect(dialog.getByTestId(fullscreen ? "pdf-detail-progress" : "pdf-preview-loading")).toBeVisible();
      await dialog.getByTestId("dialog-close").click();
      await expect(dialog).toBeHidden();
      await expect.poll(() => tokens.size > 0 && [...tokens].every((token) => !!token && canceled.has(token))).toBe(true);
      const aborted = (await page.locator("html").getAttribute("data-aborted-pdf-previews"))?.trim().split(" ");
      expect(aborted).toEqual(expect.arrayContaining([...tokens]));
      if (fullscreen) await expect(workspace).toBeVisible();
      else if (initial) {
        await expect(page.getByTestId("dropzone-added-file")).toHaveText("cancel-preview.pdf");
        await expect(page.getByTestId("pdf-selection-summary")).toHaveCount(0);
      } else {
        await expect(page.locator("#pdfPreset")).toContainText("Original");
        await expect(page.getByTestId("pdf-selection-summary")).toContainText("3 pages");
      }
    } finally {
      release();
    }
  });
}

test("workspace paper settings refresh the preview and preserve edits for export", async ({ page }) => {
  await start(page);
  await page.locator("#pdfPreset").click();
  await page.getByRole("option", { name: "A4 Portrait", exact: true }).click();
  await openFiles(page, [await pdfFile("layout.pdf", [[300, 400], [320, 420], [340, 440]])]);
  const workspace = page.getByTestId("pdf-workspace");
  const cards = workspace.getByTestId("pdf-workspace-page");
  await expect(cards).toHaveCount(3);
  await cards.first().getByRole("checkbox").uncheck();
  await cards.nth(1).getByRole("button", { name: /^Delete/ }).click();
  await cards.last().getByRole("button", { name: /^Rotate/ }).click();
  await expect(workspace.getByText("Existing OCR text layers are automatically removed during export.")).toBeVisible();
  const preset = workspace.getByTestId("pdf-workspace-preset");
  await expect(preset).toBeVisible();
  await page.route("**/api/v1/pdf/preview", (route) =>
    route.fulfill({ status: 503, json: { error: "Preview temporarily unavailable" } }), { times: 1 });
  await preset.focus();
  await preset.press("Enter");
  await page.getByRole("option", { name: "Letter Portrait", exact: true }).click();
  await expect(workspace.getByRole("alert")).toContainText("Preview temporarily unavailable");
  await expect(preset).toHaveText("A4 Portrait");
  let releasePreview!: () => void;
  const holdPreview = new Promise<void>((resolve) => { releasePreview = resolve; });
  await page.route("**/api/v1/pdf/preview", async (route) => {
    await holdPreview;
    await route.fallback();
  }, { times: 1 });
  await preset.click();
  await page.getByRole("option", { name: "Letter Portrait", exact: true }).click();
  const preview = cards.first().getByRole("button", { name: /^Preview/ });
  try {
    await expect(workspace.getByTestId("pdf-preview-loading")).toHaveText("Updating preview…");
    await expect(cards).toHaveCount(2);
    await expect(preview).toBeDisabled();
    await expect(cards.first().getByRole("checkbox")).toBeDisabled();
    await expect(cards.last().getByRole("button", { name: /^Rotate/ })).toBeDisabled();
    await expect(workspace.getByTestId("pdf-workspace-save")).toBeDisabled();
    await expect(page.getByTestId("pdf-document-preview")).toHaveCount(0);
  } finally {
    releasePreview();
  }
  await expect(workspace.getByTestId("pdf-workspace-settings")).toContainText("Letter Portrait");
  await expect(workspace.getByTestId("pdf-preview-loading")).toHaveCount(0);
  await expect(preview).toBeEnabled();
  const margin = workspace.getByRole("spinbutton", { name: /PDF Margin/ });
  await margin.fill("3");
  await expect(workspace.getByTestId("pdf-workspace-settings")).toContainText("3 mm");
  await expect(workspace.getByRole("button", { name: "Update preview", exact: true })).toHaveCount(0);
  await page.getByTestId("pdf-workspace-save").click();
  await expect(page.locator("#pdfPreset")).toContainText("Letter Portrait");
  await expect(page.getByTestId("pdfMarginInput")).toHaveValue("3");
  await expect(cards).toHaveCount(2);
  await expect(cards.first().getByRole("checkbox")).not.toBeChecked();
  await createSavedPdf(page);
  const downloading = page.waitForEvent("download");
  await page.getByTestId("drawer-local-pdf-download").click();
  const download = await downloading;
  const result = await PDFDocument.load(await readFile((await download.path())!));
  expect(result.getPageCount()).toBe(1);
  expect(result.getPage(0).getSize()).toEqual({ width: 612, height: 792 });
  expect(result.getPage(0).getRotation().angle).toBe(90);
  await page.getByTestId("compressed-files-drawer-close-btn").click();
  await expect(page.locator("#pdfPreset")).toContainText("Letter Portrait");
});

test("optional OCR sends the selected installed language and retains pages on failure", async ({ page }) => {
  await start(page);
  await page.route("**/api/v1/pdf/ocr", (route) => route.fulfill({ json: { available: true, languages: ["deu", "eng"] } }));
  await openFiles(page, [await imageFile()]);
  const workspace = page.getByTestId("pdf-workspace");
  const ocr = workspace.getByRole("checkbox", { name: "Recognize text (OCR)", exact: true });
  await expect(ocr).toBeEnabled();
  await ocr.check();
  const language = workspace.getByLabel("OCR language", { exact: true });
  await expect(language).toHaveText("Detect language automatically");
  const checkboxBox = (await ocr.boundingBox())!;
  const languageBox = (await language.boundingBox())!;
  expect(languageBox.y).toBeGreaterThan(checkboxBox.y + checkboxBox.height);
  expect(languageBox.x - checkboxBox.x).toBeLessThanOrEqual(32);
  await language.click();
  const german = page.getByRole("option", { name: "German", exact: true });
  await expect(german).toBeVisible();
  await german.click();
  await page.route("**/api/v1/pdf/merge", async (route) => {
    const body = route.request().postDataBuffer()!.toString();
    expect(body).toContain('name="ocr"\r\n\r\ntrue');
    expect(body).toContain('name="ocr_language"\r\n\r\ndeu');
    await route.fulfill({ status: 400, json: { error: "OCR test failure" } });
  });
  await expect(workspace.getByTestId("pdf-workspace-page")).toHaveCount(1);
  await page.getByTestId("pdf-workspace-save").click();
  await page.getByTestId("convert-btn").click();
  await expect(page.getByTestId("pdf-export-error")).toHaveText("OCR test failure");
  await expect(page.getByTestId("pdf-selection-summary")).toContainText("1 pages");
});

test("Escape cancels a live preview drag without closing the editor", async ({ page }) => {
  await start(page);
  await openFiles(page, [await imageFile("one.png"), await imageFile("two.png")]);
  const workspace = page.getByTestId("pdf-workspace");
  const cards = workspace.getByTestId("pdf-workspace-page");
  await expect(cards).toHaveCount(2);
  await expect(page.getByTestId("pdf-workspace-save")).toBeEnabled();
  const from = await cards.last().getByTestId("pdf-workspace-thumbnail").boundingBox();
  const to = await cards.first().getByTestId("pdf-workspace-thumbnail").boundingBox();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 15 });
  await expect(cards.first()).toContainText("two.png");
  await expect(page.locator("[data-pdf-drag-preview]")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(workspace).toBeVisible();
  await expect(cards.first()).toContainText("one.png");
  await expect(page.locator("[data-pdf-drag-preview]")).toHaveCount(0);
});

test("touch users can hold and drag a preview while ordinary swipes keep scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 900 });
  await start(page);
  await openFiles(page, [await imageFile("one.png"), await imageFile("two.png")]);
  const workspace = page.getByTestId("pdf-workspace");
  const cards = workspace.getByTestId("pdf-workspace-page");
  await expect(cards).toHaveCount(2);
  await expect(page.getByTestId("pdf-workspace-save")).toBeEnabled();
  const from = await cards.last().getByTestId("pdf-workspace-thumbnail").boundingBox();
  const to = await cards.first().getByTestId("pdf-workspace-thumbnail").boundingBox();
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  const x = from!.x + from!.width / 2;
  const y = from!.y + from!.height / 2;
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  // A deliberate hold activates touch sorting; an immediate swipe remains a scroll gesture.
  await expect(page.locator("[data-pdf-drag-preview]")).toBeVisible();
  await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: to!.x + to!.width / 2, y: to!.y + to!.height / 2 }] });
  await expect(cards.first()).toContainText("two.png");
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(page.locator("[data-pdf-drag-preview]")).toHaveCount(0);
  await expect(workspace).toBeVisible();
});

test("selection applies in the main panel and the drawer contains only finished downloads", async ({ page }, info) => {
  await start(page);
  await openFiles(page, [await pdfFile("selected.pdf", [[300, 400], [320, 420], [340, 440]])]);
  const workspace = page.getByTestId("pdf-workspace");
  const cards = workspace.getByTestId("pdf-workspace-page");
  await cards.nth(1).getByRole("checkbox").uncheck();
  await workspace.getByLabel("File name", { exact: true }).fill("my-selection");
  let exports = 0;
  page.on("request", (request) => { if (request.url().endsWith("/api/v1/pdf/merge")) exports++; });
  await page.getByTestId("pdf-workspace-save").click();
  await expect(workspace).not.toBeVisible();
  await expect(page.getByTestId("pdf-selection-summary")).toContainText("2 pages");
  await expect(page.getByTestId("results-drawer-trigger")).toHaveCount(0);
  expect(exports).toBe(0);
  await page.getByTestId("pdf-workspace-open").click();
  await expect(workspace).toBeVisible();
  await expect(cards.nth(1).getByRole("checkbox")).not.toBeChecked();
  await page.getByTestId("pdf-workspace-save").click();
  await createSavedPdf(page);
  await expect(page.getByTestId("drawer-local-pdf")).toContainText("my-selection.pdf");
  expect(exports).toBe(1);
  await expect(page.getByRole("heading", { name: "Your files", exact: true })).toBeVisible();
  await expect(page.getByTestId("drawer-local-pdf").getByRole("button")).toHaveCount(1);
  const downloading = page.waitForEvent("download");
  await page.getByTestId("drawer-local-pdf-download").click();
  const result = await PDFDocument.load(await readFile((await (await downloading).path())!));
  expect(result.getPages().map((sheet) => [sheet.getWidth(), sheet.getHeight()])).toEqual([[300, 400], [340, 440]]);
  await page.getByTestId("drawer-local-pdf").screenshot({ path: info.outputPath("saved-pdf-result.png") });
});

test("normal conversion uses the applied selection and OCR starts unchecked and unfocused", async ({ page }) => {
  await start(page);
  await page.route("**/api/v1/pdf/ocr", (route) => route.fulfill({ json: { available: true, languages: ["eng"] } }));
  await openFiles(page, [await pdfFile("selection.pdf", [[300, 400], [320, 420]])]);
  const workspace = page.getByTestId("pdf-workspace");
  const ocr = workspace.getByRole("checkbox", { name: "Recognize text (OCR)", exact: true });
  await expect(ocr).not.toBeChecked();
  await expect(ocr).not.toBeFocused();
  await expect(workspace.getByRole("tooltip")).toHaveCount(0);
  await workspace.getByTestId("pdf-workspace-page").last().getByRole("checkbox").uncheck();
  await page.getByTestId("pdf-workspace-save").click();
  await page.getByTestId("convert-btn").click();
  await expect(page.getByTestId("drawer-local-pdf")).toHaveCount(1);
  const downloading = page.waitForEvent("download");
  await page.getByTestId("drawer-local-pdf-download").click();
  expect((await PDFDocument.load(await readFile((await (await downloading).path())!))).getPageCount()).toBe(1);
});

test("continuous preview supports percentage zoom, page navigation and paper sizes", async ({ page }, info) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  await start(page);
  await openFiles(page, [await pdfFile("paper-sizes.pdf", [[595, 842], [842, 595], [300, 400]])]);
  await page.getByTestId("pdf-workspace-page").first().getByRole("button", { name: /^Preview/ }).click();
  const viewer = page.getByTestId("pdf-document-preview");
  await expect.poll(async () => {
    const { width, height } = (await viewer.boundingBox())!;
    return [Math.round(width), Math.round(height)];
  }).toEqual([1920, 900]);
  await expect(viewer.getByTestId("pdf-preview-sheet")).toHaveCount(3);
  await expect(viewer.getByTestId("pdf-page-format").first()).toHaveText("A4 · 210 × 297 mm");
  await expect(viewer.getByTestId("pdf-page-format").nth(1)).toHaveText("A4 · 297 × 210 mm");
  const zoom = viewer.getByRole("spinbutton", { name: "Zoom level", exact: true });
  await zoom.fill("200");
  await zoom.press("Enter");
  await expect(zoom).toHaveValue("200");
  await expect(async () => expect((await viewer.getByTestId("pdf-preview-page-image").first().boundingBox())!.width).toBeGreaterThan(1500)).toPass();
  await viewer.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(viewer.getByRole("spinbutton", { name: "Go to page", exact: true })).toHaveValue("2");
  await viewer.getByRole("spinbutton", { name: "Go to page", exact: true }).fill("3");
  await viewer.getByRole("spinbutton", { name: "Go to page", exact: true }).press("Enter");
  await expect(viewer.getByRole("spinbutton", { name: "Go to page", exact: true })).toHaveValue("3");
  await viewer.getByRole("button", { name: "Fit page", exact: true }).click();
  await viewer.screenshot({ path: info.outputPath("continuous-pdf-preview.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("pdf-workspace")).toBeVisible();
});

test("paper size labels distinguish standard formats, custom sizes and rotation", () => {
  expect(pdfPageSizeLabel({ width: 595, height: 842, rotation: 0 }, "en")).toBe("A4 · 210 × 297 mm");
  expect(pdfPageSizeLabel({ width: 595, height: 842, rotation: 90 }, "en")).toBe("A4 · 297 × 210 mm");
  expect(pdfPageDimensions({ width: 612, height: 792, rotation: 270 })).toEqual({ width: 792, height: 612 });
  expect(pdfPageSizeLabel({ width: 300, height: 400, rotation: 0 }, "en")).not.toContain("A4");
});

test("selection survives repeated creation and preset changes until Clear or reload", async ({ page }) => {
  await start(page);
  await openFiles(page, [await pdfFile("persistent.pdf", [[300, 400], [320, 420], [340, 440]])]);
  const workspace = page.getByTestId("pdf-workspace");
  await workspace.getByTestId("pdf-workspace-page").nth(1).getByRole("checkbox").uncheck();
  await workspace.getByTestId("dialog-close").click();
  await expect(page.getByTestId("pdf-selection-summary")).toContainText("2 pages");
  await expect(page.getByTestId("results-drawer-trigger")).toHaveCount(0);
  await createSavedPdf(page);
  await page.getByTestId("compressed-files-drawer-close-btn").click();
  await expect(page.getByTestId("pdf-selection-summary")).toContainText("2 pages");
  await page.locator("#pdfPreset").click();
  await page.getByRole("option", { name: "Letter Portrait", exact: true }).click();
  await expect(page.getByTestId("pdf-selection-summary")).toContainText("2 pages");
  await createSavedPdf(page);
  await expect(page.getByTestId("drawer-local-pdf")).toHaveCount(1);
  const downloading = page.waitForEvent("download");
  await page.getByTestId("drawer-local-pdf-download").click();
  expect((await PDFDocument.load(await readFile((await (await downloading).path())!))).getPageCount()).toBe(2);
  await page.getByTestId("compressed-files-drawer-close-btn").click();
  await page.getByTestId("pdf-workspace-open").click();
  await expect(workspace.getByTestId("pdf-workspace-page").nth(1).getByRole("checkbox")).not.toBeChecked();
  await workspace.getByTestId("dialog-close").click();
  await page.getByTestId("pdf-selection-clear").click();
  await page.getByRole("alertdialog", { name: "Clear workspace" }).getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByTestId("pdf-selection-summary")).toHaveCount(0);
  await page.getByTestId("pdf-workspace-open").click();
  await expect(workspace.getByTestId("pdf-workspace-page")).toHaveCount(3);
  await expect(workspace.getByTestId("pdf-workspace-page").nth(1).getByRole("checkbox")).toBeChecked();
  await workspace.getByTestId("dialog-close").click();
  await page.reload();
  await expect(page.getByTestId("pdf-selection-summary")).toHaveCount(0);
});

test("a network failure leaves the applied selection intact and can be retried", async ({ page }) => {
  await start(page);
  await openFiles(page, [await pdfFile("retry.pdf", [[300, 400], [320, 420]])]);
  const workspace = page.getByTestId("pdf-workspace");
  await workspace.getByTestId("pdf-workspace-page").last().getByRole("checkbox").uncheck();
  await workspace.getByTestId("dialog-close").click();
  await page.route("**/api/v1/pdf/merge", (route) => route.abort("failed"));
  await page.getByTestId("convert-btn").click();
  await expect(page.getByTestId("pdf-export-error")).toBeVisible();
  await expect(page.getByTestId("pdf-selection-summary")).toContainText("1 pages");
  await expect(page.getByTestId("pdf-workspace-open")).toBeVisible();
  await page.unroute("**/api/v1/pdf/merge");
  await createSavedPdf(page);
  await expect(page.getByTestId("drawer-local-pdf")).toHaveCount(1);
  await page.getByTestId("compressed-files-drawer-close-btn").click();
  await expect(page.getByTestId("pdf-selection-summary")).toContainText("1 pages");
});

test("the upload list and workspace share added and removed sources", async ({ page }) => {
  await start(page);
  await openFiles(page, [await pdfFile("first-source.pdf", [[300, 400], [320, 420]]), await pdfFile("second-source.pdf", [[340, 440]])]);
  const workspace = page.getByTestId("pdf-workspace");
  await workspace.getByTestId("dialog-close").click();
  await expect(page.getByTestId("dropzone-added-file")).toHaveCount(2);
  await page.getByTestId("dropzone-added-file-wrapper").filter({ hasText: "first-source.pdf" }).getByTestId("dropzone-remove-file-btn").click();
  await expect(page.getByTestId("pdf-selection-summary")).toContainText("1 pages");
  await page.getByTestId("pdf-workspace-open").click();
  await expect(workspace.getByTestId("pdf-workspace-page")).toHaveCount(1);
  await expect(workspace.getByTestId("pdf-workspace-page")).toContainText("second-source.pdf");
  await page.getByTestId("pdf-workspace-input").setInputFiles(await imageFile("added-in-editor.png"));
  await expect(workspace.getByTestId("pdf-workspace-page")).toHaveCount(2);
  await expect(page.getByTestId("pdf-workspace-input")).toBeEnabled();
  await workspace.getByTestId("dialog-close").click();
  await expect(page.getByTestId("dropzone-added-file")).toHaveCount(2);
  await expect(page.getByTestId("dropzone-added-file").last()).toHaveText("added-in-editor.png");
  await expect(page.getByTestId("dropzone-added-file")).toHaveCount(2);
  await page.getByTestId("pdf-workspace-open").click();
  await expect(workspace.getByTestId("pdf-workspace-page")).toHaveCount(2);
  await workspace.locator("summary").filter({ hasText: "Files to convert" }).click();
  await workspace.getByRole("button", { name: "Remove added-in-editor.png" }).click();
  await expect(workspace.getByTestId("pdf-workspace-page")).toHaveCount(1);
  await workspace.getByTestId("dialog-close").click();
  await expect(page.getByTestId("dropzone-added-file")).toHaveCount(1);
  await expect(page.getByTestId("pdf-selection-summary")).toContainText("1 pages");
});

test("zoomed preview checkboxes immediately update the editor selection", async ({ page }) => {
  await start(page);
  await openFiles(page, [await pdfFile("include-pages.pdf", [[595, 842], [595, 842]])]);
  const workspace = page.getByTestId("pdf-workspace");
  const cards = workspace.getByTestId("pdf-workspace-page");
  await cards.first().getByRole("checkbox").uncheck();
  await cards.first().getByRole("button", { name: /^Preview/ }).click();
  const viewer = page.getByTestId("pdf-document-preview");
  const thumbnails = viewer.getByTestId("pdf-preview-thumbnail");
  await expect(thumbnails.first().getByRole("checkbox")).not.toBeChecked();
  await thumbnails.first().getByRole("checkbox").check();
  await expect(viewer.getByTestId("pdf-preview-sheet").first().getByRole("checkbox")).toBeChecked();
  await viewer.getByTestId("pdf-preview-sheet").last().getByRole("checkbox").uncheck();
  await expect(thumbnails.last().getByRole("checkbox")).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(cards.first().getByRole("checkbox")).toBeChecked();
  await expect(cards.last().getByRole("checkbox")).not.toBeChecked();
  await workspace.getByTestId("dialog-close").click();
  await expect(page.getByTestId("pdf-selection-summary")).toContainText("1 pages");
});

test("viewer supports range and additive marking, Space and Ctrl+A without stealing input shortcuts", async ({ page }) => {
  await start(page);
  await openFiles(page, [await pdfFile("mark-pages.pdf", [[595, 842], [595, 842], [595, 842], [595, 842]])]);
  const workspace = page.getByTestId("pdf-workspace");
  await workspace.getByTestId("pdf-workspace-page").first().getByRole("button", { name: /^Preview/ }).click();
  const viewer = page.getByTestId("pdf-document-preview");
  await viewer.getByRole("checkbox", { name: "Hide excluded pages", exact: true }).uncheck();
  const thumbnails = viewer.getByTestId("pdf-preview-thumbnail");
  await thumbnails.first().getByRole("button").click();
  await thumbnails.nth(2).getByRole("button").click({ modifiers: ["Shift"] });
  await expect(viewer.getByTestId("pdf-preview-marked")).toHaveText("Marked pages: 3");
  await page.keyboard.press("Space");
  for (let i = 0; i < 3; i++) await expect(thumbnails.nth(i).getByRole("checkbox")).not.toBeChecked();
  await expect(thumbnails.last().getByRole("checkbox")).toBeChecked();
  await thumbnails.nth(1).getByRole("button").click({ modifiers: ["Control"] });
  await expect(viewer.getByTestId("pdf-preview-marked")).toHaveText("Marked pages: 2");
  await page.keyboard.press("Space");
  await expect(thumbnails.first().getByRole("checkbox")).toBeChecked();
  await expect(thumbnails.nth(1).getByRole("checkbox")).not.toBeChecked();
  await expect(thumbnails.nth(2).getByRole("checkbox")).toBeChecked();
  const zoom = viewer.getByRole("spinbutton", { name: "Zoom level", exact: true });
  await zoom.focus();
  await page.keyboard.press("Control+a");
  await expect(viewer.getByTestId("pdf-preview-marked")).toHaveText("Marked pages: 2");
  await zoom.fill("200"); await zoom.press("Enter");
  await expect(zoom).toHaveValue("200");
  await viewer.getByTestId("pdf-preview-scroll").focus();
  await page.keyboard.press("Control+a");
  await expect(viewer.getByTestId("pdf-preview-marked")).toHaveText("Marked pages: 4");
  await thumbnails.first().getByRole("button").click();
  await thumbnails.last().getByRole("checkbox").focus();
  await page.keyboard.press("Control+a");
  await expect(viewer.getByTestId("pdf-preview-marked")).toHaveText("Marked pages: 4");
  await viewer.getByText("Shortcuts & controls", { exact: true }).click();
  await expect(viewer.getByTestId("pdf-preview-shortcuts")).toContainText("Shift+click");
});

test("the viewer defaults to exported pages and can reveal excluded pages", async ({ page }) => {
  await start(page);
  await openFiles(page, [await pdfFile("result-preview.pdf", [[595, 842], [595, 842], [595, 842]])]);
  const workspace = page.getByTestId("pdf-workspace");
  await workspace.getByTestId("pdf-workspace-page").nth(1).getByRole("checkbox").uncheck();
  const rendered = new Set<number>();
  await page.route("**/api/v1/pdf/preview", async (route) => {
    const index = route.request().postDataBuffer()?.toString("latin1").match(/name="page"\r\n\r\n(\d+)/)?.[1];
    if (index !== undefined) rendered.add(Number(index));
    await route.fallback();
  });
  await workspace.getByTestId("pdf-workspace-page").first().getByRole("button", { name: /^Preview/ }).click();
  const viewer = page.getByTestId("pdf-document-preview");
  const hide = viewer.getByRole("checkbox", { name: "Hide excluded pages", exact: true });
  await expect(hide).toBeChecked();
  await expect(viewer.getByTestId("pdf-preview-sheet")).toHaveCount(2);
  await expect(viewer.getByTestId("pdf-preview-thumbnail")).toHaveCount(2);
  await expect(viewer.getByTestId("pdf-detail-progress")).toHaveCount(0);
  expect([...rendered].sort()).toEqual([0, 2]);
  await viewer.getByTestId("pdf-preview-scroll").focus();
  await page.keyboard.press("Control+a"); await page.keyboard.press("Space");
  await expect(viewer.getByTestId("pdf-preview-sheet")).toHaveCount(0);
  await expect(viewer.getByText(/No included pages/)).toBeVisible();
  await hide.uncheck();
  await expect(viewer.getByTestId("pdf-preview-sheet")).toHaveCount(3);
  await expect(viewer.getByTestId("pdf-detail-progress")).toHaveCount(0);
  expect([...rendered].sort()).toEqual([0, 1, 2]);
  const thumbnails = viewer.getByTestId("pdf-preview-thumbnail");
  for (let i = 0; i < 3; i++) await expect(thumbnails.nth(i).getByRole("checkbox")).not.toBeChecked();
  await thumbnails.nth(1).getByRole("checkbox").check();
  await hide.check();
  await expect(viewer.getByTestId("pdf-preview-sheet")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(workspace.getByTestId("pdf-workspace-count")).toHaveText("1 of 3 pages included");
});

test("Ctrl+wheel reuses sharp source detail and dragging pans with a hand cursor", async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: "light" });
  await start(page);
  await openFiles(page, [await pdfFile("sharp-zoom.pdf", Array.from({ length: 6 }, () => [595, 842]))]);
  let releaseDetail!: () => void;
  const holdDetail = new Promise<void>((resolve) => { releaseDetail = resolve; });
  const requests = Array<number>(6).fill(0);
  await page.route("**/api/v1/pdf/preview", async (route) => {
    const body = route.request().postDataBuffer()?.toString("latin1") ?? "";
    const index = body.match(/name="page"\r\n\r\n(\d+)/)?.[1];
    if (index !== undefined && ++requests[Number(index)] === 1 && index === "0") await holdDetail;
    await route.fallback();
  });
  const workspace = page.getByTestId("pdf-workspace");
  await workspace.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByTestId("pdf-workspace-page").first().getByRole("button", { name: /^Preview/ }).click();
  const viewer = page.getByTestId("pdf-document-preview");
  const detail = viewer.getByTestId("pdf-preview-sheet").first();
  const raster = detail.getByTestId("pdf-preview-page-image");
  try {
    await expect(viewer.getByTestId("pdf-detail-progress")).toContainText("/ 6");
    await expect(raster).toHaveCount(0);
  } finally {
    releaseDetail();
  }
  await expect.poll(() => raster.evaluate((image) => (image as HTMLImageElement).naturalHeight)).toBeGreaterThan(4096);
  await expect(viewer.getByTestId("pdf-detail-progress")).toHaveCount(0);
  const originalRaster = await raster.getAttribute("src");
  await viewer.getByRole("button", { name: /^Rotate/ }).click();
  await expect(detail.getByTestId("pdf-page-format")).toHaveText("A4 · 297 × 210 mm");
  await expect(raster).toHaveAttribute("src", originalRaster!);
  const light = viewer.getByRole("button", { name: "Switch to light theme" });
  const darkChrome = await viewer.evaluate((node) => getComputedStyle(node).backgroundColor);
  await expect(raster.locator("..")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await light.click();
  await expect(page.locator("html")).toHaveClass(/light/);
  await expect(viewer).not.toHaveCSS("background-color", darkChrome);
  await viewer.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect(viewer).toHaveCSS("background-color", darkChrome);
  const zoom = viewer.getByRole("spinbutton", { name: "Zoom level", exact: true });
  const viewport = viewer.getByTestId("pdf-preview-scroll");
  await zoom.fill("100"); await zoom.press("Enter");
  await viewport.hover();
  await page.keyboard.down("Control"); await page.mouse.wheel(0, -200); await page.keyboard.up("Control");
  await expect.poll(async () => Number(await zoom.inputValue())).toBeGreaterThan(100);
  await zoom.fill("400"); await zoom.press("Enter");
  await expect(zoom).toHaveValue("400");
  await expect(raster).toHaveAttribute("src", originalRaster!);
  await viewport.evaluate((element) => { element.scrollLeft = 300; element.scrollTop = 300; });
  await expect(viewport).toHaveCSS("cursor", "grab");
  const box = (await viewport.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 100, box.y + box.height / 2 - 80, { steps: 10 });
  await expect(viewport).toHaveCSS("cursor", "grabbing");
  await expect.poll(() => viewport.evaluate((element) => element.scrollLeft)).toBeGreaterThan(350);
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(350);
  await page.mouse.up();
  await expect(viewport).toHaveCSS("cursor", "grab");
  await viewer.screenshot({ path: info.outputPath("pdf-viewer-controls.png") });
  // An ordinary wheel still scrolls the continuous document rather than zooming the browser.
  const before = await zoom.inputValue();
  await page.mouse.wheel(0, 100);
  await expect(zoom).toHaveValue(before);
  expect(requests).toEqual(Array<number>(6).fill(1));
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(workspace.getByTestId("pdf-workspace-page").first().locator("img"))
    .toHaveCSS("transform", "matrix(0, 1, -1, 0, 0, 0)");
  await workspace.getByTestId("pdf-workspace-page").first().getByRole("button", { name: /^Preview/ }).click();
  await expect(raster).toHaveAttribute("src", originalRaster!);
  await expect(viewer.getByTestId("pdf-detail-progress")).toHaveCount(0);
  expect(requests).toEqual(Array<number>(6).fill(1));
});

test("marked pages move together in the viewer and the final exported order matches", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await start(page);
  await openFiles(page, [await pdfFile("reorder-viewer.pdf", [[300, 400], [320, 420], [340, 440], [360, 460]])]);
  const workspace = page.getByTestId("pdf-workspace");
  await workspace.getByTestId("pdf-workspace-page").first().getByRole("button", { name: /^Preview/ }).click();
  const viewer = page.getByTestId("pdf-document-preview");
  const thumbnails = viewer.getByTestId("pdf-preview-thumbnail");
  await thumbnails.first().getByRole("button").click();
  await thumbnails.nth(1).getByRole("button").click({ modifiers: ["Shift"] });
  await expect(viewer.getByRole("button", { name: /^Move marked pages/ })).toHaveCount(0);
  await expect(viewer.getByRole("button", { name: "Next page", exact: true })).toBeVisible();
  const from = (await thumbnails.nth(1).getByRole("button").boundingBox())!;
  await thumbnails.last().scrollIntoViewIfNeeded();
  const to = (await thumbnails.last().boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 24 });
  await expect(thumbnails.nth(1).getByRole("checkbox")).toHaveAccessibleName(/page 4/);
  await page.mouse.up();
  await expect(viewer.getByTestId("pdf-preview-marked")).toHaveText("Marked pages: 2");
  await page.keyboard.press("Escape");
  const download = await createFromEditor(page);
  const result = await PDFDocument.load(await readFile((await download.path())!));
  expect(result.getPages().map((item) => item.getWidth())).toEqual([340, 360, 300, 320]);
});

test("clicking a full-size page marks it and Escape cancels viewer reordering without closing", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await start(page);
  await openFiles(page, [await pdfFile("cancel-viewer-drag.pdf", [[300, 400], [320, 420], [340, 440]])]);
  await page.getByTestId("pdf-workspace-page").first().getByRole("button", { name: /^Preview/ }).click();
  const viewer = page.getByTestId("pdf-document-preview");
  await viewer.getByRole("checkbox", { name: "Hide excluded pages", exact: true }).uncheck();
  await viewer.getByRole("button", { name: "Next page", exact: true }).click();
  await viewer.getByTestId("pdf-preview-sheet").nth(1).locator("div").last().click();
  await expect(viewer.getByTestId("pdf-preview-sheet").nth(1)).toHaveAttribute("data-marked", "true");
  await page.keyboard.press("Space");
  await expect(viewer.getByTestId("pdf-preview-thumbnail").nth(1).getByRole("checkbox")).not.toBeChecked();
  const thumbnails = viewer.getByTestId("pdf-preview-thumbnail");
  const from = (await thumbnails.nth(1).getByRole("button").boundingBox())!;
  const to = (await thumbnails.first().boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 20 });
  await expect(thumbnails.first().getByRole("checkbox")).toHaveAccessibleName(/page 2/);
  await page.keyboard.press("Escape"); await page.mouse.up();
  await expect(viewer).toBeVisible();
  await expect(thumbnails.first().getByRole("checkbox")).toHaveAccessibleName(/page 1/);
  await expect(thumbnails.nth(1).getByRole("checkbox")).not.toBeChecked();
});
