import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, Eraser, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

type Size = { width: number; height: number };
type Props = { file: File; crop: Size & { x: number; y: number }; size: Size };

const PRESETS = ["logo", "watermark", "text", "object", "person"] as const;
type PresetId = (typeof PRESETS)[number];

const PRESET_DEFAULTS: Record<PresetId, { label: string; hint: string }> = {
  logo: {
    label: "Remove logo",
    hint: "Tight margin for crisp logo edges and drop shadows.",
  },
  watermark: {
    label: "Remove watermark",
    hint: "Native-resolution pass for overlays and long watermark strips.",
  },
  text: {
    label: "Remove text",
    hint: "Minimal margin to keep nearby details sharp.",
  },
  object: {
    label: "Remove object",
    hint: "Balanced margin and smooth edge blend for everyday objects.",
  },
  person: {
    label: "Remove person",
    hint: "Wider margin and context for silhouettes and cast shadows.",
  },
};

export function AiRemove({ file, crop, size }: Props) {
  const { t } = useTranslation();
  const active = useRef<AbortController | null>(null);
  const [preset, setPreset] = useState<PresetId>("logo");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [url, setUrl] = useState("");

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  if (!/\.(png|jpe?g|webp)$/i.test(file.name)) return null;

  const x = Math.max(0, Math.floor(crop.x));
  const y = Math.max(0, Math.floor(crop.y));
  const width = Math.min(size.width, Math.ceil(crop.x + crop.width)) - x;
  const height = Math.min(size.height, Math.ceil(crop.y + crop.height)) - y;
  const full = width === size.width && height === size.height;

  async function remove() {
    if (active.current || busy) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const body = new FormData();
      body.append("file", file);
      for (const [key, value] of Object.entries({ x, y, width, height })) {
        body.append(key, String(value));
      }
      body.append("preset", preset);
      const response = await fetch("/api/v1/editor/remove", {
        method: "POST",
        body,
        signal: controller.signal,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.message || response.statusText);
      }
      const result = await response.blob();
      if (!controller.signal.aborted) {
        setUrl(URL.createObjectURL(result));
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <section
      className="space-y-2.5 text-sm"
      aria-live="polite"
      data-testid="ai-remove-section"
    >
      <p className="text-xs text-muted-foreground">
        {t(
          "aiRemove.hint",
          "Select an area around the object. AI Remove keeps surrounding details intact and fills only the selection.",
        )}
      </p>

      <div className="space-y-1.5">
        <span className="block text-xs font-medium text-foreground">
          {t("aiRemove.presetLabel", "Removal preset")}
        </span>
        <div
          role="radiogroup"
          aria-label={t("aiRemove.presetLabel", "Removal preset")}
          className="flex flex-wrap gap-1.5"
        >
          {PRESETS.map((id) => {
            const selected = preset === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={busy}
                data-testid={`ai-remove-preset-${id}`}
                onClick={() => setPreset(id)}
                className={`rounded-md border px-2 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  selected
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-muted/50 text-foreground hover:bg-muted"
                }`}
              >
                {t(`aiRemove.presets.${id}`, PRESET_DEFAULTS[id].label)}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground" data-testid="ai-remove-preset-hint">
          {t(`aiRemove.presetHints.${preset}`, PRESET_DEFAULTS[preset].hint)}
        </p>
      </div>

      {url ? (
        <div className="space-y-2" data-testid="ai-remove-result">
          <a href={url} target="_blank" rel="noreferrer">
            <img
              src={url}
              className="w-full rounded-md border border-border"
              alt={t("aiRemove.preview", "Preview full image")}
              data-testid="ai-remove-preview"
            />
          </a>
          <div className="flex flex-wrap items-center gap-2">
            <a
              className="inline-flex items-center gap-1.5 text-xs font-medium text-primary underline"
              href={url}
              download={file.name.replace(/\.[^.]+$/, "-edited.png")}
              data-testid="ai-remove-download"
            >
              <Download className="size-3.5" />
              {t("aiRemove.save", "Download edited PNG")}
            </a>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setUrl("")}
              data-testid="ai-remove-discard"
            >
              <RotateCcw className="size-3.5" />
              {t("aiRemove.discard", "Discard result")}
            </Button>
          </div>
        </div>
      ) : busy ? (
        <div className="space-y-2" data-testid="ai-remove-loading" role="status">
          <div className="flex items-start gap-2 rounded-md border border-border bg-muted/40 p-2.5">
            <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-primary" />
            <div className="space-y-0.5">
              <p className="text-xs font-medium text-foreground">
                {t("aiRemove.processing", "Removing selection...")}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  "aiRemove.processingHint",
                  "High-quality processing runs locally on CPU and can take a moment.",
                )}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => active.current?.abort()}
            data-testid="ai-remove-cancel"
          >
            {t("aiRemove.cancel", "Cancel AI Remove")}
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          disabled={full || width < 1 || height < 1 || busy}
          onClick={remove}
          data-testid="ai-remove-run-btn"
        >
          <Eraser className="size-4" />
          {t("aiRemove.title", "AI Remove")}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive" data-testid="ai-remove-error">
          {error}
        </p>
      )}
    </section>
  );
}
