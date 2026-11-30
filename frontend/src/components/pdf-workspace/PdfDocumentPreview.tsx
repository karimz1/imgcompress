"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, ArrowLeftRight, Loader2, Maximize, Minus, Plus, RotateCw } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { usePdfPageSort } from "./usePdfPageSort";
import { cn } from "@/lib/utils";
import { pdfPageDimensions, pdfPageSizeLabel, previewPdfSource, type PdfWorkspaceSettings, type WorkspacePage } from "@/lib/pdfWorkspace";

interface Props {
  pages: WorkspacePage[];
  initialPage: WorkspacePage | null;
  settings: PdfWorkspaceSettings;
  onChange: (update: (pages: WorkspacePage[]) => WorkspacePage[]) => void;
  onClose: () => void;
  returnFocus: () => void;
}

const DETAIL_CACHE_LIMIT = 96_000_000;

interface DetailCache {
  images: Map<string, string>;
  requests: Map<string, Promise<string>>;
  controller: AbortController;
  full: boolean;
}

function cancelDetails(cache: DetailCache) {
  cache.controller.abort();
  cache.requests.clear();
}

function requestDetail(cache: DetailCache, id: string, file: File, pageIndex: number, settingsKey: string, side: number): Promise<string> {
  const cached = cache.images.get(id);
  if (cached) {
    cache.images.delete(id);
    cache.images.set(id, cached);
    return Promise.resolve(cached);
  }
  const running = cache.requests.get(id);
  if (running) return running;
  if (cache.controller.signal.aborted) cache.controller = new AbortController();
  const signal = cache.controller.signal;
  const request = previewPdfSource(file, signal, pageIndex, JSON.parse(settingsKey), side)
    .then(([result]) => {
      signal.throwIfAborted();
      const raster = result.preview;
      let size = raster.length + [...cache.images.values()].reduce((total, value) => total + value.length, 0);
      if (size > DETAIL_CACHE_LIMIT) cache.full = true;
      if (raster.length <= DETAIL_CACHE_LIMIT) {
        cache.images.set(id, raster);
        for (const [key, value] of cache.images) {
          if (size <= DETAIL_CACHE_LIMIT) break;
          cache.images.delete(key);
          size -= value.length;
        }
      }
      return raster;
    })
    .finally(() => { if (cache.requests.get(id) === request) cache.requests.delete(id); });
  cache.requests.set(id, request);
  return request;
}

export function PdfDocumentPreview({ pages, initialPage, settings, onChange, onClose, returnFocus }: Props) {
  const { t, i18n } = useTranslation();
  const viewport = useRef<HTMLDivElement>(null);
  const [viewportNode, setViewportNode] = useState<HTMLDivElement | null>(null);
  const mountViewport = useCallback((element: HTMLDivElement | null) => { viewport.current = element; setViewportNode(element); }, []);
  const settingsKey = JSON.stringify(settings);
  const hasPages = pages.length > 0;
  const detailCache = useMemo<DetailCache>(() => ({ images: new Map(), requests: new Map(), controller: new AbortController(), full: false }), [hasPages, settingsKey]);
  useEffect(() => () => cancelDetails(detailCache), [detailCache]);
  useEffect(() => {
    if (!initialPage) cancelDetails(detailCache);
  }, [detailCache, initialPage]);

  function closePreview() {
    cancelDetails(detailCache);
    onClose();
  }
  const [settled, setSettled] = useState<{ cache: DetailCache; ids: Set<string> }>();
  const recordDetail = useCallback((id: string) => {
    setSettled((previous) => {
      const ids = previous?.cache === detailCache ? previous.ids : new Set<string>();
      return ids.has(id) ? previous : { cache: detailCache, ids: new Set([...ids, id]) };
    });
  }, [detailCache]);
  const pageElements = useRef(new Map<string, HTMLElement>());
  const [currentId, setCurrentId] = useState("");
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const anchor = useRef("");
  const [pageFilter, setPageFilter] = useState<{ entry: WorkspacePage | null; hideExcluded: boolean } | null>(null);
  const [mode, setMode] = useState<"page" | "width" | "custom">("page");
  const [percent, setPercent] = useState(100);
  const [zoomDraft, setZoomDraft] = useState("100");
  const [pageDraft, setPageDraft] = useState("1");
  const [viewSize, setViewSize] = useState({ width: 800, height: 600 });
  const [panning, setPanning] = useState(false);
  const pan = useRef<{ id: number; x: number; y: number; left: number; top: number; moved: boolean; pageId?: string } | null>(null);
  const suppressPanClick = useRef(false);
  const scrollFrame = useRef(0);
  const zoomFrame = useRef(0);
  // An explicit preview click on an excluded page opens it so it can still be reviewed.
  const hideExcluded = pageFilter?.entry === initialPage ? pageFilter.hideExcluded : initialPage?.included !== false;
  const visiblePages = hideExcluded ? pages.filter((page) => page.included) : pages;
  const isPrepared = ({ id }: WorkspacePage) => detailCache.images.has(id) || (settled?.cache === detailCache && settled.ids.has(id));
  const completed = visiblePages.filter(isPrepared);
  const warming = !!initialPage && !detailCache.full && completed.length < visiblePages.length;
  const nextDetailId = warming ? visiblePages.find((page) => !isPrepared(page))?.id : null;
  useEffect(() => {
    const active = new Set(pages.map(({ id }) => id));
    for (const id of detailCache.images.keys()) if (!active.has(id)) detailCache.images.delete(id);
  }, [detailCache, pages]);
  const visibleIds = new Set(visiblePages.map((page) => page.id));
  const selected = new Set([...marked].filter((id) => visibleIds.has(id)));
  const currentIndex = Math.max(0, visiblePages.findIndex((page) => page.id === currentId));
  const currentPage = visiblePages[currentIndex];
  const dimensions = initialPage ? pdfPageDimensions(initialPage) : { width: 595, height: 842 };
  // Fit stays stable while scrolling through mixed paper sizes.
  const zoom = Math.max(0.1, Math.min(4, mode === "custom" ? percent / 100 : Math.min(
    (viewSize.width - 48) / (dimensions.width * 4 / 3),
    mode === "page" ? (viewSize.height - 90) / (dimensions.height * 4 / 3) : Infinity,
  )));
  const displayedZoom = Math.round(zoom * 100);
  const sort = usePdfPageSort(pages, onChange, !initialPage, selected);

  useEffect(() => {
    if (!initialPage) { setPageFilter(null); return; }
    setCurrentId(initialPage.id); setMarked(new Set([initialPage.id]));
    anchor.current = initialPage.id;
    setMode("page");
  }, [initialPage]);
  useEffect(() => { if (mode !== "custom") setZoomDraft(String(displayedZoom)); }, [displayedZoom, mode]);
  useEffect(() => setPageDraft(String(currentIndex + 1)), [currentIndex]);
  useEffect(() => {
    if (!initialPage || !viewportNode) return;
    const element = viewportNode;
    const observer = new ResizeObserver(() => setViewSize({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    setViewSize({ width: element.clientWidth, height: element.clientHeight });
    return () => observer.disconnect();
  }, [initialPage, viewportNode]);
  useEffect(() => () => { cancelAnimationFrame(scrollFrame.current); cancelAnimationFrame(zoomFrame.current); }, []);
  useLayoutEffect(() => {
    const element = initialPage && pageElements.current.get(initialPage.id);
    if (element && viewport.current) viewport.current.scrollTop = element.offsetTop;
  }, [initialPage, viewportNode, viewSize.width, viewSize.height]);

  function goTo(index: number) {
    const target = Math.max(0, Math.min(visiblePages.length - 1, Number.isFinite(index) ? index : 0));
    const page = visiblePages[target];
    const element = page && pageElements.current.get(page.id);
    if (!element || !viewport.current) return;
    setCurrentId(page.id); setPageDraft(String(target + 1));
    viewport.current.scrollTo({ top: element.offsetTop, behavior: "instant" });
  }

  function markPage(id: string, shift = false, additive = false) {
    const start = visiblePages.findIndex((page) => page.id === anchor.current);
    const end = visiblePages.findIndex((page) => page.id === id);
    if (shift && start >= 0 && end >= 0) {
      const range = visiblePages.slice(Math.min(start, end), Math.max(start, end) + 1).map((page) => page.id);
      setMarked(new Set(additive ? [...selected, ...range] : range));
    } else {
      setMarked((previous) => {
        if (!additive) return new Set([id]);
        const next = new Set(previous);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
      });
      anchor.current = id;
    }
  }

  function toggleIncluded(ids: ReadonlySet<string>) {
    const include = !pages.filter((page) => ids.has(page.id)).every((page) => page.included);
    onChange((items) => items.map((page) => ids.has(page.id) ? { ...page, included: include } : page));
  }

  function changeZoom(value: number, point?: { x: number; y: number }) {
    const next = Math.round(Math.max(10, Math.min(400, Number.isFinite(value) ? value : 100)));
    if (next === displayedZoom) { setZoomDraft(String(next)); return; }
    const scroller = viewport.current;
    const element = currentPage && pageElements.current.get(currentPage.id);
    const position = point ?? { x: (scroller?.clientWidth ?? 0) / 2, y: (scroller?.clientHeight ?? 0) / 2 };
    const relativeX = (scroller?.scrollLeft ?? 0) + position.x - (element?.offsetLeft ?? 0);
    const relativeY = (scroller?.scrollTop ?? 0) + position.y - (element?.offsetTop ?? 0);
    const ratio = next / (zoom * 100);
    setMode("custom"); setPercent(next); setZoomDraft(String(Math.round(next)));
    cancelAnimationFrame(zoomFrame.current);
    zoomFrame.current = requestAnimationFrame(() => {
      if (!scroller || !element) return;
      scroller.scrollLeft = element.offsetLeft + relativeX * ratio - position.x;
      scroller.scrollTop = element.offsetTop + relativeY * ratio - position.y;
    });
  }
  const wheelZoom = useRef(changeZoom);
  wheelZoom.current = changeZoom;
  const zoomValue = useRef(displayedZoom);
  zoomValue.current = displayedZoom;
  useEffect(() => {
    const element = viewportNode;
    if (!element || !initialPage) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      wheelZoom.current(zoomValue.current * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.003), { x: event.clientX - rect.left, y: event.clientY - rect.top });
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [initialPage, viewportNode]);

  function shortcuts(event: React.KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (target.closest("input:not([type=checkbox]):not([type=radio]),textarea,select,[contenteditable=true]") || event.altKey) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault(); setMarked(new Set(visiblePages.map((page) => page.id))); return;
    }
    // Checkboxes retain their native Space behavior; Ctrl/Cmd+A still marks pages.
    if (target.closest("input")) return;
    const button = (event.target as HTMLElement).closest("button");
    if (event.code === "Space" && (!button || button.hasAttribute("data-pdf-sort-surface"))) {
      event.preventDefault(); if (!event.repeat && selected.size) toggleIncluded(selected); return;
    }
    if (["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(event.key) && !button) {
      event.preventDefault();
      const next = Math.max(0, Math.min(visiblePages.length - 1, currentIndex + (["ArrowDown", "PageDown"].includes(event.key) ? 1 : -1)));
      if (visiblePages[next]) markPage(visiblePages[next].id, event.shiftKey, event.ctrlKey || event.metaKey);
      goTo(next);
    }
  }

  const includeLabel = (page: WorkspacePage) => t("pdfWorkspace.include", { name: t("pdfWorkspace.pageLabel", { name: page.file.name, page: page.page + 1 }) });
  return <Dialog open={!!initialPage} onOpenChange={(open) => { if (!open) closePreview(); }}>
    <DialogContent className="left-0 top-0 flex h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 p-0 sm:rounded-none dark:bg-blue-950 [&>[data-testid=dialog-close]]:z-30" data-testid="pdf-document-preview" onKeyDown={warming ? undefined : shortcuts} onEscapeKeyDown={(event) => { event.preventDefault(); event.stopPropagation(); if (!sort.isDragging()) closePreview(); }} onCloseAutoFocus={(event) => { event.preventDefault(); returnFocus(); }}>
      <DialogHeader className="relative z-20 shrink-0 border-b p-3 pe-28 text-start dark:border-blue-900">
        <div className="absolute end-12 top-2"><ThemeToggle /></div>
        <DialogTitle className="truncate">{currentPage?.file.name ?? initialPage?.file.name}</DialogTitle>
        <DialogDescription>{t("pdfWorkspace.pageOf", { page: visiblePages.length ? currentIndex + 1 : 0, total: visiblePages.length })}{currentPage ? ` · ${pdfPageSizeLabel(currentPage, i18n.language)}` : ""}</DialogDescription>
      </DialogHeader>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b p-2" data-testid="pdf-preview-toolbar" inert={warming}>
        <div className="flex items-center gap-1">
          <Button type="button" size="icon" variant="ghost" className="h-9 w-9" disabled={!visiblePages.length || currentIndex === 0} aria-label={t("pdfWorkspace.previousPage")} onClick={() => goTo(currentIndex - 1)}><ArrowLeft /></Button>
          <Input type="number" min={1} max={visiblePages.length} disabled={!visiblePages.length} className="h-9 w-16 text-center" aria-label={t("pdfWorkspace.goToPage")} value={visiblePages.length ? pageDraft : "0"} onChange={(event) => setPageDraft(event.target.value)} onBlur={() => { if (Number(pageDraft) !== currentIndex + 1) goTo(Number(pageDraft) - 1 || 0); }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); goTo(Number(pageDraft) - 1 || 0); } }} />
          <span className="text-sm">/ {visiblePages.length}</span>
          <Button type="button" size="icon" variant="ghost" className="h-9 w-9" disabled={!visiblePages.length || currentIndex === visiblePages.length - 1} aria-label={t("pdfWorkspace.nextPage")} onClick={() => goTo(currentIndex + 1)}><ArrowRight /></Button>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-xs"><input type="checkbox" checked={hideExcluded} onChange={(event) => setPageFilter({ entry: initialPage, hideExcluded: event.target.checked })} className="h-4 w-4 accent-blue-600" />{t("pdfWorkspace.hideExcluded")}</label>
        <div className="flex items-center gap-1">
          <Button type="button" size="icon" variant="ghost" className="h-9 w-9" disabled={displayedZoom <= 10} aria-label={t("pdfWorkspace.zoomOut")} onClick={() => changeZoom(displayedZoom - 25)}><Minus /></Button>
          <Input type="number" min={10} max={400} step={25} className="h-9 w-[4.5rem] text-center" aria-label={t("pdfWorkspace.zoom")} value={zoomDraft} onChange={(event) => setZoomDraft(event.target.value)} onBlur={(event) => { if (Number(event.currentTarget.value) !== displayedZoom) changeZoom(Number(event.currentTarget.value)); }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); changeZoom(Number(event.currentTarget.value)); } }} /><span className="text-sm">%</span>
          <Button type="button" size="icon" variant="ghost" className="h-9 w-9" disabled={displayedZoom >= 400} aria-label={t("pdfWorkspace.zoomIn")} onClick={() => changeZoom(displayedZoom + 25)}><Plus /></Button>
          <Button type="button" size="icon" variant="ghost" className="h-9 w-9" disabled={!currentPage}
            aria-label={t("pdfWorkspace.rotate", { name: currentPage?.file.name ?? "" })}
            onClick={() => onChange((items) => items.map((item) => item.id === currentPage?.id
              ? { ...item, rotation: (item.rotation + 90) % 360 } : item))}><RotateCw /></Button>
          <Button type="button" size="icon" variant={mode === "page" ? "secondary" : "ghost"} className="h-9 w-9" aria-label={t("pdfWorkspace.fitPage")} title={t("pdfWorkspace.fitPage")} onClick={() => setMode("page")}><Maximize /></Button>
          <Button type="button" size="icon" variant={mode === "width" ? "secondary" : "ghost"} className="h-9 w-9" aria-label={t("pdfWorkspace.fitWidth")} title={t("pdfWorkspace.fitWidth")} onClick={() => setMode("width")}><ArrowLeftRight /></Button>
        </div>
      </div>
      <div inert={warming} className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1 text-xs">
        <span aria-live="polite" data-testid="pdf-preview-marked">{t("pdfWorkspace.markedPages", { count: selected.size })}</span>
        <Button type="button" size="sm" variant="ghost" disabled={!selected.size} onClick={() => toggleIncluded(selected)}>{t("pdfWorkspace.toggleMarked")}</Button>
        <details className="ms-auto max-w-full text-muted-foreground"><summary className="cursor-pointer py-1">{t("pdfWorkspace.shortcuts")}</summary><p className="max-w-2xl pb-2" data-testid="pdf-preview-shortcuts">{t("pdfWorkspace.shortcutHelp")}</p></details>
      </div>
      <div inert={warming} className="flex min-h-0 flex-1">
        <aside ref={sort.scrollRef} className="hidden w-36 shrink-0 overflow-auto border-e bg-muted/30 p-3 md:block" aria-label={t("pdfWorkspace.pageNavigation")}>
          <div ref={sort.gridRef} className="relative space-y-3" onClickCapture={sort.onClickCapture}>
            {visiblePages.map((page, index) => <div key={page.id} data-page-id={page.id} onPointerDown={(event) => sort.onPointerDown(event, page.id)} onTouchStart={(event) => sort.onTouchStart(event, page.id)} onDragStart={(event) => event.preventDefault()} className={cn("relative select-none rounded border text-xs", selected.has(page.id) ? "border-blue-500 bg-blue-500/10 ring-1 ring-blue-500" : "border-transparent hover:border-muted-foreground", sort.dragged === page.id && "opacity-20")} data-testid="pdf-preview-thumbnail" data-marked={selected.has(page.id)}>
              <input type="checkbox" checked={page.included} onChange={() => toggleIncluded(new Set([page.id]))} aria-label={includeLabel(page)} className="absolute start-2 top-2 z-10 h-4 w-4 accent-blue-600" />
              <button type="button" data-pdf-sort-surface aria-pressed={selected.has(page.id)} onClick={(event) => { markPage(page.id, event.shiftKey, event.ctrlKey || event.metaKey); goTo(index); }} aria-current={page.id === currentPage?.id ? "page" : undefined} aria-label={t("pdfWorkspace.outputPage", { page: index + 1 })} className="block w-full cursor-grab rounded px-2 pb-2 pt-6 focus-visible:outline-2 focus-visible:outline-blue-500 active:cursor-grabbing">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={page.preview} alt="" draggable={false} loading="lazy" className={cn("pointer-events-none mx-auto h-24 w-full object-contain", !page.included && "opacity-40")} style={{ transform: `rotate(${page.rotation}deg)` }} /><span className="mt-1 block">{index + 1}</span>
              </button>
            </div>)}
          </div>
        </aside>
        <div ref={mountViewport} className={cn("min-h-0 min-w-0 flex-1 touch-pan-x touch-pan-y select-none overflow-auto overscroll-contain bg-slate-100 outline-offset-[-2px] dark:bg-slate-950", panning ? "cursor-grabbing" : "cursor-grab")} data-testid="pdf-preview-scroll" onScroll={() => {
          cancelAnimationFrame(scrollFrame.current);
          scrollFrame.current = requestAnimationFrame(() => {
            if (!viewport.current) return;
            const position = viewport.current.scrollTop + viewport.current.clientHeight * 0.3;
            let closest = visiblePages[0]?.id ?? "";
            for (const page of visiblePages) {
              const element = pageElements.current.get(page.id);
              if (element && element.offsetTop <= position) closest = page.id; else break;
            }
            if (viewport.current.scrollTop + viewport.current.clientHeight >= viewport.current.scrollHeight - 2) closest = visiblePages.at(-1)?.id ?? closest;
            setCurrentId(closest);
          });
        }} onPointerDown={(event) => {
          if (event.pointerType === "touch" || event.button !== 0 || (event.target as HTMLElement).closest("button,input,label")) return;
          const element = event.currentTarget;
          element.focus({ preventScroll: true });
          pan.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop, moved: false, pageId: (event.target as HTMLElement).closest<HTMLElement>("[data-preview-page]")?.dataset.previewPage };
          element.setPointerCapture(event.pointerId);
        }} onPointerMove={(event) => {
          const start = pan.current;
          if (!start || start.id !== event.pointerId) return;
          const dx = event.clientX - start.x, dy = event.clientY - start.y;
          if (Math.hypot(dx, dy) > 4) { start.moved = true; setPanning(true); }
          if (start.moved) { event.currentTarget.scrollLeft = start.left - dx; event.currentTarget.scrollTop = start.top - dy; }
        }} onPointerUp={(event) => {
          const start = pan.current;
          if (!start) return;
          suppressPanClick.current = true;
          if (!start.moved && start.pageId) markPage(start.pageId, event.shiftKey, event.ctrlKey || event.metaKey);
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          pan.current = null; setPanning(false);
          window.setTimeout(() => { suppressPanClick.current = false; }, 0);
        }} onLostPointerCapture={() => { pan.current = null; setPanning(false); }} onPointerCancel={() => { pan.current = null; setPanning(false); }} onClick={(event) => {
          if (suppressPanClick.current || (event.target as HTMLElement).closest("input,label,button")) return;
          const id = (event.target as HTMLElement).closest<HTMLElement>("[data-preview-page]")?.dataset.previewPage;
          if (id) markPage(id, event.shiftKey, event.ctrlKey || event.metaKey);
        }} tabIndex={0} aria-label={t("pdfWorkspace.pageNavigation")}>
          {!visiblePages.length && <p className="p-8 text-center text-sm text-muted-foreground">{t("pdfWorkspace.noVisiblePages")}</p>}
          <div className="relative flex min-w-full w-max flex-col items-center gap-6 p-4 sm:p-6">
            {initialPage && visiblePages.map((page, index) => <section key={page.id} ref={(element) => { if (element) pageElements.current.set(page.id, element); else pageElements.current.delete(page.id); }} className="shrink-0" data-testid="pdf-preview-sheet" data-preview-page={page.id} data-marked={selected.has(page.id)}>
              <label className="mb-2 flex max-w-full cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-slate-300"><input type="checkbox" checked={page.included} onChange={() => toggleIncluded(new Set([page.id]))} aria-label={includeLabel(page)} className="h-4 w-4 accent-blue-600" /><span>{t("pdfWorkspace.pageOf", { page: index + 1, total: visiblePages.length })} · <span data-testid="pdf-page-format">{pdfPageSizeLabel(page, i18n.language)}</span>{!page.included ? ` · ${t("pdfWorkspace.excluded")}` : ""}</span></label>
              <PageImage page={page} settings={settings} viewport={viewport} cache={detailCache} preload={nextDetailId === page.id} onSettled={recordDetail} zoom={zoom} marked={selected.has(page.id)} />
            </section>)}
          </div>
        </div>
      </div>
      {warming && <div className="absolute inset-0 z-10 grid place-items-center bg-background/80 px-4 backdrop-blur-sm dark:bg-blue-950/85">
        <p role="status" data-testid="pdf-detail-progress" className="flex items-center gap-3 rounded-lg border bg-background px-4 py-3 text-sm font-medium shadow-lg">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />
          {t("pdfWorkspace.refreshPreview")} <span className="tabular-nums">{completed.length} / {visiblePages.length}</span>
        </p>
      </div>}
    </DialogContent>
  </Dialog>;
}

function PageImage({ page, settings, viewport, cache, preload, onSettled, zoom, marked }: { page: WorkspacePage; settings: PdfWorkspaceSettings; viewport: React.RefObject<HTMLDivElement | null>; cache: DetailCache; preload: boolean; onSettled: (id: string) => void; zoom: number; marked: boolean }) {
  const { t } = useTranslation();
  const element = useRef<HTMLDivElement>(null);
  const [nearby, setNearby] = useState(false);
  const visible = useRef(false);
  const shouldLoad = nearby || preload;
  const [preview, setPreview] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const dimensions = pdfPageDimensions(page);
  const width = dimensions.width * 4 / 3 * zoom;
  const height = dimensions.height * 4 / 3 * zoom;
  const pixelRatio = useRef(typeof window === "undefined" ? 1 : window.devicePixelRatio || 1).current;
  const requiredSide = Math.min(8192, Math.max(2400, Math.ceil(Math.max(page.width, page.height) * 4 / 3 * 4 * pixelRatio)));
  const { id, file, page: pageIndex } = page;
  const settingsKey = JSON.stringify(settings);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      visible.current = entry.isIntersecting;
      setNearby(entry.isIntersecting);
    }, { root: viewport.current, rootMargin: "300px" });
    if (element.current) observer.observe(element.current);
    return () => observer.disconnect();
  }, [viewport]);
  useEffect(() => {
    if (!shouldLoad) { setPreview(null); setFailed(false); return; }
    let active = true;
    setFailed(false);
    async function renderDetail() {
      try {
        const src = await requestDetail(cache, id, file, pageIndex, settingsKey, requiredSide);
        if (!active) return;
        if (visible.current) {
          const raster = new Image();
          raster.src = src;
          await raster.decode();
        }
        if (!active) return;
        setPreview(src);
        onSettled(id);
      } catch (cause) {
        if (active && !(cause instanceof DOMException && cause.name === "AbortError")) { setFailed(true); onSettled(id); }
      }
    }
    void renderDetail();
    return () => { active = false; };
  }, [cache, shouldLoad, id, file, pageIndex, settingsKey, requiredSide, onSettled]);
  return <div ref={element} style={{ width, height }} className={cn("relative overflow-hidden bg-white shadow-md ring-1 ring-black/10", !page.included && "opacity-50", marked && "ring-2 ring-blue-500")}>
    {preview && nearby ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={preview} alt={t("pdfWorkspace.pageLabel", { name: page.file.name, page: page.page + 1 })} draggable={false} className="pointer-events-none absolute left-1/2 top-1/2 max-w-none" data-testid="pdf-preview-page-image" style={{ width: page.width * 4 / 3 * zoom, height: page.height * 4 / 3 * zoom, transform: `translate(-50%, -50%) rotate(${page.rotation}deg)` }} />
    ) : nearby && (
      <div role={failed ? "alert" : "status"} data-testid="pdf-detail-loading" className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 p-3 text-center text-sm text-slate-700">
        {!failed && <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" />}
        {t(failed ? "pdfWorkspace.failed" : "pdfWorkspace.refreshPreview")}
      </div>
    )}
  </div>;
}
