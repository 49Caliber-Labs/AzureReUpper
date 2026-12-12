import { DefaultAzureCredential, type TokenCredential } from '@azure/identity';
import { z } from 'zod';
import { ConfigurationError } from '../config/env.js';
import { defaultFetchTransport, type HttpTransport } from './http.js';

const COGNITIVE_SCOPE = 'https://cognitiveservices.azure.com/.default';

export interface AiCompletionUsage {
  readonly promptTokens: number;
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

export interface AiInferenceClient {
  classifyDocumentSample(blobName: string, contentSample: string): Promise<DocumentTaxonomyResult>;
  synthesizeAdvisorPlaybook(
    recommendationsSummaryJson: string,
  ): Promise<AdvisorSynthesisResult>;
}

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

const TaxonomySchema = z.object({
  category: z.string().min(1).max(64),
  project: z.string().min(1).max(64),
  retentionClass: z.enum(['hot-30d', 'cool-90d', 'archive-365d']),
  summary: z.string().min(1).max(200),
});

const SynthesisSchema = z.object({
  prioritizedActions: z
    .array(
      z.object({
        rank: z.number().int().min(1),
        category: z.string(),
        target: z.string(),
        action: z.string(),
        estimatedMonthlySavingsIndicator: z.string(),
      }),
    )
    .max(10),
  executiveSummary: z.string().max(400),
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
    this.endpoint = options.endpoint.replace(/\/+$/, '');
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
      requestBody['max_completion_tokens'] = Math.max(maxTokens * 4, 800);
    } else {
      requestBody['temperature'] = 0.1;
      requestBody['max_tokens'] = maxTokens;
    }

    const res = await this.transport<ChatCompletionResponse>({
      method: 'POST',
      url,
      headers,
      body: requestBody,
    });

    const rawContent = res.data.choices?.[0]?.message?.content ?? '{}';
    const jsonObj = JSON.parse(rawContent) as unknown;
    const parsed = schema.parse(jsonObj);

    const promptTokens = res.data.usage?.prompt_tokens ?? 0;
    const completionTokens = res.data.usage?.completion_tokens ?? 0;

    return {
      parsed,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: res.data.usage?.total_tokens ?? promptTokens + completionTokens,
      },
    };
  }

  public async classifyDocumentSample(
    blobName: string,
    contentSample: string,
  ): Promise<DocumentTaxonomyResult> {
    const truncated = contentSample.slice(0, 1800);
    const { parsed, usage } = await this.chatJson(
      'You classify enterprise cloud storage artifacts into strict JSON with keys: category (kebab-case), project (kebab-case), retentionClass ("hot-30d" | "cool-90d" | "archive-365d"), summary (concise <=160 chars).',
      `Blob path: ${blobName}\nContent excerpt:\n${truncated}`,
      180,
      TaxonomySchema,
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
      'You are an Azure FinOps & SRE architect. Return strict JSON with keys: prioritizedActions (array of up to 5 items with rank, category, target, action, estimatedMonthlySavingsIndicator) and executiveSummary (<=300 chars). Focus only on reversible, zero-downtime hygiene.',
      `Azure Advisor raw findings:\n${truncated}`,
      320,
      SynthesisSchema,
    );

    return {
      ...parsed,
      usage,
    };
  }
}
