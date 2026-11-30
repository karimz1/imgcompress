"use client";

import React, { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, Check, FileStack, GripVertical, Loader2, Plus, RotateCw, Trash2, Undo2, ZoomIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { usePdfPageSort } from "@/components/pdf-workspace/usePdfPageSort";
import { PdfSelect } from "@/components/pdf-workspace/PdfSelect";
import { PdfLayoutSettings } from "@/components/pdf-workspace/PdfLayoutSettings";
import { PdfDocumentPreview } from "@/components/pdf-workspace/PdfDocumentPreview";
import { cn } from "@/lib/utils";
import { fileKeyOf } from "@/lib/folderPath";
import { formatUploadLimit, maxUploadBytes } from "@/lib/uploadLimit";
import { preparePdfSelection, movePdfPage, PDF_WORKSPACE_ACCEPT, PDF_WORKSPACE_MAX_PAGES, previewPdfSource, type SavedPdfSelection, type WorkspacePage, type PdfWorkspaceSettings } from "@/lib/pdfWorkspace";

interface PdfWorkspaceProps {
  files: File[];
  onAddFiles: (files: File[]) => void;
  onRemoveFile: (file: File) => void;
  disabled: boolean;
  visible: boolean;
  settings: PdfWorkspaceSettings;
  onChangeSettings: (settings: PdfWorkspaceSettings) => void;
  savedSelection?: SavedPdfSelection | null;
  clearRequest?: number;
  onClearSelection: () => void;
  onSaveSelection: (selection: SavedPdfSelection) => void;
}

export function PdfWorkspace({ files, onAddFiles, onRemoveFile, disabled, visible, settings: formSettings, onChangeSettings, savedSelection, clearRequest = 0, onClearSelection, onSaveSelection }: PdfWorkspaceProps) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(formSettings);
  const [draftSettings, setDraftSettings] = useState(formSettings);
  const [pages, setPages] = useState<WorkspacePage[]>([]);
  const [deletedPages, setDeletedPages] = useState<WorkspacePage[]>([]);
  const [removed, setRemoved] = useState<{ pages: WorkspacePage[]; deletedPages: WorkspacePage[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [filename, setFilename] = useState("merged");
  const [dropActive, setDropActive] = useState(false);
  const [zoom, setZoom] = useState<WorkspacePage | null>(null);
  const [ocr, setOcr] = useState(false);
  const [ocrStatus, setOcrStatus] = useState<{ available: boolean; languages: string[] } | null>(null);
  const [ocrLanguage, setOcrLanguage] = useState("auto");
  const input = useRef<HTMLInputElement>(null);
  const workspaceTitle = useRef<HTMLHeadingElement>(null);
  const zoomTrigger = useRef<HTMLButtonElement | null>(null);
  const importing = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const layoutEdited = useRef(false);
  const imported = useRef(new Set<File>());
  const currentFiles = useRef(files);
  currentFiles.current = files;
  const nextSourceId = useRef(0);
  const preparedSettings = useRef("");
  const draftMargin = Number(draftSettings.pdf_margin_mm || 10);
  const validLayout = draftSettings.pdf_preset === "original" || (draftMargin >= 0 && draftMargin <= 20);
  const layoutPending = open && draftSettings.apply_layout && validLayout && !error
    && JSON.stringify(draftSettings) !== JSON.stringify(settings);
  const editingLocked = busy || layoutPending;
  const selected = pages.filter((page) => page.included);
  const sort = usePdfPageSort(pages, updatePages, editingLocked || !open);

  function languageName(code: string) {
    const locale = ({ eng: "en", deu: "de", fra: "fr", spa: "es", ita: "it", por: "pt", rus: "ru", jpn: "ja", chi_sim: "zh-Hans", chi_tra: "zh-Hant", ara: "ar", hin: "hi", hun: "hu" } as Record<string, string>)[code] ?? code;
    try { return new Intl.DisplayNames([i18n.language], { type: "language" }).of(locale) ?? code; }
    catch { return code; }
  }

  useEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    const sources = new Set(files);
    const retain = (current: WorkspacePage[]) => current.filter((page) => sources.has(page.file));
    setPages(retain);
    setDeletedPages(retain);
    const retained = new Set([...imported.current].filter((file) => sources.has(file)));
    if (retained.size !== imported.current.size) setRemoved(null);
    imported.current = retained;
  }, [files]);

  const lastClearRequest = useRef(0);
  useEffect(() => {
    if (clearRequest === lastClearRequest.current) return;
    lastClearRequest.current = clearRequest;
    controller.current?.abort();
    setPages([]);
    setDeletedPages([]);
    imported.current.clear();
    preparedSettings.current = "";
    setRemoved(null);
    setError(null);
    setOcr(false);
  }, [clearRequest]);

  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    fetch("/api/v1/pdf/ocr", { signal: request.signal }).then(async (response) => {
      if (!response.ok) throw new Error("OCR status unavailable");
      const status: { available: boolean; languages: string[] } = await response.json();
      setOcrStatus(status);
      setOcrLanguage((previous) => status.languages.includes(previous) ? previous : "auto");
      if (!status.available) setOcr(false);
    }).catch(() => { if (!request.signal.aborted) { setOcrStatus({ available: false, languages: [] }); setOcr(false); } });
    return () => request.abort();
  }, [open]);

  async function addFiles(incoming: File[], existing = pages, sourceSettings = settings, registerSources = false) {
    const pending = incoming.filter((file) => !imported.current.has(file));
    if (importing.current || pending.length === 0) return;
    importing.current = true;
    setBusy(true);
    setError(null);
    setRemoved(null);
    const request = new AbortController();
    controller.current = request;
    let count = existing.length;
    let size = [...new Set(existing.map((page) => page.file))].reduce((sum, file) => sum + file.size, 0);
    const errors: string[] = [];
    try {
      // Sequential imports keep previews ordered and bound decoder memory.
      for (const file of pending) {
        setProgress(t("pdfWorkspace.importing", { name: file.name }));
        try {
          if (size + file.size > maxUploadBytes()) {
            throw new Error(t("pdfWorkspace.uploadLimit", { size: formatUploadLimit(i18n.language) }));
          }
          if (count >= PDF_WORKSPACE_MAX_PAGES) throw new Error(t("pdfWorkspace.pageLimit", { count: PDF_WORKSPACE_MAX_PAGES }));
          const previews = await previewPdfSource(file, request.signal, undefined, sourceSettings);
          if (request.signal.aborted) return;
          if (!registerSources && !currentFiles.current.includes(file)) continue;
          if (count + previews.length > PDF_WORKSPACE_MAX_PAGES) {
            throw new Error(t("pdfWorkspace.pageLimit", { count: PDF_WORKSPACE_MAX_PAGES }));
          }
          // These IDs only identify local cards; counters also work on HTTP NAS installations.
          const sourceId = String(++nextSourceId.current);
          const added = previews.map((preview) => ({ ...preview, id: `${sourceId}-${preview.page}`, sourceId, file, included: true, rotation: 0 }));
          count += added.length;
          size += file.size;
          if (registerSources) onAddFiles([file]);
          imported.current.add(file);
          setPages((current) => [...current, ...added]);
        } catch (cause) {
          if (request.signal.aborted) return;
          errors.push(`${file.name}: ${cause instanceof Error ? cause.message : t("pdfWorkspace.failed")}`);
        }
      }
      if (errors.length) setError(errors.join("\n"));
    } finally {
      importing.current = false;
      setBusy(false);
      setProgress("");
    }
  }

  async function loadLayout(nextSettings: PdfWorkspaceSettings, restoreDraftOnFailure = false) {
    let existing = [...pages, ...deletedPages];
    if (preparedSettings.current !== JSON.stringify(nextSettings) && existing.length) {
      importing.current = true;
      setBusy(true);
      setError(null);
      setProgress(t("pdfWorkspace.refreshPreview"));
      const request = new AbortController();
      controller.current = request;
      try {
        const prepared = await preparePdfSelection(selectionSnapshot(), nextSettings, request.signal);
        if (request.signal.aborted) return;
        const retain = (page: WorkspacePage) => currentFiles.current.includes(page.file);
        const visiblePages = prepared.pages.filter(retain);
        const deleted = (prepared.deletedPages ?? []).filter(retain);
        setPages(visiblePages);
        setDeletedPages(deleted);
        existing = [...visiblePages, ...deleted];
        setRemoved(null);
      } catch (cause) {
        if (!request.signal.aborted) {
          if (restoreDraftOnFailure) setDraftSettings(settings);
          setError(cause instanceof Error ? cause.message : t("pdfWorkspace.failed"));
        }
        return;
      } finally {
        importing.current = false;
        setBusy(false);
        setProgress("");
      }
    }
    setSettings(nextSettings);
    preparedSettings.current = JSON.stringify(nextSettings);
    await addFiles(currentFiles.current, existing, nextSettings);
  }

  const refreshLayout = useEffectEvent(() => {
    if (!importing.current) void loadLayout(draftSettings, true);
  });

  useEffect(() => {
    if (!layoutPending || busy) return;
    const timer = window.setTimeout(() => refreshLayout(), 180);
    return () => window.clearTimeout(timer);
  }, [busy, draftSettings, layoutPending]);

  function changeLayout(next: PdfWorkspaceSettings) {
    layoutEdited.current = true;
    setError(null);
    setDraftSettings(next);
  }

  function openWorkspace() {
    layoutEdited.current = false;
    setOpen(true);
    setDraftSettings(formSettings);
    void loadLayout(formSettings);
  }

  function updatePages(update: (current: WorkspacePage[]) => WorkspacePage[]) {
    setPages(update);
  }

  function selectionSnapshot(): SavedPdfSelection {
    return { pages, deletedPages, settings: { ...settings }, filename, ocr, language: ocrLanguage };
  }

  function deletePages(predicate: (page: WorkspacePage) => boolean) {
    setRemoved({ pages, deletedPages });
    setDeletedPages([...deletedPages, ...pages.filter(predicate).map((page) => ({ ...page, included: false }))]);
    setPages(pages.filter((page) => !predicate(page)));
  }

  function closeWorkspace() {
    if (importing.current || layoutPending) return;
    if (layoutEdited.current && settings.apply_layout) onChangeSettings(settings);
    if (pages.length || removed || imported.current.size) onSaveSelection(selectionSnapshot());
    setOpen(false);
  }

  let outputNumber = 0;
  return (
    <>
      {visible && <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-500/25 bg-blue-500/5 p-4">
        <div className="min-w-0">
          <p className="flex items-center gap-2 font-medium"><FileStack className="h-5 w-5 shrink-0" />{t("pdfWorkspace.title")}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t(formSettings.apply_layout ? "pdfWorkspace.layoutIntro" : "pdfWorkspace.intro")}</p>
          {savedSelection && <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border bg-background/60 px-3 py-2" data-testid="pdf-selection-summary"><Check className="h-4 w-4 shrink-0" /><span className="text-sm font-medium">{t("pdfWorkspace.selectionSaved", { count: savedSelection.pages.filter((page) => page.included).length })}</span><Button type="button" variant="ghost" size="sm" className="ms-auto" disabled={disabled || busy} onClick={onClearSelection} data-testid="pdf-selection-clear"><Trash2 />{t("pdfWorkspace.discardSelection")}</Button></div>}
        </div>
        <Button type="button" variant="outline" disabled={disabled || busy} onClick={openWorkspace} data-testid="pdf-workspace-open">{t("pdfWorkspace.open")}</Button>
      </div>}
      <Dialog open={open} onOpenChange={(value) => {
        if (!value && zoom) { setZoom(null); return; }
        if (!value) closeWorkspace(); else setOpen(true);
      }}>
        <DialogContent onOpenAutoFocus={(event) => { event.preventDefault(); workspaceTitle.current?.focus(); }} className="flex h-[92dvh] w-[96vw] max-w-6xl flex-col gap-0 overflow-hidden rounded-xl p-0" data-testid="pdf-workspace" onInteractOutside={(event) => { if (zoom) event.preventDefault(); }} onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDropActive(true); }
        }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropActive(false); }} onDrop={(event) => {
          event.preventDefault(); setDropActive(false);
          if (!editingLocked && event.dataTransfer.files.length) void addFiles(Array.from(event.dataTransfer.files), [...pages, ...deletedPages], settings, true);
        }}>
          <DialogHeader className="shrink-0 border-b px-5 pb-4 pt-5 pr-12 text-start">
            <DialogTitle ref={workspaceTitle} tabIndex={-1} className="outline-none">{t("pdfWorkspace.title")}</DialogTitle>
            <DialogDescription>{t("pdfWorkspace.description")}</DialogDescription>
            {formSettings.apply_layout
              ? <PdfLayoutSettings settings={settings} draft={draftSettings} busy={busy} onChange={changeLayout} />
              : <p className="text-xs text-muted-foreground" data-testid="pdf-workspace-settings">{t("pdfWorkspace.keepSizes")}</p>}
          </DialogHeader>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b p-3">
            <input ref={input} type="file" multiple accept={PDF_WORKSPACE_ACCEPT} className="sr-only" aria-label={t("pdfWorkspace.add")} data-testid="pdf-workspace-input" disabled={editingLocked} onChange={(event) => {
              void addFiles(Array.from(event.target.files ?? []), [...pages, ...deletedPages], settings, true); event.target.value = "";
            }} />
            <Button type="button" size="sm" disabled={editingLocked} onClick={() => input.current?.click()}><Plus />{t("pdfWorkspace.add")}</Button>
            <Button type="button" size="sm" variant="outline" disabled={editingLocked || !pages.length} onClick={() => updatePages((current) => current.map((page) => ({ ...page, included: true })))}>{t("pdfWorkspace.selectAll")}</Button>
            <Button type="button" size="sm" variant="outline" disabled={editingLocked || !pages.length} onClick={() => updatePages((current) => current.map((page) => ({ ...page, included: false })))}>{t("pdfWorkspace.deselectAll")}</Button>
            <Button type="button" size="sm" variant="ghost" disabled={editingLocked || pages.length === selected.length} onClick={() => deletePages((page) => !page.included)}><Trash2 />{t("pdfWorkspace.removeExcluded")}</Button>
            {removed && <Button type="button" size="sm" variant="ghost" disabled={editingLocked} onClick={() => { setPages(removed.pages); setDeletedPages(removed.deletedPages); setRemoved(null); }}><Undo2 />{t("pdfWorkspace.undo")}</Button>}
            <span className="ms-auto text-sm text-muted-foreground" aria-live="polite" data-testid="pdf-workspace-count">{t("pdfWorkspace.summary", { selected: selected.length, total: pages.length })}</span>
          </div>
          {files.length > 0 && <details className="shrink-0 border-b px-4 py-2 text-sm">
            <summary className="cursor-pointer font-medium">{t("form.filesList.label")} ({files.length})</summary>
            <ul className="mt-2 max-h-[18dvh] space-y-1 overflow-auto">
              {files.map((file) => <li key={fileKeyOf(file)} className="flex items-center justify-between gap-2">
                <span className="truncate" title={fileKeyOf(file)}>{fileKeyOf(file)}</span>
                <Button type="button" size="sm" variant="ghost" disabled={editingLocked} onClick={() => onRemoveFile(file)}
                  aria-label={`${t("form.filesList.removeButton")} ${fileKeyOf(file)}`} data-testid="pdf-workspace-remove-source">{t("form.filesList.removeButton")}</Button>
              </li>)}
            </ul>
          </details>}
          {error && <div role="alert" className="max-h-28 shrink-0 overflow-auto whitespace-pre-wrap border-b bg-red-500/10 px-5 py-3 text-sm text-red-700 dark:text-red-300">{error}</div>}
          <div className="relative min-h-0 flex-1 overflow-hidden">
            <div ref={sort.scrollRef} aria-busy={editingLocked} className={cn("h-full overflow-auto overscroll-contain p-4", dropActive && "bg-blue-500/10 ring-2 ring-inset ring-blue-500")}>
              {!pages.length ? (
                <button type="button" disabled={editingLocked} onClick={() => input.current?.click()} className="flex h-full min-h-48 w-full flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed p-6 text-center disabled:opacity-50">
                  <FileStack className="h-10 w-10 text-blue-500" /><span className="font-medium">{t("pdfWorkspace.empty")}</span><span className="text-sm text-muted-foreground">{t("pdfWorkspace.formats")}</span>
                </button>
              ) : (
                <div ref={sort.gridRef} className="relative grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                  {pages.map((page, index) => {
                    const number = page.included ? ++outputNumber : null;
                    const label = t("pdfWorkspace.pageLabel", { name: page.file.name, page: page.page + 1 });
                    return (
                      <article key={page.id} data-page-id={page.id} data-testid="pdf-workspace-page" data-included={page.included}
                        onPointerDown={(event) => sort.onPointerDown(event, page.id)} onTouchStart={(event) => sort.onTouchStart(event, page.id)} onDragStart={(event) => event.preventDefault()}
                        className={cn("min-w-0 select-none rounded-lg border bg-card p-2 transition-[border-color,box-shadow]", !editingLocked && "cursor-grab active:cursor-grabbing", page.included ? "border-blue-500/60" : "border-dashed border-muted-foreground/40", sort.dragged === page.id && "opacity-20 ring-2 ring-blue-500/50")}>
                        <div className="mb-2 flex items-center justify-between gap-1">
                          <label className="flex min-w-0 cursor-pointer items-center gap-2 text-xs font-medium">
                            <input type="checkbox" checked={page.included} disabled={editingLocked} onChange={() => updatePages((current) => current.map((item) => item.id === page.id ? { ...item, included: !item.included } : item))} aria-label={t("pdfWorkspace.include", { name: label })} className="h-4 w-4 accent-blue-600" />
                            <span>{number ? t("pdfWorkspace.outputPage", { page: number }) : t("pdfWorkspace.excluded")}</span>
                          </label>
                          <GripVertical className="h-4 w-4 shrink-0 cursor-grab text-muted-foreground" aria-hidden="true" />
                        </div>
                        <div data-testid="pdf-workspace-thumbnail" className="relative flex aspect-[3/4] w-full items-center justify-center overflow-hidden rounded bg-slate-100">
                          {/* Previews come from the local API, not the Next image optimizer. */}
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={page.preview} alt={label} draggable={false} loading="lazy" className={cn("pointer-events-none h-full w-full object-contain p-2 transition-transform motion-reduce:transition-none", !page.included && "opacity-40")} style={{ transform: `rotate(${page.rotation}deg)`, scale: page.rotation % 180 ? "0.72" : "1" }} />
                          <div className="absolute bottom-2 right-2 flex gap-1">
                            <Button type="button" size="icon" variant="outline" disabled={editingLocked} className="h-9 w-9 border-slate-300 bg-white text-slate-700 shadow-sm hover:bg-slate-50" aria-label={t("pdfWorkspace.preview", { name: label })} title={t("pdfWorkspace.preview", { name: label })} onClick={(event) => { zoomTrigger.current = event.currentTarget; setZoom(page); }}><ZoomIn /></Button>
                            <Button type="button" size="icon" variant="outline" disabled={editingLocked} className="h-9 w-9 border-red-200 bg-white text-red-600 shadow-sm hover:bg-red-50 hover:text-red-700" aria-label={t("crop.fit.layers.remove", { name: label })} title={t("crop.fit.layers.remove", { name: label })} onClick={() => deletePages((item) => item.id === page.id)}><Trash2 /></Button>
                          </div>
                        </div>
                        <p className="mt-2 truncate text-xs font-medium" title={page.file.name}>{page.file.name}</p>
                        <p className="text-xs text-muted-foreground">{t("pdfWorkspace.sourcePage", { page: page.page + 1 })}</p>
                        <div className="mt-2 flex justify-between gap-1">
                          <Button type="button" size="icon" variant="ghost" className="h-8 w-8" disabled={editingLocked || index === 0} aria-label={t("pdfWorkspace.moveEarlier", { name: label })} onClick={() => updatePages((current) => movePdfPage(current, page.id, current[index - 1].id))}><ArrowLeft /></Button>
                          <Button type="button" size="icon" variant="ghost" className="h-8 w-8" disabled={editingLocked} aria-label={t("pdfWorkspace.rotate", { name: label })} onClick={() => updatePages((current) => current.map((item) => item.id === page.id ? { ...item, rotation: (item.rotation + 90) % 360 } : item))}><RotateCw /></Button>
                          <Button type="button" size="icon" variant="ghost" className="h-8 w-8" disabled={editingLocked || index === pages.length - 1} aria-label={t("pdfWorkspace.moveLater", { name: label })} onClick={() => updatePages((current) => movePdfPage(current, page.id, current[index + 1].id))}><ArrowRight /></Button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
            {editingLocked && (
              <div className="absolute inset-0 z-10 grid place-items-center bg-background/70 px-4 backdrop-blur-[1px]">
                <p role="status" data-testid="pdf-preview-loading" className="flex max-w-full items-center gap-2 rounded-lg border bg-background px-4 py-3 text-sm font-medium text-foreground shadow-md">
                  <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" />
                  <span className="min-w-0 break-words">{progress || t("pdfWorkspace.refreshPreview")}</span>
                </p>
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-3 border-t p-4">
            <div className="flex w-full flex-wrap items-center gap-2 text-sm">
              <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={ocr} disabled={editingLocked || !ocrStatus?.available} onChange={(event) => setOcr(event.target.checked)} className="h-4 w-4 accent-blue-600" />{t("pdfWorkspace.ocr")}</label>
              <Button type="button" variant="ghost" size="sm" className="ms-auto" disabled={editingLocked || !pages.length} onClick={onClearSelection}>{t("pdfWorkspace.clear")}</Button>
              {ocr && <div className="w-full sm:w-auto sm:min-w-56">
                <PdfSelect label={t("pdfWorkspace.ocrLanguage")} value={ocrLanguage} disabled={editingLocked || !ocrStatus?.available}
                  onChange={setOcrLanguage} options={[
                    { value: "auto", label: t("pdfWorkspace.ocrAuto") },
                    ...(ocrStatus?.languages ?? []).map((code) => ({ value: code, label: languageName(code) })),
                  ]} />
              </div>}
              {files.some((file) => /\.pdf$/i.test(file.name)) && <p className="w-full text-xs text-muted-foreground">{t("pdfWorkspace.previousOcr")}</p>}
              {ocrStatus && !ocrStatus.available && <span className="w-full text-xs text-muted-foreground">{t("pdfWorkspace.ocrUnavailable")}</span>}
            </div>
            <div className="ms-auto flex w-full items-center justify-end gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none"><label htmlFor="pdf-workspace-filename" className="sr-only">{t("pdfWorkspace.filename")}</label>
              <Input id="pdf-workspace-filename" value={filename} disabled={editingLocked} onChange={(event) => setFilename(event.target.value)} className="min-w-0 sm:w-44" aria-label={t("pdfWorkspace.filename")} /><span className="shrink-0 text-sm text-muted-foreground">.pdf</span></div>
              <Button type="button" className="min-w-0 px-2 sm:px-4" disabled={editingLocked || !validLayout || !pages.length} onClick={closeWorkspace} data-testid="pdf-workspace-save"><Check /><span className="truncate">{t("pdfWorkspace.saveSelection")}</span></Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <PdfDocumentPreview pages={pages} initialPage={open && !editingLocked ? zoom : null} settings={settings} onChange={updatePages} onClose={() => setZoom(null)} returnFocus={() => zoomTrigger.current?.focus()} />
    </>
  );
}
