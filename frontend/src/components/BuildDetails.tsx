"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, ExternalLink, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { type BuildInfo, footerVersion } from "@/lib/build-info";
import { APP_CONFIG } from "@/lib/config";
import { copyText } from "@/lib/copyText";

export function BuildDetails({ info, version }: { info: BuildInfo | null; version: string }) {
  const { t, i18n } = useTranslation();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  const [open, setOpen] = useState(false);
  const [connection, setConnection] = useState<{ publicApi: boolean; origin: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    fetch("/api/v1/info", { signal: request.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((details) => {
        if (!request.signal.aborted && typeof details?.public_api_enabled === "boolean") {
          setConnection({ publicApi: details.public_api_enabled, origin: window.location.origin });
        }
      })
      .catch(() => {});
    return () => request.abort();
  }, [open]);

  if (!info) return <span>{t("footer.version", { version })}</span>;

  const date = new Date(info.builtAt);
  const buildTime = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "long" }).format(date);
  const channel = t(`footer.build.channels.${info.channel}`);
  const commitUrl = info.commit ? `${APP_CONFIG.GITHUB_REPO_URL}/commit/${info.commit}` : null;

  const copyDetails = async () => {
    const lines = [`imgcompress ${version}`, channel, info.builtAt, info.buildId, commitUrl].filter(Boolean);
    setCopyState((await copyText(lines.join("\n"))) ? "copied" : "failed");
  };

  return (
    <Dialog open={open} onOpenChange={(next) => {
      setOpen(next);
      setCopyState("idle");
    }}>
      <DialogTrigger asChild>
        <button
          type="button"
          data-testid="build-details-trigger"
          aria-label={t("footer.build.open")}
          className="inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-md px-1 py-1 text-xs hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span>{t("footer.version", { version: footerVersion(info) })}</span>
          {info.channel === "stable" && (
            <span className="rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">{channel}</span>
          )}
          <Info className="h-3 w-3" aria-hidden="true" />
        </button>
      </DialogTrigger>
      <DialogContent data-testid="build-details-dialog" className="w-[calc(100%_-_2rem)] max-h-[90dvh] max-w-md overflow-y-auto rounded-xl text-left">
        <DialogHeader>
          <DialogTitle>{t("footer.build.title")}</DialogTitle>
          <DialogDescription>{t("footer.build.description")}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 text-sm">
          <span className="font-semibold">v{version}</span>
          <span className="rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">{channel}</span>
        </div>
        <dl className="space-y-4 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">{t("footer.build.built")}</dt>
            <dd className="mt-1">
              <time dateTime={info.builtAt}>{buildTime}</time>
            </dd>
          </div>
          {info.commit && commitUrl && (
            <div>
              <dt className="text-xs text-muted-foreground">{t("footer.build.commit")}</dt>
              <dd className="mt-1">
                <a
                  href={commitUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-mono underline underline-offset-4 hover:text-primary"
                >
                  {info.commit.slice(0, 7)}
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </dd>
            </div>
          )}
          <div>
            <dt className="text-xs text-muted-foreground">{t("footer.build.buildId")}</dt>
            <dd className="mt-1 break-all rounded-lg bg-muted/50 p-3 font-mono text-xs select-all">{info.buildId}</dd>
          </div>
        </dl>
        {connection && (
          <div className="space-y-1 border-t pt-3 text-sm" data-testid="build-api-status">
            <p className="font-medium">{t(connection.publicApi ? "footer.apiEnabled" : "footer.apiDisabled")}</p>
            <p className="break-all text-xs text-muted-foreground">
              {t("footer.instanceOrigin")} <span className="font-mono">{connection.origin}</span>
            </p>
            {connection.publicApi && <a href="/api/v1/docs" className="inline-block text-xs underline underline-offset-4">{t("footer.localApiDocs")}</a>}
          </div>
        )}
        <Button variant="outline" onClick={copyDetails} className="mt-1 gap-2">
          {copyState === "copied" ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
          {t(copyState === "copied" ? "footer.build.copied" : "footer.build.copy")}
        </Button>
        <span role="status" className="sr-only">{copyState === "copied" ? t("footer.build.copied") : ""}</span>
        {copyState === "failed" && <p role="status" className="text-xs text-muted-foreground">{t("footer.build.copyFailed")}</p>}
      </DialogContent>
    </Dialog>
  );
}
