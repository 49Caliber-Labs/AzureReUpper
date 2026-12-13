targetScope = 'subscription'

@description('Short lowercase alphanumeric prefix for all AzureReUpper resources.')
@minLength(3)
@maxLength(14)
param prefix string = 'azurereupper'

@description('Primary Azure region for resource groups, Function Apps, Storage, and Azure AI Foundry.')
param location string = 'eastus2'

@description('Azure Functions serverless compute SKU: FC1 (Flex Consumption) or Y1 (Classic Consumption).')
@allowed([
  'FC1'
  'Y1'
])
param computePlanSku string = 'FC1'

@description('Node.js major runtime version for Azure Functions.')
param nodeRuntimeVersion string = '22'

@description('Start date (YYYY-MM-DD UTC) of the 60-day autonomous run.')
param campaignStartDate string = '2026-12-12'

@description('Daily minimum spend floor in USD per individual workflow to clear $1.00/day Azure minimum.')
param dailyTargetFloorUsd string = '1.03'

@description('Daily soft real-time meter cutoff in USD per workflow.')
param dailySoftLimitUsd string = '1.06'

@description('Daily hard spend ceiling in USD per individual workflow ($1.10 * 7 * 60 = $462 < $500).')
param dailyHardLimitUsd string = '1.10'

@description('Global 60-day campaign hard cap in USD (< $500 tier qualification ceiling).')
param globalCampaignCapUsd string = '480.00'

@description('Active non-deprecated Azure OpenAI model name available in the target region.')
param openAiModelName string = 'gpt-5.4-mini'

@description('Active non-deprecated Azure OpenAI model version.')
param openAiModelVersion string = '2026-03-17'

@description('Azure OpenAI deployment SKU name (e.g. DataZoneStandard or GlobalStandard).')
param openAiModelSku string = 'DataZoneStandard'

@description('Control Plane OpenAI deployment capacity (TPM in thousands).')
param openAiCapacity int = 10

@description('Per-worker dedicated OpenAI deployment capacity (TPM in thousands; 7 workers).')
param workerOpenAiCapacity int = 20

@description('Optional webhook URL (Discord, Slack, Microsoft Teams, or JSON) for daily status reports.')
param reportWebhookUrl string = ''

@description('Optional comma-separated recipient email addresses for daily status reports.')
param reportEmailTo string = ''

var workflows = [
  { shortCode: 'wf01', id: 'wf01-blob-tier-organizer' }
  { shortCode: 'wf02', id: 'wf02-ai-document-tagger' }
  { shortCode: 'wf03', id: 'wf03-content-dedup-auditor' }
  { shortCode: 'wf04', id: 'wf04-orphan-resource-janitor' }
  { shortCode: 'wf05', id: 'wf05-log-telemetry-archiver' }
  { shortCode: 'wf06', id: 'wf06-ai-anomaly-advisor' }
  { shortCode: 'wf07', id: 'wf07-security-posture-auditor' }
]

resource ctrlRg 'Microsoft.Resources/resourceGroups@2023-07-01' = {
  name: 'rg-${prefix}-ctrl'
  location: location
  tags: {
    system: prefix
    role: 'control-plane'
    managedBy: 'AzureReUpper'
  }
}

resource workerRgs 'Microsoft.Resources/resourceGroups@2023-07-01' = [for wf in workflows: {
  name: 'rg-${prefix}-${wf.shortCode}'
  location: location
  tags: {
    system: prefix
    role: 'worker'
    workflowId: wf.id
    dailyFloorUsd: dailyTargetFloorUsd
    dailyCapUsd: dailyHardLimitUsd
    managedBy: 'AzureReUpper'
  }
}]

module controlPlane './modules/control-plane.bicep' = {
  name: 'deploy-${prefix}-ctrl'
  scope: ctrlRg
  params: {
    prefix: prefix
    location: location
    computePlanSku: computePlanSku
    nodeRuntimeVersion: nodeRuntimeVersion
    subscriptionId: subscription().subscriptionId
    tenantId: subscription().tenantId
    campaignStartDate: campaignStartDate
    dailyTargetFloorUsd: dailyTargetFloorUsd
    dailyHardLimitUsd: dailyHardLimitUsd
    dailySoftLimitUsd: dailySoftLimitUsd
    globalCampaignCapUsd: globalCampaignCapUsd
    openAiModelName: openAiModelName
    openAiModelVersion: openAiModelVersion
    openAiModelSku: openAiModelSku
    openAiCapacity: openAiCapacity
    reportWebhookUrl: reportWebhookUrl
    reportEmailTo: reportEmailTo
  }
}

module workerApps './modules/worker-app.bicep' = [for (wf, idx) in workflows: {
  name: 'deploy-${prefix}-${wf.shortCode}'
  scope: workerRgs[idx]
  params: {
    prefix: prefix
    location: location
    computePlanSku: computePlanSku
    nodeRuntimeVersion: nodeRuntimeVersion
    shortCode: wf.shortCode
    workflowId: wf.id
    subscriptionId: subscription().subscriptionId
    tenantId: subscription().tenantId
    sharedStorageResourceGroup: ctrlRg.name
    sharedStorageAccountName: controlPlane.outputs.sharedStorageAccountName
    openAiModelName: openAiModelName
    openAiModelVersion: openAiModelVersion
    openAiModelSku: openAiModelSku
    workerOpenAiCapacity: workerOpenAiCapacity
    campaignStartDate: campaignStartDate
    dailyTargetFloorUsd: dailyTargetFloorUsd
    dailyHardLimitUsd: dailyHardLimitUsd
    dailySoftLimitUsd: dailySoftLimitUsd
    globalCampaignCapUsd: globalCampaignCapUsd
  }
}]

// Subscription-level RBAC for Control Plane Managed Identity (stop/start workers + Cost Management Reader)
var costManagementReaderRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '72fafb9e-0641-4937-9268-a91bfd8191a3')
var websiteContributorRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'de139f84-1756-47ae-9be6-808fbbe84772')

resource ctrlCostReaderBinding 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(subscription().id, prefix, 'ctrl-cost-reader')
  properties: {
    roleDefinitionId: costManagementReaderRoleId
    principalId: controlPlane.outputs.controllerPrincipalId
    principalType: 'ServicePrincipal'
  }
}

resource ctrlWebContributorBinding 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(subscription().id, prefix, 'ctrl-web-contributor')
  properties: {
    roleDefinitionId: websiteContributorRoleId
    principalId: controlPlane.outputs.controllerPrincipalId
    principalType: 'ServicePrincipal'
  }
}

// Subscription-level Reader + Tag Contributor for Audit/Hygiene Workers (WF04, WF06, WF07)
var readerRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'acdd72a7-3385-48ef-bd42-f606fba81ae7')
var tagContributorRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4a9ae827-6dc8-4573-8ac7-8239d42aa03f')

resource workerReaderBindings 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (wf, idx) in workflows: {
  name: guid(subscription().id, prefix, wf.shortCode, 'sub-reader')
  properties: {
    roleDefinitionId: readerRoleId
    principalId: workerApps[idx].outputs.workerPrincipalId
    principalType: 'ServicePrincipal'
  }
}]

resource workerTagBindings 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (wf, idx) in workflows: {
  name: guid(subscription().id, prefix, wf.shortCode, 'sub-tag-contributor')
  properties: {
    roleDefinitionId: tagContributorRoleId
    principalId: workerApps[idx].outputs.workerPrincipalId
    principalType: 'ServicePrincipal'
  }
}]

// Grant all 7 workers access to shared state tables & workspace blobs inside ctrlRg
module workerSharedAccess './modules/shared-access-rbac.bicep' = [for (wf, idx) in workflows: {
  name: 'rbac-shared-${prefix}-${wf.shortCode}'
  scope: ctrlRg
  params: {
    sharedStorageAccountName: controlPlane.outputs.sharedStorageAccountName
    openAiAccountName: controlPlane.outputs.openAiAccountName
    workerPrincipalId: workerApps[idx].outputs.workerPrincipalId
    shortCode: wf.shortCode
  }
}]

output deployedLocation string = location
output deployedComputePlanSku string = computePlanSku
output controlPlaneFunctionApp string = controlPlane.outputs.controllerFunctionAppName
output sharedStorageAccount string = controlPlane.outputs.sharedStorageAccountName
output acsSenderAddress string = controlPlane.outputs.acsSenderEmail
output workerResourceGroups array = [for wf in workflows: 'rg-${prefix}-${wf.shortCode}']
