import path from 'node:path';
import { AzureAiFoundryClient, type AiInferenceClient } from '../clients/aiFoundryClient.js';
import { AzureArmClient, type ArmControlClient } from '../clients/azureArmClient.js';
import {
  AzureBlobWorkspaceClient,
  type StorageWorkspaceClient,
} from '../clients/blobWorkspaceClient.js';
import {
  AzureTableStateStore,
  FileBackedStateStore,
  type StateStore,
} from '../clients/storageStateStore.js';
import { ConfigurationError, loadConfig, type AppConfig } from '../config/env.js';
import { CampaignOrchestrator } from '../control/orchestrator.js';
import { DailyReportDispatcher } from '../reporting/dailyReporter.js';

export interface RuntimeBundle {
  readonly config: AppConfig;
  readonly stateStore: StateStore;
  readonly arm?: ArmControlClient;
  readonly storage?: StorageWorkspaceClient;
  readonly ai?: AiInferenceClient;
  readonly orchestrator: CampaignOrchestrator;
  readonly reporter: DailyReportDispatcher;
  readonly storageMode: 'azure-table' | 'local-file';
}

export function createRuntimeBundle(options?: {
  useLocalLedger?: boolean;
  envOverrides?: Partial<Record<string, string>>;
}): RuntimeBundle {
  const config = loadConfig(options?.envOverrides);
  const hasAzureStorage =
    config.storageConnectionString.length > 0 || config.storageAccountName.length > 0;

  let storage: StorageWorkspaceClient | undefined;
  if (hasAzureStorage) {
    storage = new AzureBlobWorkspaceClient({
      connectionString: config.storageConnectionString,
      accountName: config.storageAccountName,
    });
  }

  let stateStore: StateStore;
  let storageMode: 'azure-table' | 'local-file';

  if (options?.useLocalLedger || config.localStateDir.length > 0) {
    const dir =
      config.localStateDir.length > 0
        ? config.localStateDir
        : path.resolve(process.cwd(), '.azurereupper-local');
    stateStore = new FileBackedStateStore(dir);
    storageMode = 'local-file';
  } else if (hasAzureStorage) {
    stateStore = new AzureTableStateStore({
      connectionString: config.storageConnectionString,
      accountName: config.storageAccountName,
      reportSaver: storage
        ? async (report, markdown) => {
            const blobPath = `${report.reportDateUtc}/daily-report.md`;
            const jsonPath = `${report.reportDateUtc}/daily-report.json`;
            await storage.writeBufferBlob(
              'azurereupper-reports',
              blobPath,
              Buffer.from(markdown, 'utf8'),
              'text/markdown; charset=utf-8',
            );
            await storage.writeBufferBlob(
              'azurereupper-reports',
              jsonPath,
              Buffer.from(JSON.stringify(report, null, 2), 'utf8'),
              'application/json',
            );
            return `blob://azurereupper-reports/${blobPath}`;
          }
        : undefined,
    });
    storageMode = 'azure-table';
  } else {
    throw new ConfigurationError(
      'No Azure Storage state backend configured. Set AZUREREUPPER_STORAGE_CONNECTION_STRING or AZUREREUPPER_STORAGE_ACCOUNT_NAME for live Azure Table state, or pass --local-ledger (or AZUREREUPPER_LOCAL_STATE_DIR) for local ledger persistence.',
    );
  }

  let arm: ArmControlClient | undefined;
  if (config.subscriptionId.length > 0) {
    arm = new AzureArmClient({ subscriptionId: config.subscriptionId });
  }

  let ai: AiInferenceClient | undefined;
  if (config.openAiEndpoint.length > 0) {
    ai = new AzureAiFoundryClient({
      endpoint: config.openAiEndpoint,
      deployment: config.openAiDeployment,
      apiVersion: config.openAiApiVersion,
      apiKey: config.openAiApiKey,
    });
  }

  const orchestrator = new CampaignOrchestrator({
    config,
    stateStore,
    arm,
    storage,
    ai,
  });

  const reporter = new DailyReportDispatcher({
    config,
    stateStore,
  });

  return {
    config,
    stateStore,
    arm,
    storage,
    ai,
    orchestrator,
    reporter,
    storageMode,
  };
}
