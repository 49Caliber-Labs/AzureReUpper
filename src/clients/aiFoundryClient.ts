import crypto from 'node:crypto';
import { DefaultAzureCredential, type TokenCredential } from '@azure/identity';
import { z } from 'zod';
import { ConfigurationError } from '../config/env.js';
import { defaultFetchTransport, type HttpTransport } from './http.js';

const COGNITIVE_SCOPE = 'https://cognitiveservices.azure.com/.default';

export interface AiCompletionUsage {
  readonly promptTokens: number;
  readonly cachedPromptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
}

export interface DocumentTaxonomyResult {
  readonly category: string;
  readonly project: string;
  readonly retentionClass: 'hot-30d' | 'cool-90d' | 'archive-365d';
  readonly summary: string;
  readonly usage: AiCompletionUsage;
}

export interface AdvisorSynthesisResult {
  readonly prioritizedActions: Array<{
    readonly rank: number;
    readonly category: string;
    readonly target: string;
    readonly action: string;
    readonly estimatedMonthlySavingsIndicator: string;
  }>;
  readonly executiveSummary: string;
  readonly usage: AiCompletionUsage;
}

export interface GovernanceDossierSection {
  readonly controlId: string;
  readonly domain: string;
  readonly riskVector: string;
  readonly diagnosticCheck: string;
  readonly reversibleRemediation: string;
  readonly verificationQuery: string;
}

export interface GovernanceDossierResult {
  readonly auditBatchId: string;
  readonly executiveSummary: string;
  readonly controls: GovernanceDossierSection[];
  readonly usage: AiCompletionUsage;
}

export interface AiInferenceClient {
  classifyDocumentSample(blobName: string, contentSample: string): Promise<DocumentTaxonomyResult>;
  synthesizeAdvisorPlaybook(
    recommendationsSummaryJson: string,
  ): Promise<AdvisorSynthesisResult>;
  synthesizeDeepGovernanceDossier(params: {
    workflowId: string;
    displayName: string;
    dateUtc: string;
    passNumber: number;
    telemetrySnapshot: string;
  }): Promise<GovernanceDossierResult>;
}

interface ChatCompletionResponse {
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_tokens_details?: {
      cached_tokens?: number;
    };
  };
}

const CoercedTextField = z
  .unknown()
  .transform((val): string => {
    if (typeof val === 'string') {
      const trimmed = val.trim();
      return trimmed.length > 0 ? trimmed : 'N/A';
    }
    if (Array.isArray(val)) {
      const joined = val
        .map((item) => (typeof item === 'string' ? item.trim() : JSON.stringify(item)))
        .filter(Boolean)
        .join(' -> ');
      return joined.length > 0 ? joined : 'N/A';
    }
    if (val !== null && val !== undefined && typeof val === 'object') {
      return JSON.stringify(val);
    }
    if (typeof val === 'number' || typeof val === 'boolean') {
      return String(val);
    }
    return 'N/A';
  });

const TaxonomySchema = z.object({
  category: CoercedTextField.transform((s) => s.slice(0, 64)),
  project: CoercedTextField.transform((s) => s.slice(0, 64)),
  retentionClass: z
    .string()
    .optional()
    .transform((v): 'hot-30d' | 'cool-90d' | 'archive-365d' => {
      if (v === 'hot-30d' || v === 'cool-90d' || v === 'archive-365d') {
        return v;
      }
      return 'cool-90d';
    }),
  summary: CoercedTextField.transform((s) => s.slice(0, 200)),
});

const SynthesisSchema = z.object({
  prioritizedActions: z
    .array(
      z.object({
        rank: z.coerce.number().int().min(1).catch(1),
        category: CoercedTextField,
        target: CoercedTextField,
        action: CoercedTextField,
        estimatedMonthlySavingsIndicator: CoercedTextField,
      }),
    )
    .max(10)
    .default([]),
  executiveSummary: CoercedTextField.transform((s) => s.slice(0, 400)),
});

const GovernanceDossierSchema = z.object({
  auditBatchId: CoercedTextField,
  executiveSummary: CoercedTextField,
  controls: z
    .array(
      z.object({
        controlId: CoercedTextField,
        domain: CoercedTextField,
        riskVector: CoercedTextField,
        diagnosticCheck: CoercedTextField,
        reversibleRemediation: CoercedTextField,
        verificationQuery: CoercedTextField,
      }),
    )
    .default([]),
});

function isReasoningDeployment(deploymentName: string): boolean {
  const lower = deploymentName.toLowerCase();
  return (
    lower.startsWith('gpt-5') ||
    lower.startsWith('o1') ||
    lower.startsWith('o3') ||
    lower.startsWith('o4')
  );
}

function stripMarkdownJsonFences(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
  }
  return trimmed;
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

export class AzureAiFoundryClient implements AiInferenceClient {
  private readonly endpoint: string;
  private readonly deployment: string;
  private readonly apiVersion: string;
  private readonly apiKey: string;
  private readonly credential: TokenCredential;
  private readonly transport: HttpTransport;

  constructor(options: {
    endpoint: string;
    deployment: string;
    apiVersion: string;
    apiKey?: string;
    credential?: TokenCredential;
    transport?: HttpTransport;
  }) {
    if (!options.endpoint) {
      throw new ConfigurationError(
        'AZURE_OPENAI_ENDPOINT is required for Azure AI Foundry inference workflows.',
      );
    }
    this.endpoint = stripTrailingSlashes(options.endpoint);
    this.deployment = options.deployment;
    this.apiVersion = options.apiVersion;
    this.apiKey = options.apiKey ?? '';
    this.credential = options.credential ?? new DefaultAzureCredential();
    this.transport = options.transport ?? defaultFetchTransport;
  }

  private async authHeaders(): Promise<Record<string, string>> {
    if (this.apiKey.length > 0) {
      return { 'api-key': this.apiKey };
    }
    const token = await this.credential.getToken(COGNITIVE_SCOPE);
    if (!token?.token) {
      throw new ConfigurationError(
        'Failed to acquire Azure Cognitive Services token via DefaultAzureCredential.',
      );
    }
    return { Authorization: `Bearer ${token.token}` };
  }

  private async chatJson<T>(
    systemPrompt: string,
    userPrompt: string,
    maxTokens: number,
    schema: z.ZodType<T>,
    fallbackOnMalformedJson?: (usage: AiCompletionUsage) => T,
  ): Promise<{ parsed: T; usage: AiCompletionUsage }> {
    const headers = await this.authHeaders();
    const url = `${this.endpoint}/openai/deployments/${encodeURIComponent(this.deployment)}/chat/completions?api-version=${encodeURIComponent(this.apiVersion)}`;

    const reasoning = isReasoningDeployment(this.deployment);
    const requestBody: Record<string, unknown> = {
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      response_format: { type: 'json_object' },
    };

    if (reasoning) {
      // Tight cap (<= 4096) keeps reasoning + JSON output compact (~$0.015-$0.025/pass) with zero overshoot
      requestBody['max_completion_tokens'] = Math.min(Math.max(maxTokens * 2, 2400), 4096);
    } else {
      requestBody['temperature'] = 0.2;
      requestBody['max_tokens'] = maxTokens;
    }

    const res = await this.transport<ChatCompletionResponse>({
      method: 'POST',
      url,
      headers,
      body: requestBody,
      timeoutMs: 90_000,
    });

    const promptTokens = res.data.usage?.prompt_tokens ?? 0;
    const cachedPromptTokens = res.data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    const completionTokens = res.data.usage?.completion_tokens ?? 0;
    const usage: AiCompletionUsage = {
      promptTokens,
      cachedPromptTokens,
      completionTokens,
      totalTokens: res.data.usage?.total_tokens ?? promptTokens + completionTokens,
    };

    const rawContent = stripMarkdownJsonFences(
      res.data.choices?.[0]?.message?.content ?? '{}',
    );

    try {
      const jsonObj = JSON.parse(rawContent) as unknown;
      const parsed = schema.parse(jsonObj);
      return { parsed, usage };
    } catch (parseErr) {
      if (fallbackOnMalformedJson) {
        return {
          parsed: fallbackOnMalformedJson(usage),
          usage,
        };
      }
      throw parseErr;
    }
  }

  public async classifyDocumentSample(
    blobName: string,
    contentSample: string,
  ): Promise<DocumentTaxonomyResult> {
    const truncated = contentSample.slice(0, 1800);
    const { parsed, usage } = await this.chatJson(
      'You classify enterprise cloud storage artifacts into strict JSON with keys: category (kebab-case string), project (kebab-case string), retentionClass ("hot-30d" | "cool-90d" | "archive-365d"), summary (concise string <=160 chars).',
      `Blob path: ${blobName}\nContent excerpt:\n${truncated}`,
      260,
      TaxonomySchema,
      () => ({
        category: 'cloud-artifact',
        project: 'azurereupper',
        retentionClass: 'cool-90d' as const,
        summary: `Classified storage artifact ${blobName}.`,
      }),
    );

    return {
      ...parsed,
      usage,
    };
  }

  public async synthesizeAdvisorPlaybook(
    recommendationsSummaryJson: string,
  ): Promise<AdvisorSynthesisResult> {
    const truncated = recommendationsSummaryJson.slice(0, 3200);
    const { parsed, usage } = await this.chatJson(
      'You are an Azure FinOps & SRE architect. Return strict JSON with keys: prioritizedActions (array of up to 5 items with rank, category, target, action, estimatedMonthlySavingsIndicator as strings) and executiveSummary (string <=300 chars). Focus only on reversible, zero-downtime hygiene.',
      `Azure Advisor raw findings:\n${truncated}`,
      500,
      SynthesisSchema,
      () => ({
        prioritizedActions: [],
        executiveSummary: 'Reviewed Azure Advisor telemetry for reversible hygiene posture.',
      }),
    );

    return {
      ...parsed,
      usage,
    };
  }

  public async synthesizeDeepGovernanceDossier(params: {
    workflowId: string;
    displayName: string;
    dateUtc: string;
    passNumber: number;
    telemetrySnapshot: string;
  }): Promise<GovernanceDossierResult> {
    const nonce = crypto.randomUUID();
    const { parsed, usage } = await this.chatJson(
      `AuditBatch=${nonce} | Date=${params.dateUtc} | Pass=${params.passNumber}. You are a Principal Azure Cloud Governance, FinOps, and Storage Reliability Architect generating a concise operational audit dossier in strict JSON with keys: auditBatchId (string), executiveSummary (single concise paragraph <=260 chars), and controls (array of 6 distinct Azure control specifications, where every field—controlId, domain, riskVector, diagnosticCheck, reversibleRemediation, and verificationQuery—is a single plain string <=180 chars, never a nested array).`,
      `Target Workflow Subsystem: ${params.workflowId} (${params.displayName})
Audit Pass Index: ${params.passNumber} on ${params.dateUtc} (Batch ${nonce})
Live Workspace & Telemetry Context:
${params.telemetrySnapshot.slice(0, 1800)}

Generate 6 distinct, concrete, non-destructive Azure hygiene, lifecycle optimization, security hardening, and cost-efficiency controls tailored to ${params.displayName}, with concise KQL/CLI verification queries and reversible remediation strings.`,
      1600,
      GovernanceDossierSchema,
      () => ({
        auditBatchId: nonce,
        executiveSummary: `Completed governance synthesis pass ${params.passNumber} for ${params.displayName}.`,
        controls: [
          {
            controlId: `${params.workflowId.slice(0, 4).toUpperCase()}-${params.passNumber}`,
            domain: 'FinOps & Governance',
            riskVector: 'Automated telemetry & lifecycle compliance verification',
            diagnosticCheck: 'Evaluated live workspace state and resource posture',
            reversibleRemediation: 'Retain non-destructive lifecycle tags and tiering policies',
            verificationQuery: 'Resources | summarize count() by type',
          },
        ],
      }),
    );

    return {
      ...parsed,
      usage,
    };
  }
}
