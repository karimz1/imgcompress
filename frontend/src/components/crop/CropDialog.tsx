"use client";

import React, { useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { autoFitFile, CropConfig, isCropUnsupportedFile } from "@/lib/crop";
import { InputFileBadge } from "@/components/InputFileBadge";
import { inputFileKind } from "@/lib/inputFileKind";
import type { FitOutput } from "@/lib/fitToSize";
import { BrandLogo } from "@/components/BrandLogo";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import CropWidget, { CropWidgetHandle } from "@/components/CropWidget";

interface CropDialogProps {
  files: File[];
  crops: Record<string, CropConfig>;
  openFileName: string | null;
  setOpenFileName: (name: string | null) => void;
  setCropForFile: (name: string, crop: CropConfig | null) => void;
  confirmRemoveFor: string | null;
  setConfirmRemoveFor: (name: string | null) => void;
  onReportError?: (payload: { message: string; details?: string }) => void;
  isDarkTheme: boolean;
  disableLogo?: boolean;
  fitAvailable: boolean;
  cropUnsupportedExtensions: string[];
}

export const CropDialog: React.FC<CropDialogProps> = ({
  files,
  crops,
  openFileName,
  setOpenFileName,
  setCropForFile,
  confirmRemoveFor,
  setConfirmRemoveFor,
  onReportError,
  isDarkTheme,
  disableLogo = false,
  fitAvailable,
  cropUnsupportedExtensions,
}) => {
  const { t } = useTranslation();
  const widgetRef = useRef<CropWidgetHandle | null>(null);

  const openFile = useMemo(
    () => (openFileName ? files.find((f) => f.name === openFileName) : null),
    [openFileName, files]
  );

  const closeEditor = () => setOpenFileName(null);
  const canFitAll = files.length > 1 && !files.some((file) =>
    isCropUnsupportedFile(file, cropUnsupportedExtensions)
  );
  const savedCrop = openFile ? crops[openFile.name] : undefined;
  const initialCrop = savedCrop
    ? { ...savedCrop, fit: fitAvailable ? savedCrop.fit : undefined }
    : null;

  const applyFitToAll = async (fit: FitOutput, signal: AbortSignal) => {
    const prepared: { name: string; crop: CropConfig }[] = [];
    for (const file of files) {
      if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
      prepared.push({ name: file.name, crop: await autoFitFile(file, fit, signal) });
    }
    if (signal.aborted) return;
    // A failure leaves all existing edits intact.
    prepared.forEach(({ name, crop }) => setCropForFile(name, crop));
    closeEditor();
  };

  const confirmRemove = () => {
    if (!confirmRemoveFor) return;
    const removed = confirmRemoveFor;
    setCropForFile(removed, null);
    if (openFile?.name === removed) {
      closeEditor();
      return;
    }
    setConfirmRemoveFor(null);
  };

  const cropDialogContentClass = isDarkTheme
    ? "border-white/10 bg-gradient-to-br from-slate-950/95 via-slate-900/92 to-slate-950/95 text-gray-100 shadow-[0_36px_90px_rgba(15,23,42,0.7)]"
    : "border-slate-200 bg-gradient-to-br from-slate-50/95 via-white/92 to-slate-100/95 text-slate-900 shadow-[0_24px_60px_rgba(15,23,42,0.16)]";

  const cropDialog = openFile ? (
    <Dialog
      open={!!openFile}
      onOpenChange={(open) => {
        if (!open) widgetRef.current?.requestClose();
      }}
    >
      <DialogContent
        className={cn(
          "max-w-[95vw] w-[95vw] sm:max-w-[92vw] lg:w-[min(96vw,1800px)] lg:max-w-[min(96vw,1800px)] h-[92vh] max-h-[92vh] lg:h-[94vh] lg:max-h-[94vh] p-3 sm:p-4 flex flex-col gap-3 overflow-hidden border data-[state=open]:slide-in-from-left-0 data-[state=open]:slide-in-from-top-0 data-[state=closed]:slide-out-to-left-0 data-[state=closed]:slide-out-to-top-0 origin-center",
          cropDialogContentClass
        )}
        data-testid="crop-dialog"
        onInteractOutside={(event) => {
          // Radix Dialog >= 1.3 reports the pointerdown on the "remove saved crop"
          // confirmation only after that confirmation has closed, so closing it with
          // "Keep crop" would otherwise dismiss the editor as well.
          const target = (event.detail.originalEvent.target as Element | null) ?? null;
          if (target?.closest('[data-testid="crop-remove-confirm-dialog"]')) {
            event.preventDefault();
          }
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          // Let open file details handle Escape before closing the editor.
          if (document.querySelector('[data-file-kind-details][data-state$="open"]')) {
            event.preventDefault();
          }
          // With a layer selected on the stage, Escape only deselects it.
          const stage = document.querySelector('[data-fit-stage][data-has-selection="true"]');
          if (stage?.contains(document.activeElement)) event.preventDefault();
        }}
      >
        <DialogHeader className="shrink-0">
          <div className="flex items-center gap-3 pr-12">
            {!disableLogo && (
              <BrandLogo
                variant="face"
                alt=""
                width={44}
                height={36}
                style={{ width: "auto", height: "auto" }}
                className="h-9 w-auto max-w-14 object-contain shrink-0 drop-shadow-sm"
              />
            )}
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <DialogTitle className="min-w-0 text-sm font-medium leading-tight truncate">
                  {!disableLogo && (
                    <>
                      <span className="opacity-70">imgcompress</span>
                      <span className="opacity-40 px-1.5">·</span>
                    </>
                  )}
                  <span>{t("crop.editorTitle")}</span>
                  <span className="opacity-40 px-1.5">·</span>
                  <span className="opacity-90">{openFile.name}</span>
                </DialogTitle>
                {inputFileKind(openFile.name) !== "image" && (
                  <span className="shrink-0" data-testid="crop-file-info">
                    <InputFileBadge filename={openFile.name} />
                  </span>
                )}
              </div>
              <DialogDescription className="sr-only">
                {t("crop.editorDescription")}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <CropWidget
          key={openFile.name}
          ref={widgetRef}
          file={openFile}
          initialCrop={initialCrop}
          isDarkTheme={isDarkTheme}
          onSave={(cfg) => {
            setCropForFile(openFile.name, cfg);
            closeEditor();
          }}
          onClose={closeEditor}
          onClearCrop={() => setConfirmRemoveFor(openFile.name)}
          onReportError={onReportError}
          disableLogo={disableLogo}
          fitAvailable={fitAvailable}
          onApplyFitToAll={canFitAll ? applyFitToAll : undefined}
        />
      </DialogContent>
    </Dialog>
  ) : null;

  const removeConfirmDialog = confirmRemoveFor ? (
    <AlertDialog
      open={!!confirmRemoveFor}
      onOpenChange={(open) => {
        if (!open) setConfirmRemoveFor(null);
      }}
    >
      <AlertDialogContent data-testid="crop-remove-confirm-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("crop.removeDialog.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("crop.removeDialog.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid="crop-remove-cancel-btn">
            {t("crop.removeDialog.keepCrop")}
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={confirmRemove}
            className="bg-red-600 text-white hover:bg-red-700 focus:ring-red-600"
            data-testid="crop-remove-confirm-btn"
          >
            {t("crop.removeDialog.removeCrop")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ) : null;

  return (
    <>
      {cropDialog}
      {removeConfirmDialog}
    </>
  );
};
