import { PdfSelect } from "./PdfSelect";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { PDF_QUALITY_OPTIONS } from "@/lib/pdfQuality";
import type { PdfWorkspaceSettings } from "@/lib/pdfWorkspace";

const presets = {
  original: "original",
  "a4-auto": "a4Auto",
  "a4-portrait": "a4Portrait",
  "a4-landscape": "a4Landscape",
  "letter-auto": "letterAuto",
  "letter-portrait": "letterPortrait",
  "letter-landscape": "letterLandscape",
  "mobile-portrait": "mobilePortrait",
  "mobile-landscape": "mobileLandscape",
} as Record<string, string>;

interface Props {
  settings: PdfWorkspaceSettings;
  draft: PdfWorkspaceSettings;
  busy: boolean;
  onChange: (settings: PdfWorkspaceSettings) => void;
  onApply: () => void;
}

export function PdfLayoutSettings({ settings, draft, busy, onChange, onApply }: Props) {
  const { t } = useTranslation();
  const paper = (preset: string) => t(`form.pdfPreset.options.${presets[preset]}`);
  const quality = (value: string) => t(`form.pdfQuality.options.${value}`);
  const scale = (value: string) => t(`form.pdfScale.options.${value}`);
  const margin = Number(draft.pdf_margin_mm || 10);
  const presetActive = draft.pdf_preset !== "original";
  const summary = [paper(settings.pdf_preset), quality(settings.pdf_quality)];
  if (settings.pdf_preset !== "original") {
    summary.push(`${settings.pdf_margin_mm || "10"} mm`, scale(settings.pdf_paginate ? "fit" : settings.pdf_scale));
    if (settings.pdf_paginate) summary.push(t("form.pdfPaginate.label"));
  }

  return (
    <details className="text-sm">
      <summary className="cursor-pointer">
        <span className="font-medium">{t("pdfWorkspace.usingSettings")}</span>
        <span className="ms-2 text-xs text-muted-foreground" data-testid="pdf-workspace-settings">{summary.join(" · ")}</span>
      </summary>
      <fieldset disabled={busy} className="mt-2 grid max-h-[24dvh] grid-cols-2 items-end gap-2 overflow-auto rounded-md border p-2 sm:grid-cols-3 lg:grid-cols-6">
        <div className="grid min-w-0 gap-1">
          <label htmlFor="workspace-preset">{t("form.pdfPreset.label")}</label>
          <PdfSelect id="workspace-preset" testId="pdf-workspace-preset" label={t("form.pdfPreset.label")}
            value={draft.pdf_preset} disabled={busy}
            onChange={(next) => onChange({ ...draft, pdf_preset: next })}
            options={Object.keys(presets).map((value) => ({ value, label: paper(value) }))} />
        </div>
        <div className="grid min-w-0 gap-1">
          <label htmlFor="workspace-quality">{t("form.pdfQuality.label")}</label>
          <PdfSelect id="workspace-quality" label={t("form.pdfQuality.label")}
            value={draft.pdf_quality} disabled={busy}
            onChange={(next) => onChange({ ...draft, pdf_quality: next })}
            options={PDF_QUALITY_OPTIONS.map((value) => ({ value, label: quality(value) }))} />
        </div>
        {presetActive && <>
          <label className="grid gap-1">
            {t("form.pdfMargin.label")} (mm)
            <input type="number" min={0} max={20} value={draft.pdf_margin_mm} placeholder="10"
              className="h-8 w-full rounded border bg-background px-2"
              onChange={(event) => onChange({ ...draft, pdf_margin_mm: event.target.value })} />
          </label>
          <div className="grid min-w-0 gap-1">
            <label htmlFor="workspace-scale">{t("form.pdfScale.label")}</label>
            <PdfSelect id="workspace-scale" label={t("form.pdfScale.label")}
              value={draft.pdf_paginate ? "fit" : draft.pdf_scale} disabled={busy || draft.pdf_paginate}
              onChange={(next) => onChange({ ...draft, pdf_scale: next })}
              options={["fit", "fill"].map((value) => ({ value, label: scale(value) }))} />
          </div>
          <label className="flex items-center gap-2 self-center">
            <input type="checkbox" checked={draft.pdf_paginate} onChange={(event) => onChange({ ...draft, pdf_paginate: event.target.checked })} />
            {t("form.pdfPaginate.label")}
          </label>
        </>}
        <Button type="button" size="sm" variant="outline" data-testid="pdf-workspace-refresh"
          disabled={JSON.stringify(settings) === JSON.stringify(draft) || (presetActive && (margin < 0 || margin > 20))}
          onClick={onApply}>{t("pdfWorkspace.refreshPreview")}</Button>
      </fieldset>
    </details>
  );
}
