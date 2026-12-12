#!/usr/bin/env node
import { createDashboardServer } from '../dashboard/server.js';
import { renderDailyReportMarkdown } from '../reporting/dailyReporter.js';
import { createRuntimeBundle } from '../runtime/bootstrap.js';
import { WORKFLOW_REGISTRY } from '../types/domain.js';
import { resolveWorkflowHandler } from '../workflows/index.js';

interface ParsedArgs {
  readonly command: string;
  readonly flags: Record<string, string | boolean>;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  const command = args[0] && !args[0].startsWith('-') ? args[0] : 'help';
  const flags: Record<string, string | boolean> = {};

  for (let i = command === 'help' && args[0]?.startsWith('-') ? 0 : 1; i < args.length; i++) {
    const token = args[i];
    if (!token || !token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = args[i + 1];
    if (next && !next.startsWith('-')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { command, flags };
}

function printHelp(): void {
  console.log(`
AzureReUpper v1.0.0 — Autonomous 60-Day Multi-Workflow Azure FinOps & Hygiene Agent
===================================================================================

Commands:
  status [--local-ledger]                  Inspect 60-day campaign state & 7-workflow daily spend
  enforce [--local-ledger]                 Poll Cost Management + meter & stop workflows >= $1.00/day
  rearm [--local-ledger]                   Run 00:05 UTC daily re-arm check for next billing day
  run --workflow <wf01..wf07|all>          Execute one or all 7 autonomous cleaning workflows
  report [--local-ledger]                  Generate and dispatch daily report across configured channels
  dashboard [--local-ledger] [--port N]    Launch live FinOps & workflow control-plane dashboard
  list-workflows                           Print all 7 Azure workflows, schedules, and Azure meters
  deploy-guide                             Print exact Azure Bicep & Function deployment commands

Common Flags:
  --local-ledger                           Persist state in ./.azurereupper-local (for local runs/previews)
  --dry-run                                Force reversible read/audit dry-run mode for this command
`);
}

async function main(): Promise<void> {
  const { command, flags } = parseCliArgs(process.argv);
  const useLocalLedger = Boolean(flags['local-ledger']);
  const envOverrides: Partial<Record<string, string>> = {};
  if (flags['dry-run'] === true) {
    envOverrides['AZUREREUPPER_DRY_RUN'] = 'true';
  }
  if (typeof flags['port'] === 'string') {
    envOverrides['AZUREREUPPER_DASHBOARD_PORT'] = flags['port'];
  }

  if (command === 'help' || flags['help']) {
    printHelp();
    return;
  }

  if (command === 'list-workflows') {
    console.log('\n7 Isolated Azure & AI Workflows (1 Dedicated Resource Group Each):\n');
    for (const wf of WORKFLOW_REGISTRY) {
      console.log(`  [${wf.shortCode.toUpperCase()}] ${wf.displayName} (${wf.id})`);
      console.log(`         Service Meter : ${wf.azureServiceCategory}`);
      console.log(`         Schedule      : ${wf.scheduleCron}`);
      console.log(`         Safety Policy : ${wf.reversibleMode}\n`);
    }
    return;
  }

  if (command === 'deploy-guide') {
    console.log(`
Azure Subscription Provisioning (8 Isolated Resource Groups: 1 Control Plane + 7 Workers)
-----------------------------------------------------------------------------------------
1. Authenticate Azure CLI:
   az login
   az account set --subscription "<YOUR_SUBSCRIPTION_ID>"

2. Provision Control Plane + 7 Isolated Worker Function Apps + Azure AI Foundry + RBAC:
   az deployment sub create \\
     --name azurereupper-60d-rollout \\
     --location eastus2 \\
     --template-file ./infra/main.bicep \\
     --parameters prefix=azurereupper location=eastus2 reportEmailTo="you@domain.com"

3. Build & Package Single Multi-Role Artifact:
   npm run build
   Compress-Archive -Path host.json,package.json,package-lock.json,node_modules,dist -DestinationPath deploy.zip -Force

4. Deploy Artifact to Control Plane & All 7 Worker Function Apps:
   powershell -ExecutionPolicy Bypass -File ./infra/scripts/deploy-functions.ps1 -Prefix azurereupper -ZipPath ./deploy.zip
`);
    return;
  }

  const bundle = createRuntimeBundle({ useLocalLedger, envOverrides });

  if (command === 'status') {
    const report = await bundle.orchestrator.buildDailyStatusReport();
    console.log(renderDailyReportMarkdown(report));
    return;
  }

  if (command === 'enforce') {
    const summary = await bundle.orchestrator.enforceBudgets();
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  if (command === 'rearm') {
    const res = await bundle.orchestrator.rearmForNewUtcDay();
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === 'report') {
    const report = await bundle.orchestrator.buildDailyStatusReport();
    const outcome = await bundle.reporter.dispatch(report);
    console.log(outcome.markdown);
    console.log(
      `\nReport persisted to: ${outcome.artifactLocation}\nDelivered channels: ${outcome.channelsDelivered.join(', ')}`,
    );
    if (outcome.channelErrors.length > 0) {
      console.error('Channel delivery warnings:', outcome.channelErrors);
    }
    return;
  }

  if (command === 'run') {
    const target = typeof flags['workflow'] === 'string' ? flags['workflow'] : 'all';
    const targets =
      target === 'all'
        ? WORKFLOW_REGISTRY.map((w) => w.id)
        : [resolveWorkflowHandler(target).workflowId];

    for (const wfId of targets) {
      try {
        const result = await bundle.orchestrator.runWorkflow(wfId);
        console.log(
          `[${wfId}] scanned=${result.itemsScanned} organized=${result.itemsOrganized} skippedBudget=${result.skippedDueToBudget} effectiveSpend=$${result.postRunLedger.effectiveSpendUsd.toFixed(4)}`,
        );
        for (const line of result.summaryActions) {
          console.log(`   -> ${line}`);
        }
      } catch (err) {
        console.error(
          `[${wfId}] FAILED: ${err instanceof Error ? err.message : String(err)}`,
        );
        if (targets.length === 1) {
          process.exitCode = 1;
        }
      }
    }
    return;
  }

  if (command === 'dashboard') {
    await bundle.orchestrator.ensureInitialized();
    const server = createDashboardServer(bundle);
    const port = bundle.config.dashboardPort;
    server.listen(port, '127.0.0.1', () => {
      console.log(
        `AzureReUpper Control Plane Dashboard listening on http://127.0.0.1:${port} (storageMode=${bundle.storageMode})`,
      );
    });
    return;
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
