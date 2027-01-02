import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  Badge, Box, Check, CircleAlert, Download, Droplets, Eraser, Eye, Loader2,
  MousePointerSquareDashed, RotateCcw, Type, UserRound, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { Rect } from "@/components/crop/cropConstants";
import styles from "./AiRemove.module.css";

type Size = { width: number; height: number };
const PRESETS = ["logo", "watermark", "text", "object", "person"] as const;
type PresetId = (typeof PRESETS)[number];
const ICONS = { logo: Badge, watermark: Droplets, text: Type, object: Box, person: UserRound };
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export function supportsAiRemove(file: File) {
  return /\.(png|jpe?g|webp)$/i.test(file.name);
}

export function useAiRemove(file: File, size: Size | null) {
  const active = useRef<AbortController | null>(null);
  const [selection, setSelectionState] = useState<Rect | null>(null);
  const [preset, setPresetState] = useState<PresetId>("logo");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [url, setUrl] = useState("");
  const [showOriginal, setShowOriginal] = useState(false);
  const supported = supportsAiRemove(file);

  useEffect(() => {
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [file]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const valid = !!selection && !!size && selection.width >= 1 && selection.height >= 1
    && !(selection.width === size.width && selection.height === size.height);

  function setSelection(next: Rect | null) {
    if (active.current) return;
    setSelectionState(next);
    setUrl("");
    setError("");
    setShowOriginal(false);
  }

  function setPreset(next: PresetId) {
    if (active.current || next === preset) return;
    setPresetState(next);
    setUrl("");
    setError("");
    setShowOriginal(false);
  }

  async function remove() {
    if (active.current || !valid || !selection || !supported) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const body = new FormData();
      body.append("file", file);
      for (const [key, value] of Object.entries(selection)) body.append(key, String(value));
      body.append("preset", preset);
      const response = await fetch("/api/v1/editor/remove", {
        method: "POST", body, signal: controller.signal,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.message || response.statusText || String(response.status));
      }
      const result = await response.blob();
      if (!controller.signal.aborted && active.current === controller) {
        setUrl(URL.createObjectURL(result));
        setShowOriginal(false);
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  function cancel() {
    active.current?.abort();
    active.current = null;
    setBusy(false);
  }

  return {
    file, supported, selection, setSelection, preset, setPreset, busy,
    error, setError, url, setUrl, valid, remove, cancel, showOriginal, setShowOriginal,
  };
}

export type AiRemoveController = ReturnType<typeof useAiRemove>;

export function AiRemove({
  controller: c, size, suffix = "", onDraw,
}: {
  controller: AiRemoveController; size: Size; suffix?: string; onDraw?: () => void;
}) {
  const { t } = useTranslation();
  const id = (name: string) => name + suffix;
  const result = !!c.url;
  const step = !c.valid ? 0 : result ? 3 : c.busy ? 2 : 1;
  const steps = [t("aiRemove.step1"), t("aiRemove.step2"), t("aiRemove.step3")];

  function onPresetKey(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (c.busy) return;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    let next: number;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      next = index + (e.key === "ArrowRight" && rtl ? -1 : 1);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      next = index + (e.key === "ArrowLeft" && rtl ? 1 : -1);
    } else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = PRESETS.length - 1;
    else return;
    e.preventDefault();
    next = (next + PRESETS.length) % PRESETS.length;
    c.setPreset(PRESETS[next]);
    const group = e.currentTarget.parentElement;
    (group?.children[next] as HTMLButtonElement | undefined)?.focus();
  }

  function updateField(field: keyof Rect, raw: string) {
    if (c.busy) return;
    const n = Number.parseInt(raw, 10);
    if (!Number.isFinite(n)) return;
    const current = c.selection ?? {
      x: Math.floor(size.width / 4), y: Math.floor(size.height / 4),
      width: Math.max(1, Math.floor(size.width / 2)), height: Math.max(1, Math.floor(size.height / 2)),
    };
    const next = { ...current, [field]: n };
    next.width = clamp(next.width, 1, size.width);
    next.height = clamp(next.height, 1, size.height);
    next.x = clamp(next.x, 0, size.width - next.width);
    next.y = clamp(next.y, 0, size.height - next.height);
    if (field === "width") next.width = Math.min(clamp(n, 1, size.width), size.width - current.x);
    if (field === "height") next.height = Math.min(clamp(n, 1, size.height), size.height - current.y);
    c.setSelection(next);
  }

  return (
    <section className="min-w-0 space-y-4 text-sm" aria-label={t("aiRemove.title")} data-testid={id("ai-remove-section")}>
      <div className="flex items-start gap-2.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-blue-500/10 text-blue-600 ring-1 ring-inset ring-blue-500/20 dark:text-blue-300">
          <Eraser className="size-[18px]" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold leading-5">{t("aiRemove.title")}</h3>
          <p className="mt-0.5 text-xs leading-relaxed opacity-75">{t("aiRemove.description")}</p>
        </div>
      </div>

      {!c.supported ? (
        <div className="flex gap-2 rounded-lg border border-dashed border-current/20 p-3 text-xs leading-relaxed" data-testid={id("ai-remove-unsupported")}>
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <p>{t("aiRemove.unsupported")}</p>
        </div>
      ) : (
        <>
          <ol className="space-y-2 rounded-lg border border-current/10 bg-current/[0.025] p-3" aria-label={t("aiRemove.howTo")} data-testid={id("ai-remove-steps")}>
            {steps.map((label, index) => {
              const done = index < step;
              const current = index === step;
              return (
                <li key={index} className={cn("flex items-start gap-2 text-xs leading-5", !done && !current && "opacity-70")} aria-current={current ? "step" : undefined}>
                  <span className={cn(
                    "flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold",
                    done ? "bg-blue-500/15 text-blue-700 dark:text-blue-300"
                      : current ? "bg-primary text-primary-foreground" : "bg-current/10",
                  )}>
                    {done ? <Check className="size-3" aria-hidden="true" /> : <span>{index + 1}</span>}
                  </span>
                  <span className={cn("min-w-0", current && "font-medium")}>{label}</span>
                </li>
              );
            })}
          </ol>

          {!c.valid ? (
            <div className="space-y-2 rounded-lg border border-dashed border-blue-500/40 bg-blue-500/5 p-3" role="status" data-testid={id("ai-remove-empty")}>
              <div className="flex items-start gap-2">
                <MousePointerSquareDashed className="mt-0.5 size-4 shrink-0 text-blue-600 dark:text-blue-300" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-medium">{t("aiRemove.emptyTitle")}</p>
                  <p className="mt-0.5 text-xs leading-relaxed opacity-75">
                    {c.selection ? t("aiRemove.fullSelection") : t("aiRemove.emptyHint")}
                  </p>
                </div>
              </div>
              {onDraw && (
                <Button type="button" variant="outline" size="sm" className="w-full" onClick={onDraw} data-testid={id("ai-remove-draw-btn")}>
                  {t("aiRemove.drawOnImage")}
                </Button>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-current/10 px-3 py-2">
              <div className="flex min-w-0 items-center gap-2 text-xs">
                <MousePointerSquareDashed className="size-4 shrink-0 text-blue-600 dark:text-blue-300" aria-hidden="true" />
                <span className="truncate">{t("aiRemove.selection")}</span>
                <span className="whitespace-nowrap tabular-nums opacity-70" dir="ltr">{c.selection!.width} × {c.selection!.height} px</span>
              </div>
              <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0" disabled={c.busy}
                onClick={() => c.setSelection(null)} aria-label={t("aiRemove.clearSelection")} title={t("aiRemove.clearSelection")}
                data-testid={id("ai-remove-clear")}>
                <X aria-hidden="true" />
              </Button>
            </div>
          )}

          <div className="space-y-2">
            <div className="text-xs font-medium">{t("aiRemove.presetLabel")}</div>
            <div role="radiogroup" aria-label={t("aiRemove.presetLabel")} className="grid grid-cols-6 gap-1.5">
              {PRESETS.map((p, index) => {
                const Icon = ICONS[p];
                const selected = c.preset === p;
                return (
                  <button key={p} type="button" role="radio" aria-checked={selected}
                    aria-label={t("aiRemove.presets." + p)}
                    title={t("aiRemove.presets." + p)}
                    tabIndex={selected ? 0 : -1}
                    disabled={c.busy}
                    data-testid={id("ai-remove-preset-" + p)}
                    onClick={() => c.setPreset(p)}
                    onKeyDown={(e) => onPresetKey(e, index)}
                    className={cn(
                      "flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-lg border px-1 py-2 text-center text-xs font-medium leading-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50",
                      index < 3 ? "col-span-2" : "col-span-3 min-h-10 flex-row gap-1.5",
                      selected
                        ? "border-blue-500 bg-blue-500/10 text-blue-700 shadow-sm dark:border-blue-400 dark:text-blue-200"
                        : "border-current/15 bg-background/50 text-foreground hover:border-blue-500/50 hover:bg-current/5",
                    )}>
                    <Icon className="size-4 shrink-0" aria-hidden="true" />
                    <span className="max-w-full break-words">{t("aiRemove.shortPresets." + p)}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs leading-relaxed opacity-75" data-testid={id("ai-remove-preset-hint")}>
              {t("aiRemove.presetHints." + c.preset)}
            </p>
          </div>

          {c.error && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs leading-relaxed text-red-700 dark:text-red-200" data-testid={id("ai-remove-error")}>
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1 break-words">
                <p className="font-semibold">{t("aiRemove.errorTitle")}</p>
                <p className="mt-0.5">{c.error}</p>
                <p className="mt-0.5">{t("aiRemove.errorHint")}</p>
              </div>
            </div>
          )}

          {result ? (
            <div className="space-y-3 rounded-lg border border-current/10 bg-background/60 p-3" data-testid={id("ai-remove-result")}>
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300" role="status">
                <span className="flex size-5 items-center justify-center rounded-full bg-emerald-500/15"><Check className="size-3.5" aria-hidden="true" /></span>
                {t("aiRemove.resultTitle")}
              </div>
              <a href={c.url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-md border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                <img src={c.url} className="max-h-40 w-full object-contain" alt={t("aiRemove.preview")} data-testid={id("ai-remove-preview")} />
              </a>
              <Button asChild className="h-auto min-h-10 w-full whitespace-normal py-2">
                <a href={c.url} download={c.file.name.replace(/\.[^.]+$/, "-edited.png")} data-testid={id("ai-remove-download")}>
                  <Download aria-hidden="true" />{t("aiRemove.save")}
                </a>
              </Button>
              <div className="grid grid-cols-2 gap-2">
                <Button type="button" variant="outline" size="sm" className="h-auto min-h-9 whitespace-normal px-2 py-1.5 text-xs"
                  aria-pressed={c.showOriginal} onClick={() => c.setShowOriginal(!c.showOriginal)} data-testid={id("ai-remove-compare")}>
                  <Eye aria-hidden="true" />{c.showOriginal ? t("aiRemove.showResult") : t("aiRemove.showOriginal")}
                </Button>
                <Button type="button" variant="ghost" size="sm" className="h-auto min-h-9 whitespace-normal px-2 py-1.5 text-xs"
                  onClick={() => { c.setUrl(""); c.setShowOriginal(false); }} data-testid={id("ai-remove-discard")}>
                  <RotateCcw aria-hidden="true" />{t("aiRemove.discard")}
                </Button>
              </div>
            </div>
          ) : c.busy ? (
            <div className="space-y-3 rounded-lg border border-blue-500/25 bg-blue-500/5 p-3" data-testid={id("ai-remove-loading")} role="status" aria-live="polite">
              <div className="flex items-start gap-2.5">
                <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-blue-600 motion-reduce:animate-none dark:text-blue-300" aria-hidden="true" />
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-semibold">{t("aiRemove.processing")}</p>
                  <p className="text-xs leading-relaxed opacity-75">{t("aiRemove.processingHint")}</p>
                </div>
              </div>
              <div className={styles.progress} aria-hidden="true" />
              <div className="grid grid-cols-2 gap-2">
                <Button type="button" disabled className="h-auto min-h-9 whitespace-normal px-2 py-1.5 text-xs" data-testid={id("ai-remove-run-btn")}>
                  {t("aiRemove.action")}
                </Button>
                <Button type="button" variant="outline" className="h-auto min-h-9 whitespace-normal px-2 py-1.5 text-xs" onClick={c.cancel} data-testid={id("ai-remove-cancel")}>
                  <X aria-hidden="true" />{t("aiRemove.cancelShort")}
                </Button>
              </div>
            </div>
          ) : (
            <Button type="button" className="h-auto min-h-10 w-full whitespace-normal py-2 shadow-sm"
              disabled={!c.valid} onClick={() => void c.remove()} data-testid={id("ai-remove-run-btn")}>
              <Eraser aria-hidden="true" />{t("aiRemove.action")}
            </Button>
          )}

          <details className="group rounded-lg border border-current/10 px-3 py-2.5">
            <summary className="cursor-pointer text-xs font-medium opacity-80" data-testid={id("ai-remove-precise-toggle")}>
              {t("aiRemove.precise")}
            </summary>
            <div className="grid grid-cols-2 gap-2 pt-3">
              {(["x", "y", "width", "height"] as const).map((field) => (
                <label key={field} className="min-w-0 space-y-1 text-xs">
                  <span className="block opacity-75">
                    {field === "width" ? t("crop.width") : field === "height" ? t("crop.height") : field.toUpperCase()}
                  </span>
                  <Input type="number" inputMode="numeric" className="h-9" min={field === "x" || field === "y" ? 0 : 1}
                    max={field === "x" || field === "width" ? size.width : size.height}
                    disabled={c.busy} value={c.selection?.[field] ?? ""}
                    onChange={(e) => updateField(field, e.target.value)} data-testid={id("ai-remove-" + field + "-input")} />
                </label>
              ))}
            </div>
          </details>
          <p className="text-[11px] leading-relaxed opacity-70">{t("aiRemove.sourceNote")}</p>
        </>
      )}
    </section>
  );
}

type Drag = {
  pointerId: number;
  mode: "draw" | "move" | "nw" | "ne" | "sw" | "se";
  startX: number;
  startY: number;
  initial: Rect | null;
};

export function AiRemoveCanvas({
  controller: c, size, zoom, spaceDown, isGesturing,
}: {
  controller: AiRemoveController; size: Size; zoom: number; spaceDown: boolean; isGesturing: () => boolean;
}) {
  const { t } = useTranslation();
  const drag = useRef<Drag | null>(null);

  function point(e: PointerEvent<HTMLDivElement>) {
    const target = e.currentTarget;
    const rect = target.getBoundingClientRect();
    return {
      x: clamp(Math.round(((e.clientX - rect.left) / rect.width) * size.width), 0, size.width),
      y: clamp(Math.round(((e.clientY - rect.top) / rect.height) * size.height), 0, size.height),
    };
  }

  function down(e: PointerEvent<HTMLDivElement>) {
    if (spaceDown) return; // Let the editor pan while Space is held.
    e.stopPropagation();
    if (!c.supported || c.busy || isGesturing() || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    const p = point(e);
    const handle = (e.target as HTMLElement).dataset.removeHandle as Drag["mode"] | undefined;
    const insideMove = (e.target as HTMLElement).dataset.removeMove === "true";
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
    drag.current = {
      pointerId: e.pointerId,
      mode: handle ?? (insideMove ? "move" : "draw"),
      startX: p.x, startY: p.y, initial: c.selection,
    };
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    if (isGesturing() || c.busy) {
      drag.current = null;
      return;
    }
    const p = point(e);
    const dx = p.x - d.startX;
    const dy = p.y - d.startY;
    if (d.mode === "draw") {
      const left = Math.min(p.x, d.startX), right = Math.max(p.x, d.startX);
      const top = Math.min(p.y, d.startY), bottom = Math.max(p.y, d.startY);
      if (right > left && bottom > top) c.setSelection({ x: left, y: top, width: right - left, height: bottom - top });
      return;
    }
    if (!d.initial) return;
    const r = d.initial;
    if (d.mode === "move") {
      c.setSelection({ ...r, x: clamp(r.x + dx, 0, size.width - r.width), y: clamp(r.y + dy, 0, size.height - r.height) });
      return;
    }
    let left = r.x, right = r.x + r.width, top = r.y, bottom = r.y + r.height;
    if (d.mode.includes("w")) left = clamp(r.x + dx, 0, size.width);
    else right = clamp(r.x + r.width + dx, 0, size.width);
    if (d.mode.includes("n")) top = clamp(r.y + dy, 0, size.height);
    else bottom = clamp(r.y + r.height + dy, 0, size.height);
    if (left !== right && top !== bottom) {
      c.setSelection({ x: Math.min(left, right), y: Math.min(top, bottom), width: Math.abs(right - left), height: Math.abs(bottom - top) });
    }
  }

  function end(e: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId === e.pointerId) {
      drag.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  function keyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (c.busy || !c.supported) return;
    if (e.key === "Escape" || e.key === "Delete" || e.key === "Backspace") {
      if (c.selection) {
        e.preventDefault();
        e.stopPropagation();
        c.setSelection(null);
      }
      return;
    }
    if ((e.key === "Enter" || e.key === " ") && !c.selection) {
      // Space is reserved by the editor for panning while held.
      if (e.key === "Enter") {
        e.preventDefault();
        c.setSelection({
          x: Math.floor(size.width / 4), y: Math.floor(size.height / 4),
          width: Math.max(1, Math.floor(size.width / 2)), height: Math.max(1, Math.floor(size.height / 2)),
        });
      }
      return;
    }
    const amount = e.shiftKey ? 10 : 1;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-amount, 0], ArrowRight: [amount, 0], ArrowUp: [0, -amount], ArrowDown: [0, amount],
    };
    if (delta[e.key] && c.selection) {
      e.preventDefault();
      e.stopPropagation();
      const [dx, dy] = delta[e.key];
      c.setSelection({
        ...c.selection,
        x: clamp(c.selection.x + dx, 0, size.width - c.selection.width),
        y: clamp(c.selection.y + dy, 0, size.height - c.selection.height),
      });
    }
  }

  const r = c.selection;
  const showingResult = !!c.url && !c.showOriginal;
  return (
    <div
      className={cn("absolute inset-0 outline-none", spaceDown ? "cursor-grab" : c.busy ? "cursor-wait" : c.supported ? "cursor-crosshair" : "cursor-default")}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={keyDown}
      tabIndex={c.supported ? 0 : -1}
      role="group"
      aria-label={t("aiRemove.canvasLabel")}
      data-testid="ai-remove-canvas"
    >
      {showingResult && (
        <img src={c.url} alt={t("aiRemove.preview")} draggable={false} className="pointer-events-none absolute inset-0 h-full w-full" />
      )}
      {r && !showingResult && (
        <div
          className={cn("absolute border-2 border-blue-400 bg-blue-500/20 shadow-[0_0_0_9999px_rgba(0,0,0,0.28)]", c.busy && "border-blue-300")}
          style={{
            left: String((r.x / size.width) * 100) + "%",
            top: String((r.y / size.height) * 100) + "%",
            width: String((r.width / size.width) * 100) + "%",
            height: String((r.height / size.height) * 100) + "%",
          }}
          data-testid="ai-remove-selection"
        >
          <div className={cn("absolute inset-0", !c.busy && !spaceDown && "cursor-move")} data-remove-move="true" />
          {c.busy && (
            <>
              <div className={styles.shimmer} />
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center" data-testid="ai-remove-selection-loading">
                <span className="flex size-8 items-center justify-center rounded-full bg-slate-950/65 text-white shadow-sm">
                  <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                </span>
              </div>
            </>
          )}
          {!c.busy && (["nw", "ne", "sw", "se"] as const).map((corner) => (
            <div key={corner} data-remove-handle={corner}
              className={cn("absolute size-3 rounded-sm border border-white bg-blue-500 shadow-sm",
                corner === "nw" || corner === "se" ? "cursor-nwse-resize" : "cursor-nesw-resize")}
              style={{
                left: corner.includes("w") ? 0 : "100%", top: corner.includes("n") ? 0 : "100%",
                transform: "translate(-50%, -50%) scale(" + String(1 / zoom) + ")",
              }} />
          ))}
        </div>
      )}
    </div>
  );
}
