import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { WorkflowId, WorkflowShortCode } from '../types/domain.js';
import { WORKFLOW_REGISTRY } from '../types/domain.js';

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

function loadDotEnvIfPresent(envPath = path.resolve(process.cwd(), '.env')): void {
  if (!fs.existsSync(envPath)) {
    return;
  }
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let val = trimmed.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

const EnvSchema = z.object({
  AZUREREUPPER_ROLE: z
    .string()
    .default('controller')
    .transform((v): 'controller' | 'worker' =>
      v.trim().toLowerCase() === 'worker' ? 'worker' : 'controller',
    ),
  AZURE_SUBSCRIPTION_ID: z.string().default(''),
  AZURE_TENANT_ID: z.string().default(''),
  AZURE_LOCATION: z.string().default('eastus2'),
  AZUREREUPPER_RESOURCE_PREFIX: z
    .string()
    .regex(/^[a-z0-9-]{3,20}$/)
    .default('azurereupper'),

  AZUREREUPPER_STORAGE_CONNECTION_STRING: z.string().default(''),
  AZUREREUPPER_STORAGE_ACCOUNT_NAME: z.string().default(''),
  AZUREREUPPER_TARGET_CONTAINERS: z
    .string()
    .default('incoming,documents,exports,logs-staging'),

  AZURE_OPENAI_ENDPOINT: z.string().default(''),
  AZURE_OPENAI_DEPLOYMENT: z.string().default('gpt-5.4-mini'),
  AZURE_OPENAI_MODEL_SKU: z.string().default('DataZoneStandard'),
  AZURE_OPENAI_API_VERSION: z.string().default('2024-10-21'),
  AZURE_OPENAI_API_KEY: z.string().default(''),

  AZUREREUPPER_CAMPAIGN_DAYS: z.coerce.number().int().min(1).max(365).default(60),
  AZUREREUPPER_CAMPAIGN_START_DATE: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .default(() => new Date().toISOString().slice(0, 10)),
  // Target daily floor ($1.03) ensures each workflow clears >= $1.00/day on Azure billing
  AZUREREUPPER_DAILY_TARGET_FLOOR_USD: z.coerce.number().min(0).max(10).default(1.03),
  // Soft cap ($1.06) and hard cap ($1.10) keep 7 * 60d = $432-$462 + ctrl < $500
  AZUREREUPPER_DAILY_SOFT_LIMIT_USD: z.coerce.number().positive().max(10).default(1.06),
  AZUREREUPPER_DAILY_HARD_LIMIT_USD: z.coerce.number().positive().max(10).default(1.1),
  AZUREREUPPER_GLOBAL_CAMPAIGN_CAP_USD: z.coerce.number().positive().max(499.99).default(480.0),
  AZUREREUPPER_MAX_PACING_PASSES_PER_TICK: z.coerce.number().int().min(0).max(100).default(24),
  AZUREREUPPER_DRY_RUN: z
    .string()
    .default('false')
    .transform((v) => v.toLowerCase() === 'true' || v === '1'),

  AZUREREUPPER_REPORT_WEBHOOK_URL: z.string().default(''),
  AZUREREUPPER_REPORT_WEBHOOK_FORMAT: z
    .enum(['auto', 'discord', 'slack', 'teams', 'json'])
    .default('auto'),

  AZUREREUPPER_SMTP_HOST: z.string().default(''),
  AZUREREUPPER_SMTP_PORT: z.coerce.number().int().positive().default(587),
  AZUREREUPPER_SMTP_USER: z.string().default(''),
  AZUREREUPPER_SMTP_PASS: z.string().default(''),
  AZUREREUPPER_EMAIL_FROM: z.string().default('azurereupper@49caliber.com'),
  AZUREREUPPER_EMAIL_TO: z.string().default(''),

  AZUREREUPPER_ACS_ENDPOINT: z.string().default(''),
  AZUREREUPPER_ACS_SENDER_ADDRESS: z.string().default(''),

  AZUREREUPPER_DASHBOARD_PORT: z.coerce.number().int().min(1).max(65535).default(4960),
  AZUREREUPPER_DASHBOARD_TOKEN: z.string().default(''),
  AZUREREUPPER_LOCAL_STATE_DIR: z.string().default(''),
});

export interface UnitPricingTable {
  /** Exact Azure retail USD per 1,000 uncached prompt tokens */
  readonly aiPromptPer1kTokensUsd: number;
  /** Exact Azure retail USD per 1,000 cached prompt tokens */
  readonly aiCachedPromptPer1kTokensUsd: number;
  /** Exact Azure retail USD per 1,000 completion/reasoning tokens */
  readonly aiCompletionPer1kTokensUsd: number;
  /** USD per 10,000 Blob/Table write operations */
  readonly storageWritePer10kOpsUsd: number;
  /** USD per 10,000 Blob/Table read/list operations */
  readonly storageReadPer10kOpsUsd: number;
  /** USD per Function execution (0 inside FC1 monthly free grant; minimal safety weight) */
  readonly functionExecFlatUsd: number;
  /** USD per GB processed */
  readonly bandwidthOrArchivePerGbUsd: number;
}

/**
 * Resolves exact Azure Retail Prices API token rates (USD per 1,000 tokens)
 * for GlobalStandard vs DataZoneStandard (1.10x regional data-zone multiplier).
 */
export function resolveUnitPricing(modelName: string, modelSku: string): UnitPricingTable {
  const m = modelName.toLowerCase();
  const dzMultiplier = modelSku.toLowerCase().includes('datazone') ? 1.1 : 1.0;

  // Base GlobalStandard rates per 1,000 tokens (= per-1M rate / 1,000)
  let baseIn = 0.00075; // gpt-5.4-mini GlobalStandard ($0.75 / 1M)
  let baseCachedIn = 0.000075; // ($0.075 / 1M)
  let baseOut = 0.0045; // gpt-5.4-mini GlobalStandard ($4.50 / 1M)

  if (m.includes('5.4-mini')) {
    baseIn = 0.00075;
    baseCachedIn = 0.000075;
    baseOut = 0.0045;
  } else if (m.includes('gpt-5-nano')) {
    baseIn = 0.00005;
    baseCachedIn = 0.000005;
    baseOut = 0.0004;
  } else if (m.includes('gpt-5-mini')) {
    baseIn = 0.00025;
    baseCachedIn = 0.000025;
    baseOut = 0.002;
  } else if (m.includes('gpt-4.1-nano')) {
    baseIn = 0.0001;
    baseCachedIn = 0.000025;
    baseOut = 0.0004;
  } else if (m.includes('gpt-4.1-mini')) {
    baseIn = 0.0004;
    baseCachedIn = 0.0001;
    baseOut = 0.0016;
  } else if (m.includes('gpt-4.1')) {
    baseIn = 0.002;
    baseCachedIn = 0.0005;
    baseOut = 0.008;
  } else if (m.includes('gpt-4o-mini')) {
    baseIn = 0.00015;
    baseCachedIn = 0.000075;
    baseOut = 0.0006;
  } else if (m.includes('gpt-4o')) {
    baseIn = 0.0025;
    baseCachedIn = 0.00125;
    baseOut = 0.01;
  } else if (m.includes('o4-mini')) {
    baseIn = 0.0011;
    baseCachedIn = 0.000275;
    baseOut = 0.0044;
  }

  return {
    aiPromptPer1kTokensUsd: Number((baseIn * dzMultiplier).toFixed(7)),
    aiCachedPromptPer1kTokensUsd: Number((baseCachedIn * dzMultiplier).toFixed(7)),
    aiCompletionPer1kTokensUsd: Number((baseOut * dzMultiplier).toFixed(7)),
    storageWritePer10kOpsUsd: 0.055,
    storageReadPer10kOpsUsd: 0.0044,
    functionExecFlatUsd: 0.00001,
    bandwidthOrArchivePerGbUsd: 0.018,
  };
}

export const DEFAULT_UNIT_PRICING: UnitPricingTable = resolveUnitPricing(
  'gpt-5.4-mini',
  'DataZoneStandard',
);

export interface AppConfig {
  readonly role: 'controller' | 'worker';
  readonly subscriptionId: string;
  readonly tenantId: string;
  readonly location: string;
  readonly resourcePrefix: string;
  readonly controlPlaneResourceGroup: string;
  readonly storageConnectionString: string;
  readonly storageAccountName: string;
  readonly targetContainers: string[];
  readonly openAiEndpoint: string;
  readonly openAiDeployment: string;
  readonly openAiModelSku: string;
  readonly openAiApiVersion: string;
  readonly openAiApiKey: string;
  readonly campaignDays: number;
  readonly campaignStartDateUtc: string;
  readonly dailyTargetFloorUsd: number;
  readonly dailyHardLimitUsd: number;
  readonly dailySoftLimitUsd: number;
  readonly globalCampaignCapUsd: number;
  readonly maxPacingPassesPerTick: number;
  readonly dryRun: boolean;
  readonly reportWebhookUrl: string;
  readonly reportWebhookFormat: 'auto' | 'discord' | 'slack' | 'teams' | 'json';
  readonly smtpHost: string;
  readonly smtpPort: number;
  readonly smtpUser: string;
  readonly smtpPass: string;
  readonly emailFrom: string;
  readonly emailTo: string[];
  readonly acsEndpoint: string;
  readonly acsSenderAddress: string;
  readonly dashboardPort: number;
  readonly dashboardToken: string;
  readonly localStateDir: string;
  readonly pricing: UnitPricingTable;
  workerResourceGroup(workflowId: WorkflowId | WorkflowShortCode): string;
  workerFunctionAppName(workflowId: WorkflowId | WorkflowShortCode): string;
}

export function loadConfig(overrides: Partial<Record<string, string>> = {}): AppConfig {
  loadDotEnvIfPresent();
  const merged = { ...process.env, ...overrides };
  const parsed = EnvSchema.parse(merged);

  if (parsed.AZUREREUPPER_DAILY_SOFT_LIMIT_USD > parsed.AZUREREUPPER_DAILY_HARD_LIMIT_USD) {
    throw new ConfigurationError(
      `AZUREREUPPER_DAILY_SOFT_LIMIT_USD (${parsed.AZUREREUPPER_DAILY_SOFT_LIMIT_USD}) cannot exceed AZUREREUPPER_DAILY_HARD_LIMIT_USD (${parsed.AZUREREUPPER_DAILY_HARD_LIMIT_USD}).`,
    );
  }

  if (parsed.AZUREREUPPER_DAILY_TARGET_FLOOR_USD > parsed.AZUREREUPPER_DAILY_HARD_LIMIT_USD) {
    throw new ConfigurationError(
      `AZUREREUPPER_DAILY_TARGET_FLOOR_USD (${parsed.AZUREREUPPER_DAILY_TARGET_FLOOR_USD}) cannot exceed AZUREREUPPER_DAILY_HARD_LIMIT_USD (${parsed.AZUREREUPPER_DAILY_HARD_LIMIT_USD}).`,
    );
  }

  const resolveShortCode = (wf: WorkflowId | WorkflowShortCode): WorkflowShortCode => {
    const found = WORKFLOW_REGISTRY.find((d) => d.id === wf || d.shortCode === wf);
    if (!found) {
      throw new ConfigurationError(`Unknown workflow identifier: ${wf}`);
    }
    return found.shortCode;
  };

  const stripTrailingSlashes = (value: string): string => {
    let end = value.length;
    while (end > 0 && value.charCodeAt(end - 1) === 47) {
      end -= 1;
    }
    return value.slice(0, end);
  };

  const prefix = parsed.AZUREREUPPER_RESOURCE_PREFIX;

  return {
    role: parsed.AZUREREUPPER_ROLE,
    subscriptionId: parsed.AZURE_SUBSCRIPTION_ID,
    tenantId: parsed.AZURE_TENANT_ID,
    location: parsed.AZURE_LOCATION,
    resourcePrefix: prefix,
    controlPlaneResourceGroup: `rg-${prefix}-ctrl`,
    storageConnectionString: parsed.AZUREREUPPER_STORAGE_CONNECTION_STRING,
    storageAccountName: parsed.AZUREREUPPER_STORAGE_ACCOUNT_NAME,
    targetContainers: parsed.AZUREREUPPER_TARGET_CONTAINERS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    openAiEndpoint: stripTrailingSlashes(parsed.AZURE_OPENAI_ENDPOINT),
    openAiDeployment: parsed.AZURE_OPENAI_DEPLOYMENT,
    openAiModelSku: parsed.AZURE_OPENAI_MODEL_SKU,
    openAiApiVersion: parsed.AZURE_OPENAI_API_VERSION,
    openAiApiKey: parsed.AZURE_OPENAI_API_KEY,
    campaignDays: parsed.AZUREREUPPER_CAMPAIGN_DAYS,
    campaignStartDateUtc: parsed.AZUREREUPPER_CAMPAIGN_START_DATE,
    dailyTargetFloorUsd: parsed.AZUREREUPPER_DAILY_TARGET_FLOOR_USD,
    dailyHardLimitUsd: parsed.AZUREREUPPER_DAILY_HARD_LIMIT_USD,
    dailySoftLimitUsd: parsed.AZUREREUPPER_DAILY_SOFT_LIMIT_USD,
    globalCampaignCapUsd: parsed.AZUREREUPPER_GLOBAL_CAMPAIGN_CAP_USD,
    maxPacingPassesPerTick: parsed.AZUREREUPPER_MAX_PACING_PASSES_PER_TICK,
    dryRun: parsed.AZUREREUPPER_DRY_RUN,
    reportWebhookUrl: parsed.AZUREREUPPER_REPORT_WEBHOOK_URL,
    reportWebhookFormat: parsed.AZUREREUPPER_REPORT_WEBHOOK_FORMAT,
    smtpHost: parsed.AZUREREUPPER_SMTP_HOST,
    smtpPort: parsed.AZUREREUPPER_SMTP_PORT,
    smtpUser: parsed.AZUREREUPPER_SMTP_USER,
    smtpPass: parsed.AZUREREUPPER_SMTP_PASS,
    emailFrom: parsed.AZUREREUPPER_EMAIL_FROM,
    emailTo: parsed.AZUREREUPPER_EMAIL_TO.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    acsEndpoint: stripTrailingSlashes(parsed.AZUREREUPPER_ACS_ENDPOINT),
    acsSenderAddress: parsed.AZUREREUPPER_ACS_SENDER_ADDRESS,
    dashboardPort: parsed.AZUREREUPPER_DASHBOARD_PORT,
    dashboardToken: parsed.AZUREREUPPER_DASHBOARD_TOKEN,
    localStateDir: parsed.AZUREREUPPER_LOCAL_STATE_DIR,
    pricing: resolveUnitPricing(
      parsed.AZURE_OPENAI_DEPLOYMENT,
      parsed.AZURE_OPENAI_MODEL_SKU,
    ),
    workerResourceGroup(wf) {
      return `rg-${prefix}-${resolveShortCode(wf)}`;
    },
    workerFunctionAppName(wf) {
      return `func-${prefix}-${resolveShortCode(wf)}`;
    },
  };
}
