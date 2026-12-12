import crypto from 'node:crypto';
import { ConfigurationError } from '../config/env.js';
import type {
  AutonomousWorkflowHandler,
  WorkflowHandlerOutput,
  WorkflowRuntimeContext,
} from './workflowContracts.js';

export const wf07SecurityPostureAuditor: AutonomousWorkflowHandler = {
  workflowId: 'wf07-security-posture-auditor',

  async execute(ctx: WorkflowRuntimeContext): Promise<WorkflowHandlerOutput> {
    if (!ctx.arm) {
      throw new ConfigurationError(
        'wf07-security-posture-auditor requires a configured ArmControlClient.',
      );
    }

    let armApiCalls = 2; // Storage list + RBAC list
    let storageWriteOps = 0;

    const findings = await ctx.arm.auditSecurityPosture();
    const itemsScanned = Math.max(findings.length, 1);
    let itemsOrganized = 0;
    const summaryActions: string[] = [];

    for (const finding of findings) {
      if (
        !ctx.dryRun &&
        finding.resourceType.toLowerCase() === 'microsoft.storage/storageaccounts'
      ) {
        if (
          ctx.canAffordIncrement({
            functionExecutions: 1,
            armApiCalls: armApiCalls + 1,
            storageWriteOps,
          })
        ) {
          await ctx.arm.mergeResourceTags(finding.resourceId, {
            azurereupper_sec_finding: finding.findingCode,
            azurereupper_sec_severity: finding.severity,
            azurereupper_sec_audited_date: ctx.dateUtc,
          });
          armApiCalls += 1;
        }
      }
      itemsOrganized += 1;
      if (summaryActions.length < 6) {
        summaryActions.push(
          `[${finding.severity}] ${finding.findingCode} on ${finding.resourceName}: ${finding.description}`,
        );
      }
    }

    const posturePayload = JSON.stringify(
      {
        auditedAtUtc: ctx.nowUtc.toISOString(),
        findingsCount: findings.length,
        findings,
      },
      null,
      2,
    );
    const attestationSha256 = crypto
      .createHash('sha256')
      .update(posturePayload)
      .digest('hex');

    if (ctx.storage && !ctx.dryRun) {
      const container = ctx.config.targetContainers[0] ?? 'exports';
      const pathName = `azurereupper-manifests/security/${ctx.dateUtc}-posture.json`;
      await ctx.storage.writeBufferBlob(
        container,
        pathName,
        Buffer.from(posturePayload, 'utf8'),
        'application/json',
        {
          workflow: 'wf07-security-posture-auditor',
          sha256_attestation: attestationSha256,
        },
      );
      storageWriteOps += 1;
    }

    if (summaryActions.length === 0) {
      summaryActions.push(
        `Security posture verified clean (0 TLS/PublicAccess/Owner-sprawl findings; attestation ${attestationSha256.slice(0, 12)}).`,
      );
    }

    return {
      itemsScanned,
      itemsOrganized,
      bytesProcessed: Buffer.byteLength(posturePayload, 'utf8'),
      summaryActions,
      usage: {
        functionExecutions: 1,
        armApiCalls,
        storageWriteOps,
      },
    };
  },
};
