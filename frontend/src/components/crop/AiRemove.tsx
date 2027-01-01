import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Eraser } from "lucide-react";
import { Button } from "@/components/ui/button";

type Size = { width: number; height: number };
type Props = { file: File; crop: Size & { x: number; y: number }; size: Size };

export function AiRemove({ file, crop, size }: Props) {
  const { t } = useTranslation();
  const active = useRef<AbortController | null>(null);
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
      const response = await fetch("/api/v1/editor/remove", {
        method: "POST", body, signal: controller.signal,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.message || response.statusText);
      }
      const result = await response.blob();
      if (!controller.signal.aborted) setUrl(URL.createObjectURL(result));
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <section className="space-y-2 text-sm" aria-live="polite">
      <p className="text-muted-foreground">
        {t("aiRemove.hint", "Draw a smaller crop around an object. AI Remove fills that area on the original image.")}
      </p>
      {url ? (
        <>
          <a href={url} target="_blank" rel="noreferrer">
            <img src={url} className="w-full rounded-md" alt={t("aiRemove.preview", "Preview full image")} />
          </a>
          <a className="block underline" href={url} download={file.name.replace(/\.[^.]+$/, "-edited.png")}>
            {t("aiRemove.save", "Download edited PNG")}
          </a>
          <Button type="button" variant="outline" onClick={() => setUrl("")}>
            {t("aiRemove.discard", "Discard result")}
          </Button>
        </>
      ) : busy ? (
        <Button type="button" onClick={() => active.current?.abort()}>
          {t("aiRemove.cancel", "Cancel AI Remove")}
        </Button>
      ) : (
        <Button type="button" variant="outline" disabled={full || width < 1 || height < 1} onClick={remove}>
          <Eraser className="size-4" /> {t("aiRemove.title", "AI Remove")}
        </Button>
      )}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  );
}
