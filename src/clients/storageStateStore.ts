import fs from 'node:fs';
import path from 'node:path';
import { DefaultAzureCredential, type TokenCredential } from '@azure/identity';
import { TableClient, type TableEntity } from '@azure/data-tables';
import { ConfigurationError } from '../config/env.js';
import type {
  CampaignState,
  DailyStatusReport,
  WorkflowDailyLedger,
  WorkflowId,
  WorkflowPersistentState,
} from '../types/domain.js';

export interface StateStore {
  initialize(): Promise<void>;
  tryAcquireWorkflowLease(
    workflowId: WorkflowId,
    ownerId: string,
    ttlMs: number,
    nowMs?: number,
  ): Promise<boolean>;
  releaseWorkflowLease(workflowId: WorkflowId, ownerId: string): Promise<void>;
  getCampaignState(): Promise<CampaignState | null>;
  saveCampaignState(state: CampaignState): Promise<void>;
  getWorkflowState(workflowId: WorkflowId): Promise<WorkflowPersistentState | null>;
  saveWorkflowState(state: WorkflowPersistentState): Promise<void>;
  listWorkflowStates(): Promise<WorkflowPersistentState[]>;
  getDailyLedger(dateUtc: string, workflowId: WorkflowId): Promise<WorkflowDailyLedger | null>;
  saveDailyLedger(ledger: WorkflowDailyLedger): Promise<void>;
  listDailyLedgersForDate(dateUtc: string): Promise<WorkflowDailyLedger[]>;
  listAllDailyLedgers(): Promise<WorkflowDailyLedger[]>;
  saveDailyReportArtifact(report: DailyStatusReport, markdown: string): Promise<string>;
}

const TABLE_LEDGER = 'AzureReUpperDailyLedger';
const TABLE_STATE = 'AzureReUpperControlState';

function getRestStatusCode(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null && 'statusCode' in err) {
    return (err as { statusCode?: number }).statusCode;
  }
  return undefined;
}

function isRestNotFound(err: unknown): boolean {
  return getRestStatusCode(err) === 404;
}

function isRestConflict(err: unknown): boolean {
  return getRestStatusCode(err) === 409;
}

function isRestPreconditionFailed(err: unknown): boolean {
  return getRestStatusCode(err) === 412;
}

export class AzureTableStateStore implements StateStore {
  private readonly ledgerTable: TableClient;
  private readonly stateTable: TableClient;
  private initialized = false;
  private readonly reportSaver?: (
    report: DailyStatusReport,
    markdown: string,
  ) => Promise<string>;

  constructor(options: {
    connectionString?: string;
    accountName?: string;
    credential?: TokenCredential;
    reportSaver?: (report: DailyStatusReport, markdown: string) => Promise<string>;
  }) {
    if (options.connectionString && options.connectionString.trim().length > 0) {
      this.ledgerTable = TableClient.fromConnectionString(
        options.connectionString,
        TABLE_LEDGER,
      );
      this.stateTable = TableClient.fromConnectionString(options.connectionString, TABLE_STATE);
    } else if (options.accountName && options.accountName.trim().length > 0) {
      const cred = options.credential ?? new DefaultAzureCredential();
      const url = `https://${options.accountName}.table.core.windows.net`;
      this.ledgerTable = new TableClient(url, TABLE_LEDGER, cred);
      this.stateTable = new TableClient(url, TABLE_STATE, cred);
    } else {
      throw new ConfigurationError(
        'AzureTableStateStore requires AZUREREUPPER_STORAGE_CONNECTION_STRING or AZUREREUPPER_STORAGE_ACCOUNT_NAME.',
      );
    }
    this.reportSaver = options.reportSaver;
  }

  public async initialize(): Promise<void> {
    if (this.initialized) return;
    try {
      await this.ledgerTable.createTable();
    } catch (err) {
      if (!isRestConflict(err)) throw err;
    }
    try {
      await this.stateTable.createTable();
    } catch (err) {
      if (!isRestConflict(err)) throw err;
    }
    this.initialized = true;
  }

  public async tryAcquireWorkflowLease(
    workflowId: WorkflowId,
    ownerId: string,
    ttlMs: number,
    nowMs = Date.now(),
  ): Promise<boolean> {
    await this.initialize();
    const expiresAtMs = nowMs + ttlMs;
    try {
      const existing = await this.stateTable.getEntity<{
        ownerId?: string;
        expiresAtMs?: number;
      }>('LEASE', workflowId);

      if (
        typeof existing.expiresAtMs === 'number' &&
        existing.expiresAtMs > nowMs &&
        existing.ownerId !== ownerId
      ) {
        return false;
      }

      await this.stateTable.updateEntity(
        {
          partitionKey: 'LEASE',
          rowKey: workflowId,
          ownerId,
          expiresAtMs,
        },
        'Replace',
        { etag: existing.etag },
      );
      return true;
    } catch (err) {
      if (isRestPreconditionFailed(err) || isRestConflict(err)) {
        return false;
      }
      if (isRestNotFound(err)) {
        try {
          await this.stateTable.createEntity({
            partitionKey: 'LEASE',
            rowKey: workflowId,
            ownerId,
            expiresAtMs,
          });
          return true;
        } catch (createErr) {
          if (isRestConflict(createErr) || isRestPreconditionFailed(createErr)) {
            return false;
          }
          throw createErr;
        }
      }
      throw err;
    }
  }

  public async releaseWorkflowLease(
    workflowId: WorkflowId,
    ownerId: string,
  ): Promise<void> {
    try {
      const existing = await this.stateTable.getEntity<{
        ownerId?: string;
        expiresAtMs?: number;
      }>('LEASE', workflowId);
      if (existing.ownerId !== ownerId) return;
      await this.stateTable.updateEntity(
        {
          partitionKey: 'LEASE',
          rowKey: workflowId,
          ownerId,
          expiresAtMs: 0,
        },
        'Replace',
        { etag: existing.etag },
      );
    } catch {
      // Best-effort release; TTL automatically expires stale leases
    }
  }

  public async getCampaignState(): Promise<CampaignState | null> {
    try {
      const entity = await this.stateTable.getEntity<{ payloadJson: string }>(
        'CAMPAIGN',
        'ACTIVE',
      );
      return JSON.parse(entity.payloadJson) as CampaignState;
    } catch (err) {
      if (isRestNotFound(err)) return null;
      throw err;
    }
  }

  public async saveCampaignState(state: CampaignState): Promise<void> {
    const entity: TableEntity<{ payloadJson: string }> = {
      partitionKey: 'CAMPAIGN',
      rowKey: 'ACTIVE',
      payloadJson: JSON.stringify(state),
    };
    await this.stateTable.upsertEntity(entity, 'Replace');
  }

  public async getWorkflowState(
    workflowId: WorkflowId,
  ): Promise<WorkflowPersistentState | null> {
    try {
      const entity = await this.stateTable.getEntity<{ payloadJson: string }>(
        'WORKFLOW',
        workflowId,
      );
      return JSON.parse(entity.payloadJson) as WorkflowPersistentState;
    } catch (err) {
      if (isRestNotFound(err)) return null;
      throw err;
    }
  }

  public async saveWorkflowState(state: WorkflowPersistentState): Promise<void> {
    const entity: TableEntity<{ payloadJson: string }> = {
      partitionKey: 'WORKFLOW',
      rowKey: state.workflowId,
      payloadJson: JSON.stringify(state),
    };
    await this.stateTable.upsertEntity(entity, 'Replace');
  }

  public async listWorkflowStates(): Promise<WorkflowPersistentState[]> {
    const results: WorkflowPersistentState[] = [];
    const iter = this.stateTable.listEntities<{ payloadJson: string }>({
      queryOptions: { filter: "PartitionKey eq 'WORKFLOW'" },
    });
    for await (const entity of iter) {
      results.push(JSON.parse(entity.payloadJson) as WorkflowPersistentState);
    }
    return results;
  }

  public async getDailyLedger(
    dateUtc: string,
    workflowId: WorkflowId,
  ): Promise<WorkflowDailyLedger | null> {
    try {
      const entity = await this.ledgerTable.getEntity<{ payloadJson: string }>(
        dateUtc,
        workflowId,
      );
      return JSON.parse(entity.payloadJson) as WorkflowDailyLedger;
    } catch (err) {
      if (isRestNotFound(err)) return null;
      throw err;
    }
  }

  public async saveDailyLedger(ledger: WorkflowDailyLedger): Promise<void> {
    const entity: TableEntity<{
      payloadJson: string;
      status: string;
      effectiveSpendUsd: number;
    }> = {
      partitionKey: ledger.dateUtc,
      rowKey: ledger.workflowId,
      status: ledger.status,
      effectiveSpendUsd: ledger.effectiveSpendUsd,
      payloadJson: JSON.stringify(ledger),
    };
    await this.ledgerTable.upsertEntity(entity, 'Replace');
  }

  public async listDailyLedgersForDate(dateUtc: string): Promise<WorkflowDailyLedger[]> {
    const safeDate = dateUtc.replace(/[^0-9-]/g, '');
    const results: WorkflowDailyLedger[] = [];
    const iter = this.ledgerTable.listEntities<{ payloadJson: string }>({
      queryOptions: { filter: `PartitionKey eq '${safeDate}'` },
    });
    for await (const entity of iter) {
      results.push(JSON.parse(entity.payloadJson) as WorkflowDailyLedger);
    }
    return results;
  }

  public async listAllDailyLedgers(): Promise<WorkflowDailyLedger[]> {
    const results: WorkflowDailyLedger[] = [];
    const iter = this.ledgerTable.listEntities<{ payloadJson: string }>();
    for await (const entity of iter) {
      if (entity.payloadJson) {
        results.push(JSON.parse(entity.payloadJson) as WorkflowDailyLedger);
      }
    }
    return results;
  }

  public async saveDailyReportArtifact(
    report: DailyStatusReport,
    markdown: string,
  ): Promise<string> {
    if (this.reportSaver) {
      return await this.reportSaver(report, markdown);
    }
    const entity: TableEntity<{ reportJson: string; markdown: string }> = {
      partitionKey: 'DAILY_REPORT',
      rowKey: report.reportDateUtc,
      reportJson: JSON.stringify(report),
      markdown,
    };
    await this.stateTable.upsertEntity(entity, 'Replace');
    return `table://${TABLE_STATE}/DAILY_REPORT/${report.reportDateUtc}`;
  }
}

interface LocalLedgerDiskShape {
  campaign: CampaignState | null;
  workflows: Record<string, WorkflowPersistentState>;
  ledgers: Record<string, WorkflowDailyLedger>;
  leases?: Record<string, { ownerId: string; expiresAtMs: number }>;
}

export class FileBackedStateStore implements StateStore {
  private readonly rootDir: string;
  private readonly dbFile: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
    this.dbFile = path.join(this.rootDir, 'azurereupper-state.json');
  }

  public async initialize(): Promise<void> {
    fs.mkdirSync(path.join(this.rootDir, 'reports'), { recursive: true });
    if (!fs.existsSync(this.dbFile)) {
      const initial: LocalLedgerDiskShape = {
        campaign: null,
        workflows: {},
        ledgers: {},
        leases: {},
      };
      fs.writeFileSync(this.dbFile, JSON.stringify(initial, null, 2), 'utf8');
    }
  }

  public async tryAcquireWorkflowLease(
    workflowId: WorkflowId,
    ownerId: string,
    ttlMs: number,
    nowMs = Date.now(),
  ): Promise<boolean> {
    await this.initialize();
    const db = this.readDb();
    db.leases = db.leases ?? {};
    const cur = db.leases[workflowId];
    if (cur && cur.expiresAtMs > nowMs && cur.ownerId !== ownerId) {
      return false;
    }
    db.leases[workflowId] = { ownerId, expiresAtMs: nowMs + ttlMs };
    this.writeDb(db);
    return true;
  }

  public async releaseWorkflowLease(
    workflowId: WorkflowId,
    ownerId: string,
  ): Promise<void> {
    const db = this.readDb();
    if (db.leases?.[workflowId]?.ownerId === ownerId) {
      db.leases[workflowId] = { ownerId, expiresAtMs: 0 };
      this.writeDb(db);
    }
  }

  private readDb(): LocalLedgerDiskShape {
    if (!fs.existsSync(this.dbFile)) {
      return { campaign: null, workflows: {}, ledgers: {} };
    }
    return JSON.parse(fs.readFileSync(this.dbFile, 'utf8')) as LocalLedgerDiskShape;
  }

  private writeDb(data: LocalLedgerDiskShape): void {
    fs.mkdirSync(this.rootDir, { recursive: true });
    const tmp = `${this.dbFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.dbFile);
  }

  public async getCampaignState(): Promise<CampaignState | null> {
    return this.readDb().campaign;
  }

  public async saveCampaignState(state: CampaignState): Promise<void> {
    const db = this.readDb();
    db.campaign = state;
    this.writeDb(db);
  }

  public async getWorkflowState(
    workflowId: WorkflowId,
  ): Promise<WorkflowPersistentState | null> {
    return this.readDb().workflows[workflowId] ?? null;
  }

  public async saveWorkflowState(state: WorkflowPersistentState): Promise<void> {
    const db = this.readDb();
    db.workflows[state.workflowId] = state;
    this.writeDb(db);
  }

  public async listWorkflowStates(): Promise<WorkflowPersistentState[]> {
    return Object.values(this.readDb().workflows);
  }

  public async getDailyLedger(
    dateUtc: string,
    workflowId: WorkflowId,
  ): Promise<WorkflowDailyLedger | null> {
    return this.readDb().ledgers[`${dateUtc}::${workflowId}`] ?? null;
  }

  public async saveDailyLedger(ledger: WorkflowDailyLedger): Promise<void> {
    const db = this.readDb();
    db.ledgers[`${ledger.dateUtc}::${ledger.workflowId}`] = ledger;
    this.writeDb(db);
  }

  public async listDailyLedgersForDate(dateUtc: string): Promise<WorkflowDailyLedger[]> {
    const prefix = `${dateUtc}::`;
    const db = this.readDb();
    return Object.entries(db.ledgers)
      .filter(([k]) => k.startsWith(prefix))
      .map(([, v]) => v);
  }

  public async listAllDailyLedgers(): Promise<WorkflowDailyLedger[]> {
    return Object.values(this.readDb().ledgers);
  }

  public async saveDailyReportArtifact(
    report: DailyStatusReport,
    markdown: string,
  ): Promise<string> {
    const reportsDir = path.join(this.rootDir, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    const mdPath = path.join(reportsDir, `${report.reportDateUtc}-daily-report.md`);
    const jsonPath = path.join(reportsDir, `${report.reportDateUtc}-daily-report.json`);
    fs.writeFileSync(mdPath, markdown, 'utf8');
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
    return mdPath;
  }
}
