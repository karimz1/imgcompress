"use client";

import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, Heart, ArrowUpCircle } from "lucide-react";
import { useVersionCheck } from "@/hooks/useVersionCheck";
import { useBuildInfo } from "@/hooks/useBuildInfo";
import { APP_CONFIG } from "@/lib/config";
import { BuildDetails } from "@/components/BuildDetails";

type PageFooterProps = React.HTMLAttributes<HTMLDivElement> & { checkForUpdates: boolean };

const PageFooter = ({ checkForUpdates, ...props }: PageFooterProps) => {
  const { t } = useTranslation();
  const [connection, setConnection] = useState<{ publicApi: boolean; origin: string } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    fetch("/api/v1/info", { signal: request.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((info) => {
        if (!request.signal.aborted && typeof info?.public_api_enabled === "boolean") {
          setConnection({ publicApi: info.public_api_enabled, origin: window.location.origin });
        }
      })
      .catch(() => {});
    return () => request.abort();
  }, []);

  const buildInfo = useBuildInfo();
  const { currentVersion, latestVersion, updateAvailable } = useVersionCheck(buildInfo?.version, checkForUpdates);
  // The baked-in build wins: an RC knows its own version, the notes may not.
  const installedVersion = buildInfo?.version || currentVersion;

  const links = [
    { href: APP_CONFIG.DOCS_URL, label: t("footer.links.docs") },
    { href: APP_CONFIG.GITHUB_REPO_URL, label: t("footer.links.github") },
    { href: APP_CONFIG.GITHUB_ISSUES_URL, label: t("footer.links.reportBug") },
    { href: APP_CONFIG.AUTHOR_URL, label: t("footer.links.author") },
    { href: APP_CONFIG.SPONSOR_URL, label: t("footer.links.sponsor"), icon: Heart },
  ];

  return (
    <footer className="w-full max-w-3xl mt-16 pt-8 pb-6 text-center border-t border-border/40" {...props}>
      <div className="space-y-4">
        {updateAvailable && latestVersion && (
          <div className="mx-auto max-w-md px-4 py-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-400">
            <div className="flex items-center justify-center gap-2 text-xs font-medium">
              <ArrowUpCircle className="h-4 w-4" />
              <span>
                {t("footer.updateAvailable", { version: latestVersion })} •{" "}
                <a
                  href={APP_CONFIG.DOCS_RELEASE_NOTES_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2 hover:text-amber-600 dark:hover:text-amber-300"
                >
                  {t("footer.whatsNew")}
                </a>
              </span>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs text-foreground/60 dark:text-muted-foreground/80">
          {links.map((link, index) => {
            const Icon = link.icon || ExternalLink;
            return (
              <React.Fragment key={link.href}>
                <a
                  href={link.href}
                  className="inline-flex items-center gap-1.5 hover:text-foreground transition-colors underline-offset-4 hover:underline"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {link.label}
                  <Icon className="h-3 w-3" />
                </a>
                {index < links.length - 1 && (
                  <span className="hidden sm:inline" aria-hidden="true">•</span>
                )}
              </React.Fragment>
            );
          })}
        </div>
        {installedVersion && (
          <div className="text-xs text-foreground/60 dark:text-muted-foreground/80 space-x-2">
            <BuildDetails info={buildInfo} version={installedVersion} />
            <span aria-hidden="true">•</span>
            <a
              href={APP_CONFIG.DOCS_RELEASE_NOTES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-foreground transition-colors underline-offset-4 hover:underline"
            >
              {t("footer.releaseNotes")}
            </a>
          </div>
        )}
        {connection && (
          <details className="text-xs text-foreground/70" data-testid="footer-api-status">
            <summary className="w-fit mx-auto cursor-pointer hover:text-foreground">
              {t(connection.publicApi ? "footer.apiEnabled" : "footer.apiDisabled")}
            </summary>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
              <span className="break-all">{t("footer.instanceOrigin")} <span className="font-mono">{connection.origin}</span></span>
              {connection.publicApi && <a href="/api/v1/docs" className="underline underline-offset-4">{t("footer.localApiDocs")}</a>}
            </div>
          </details>
        )}
      </div>
    </footer>
  );
};

export default PageFooter;
