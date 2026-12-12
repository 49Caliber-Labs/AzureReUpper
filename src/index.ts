import { registerAzureFunctionsHost } from './functions/azureFunctionsApp.js';

export * from './types/domain.js';
export * from './config/env.js';
export * from './clients/http.js';
export * from './clients/azureArmClient.js';
export * from './clients/aiFoundryClient.js';
export * from './clients/blobWorkspaceClient.js';
export * from './clients/storageStateStore.js';
export * from './control/costMeter.js';
export * from './control/orchestrator.js';
export * from './reporting/dailyReporter.js';
export * from './workflows/index.js';
export * from './runtime/bootstrap.js';
export * from './dashboard/server.js';
export * from './functions/azureFunctionsApp.js';

// Auto-register triggers when loaded inside the Azure Functions Node worker runtime
// (Y1 sets FUNCTIONS_WORKER_RUNTIME; FC1 Flex Consumption sets AZUREREUPPER_ROLE in appSettings)
if (process.env['FUNCTIONS_WORKER_RUNTIME'] || process.env['AZUREREUPPER_ROLE']) {
  registerAzureFunctionsHost();
}
