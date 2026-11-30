# PDF workspace behavior

This is the behavior contract agreed with the user. The PDF workspace is part of ImgCompress and must follow its existing editing and download flows.

## Entry and settings

- The PDF settings and workspace appear when PDF is the selected output format. The workspace entry is available after files have been imported.
- The PDF workflow exposes the existing paper format, margins, fit/fill, pagination and quality/DPI settings. Its workspace previews the prepared output pages and can update those same settings without closing. The settings are expanded by default. Refresh the preview automatically as settings change. Applying or closing the editor syncs the prepared settings back to the main form. Every paper preset supports opening the workspace.
- Choose the original-size preset to combine PDF pages and images without imposing a common paper format.
- When output settings require preparing pages again, carry the selection forward by source file, source page and generated part. If pagination collapses several parts into one page, include that source page when any of its parts was included.

## Editor and selection lifecycle

- Closing the editor, including X and Escape, applies the current valid selection, like the other ImgCompress editors. An explicit **Apply selection** button may do the same.
- Closing either dialog stops pending preview requests and prevents new work from being queued. The backend checks for cancellation between render steps. Finished rasters remain cached and closing the editor applies the last valid state. Applying or closing does not generate or download a PDF. **Discard edits** asks for confirmation, restores all imported pages in source order with zero rotation and inclusion enabled, resets settings changed since opening, and keeps the editor open. **Clear workspace** and clearing the saved selection ask for confirmation and keep the shared source files.
- The workspace is an editor. Start export from the main create/convert action; show finished files in the existing downloads drawer.
- Keep the selection in memory after successful conversion and across layout changes. Only explicit Clear/discard or a full reload removes it.
- The main PDF panel clearly displays that a selection exists, its page count, and a Clear action.
- The normal create/convert action uses the same current selected pages. Repeated creation must not fall back to all source pages.
- Creating a PDF does not consume the selection. Users can continue editing and create it again.
- Clearing the main file selection clears the PDF selection too. Clearing only the PDF selection may keep the imported source files.
- Reimporting different files with the same filename must not confuse their source identity.
- The upload list is shared by the main form and the workspace. Importing inside the workspace also adds the source to that list; removing a source there removes its pages from the editor and saved selection. Do not maintain a disconnected second source list.

## Downloads drawer

- The existing drawer shows completed downloadable files only.
- Do not put unbuilt PDF plans, an editor, **Keep editing**, or **Create PDF** controls into the downloads drawer.
- Edit from the normal PDF workspace panel; close the drawer as usual.
- PDF results must be described as files/PDFs, not as a converted image.
- Keep the saved selection after a result appears in the drawer. Recreating the same named PDF should replace its download result rather than accumulate duplicate rows.

## Page editing and preview

- Dragging works on the thumbnail and surrounding non-interactive card area. Cards follow the pointer and neighboring pages animate into place.
- Keep checkbox exclusion, rotation, delete and undo usable independently of dragging. Touch users can hold and drag; Escape cancels a drag without closing the editor.
- At desktop widths, use the full viewport with output settings and secondary controls in side panels, leaving the center for page organization. Stack the same controls around the page area on narrow screens.
- Enlarge and delete controls are visible on each thumbnail. While preparing replacement previews, keep the last thumbnails visible under a loading overlay and disable page edits and the full-size viewer until preparation finishes.
- Both PDF dialogs expose the same light/dark theme switch as the app. The dark viewer uses the blue accent and keeps paper white.
- The enlarged document viewer fills the browser viewport and scrolls through the ordered pages continuously and provides previous/next, a page number field, and a thumbnail navigation rail on wider screens.
- The full-size toolbar can rotate the current page, updating the editor selection without fetching a new raster.
- The enlarged viewer's thumbnail rail has an include/exclude checkbox for every page. The same checkbox is available by each full-size page so it works on narrow screens too. Both update the editor's shared selection immediately.
- Marking pages is separate from including them in the output. Click marks one page, Shift+click marks a range, Ctrl/Cmd+click adds or removes individual marks, and Ctrl/Cmd+A marks all visible pages. Space includes the marked pages if any are excluded, otherwise excludes them. Keep native text-field shortcuts intact.
- Show a marked-page count, batch include/exclude actions, and a discoverable shortcut hint in the viewer. Marked pages can be reordered together by dragging their thumbnails. Reserve arrow buttons for viewer navigation. Escape cancels a drag without closing the viewer.
- Ctrl/Cmd+mouse wheel zooms around the pointer; an ordinary wheel scrolls the continuous document. Dragging a full-size page pans the view, with grab/grabbing cursors. Touch swipes retain native scrolling.
- The viewer defaults to the included pages in final output order, renumbered for the result. The **Hide excluded pages** control can show all pages. Opening an excluded thumbnail explicitly reveals that page. Prepare detailed previews only for pages in the current filter. Hiding is a reversible view filter; it never deletes pages or changes inclusion. Explain how to restore pages when the result is empty.
- Provide percentage zoom up to 400%, plus fit page and fit width. Zoomed pages must scroll instead of remaining constrained inside a fixed image box.
- Display actual output paper formats such as A4/Letter, orientation and dimensions. This is a paper-size label, not an AI classification.
- Prepare detail for the document in the background with a progress overlay. Release navigation when the available detail is prepared or the browser cache budget is reached. Keep cached detail across reopening at the same layout and fetch uncached pages as they come into view.
- Detailed zoom previews rerender the requested original PDF sheet at the needed resolution rather than enlarging its thumbnail or export-quality raster. Keep export DPI unchanged. Start a high-resolution render when a full-size sheet nears the viewport and show a loading indicator until its detail is decoded. Request a fixed raster sized for up to 400% at the device pixel ratio. Zoom only scales that raster. Release offscreen decoded images, keep a bounded cache of recent rasters, and cap previews at 8192 pixels per side and 40 million pixels.

## Raster export and OCR

- Rebuild exported pages from raster images. Do not copy source PDF scripts, attachments or interactive objects.
- OCR is optional and off by default. Do not automatically focus/highlight its checkbox or add an extra tooltip.
- Local OCR recognizes the newly rendered pixels and adds a fresh searchable text layer. It does not reuse source PDF text. Show an inline note for PDF sources explaining that export automatically removes the existing OCR text layer.
- Keep OCR unavailable with a clear inline explanation when Tesseract or language data is missing. The language menu defaults to automatic detection from each page’s rendered pixels and supports selecting any enabled, installed model. Keep server-side language installation guidance in the backend documentation. Docker and dev images build with English and German by default. The `IMGCOMPRESS_OCR_LANGUAGES` build argument accepts space-separated Debian Tesseract language codes. The runtime environment variable with the same name limits the enabled models to installed codes.

## Errors and validation

- A network or conversion error must keep the selection and remain recoverable in the normal UI. Do not lose the editor state or navigate to a fatal screen for a failed PDF request.
- Test successful and repeated creation, preset changes, Clear, download-only drawer behavior, zoom/navigation, paper-size labels, and failure/retry.
- Keep all supported translations complete. Add focused CI coverage, including real OCR where the engine is installed, alongside the existing full pipeline.

## Delivery for this feature

- Work on `feature/pdf-workspace-selection-viewer` in focused commits.
- Track the work in issue #1032 and milestone v1.1.0.
- Publish a draft pull request; do not merge or deploy the feature as part of this task.
