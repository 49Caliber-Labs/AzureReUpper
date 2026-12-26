import { DefaultAzureCredential, type TokenCredential } from '@azure/identity';
import nodemailer from 'nodemailer';
import { defaultFetchTransport, type HttpTransport } from '../clients/http.js';
import type { StateStore } from '../clients/storageStateStore.js';
import type { AppConfig } from '../config/env.js';
import { WORKFLOW_REGISTRY, type DailyStatusReport } from '../types/domain.js';

export interface ReportDeliveryOutcome {
  readonly artifactLocation: string;
  readonly channelsDelivered: string[];
  readonly channelErrors: Array<{ channel: string; error: string }>;
  readonly markdown: string;
}

export function renderDailyReportMarkdown(report: DailyStatusReport): string {
  const lines: string[] = [];
  const modeTag = report.dryRunMode ? 'DRY-RUN' : 'LIVE';

  lines.push(
    `# AzureReUpper Daily Autonomous Report — ${report.reportDateUtc} [${modeTag}]`,
  );
  lines.push('');
  lines.push('## 60-Day Campaign Telemetry');
  lines.push(
    `- **Campaign Progress:** Day **${report.campaignDay}** of **${report.targetCampaignDays}** (Active Streak: **${report.activeStreakDays} days**)`,
  );
  lines.push(
    `- **Today's Total Spend (7 Workers + Control Plane):** **$${report.totalDailySpendUsd.toFixed(4)} USD** (Control Plane Overhead: $${report.controlPlaneDailySpendUsd.toFixed(4)})`,
  );
  lines.push(
    `- **Cumulative 60-Day Spend:** **$${report.cumulativeTotalSpendUsd.toFixed(4)} USD** / $${report.globalCapUsd.toFixed(2)} Hard Cap (< $500 Tier Qualification Target)`,
  );
  lines.push(
    `- **Projected 60-Day Total:** **$${report.projected60DaySpendUsd.toFixed(2)} USD**`,
  );
  lines.push(
    `- **Per-Workflow Daily Target Band:** **$${report.dailyTargetFloorUsd.toFixed(2)} Floor – $${report.dailyHardLimitUsd.toFixed(2)} Hard Cap / day**`,
  );
  lines.push('');
  lines.push('## 7-Workflow Status & Spend Ledger');
  lines.push('');
  lines.push(
    '| # | Workflow | Status | Runs | Scanned | Organized | Est. Spend | Actual Spend | Effective |',
  );
  lines.push(
    '|---|----------|--------|------|---------|-----------|------------|--------------|-----------|',
  );

  for (const wf of report.workflows) {
    const meta = WORKFLOW_REGISTRY.find((d) => d.id === wf.workflowId);
    const label = meta ? `${meta.shortCode.toUpperCase()} ${meta.displayName}` : wf.workflowId;
    lines.push(
      `| ${meta?.index ?? '-'} | ${label} | \`${wf.status}\` | ${wf.runsCount} | ${wf.itemsScanned} | ${wf.itemsOrganized} | $${wf.estimatedSpendUsd.toFixed(4)} | $${wf.actualReportedSpendUsd.toFixed(4)} | **$${wf.effectiveSpendUsd.toFixed(4)}** |`,
    );
  }

  lines.push('');
  lines.push('## Completed Tasks & Shutdown Events');
  for (const wf of report.workflows) {
    const meta = WORKFLOW_REGISTRY.find((d) => d.id === wf.workflowId);
    const title = meta ? `${meta.shortCode.toUpperCase()} — ${meta.displayName}` : wf.workflowId;
    lines.push(`### ${title}`);
    if (wf.budgetTrippedAtUtc) {
      lines.push(
        `- **Circuit Breaker Tripped:** \`${wf.budgetTrippedAtUtc}\` — ${wf.budgetTripReason ?? 'Reached $1.00 daily cap'}`,
      );
    }
    if (wf.recentActions.length === 0) {
      lines.push('- No actions recorded yet for current UTC cycle.');
    } else {
      for (const act of wf.recentActions.slice(-5)) {
        lines.push(`- ${act}`);
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderDailyReportHtml(report: DailyStatusReport): string {
  const rowsHtml = report.workflows
    .map((wf) => {
      const meta = WORKFLOW_REGISTRY.find((d) => d.id === wf.workflowId);
      const badgeColor =
        wf.status === 'ACTIVE'
          ? '#16a34a'
          : wf.status === 'STOPPED_DAILY_BUDGET'
            ? '#d97706'
            : '#dc2626';
      return `<tr>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;">${escapeHtml(meta?.shortCode.toUpperCase() ?? wf.workflowId)} — ${escapeHtml(meta?.displayName ?? '')}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;"><span style="color:${escapeHtml(badgeColor)};font-weight:700;">${escapeHtml(wf.status)}</span></td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:right;">${escapeHtml(wf.runsCount)}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:right;">${escapeHtml(wf.itemsOrganized)}/${escapeHtml(wf.itemsScanned)}</td>
        <td style="padding:8px;border-bottom:1px solid #e5e7eb;text-align:right;font-family:monospace;">$${escapeHtml(wf.effectiveSpendUsd.toFixed(4))}</td>
      </tr>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html>
<body style="font-family:Segoe UI,Arial,sans-serif;color:#111827;max-width:780px;margin:0 auto;padding:16px;">
  <h2 style="margin-bottom:4px;">AzureReUpper Daily Report — ${escapeHtml(report.reportDateUtc)}</h2>
  <p style="margin-top:0;color:#4b5563;">Day <strong>${escapeHtml(report.campaignDay)}/${escapeHtml(report.targetCampaignDays)}</strong> | Daily Spend: <strong>$${escapeHtml(report.totalDailySpendUsd.toFixed(4))}</strong> | Cumulative: <strong>$${escapeHtml(report.cumulativeTotalSpendUsd.toFixed(4))} / $${escapeHtml(report.globalCapUsd.toFixed(2))}</strong> (Projected 60d: $${escapeHtml(report.projected60DaySpendUsd.toFixed(2))})</p>
  <table style="width:100%;border-collapse:collapse;font-size:14px;">
    <thead>
      <tr style="background:#f3f4f6;text-align:left;">
        <th style="padding:8px;">Workflow</th>
        <th style="padding:8px;">Status</th>
        <th style="padding:8px;text-align:right;">Runs</th>
        <th style="padding:8px;text-align:right;">Org/Scan</th>
        <th style="padding:8px;text-align:right;">Spend</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`;
}

function detectWebhookFormat(
  url: string,
  configured: AppConfig['reportWebhookFormat'],
): 'discord' | 'slack' | 'teams' | 'json' {
  if (configured !== 'auto') return configured;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    if (
      (host === 'discord.com' || host === 'discordapp.com' || host.endsWith('.discord.com')) &&
      pathname.startsWith('/api/webhooks/')
    ) {
      return 'discord';
    }
    if (host === 'hooks.slack.com') return 'slack';
    if (
      host === 'webhook.office.com' ||
      host.endsWith('.webhook.office.com') ||
      host === 'logic.azure.com' ||
      host.endsWith('.logic.azure.com')
    ) {
      return 'teams';
    }
  } catch {
    return 'json';
  }
  return 'json';
}

export class DailyReportDispatcher {
  private readonly config: AppConfig;
  private readonly stateStore: StateStore;
  private readonly transport: HttpTransport;
  private readonly credential?: TokenCredential;

  constructor(options: {
    config: AppConfig;
    stateStore: StateStore;
    transport?: HttpTransport;
    credential?: TokenCredential;
  }) {
    this.config = options.config;
    this.stateStore = options.stateStore;
    this.transport = options.transport ?? defaultFetchTransport;
    this.credential = options.credential;
  }

  public async dispatch(report: DailyStatusReport): Promise<ReportDeliveryOutcome> {
    const markdown = renderDailyReportMarkdown(report);
    const artifactLocation = await this.stateStore.saveDailyReportArtifact(report, markdown);

    const channelsDelivered: string[] = ['ledger-artifact'];
    const channelErrors: Array<{ channel: string; error: string }> = [];

    // 1. Webhook Delivery (Discord / Slack / Teams / JSON)
    if (this.config.reportWebhookUrl) {
      try {
        await this.sendWebhook(report, markdown);
        channelsDelivered.push('webhook');
      } catch (err) {
        channelErrors.push({
          channel: 'webhook',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 2. SMTP Email Delivery
    if (this.config.smtpHost && this.config.emailTo.length > 0) {
      try {
        await this.sendSmtpEmail(report, markdown);
        channelsDelivered.push('smtp-email');
      } catch (err) {
        channelErrors.push({
          channel: 'smtp-email',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 3. Azure Communication Services Email Delivery
    if (
      this.config.acsEndpoint &&
      this.config.acsSenderAddress &&
      this.config.emailTo.length > 0
    ) {
      try {
        await this.sendAcsEmail(report, markdown);
        channelsDelivered.push('acs-email');
      } catch (err) {
        channelErrors.push({
          channel: 'acs-email',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      artifactLocation,
      channelsDelivered,
      channelErrors,
      markdown,
    };
  }

  private async sendWebhook(report: DailyStatusReport, markdown: string): Promise<void> {
    const fmt = detectWebhookFormat(
      this.config.reportWebhookUrl,
      this.config.reportWebhookFormat,
    );

    let payload: unknown;
    if (fmt === 'discord') {
      payload = {
        username: 'AzureReUpper FinOps Agent',
        content: markdown.slice(0, 1950),
      };
    } else if (fmt === 'slack') {
      payload = {
        text: markdown.slice(0, 2950),
      };
    } else if (fmt === 'teams') {
      payload = {
        '@type': 'MessageCard',
        '@context': 'http://schema.org/extensions',
        summary: `AzureReUpper Day ${report.campaignDay}/${report.targetCampaignDays}`,
        themeColor: '0078D4',
        title: `AzureReUpper Daily Report — ${report.reportDateUtc} (Day ${report.campaignDay}/${report.targetCampaignDays})`,
        text: markdown,
      };
    } else {
      payload = {
        report,
        markdown,
      };
    }

    await this.transport({
      method: 'POST',
      url: this.config.reportWebhookUrl,
      body: payload,
    });
  }

  private async sendSmtpEmail(report: DailyStatusReport, markdown: string): Promise<void> {
    const transporter = nodemailer.createTransport({
      host: this.config.smtpHost,
      port: this.config.smtpPort,
      secure: this.config.smtpPort === 465,
      auth:
        this.config.smtpUser && this.config.smtpPass
          ? {
              user: this.config.smtpUser,
              pass: this.config.smtpPass,
            }
          : undefined,
    });

    await transporter.sendMail({
      from: this.config.emailFrom,
      to: this.config.emailTo.join(', '),
      subject: `[AzureReUpper] Day ${report.campaignDay}/${report.targetCampaignDays} Report — $${report.totalDailySpendUsd.toFixed(3)} Today ($${report.cumulativeTotalSpendUsd.toFixed(2)} Total)`,
      text: markdown,
      html: renderDailyReportHtml(report),
    });
  }

  private async sendAcsEmail(report: DailyStatusReport, markdown: string): Promise<void> {
    const cred = this.credential ?? new DefaultAzureCredential();
    const token = await cred.getToken('https://communication.azure.com/.default');
    if (!token?.token) {
      throw new Error('Unable to acquire Azure Communication Services bearer token.');
    }

    const url = `${this.config.acsEndpoint}/emails:send?api-version=2023-03-31`;
    await this.transport({
      method: 'POST',
      url,
      headers: {
        Authorization: `Bearer ${token.token}`,
      },
      body: {
        senderAddress: this.config.acsSenderAddress,
        content: {
          subject: `[AzureReUpper] Day ${report.campaignDay}/${report.targetCampaignDays} Status — $${report.totalDailySpendUsd.toFixed(3)} Today`,
          plainText: markdown,
          html: renderDailyReportHtml(report),
        },
        recipients: {
          to: this.config.emailTo.map((address) => ({ address })),
        },
      },
    });
  }
}
