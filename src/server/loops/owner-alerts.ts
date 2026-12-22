import type { OwnerAlertConfig, SiteConfig } from "../../shared/types.js";
import type { MailService } from "../bridges/mail-service.js";
import type { EventsDb } from "../db/events-db.js";

export type OwnerAlertKind = "rollback" | "budget_cap" | "cron_failure" | "mail_hook_failure" | "test";

export interface OwnerAlertInput {
  kind: OwnerAlertKind;
  key: string;
  subject: string;
  body: string;
  bypassCooldown?: boolean;
}

export interface OwnerAlertResult {
  sent: boolean;
  reason?: string;
  mailStatus?: string;
}

export interface OwnerAlertServiceOptions {
  mailService: MailService;
  eventsDb: EventsDb;
  getSiteConfig: () => SiteConfig;
  cooldownMs?: number;
  broadcast?: (event: Record<string, unknown>) => void;
}

export const DEFAULT_OWNER_ALERTS: OwnerAlertConfig = {
  enabled: false,
  email: "",
  onRollback: true,
  onBudgetCap: true,
  onCronFailure: true,
  onMailHookFailure: true
};

export function resolveOwnerAlertConfig(config: SiteConfig): OwnerAlertConfig {
  const raw = config.ownerAlerts;
  return {
    enabled: Boolean(raw?.enabled),
    email: (raw?.email ?? "").trim(),
    onRollback: raw?.onRollback ?? true,
    onBudgetCap: raw?.onBudgetCap ?? true,
    onCronFailure: raw?.onCronFailure ?? true,
    onMailHookFailure: raw?.onMailHookFailure ?? true
  };
}

export class OwnerAlertService {
  private readonly lastSentByKey = new Map<string, number>();
  private readonly cooldownMs: number;

  constructor(private readonly options: OwnerAlertServiceOptions) {
    this.cooldownMs = Math.max(1000, options.cooldownMs ?? 15 * 60 * 1000);
  }

  async notify(input: OwnerAlertInput): Promise<OwnerAlertResult> {
    const config = this.options.getSiteConfig();
    const alerts = resolveOwnerAlertConfig(config);
    const recipient = alerts.email || config.mailTo?.trim() || "";

    if (input.kind !== "test") {
      if (!alerts.enabled) {
        return { sent: false, reason: "alerts_disabled" };
      }
      if (input.kind === "rollback" && !alerts.onRollback) return { sent: false, reason: "kind_disabled" };
      if (input.kind === "budget_cap" && !alerts.onBudgetCap) return { sent: false, reason: "kind_disabled" };
      if (input.kind === "cron_failure" && !alerts.onCronFailure) return { sent: false, reason: "kind_disabled" };
      if (input.kind === "mail_hook_failure" && !alerts.onMailHookFailure) return { sent: false, reason: "kind_disabled" };
    }

    if (!recipient) {
      return { sent: false, reason: "no_recipient" };
    }

    const now = Date.now();
    if (!input.bypassCooldown) {
      const prev = this.lastSentByKey.get(input.key);
      if (prev !== undefined && now - prev < this.cooldownMs) {
        return { sent: false, reason: "cooldown" };
      }
    }

    const fullSubject = `[ALOHA · ${config.siteName}] ${input.subject}`;
    const fullText = [
      input.body,
      "",
      `Site: ${config.siteName}`,
      `Studio: ${config.studioOriginUrl}`,
      `Live: ${config.liveOriginUrl}`,
      `Time (UTC): ${new Date(now).toISOString()}`
    ].join("\n");

    try {
      const res = await this.options.mailService.sendMail({
        to: recipient,
        subject: fullSubject,
        text: fullText
      });
      if (res.ok) {
        this.lastSentByKey.set(input.key, now);
      }
      const card = this.options.eventsDb.addActivityCard({
        runId: "alerts",
        kind: res.ok ? "status" : "error",
        title: res.ok ? `Owner alert sent: ${input.subject}` : `Owner alert failed: ${input.subject}`,
        detail: res.ok ? `Delivered (${res.status}) to ${recipient}` : (res.errorMessage ?? "Mail delivery failed")
      });
      this.options.broadcast?.({ type: "card", card });
      return { sent: res.ok, mailStatus: res.status, reason: res.ok ? undefined : res.errorMessage };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { sent: false, reason: msg };
    }
  }
}
