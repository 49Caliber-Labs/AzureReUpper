import { DefaultAzureCredential, type TokenCredential } from '@azure/identity';
import { ConfigurationError } from '../config/env.js';
import { defaultFetchTransport, type HttpTransport } from './http.js';

const ARM_BASE = 'https://management.azure.com';
const ARM_SCOPE = 'https://management.azure.com/.default';

export interface CostQueryResult {
  readonly scope: string;
  readonly totalCostUsd: number;
  readonly currency: string;
  readonly rowsCount: number;
}

export interface OrphanResourceRecord {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly resourceGroup: string;
  readonly location: string;
  readonly tags: Record<string, string>;
  readonly orphanReason: string;
}

export interface AdvisorRecommendationRecord {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly impact: string;
  readonly impactedField: string;
  readonly impactedValue: string;
  readonly problem: string;
  readonly solution: string;
}

export interface SecurityFindingRecord {
  readonly resourceId: string;
  readonly resourceName: string;
  readonly resourceType: string;
  readonly severity: 'HIGH' | 'MEDIUM' | 'LOW';
  readonly findingCode: string;
  readonly description: string;
}

export interface ArmControlClient {
  stopFunctionApp(resourceGroup: string, functionAppName: string): Promise<void>;
  startFunctionApp(resourceGroup: string, functionAppName: string): Promise<void>;
  getFunctionAppState(resourceGroup: string, functionAppName: string): Promise<string>;
  triggerFunctionAppTickAsync?(
    resourceGroup: string,
    functionAppName: string,
  ): Promise<{ dispatched: boolean; host: string }>;
  queryResourceGroupCostUsd(
    resourceGroup: string,
    fromIsoUtc: string,
    toIsoUtc: string,
  ): Promise<CostQueryResult>;
  querySubscriptionCostByResourceGroupUsd(
    fromIsoUtc: string,
    toIsoUtc: string,
  ): Promise<Map<string, number>>;
  queryOrphanedResources(): Promise<OrphanResourceRecord[]>;
  listAdvisorRecommendations(): Promise<AdvisorRecommendationRecord[]>;
  auditSecurityPosture(): Promise<SecurityFindingRecord[]>;
  mergeResourceTags(resourceId: string, tagsToMerge: Record<string, string>): Promise<void>;
}

interface CostManagementRawResponse {
  properties?: {
    columns?: Array<{ name: string; type: string }>;
    rows?: Array<Array<string | number>>;
  };
}

interface ResourceGraphRawResponse {
  data?: Array<{
    id: string;
    name: string;
    type: string;
    resourceGroup: string;
    location: string;
    tags?: Record<string, string> | null;
    orphanReason?: string;
  }>;
}

interface AdvisorListResponse {
  value?: Array<{
    id: string;
    name: string;
    properties?: {
      category?: string;
      impact?: string;
      impactedField?: string;
      impactedValue?: string;
      shortDescription?: {
        problem?: string;
        solution?: string;
      };
    };
  }>;
}

interface StorageAccountListResponse {
  value?: Array<{
    id: string;
    name: string;
    type: string;
    properties?: {
      allowBlobPublicAccess?: boolean;
      minimumTlsVersion?: string;
      supportsHttpsTrafficOnly?: boolean;
    };
  }>;
}

interface RoleAssignmentListResponse {
  value?: Array<{
    id: string;
    name: string;
    type: string;
    properties?: {
      roleDefinitionId?: string;
      principalId?: string;
      principalType?: string;
      scope?: string;
    };
  }>;
}

export class AzureArmClient implements ArmControlClient {
  private readonly subscriptionId: string;
  private readonly credential: TokenCredential;
  private readonly transport: HttpTransport;

  constructor(options: {
    subscriptionId: string;
    credential?: TokenCredential;
    transport?: HttpTransport;
  }) {
    if (!options.subscriptionId) {
      throw new ConfigurationError(
        'AZURE_SUBSCRIPTION_ID is required to invoke live Azure Resource Manager APIs.',
      );
    }
    this.subscriptionId = options.subscriptionId;
    this.credential = options.credential ?? new DefaultAzureCredential();
    this.transport = options.transport ?? defaultFetchTransport;
  }

  private async authHeaders(): Promise<Record<string, string>> {
    const token = await this.credential.getToken(ARM_SCOPE);
    if (!token?.token) {
      throw new ConfigurationError(
        'Failed to acquire Azure Resource Manager bearer token via DefaultAzureCredential.',
      );
    }
    return {
      Authorization: `Bearer ${token.token}`,
    };
  }

  public async stopFunctionApp(resourceGroup: string, functionAppName: string): Promise<void> {
    const headers = await this.authHeaders();
    const url = `${ARM_BASE}/subscriptions/${encodeURIComponent(this.subscriptionId)}/resourceGroups/${encodeURIComponent(resourceGroup)}/providers/Microsoft.Web/sites/${encodeURIComponent(functionAppName)}/stop?api-version=2023-12-01`;
    await this.transport({
      method: 'POST',
      url,
      headers,
    });
  }

  public async startFunctionApp(resourceGroup: string, functionAppName: string): Promise<void> {
    const headers = await this.authHeaders();
    const url = `${ARM_BASE}/subscriptions/${encodeURIComponent(this.subscriptionId)}/resourceGroups/${encodeURIComponent(resourceGroup)}/providers/Microsoft.Web/sites/${encodeURIComponent(functionAppName)}/start?api-version=2023-12-01`;
    await this.transport({
      method: 'POST',
      url,
      headers,
    });
  }

  public async getFunctionAppState(
    resourceGroup: string,
    functionAppName: string,
  ): Promise<string> {
    const headers = await this.authHeaders();
    const url = `${ARM_BASE}/subscriptions/${encodeURIComponent(this.subscriptionId)}/resourceGroups/${encodeURIComponent(resourceGroup)}/providers/Microsoft.Web/sites/${encodeURIComponent(functionAppName)}?api-version=2023-12-01`;
    const res = await this.transport<{ properties?: { state?: string } }>({
      method: 'GET',
      url,
      headers,
    });
    return res.data.properties?.state ?? 'Unknown';
  }

  public async triggerFunctionAppTickAsync(
    resourceGroup: string,
    functionAppName: string,
  ): Promise<{ dispatched: boolean; host: string }> {
    const headers = await this.authHeaders();
    const siteUrl = `${ARM_BASE}/subscriptions/${encodeURIComponent(this.subscriptionId)}/resourceGroups/${encodeURIComponent(resourceGroup)}/providers/Microsoft.Web/sites/${encodeURIComponent(functionAppName)}?api-version=2023-12-01`;
    const siteRes = await this.transport<{
      properties?: { defaultHostName?: string; state?: string };
    }>({
      method: 'GET',
      url: siteUrl,
      headers,
    });

    const host = siteRes.data.properties?.defaultHostName ?? '';
    const state = siteRes.data.properties?.state ?? 'Unknown';
    if (!host) {
      throw new Error(`Could not resolve defaultHostName for ${functionAppName}`);
    }

    if (state.toLowerCase() !== 'running') {
      await this.startFunctionApp(resourceGroup, functionAppName);
      for (let check = 0; check < 4; check++) {
        await new Promise<void>((resolve) => setTimeout(resolve, 1000));
        const polled = await this.getFunctionAppState(resourceGroup, functionAppName).catch(
          () => 'Unknown',
        );
        if (polled.toLowerCase() === 'running') {
          break;
        }
      }
    }

    const keysUrl = `${ARM_BASE}/subscriptions/${encodeURIComponent(this.subscriptionId)}/resourceGroups/${encodeURIComponent(resourceGroup)}/providers/Microsoft.Web/sites/${encodeURIComponent(functionAppName)}/host/default/listkeys?api-version=2023-12-01`;
    const keysRes = await this.transport<{
      masterKey?: string;
      functionKeys?: Record<string, string>;
    }>({
      method: 'POST',
      url: keysUrl,
      headers,
    });

    const key =
      keysRes.data.masterKey ?? keysRes.data.functionKeys?.['default'] ?? '';
    const tickUrl = `https://${host}/api/tick?code=${encodeURIComponent(key)}`;

    // Fire-and-forget dispatch with cold-start retry if host briefly returns 403/502/503 right after waking
    const dispatchWithWarmupRetry = async (): Promise<void> => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const resp = await fetch(tickUrl, { method: 'POST' });
          if (resp.status !== 403 && resp.status !== 502 && resp.status !== 503) {
            return;
          }
        } catch {
          // Ignore transient socket error during cold-start
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 1500));
      }
    };

    const dispatchPromise = dispatchWithWarmupRetry();
    await Promise.race([
      dispatchPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 2200)),
    ]);

    return { dispatched: true, host };
  }

  public async queryResourceGroupCostUsd(
    resourceGroup: string,
    fromIsoUtc: string,
    toIsoUtc: string,
  ): Promise<CostQueryResult> {
    const headers = await this.authHeaders();
    const scope = `/subscriptions/${encodeURIComponent(this.subscriptionId)}/resourceGroups/${encodeURIComponent(resourceGroup)}`;
    const url = `${ARM_BASE}${scope}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`;

    const payload = {
      type: 'ActualCost',
      timeframe: 'Custom',
      timePeriod: {
        from: fromIsoUtc,
        to: toIsoUtc,
      },
      dataset: {
        granularity: 'None',
        aggregation: {
          totalCostUSD: {
            name: 'CostUSD',
            function: 'Sum',
          },
        },
      },
    };

    const res = await this.transport<CostManagementRawResponse>({
      method: 'POST',
      url,
      headers,
      body: payload,
    });

    const cols = res.data.properties?.columns ?? [];
    const rows = res.data.properties?.rows ?? [];
    const costIdx = cols.findIndex(
      (c) => c.name === 'CostUSD' || c.name === 'PreTaxCost' || c.name === 'Cost',
    );
    const currencyIdx = cols.findIndex((c) => c.name === 'Currency');

    let totalCostUsd = 0;
    let currency = 'USD';
    for (const row of rows) {
      const val = costIdx >= 0 ? Number(row[costIdx] ?? 0) : Number(row[0] ?? 0);
      if (!Number.isNaN(val)) {
        totalCostUsd += val;
      }
      if (currencyIdx >= 0 && typeof row[currencyIdx] === 'string') {
        currency = row[currencyIdx] as string;
      }
    }

    return {
      scope,
      totalCostUsd: Number(totalCostUsd.toFixed(6)),
      currency,
      rowsCount: rows.length,
    };
  }

  public async querySubscriptionCostByResourceGroupUsd(
    fromIsoUtc: string,
    toIsoUtc: string,
  ): Promise<Map<string, number>> {
    const headers = await this.authHeaders();
    const scope = `/subscriptions/${encodeURIComponent(this.subscriptionId)}`;
    const url = `${ARM_BASE}${scope}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`;

    const payload = {
      type: 'ActualCost',
      timeframe: 'Custom',
      timePeriod: {
        from: fromIsoUtc,
        to: toIsoUtc,
      },
      dataset: {
        granularity: 'None',
        aggregation: {
          totalCostUSD: {
            name: 'CostUSD',
            function: 'Sum',
          },
        },
        grouping: [
          {
            type: 'Dimension',
            name: 'ResourceGroupName',
          },
        ],
      },
    };

    const res = await this.transport<CostManagementRawResponse>({
      method: 'POST',
      url,
      headers,
      body: payload,
    });

    const cols = res.data.properties?.columns ?? [];
    const rows = res.data.properties?.rows ?? [];
    const costIdx = cols.findIndex((c) => c.name === 'CostUSD' || c.name === 'Cost');
    const rgIdx = cols.findIndex((c) => c.name === 'ResourceGroupName');

    const map = new Map<string, number>();
    for (const row of rows) {
      const rgName = rgIdx >= 0 ? String(row[rgIdx] ?? '').toLowerCase() : '';
      const cost = costIdx >= 0 ? Number(row[costIdx] ?? 0) : 0;
      if (rgName && !Number.isNaN(cost)) {
        map.set(rgName, (map.get(rgName) ?? 0) + cost);
      }
    }
    return map;
  }

  public async queryOrphanedResources(): Promise<OrphanResourceRecord[]> {
    const headers = await this.authHeaders();
    const url = `${ARM_BASE}/providers/Microsoft.ResourceGraph/resources?api-version=2022-10-01`;

    const kql = [
      'Resources',
      "| where (type =~ 'microsoft.compute/disks' and isempty(managedBy) and tostring(properties.diskState) =~ 'Unattached')",
      "   or (type =~ 'microsoft.network/networkinterfaces' and isempty(properties.virtualMachine))",
      "   or (type =~ 'microsoft.network/publicipaddresses' and isempty(properties.ipConfiguration))",
      "   or (type =~ 'microsoft.compute/snapshots' and todatetime(properties.timeCreated) < ago(60d))",
      "| extend orphanReason = case(type =~ 'microsoft.compute/disks', 'UnattachedManagedDisk', type =~ 'microsoft.network/networkinterfaces', 'UnattachedNIC', type =~ 'microsoft.network/publicipaddresses', 'UnassociatedPublicIP', 'AgedSnapshot60d')",
      '| project id, name, type, resourceGroup, location, tags, orphanReason',
      '| limit 100',
    ].join('\n');

    const res = await this.transport<ResourceGraphRawResponse>({
      method: 'POST',
      url,
      headers,
      body: {
        subscriptions: [this.subscriptionId],
        query: kql,
      },
    });

    return (res.data.data ?? []).map((item) => ({
      id: item.id,
      name: item.name,
      type: item.type,
      resourceGroup: item.resourceGroup,
      location: item.location,
      tags: item.tags ?? {},
      orphanReason: item.orphanReason ?? 'OrphanedResource',
    }));
  }

  public async listAdvisorRecommendations(): Promise<AdvisorRecommendationRecord[]> {
    const headers = await this.authHeaders();
    const url = `${ARM_BASE}/subscriptions/${encodeURIComponent(this.subscriptionId)}/providers/Microsoft.Advisor/recommendations?api-version=2023-01-01`;
    const res = await this.transport<AdvisorListResponse>({
      method: 'GET',
      url,
      headers,
    });

    return (res.data.value ?? []).map((item) => ({
      id: item.id,
      name: item.name,
      category: item.properties?.category ?? 'OperationalExcellence',
      impact: item.properties?.impact ?? 'Low',
      impactedField: item.properties?.impactedField ?? '',
      impactedValue: item.properties?.impactedValue ?? '',
      problem: item.properties?.shortDescription?.problem ?? 'Advisor recommendation',
      solution: item.properties?.shortDescription?.solution ?? 'Review resource posture',
    }));
  }

  public async auditSecurityPosture(): Promise<SecurityFindingRecord[]> {
    const headers = await this.authHeaders();
    const findings: SecurityFindingRecord[] = [];

    // 1. Storage Account TLS, HTTPS-only, and Public Blob Access posture
    const storageUrl = `${ARM_BASE}/subscriptions/${encodeURIComponent(this.subscriptionId)}/providers/Microsoft.Storage/storageAccounts?api-version=2023-05-01`;
    const storageRes = await this.transport<StorageAccountListResponse>({
      method: 'GET',
      url: storageUrl,
      headers,
    });

    for (const acct of storageRes.data.value ?? []) {
      if (acct.properties?.allowBlobPublicAccess === true) {
        findings.push({
          resourceId: acct.id,
          resourceName: acct.name,
          resourceType: acct.type,
          severity: 'HIGH',
          findingCode: 'STORAGE_PUBLIC_BLOB_ACCESS',
          description: `Storage account '${acct.name}' permits anonymous public blob access.`,
        });
      }
      if (acct.properties?.supportsHttpsTrafficOnly === false) {
        findings.push({
          resourceId: acct.id,
          resourceName: acct.name,
          resourceType: acct.type,
          severity: 'HIGH',
          findingCode: 'STORAGE_HTTP_ALLOWED',
          description: `Storage account '${acct.name}' does not enforce HTTPS-only traffic.`,
        });
      }
      if (
        acct.properties?.minimumTlsVersion &&
        acct.properties.minimumTlsVersion !== 'TLS1_2'
      ) {
        findings.push({
          resourceId: acct.id,
          resourceName: acct.name,
          resourceType: acct.type,
          severity: 'MEDIUM',
          findingCode: 'STORAGE_LEGACY_TLS',
          description: `Storage account '${acct.name}' uses minimum TLS version '${acct.properties.minimumTlsVersion}' instead of TLS1_2.`,
        });
      }
    }

    // 2. Subscription-root Owner role assignment breadth check
    const subScope = `/subscriptions/${this.subscriptionId}`;
    const rbacUrl = `${ARM_BASE}${subScope}/providers/Microsoft.Authorization/roleAssignments?api-version=2022-04-01`;
    const rbacRes = await this.transport<RoleAssignmentListResponse>({
      method: 'GET',
      url: rbacUrl,
      headers,
    });

    // Built-in Owner role GUID: 8e3af657-a8ff-443c-a75c-2fe8c4bcb635
    const ownerAssignments = (rbacRes.data.value ?? []).filter(
      (r) =>
        r.properties?.scope?.toLowerCase() === subScope.toLowerCase() &&
        r.properties?.roleDefinitionId?.toLowerCase().endsWith('8e3af657-a8ff-443c-a75c-2fe8c4bcb635'),
    );

    if (ownerAssignments.length > 3) {
      findings.push({
        resourceId: subScope,
        resourceName: this.subscriptionId,
        resourceType: 'Microsoft.Authorization/roleAssignments',
        severity: 'MEDIUM',
        findingCode: 'EXCESSIVE_SUBSCRIPTION_OWNERS',
        description: `Subscription has ${ownerAssignments.length} root-scoped Owner role assignments (recommended <= 3).`,
      });
    }

    return findings;
  }

  public async mergeResourceTags(
    resourceId: string,
    tagsToMerge: Record<string, string>,
  ): Promise<void> {
    const headers = await this.authHeaders();
    const cleanId = resourceId.startsWith('/') ? resourceId : `/${resourceId}`;
    const url = `${ARM_BASE}${cleanId}/providers/Microsoft.Resources/tags/default?api-version=2022-09-01`;
    await this.transport({
      method: 'PATCH',
      url,
      headers,
      body: {
        operation: 'Merge',
        properties: {
          tags: tagsToMerge,
        },
      },
    });
  }
}
