param prefix string
param location string
@allowed([
  'FC1'
  'Y1'
])
param computePlanSku string = 'FC1'
param nodeRuntimeVersion string = '22'
param shortCode string
param workflowId string
param subscriptionId string
param tenantId string
param sharedStorageResourceGroup string
param sharedStorageAccountName string
param openAiModelName string
param openAiModelVersion string
param openAiModelSku string
param workerOpenAiCapacity int
param campaignStartDate string
param dailyTargetFloorUsd string
param dailyHardLimitUsd string
param dailySoftLimitUsd string
param globalCampaignCapUsd string

var uniqueSuffix = substring(uniqueString(resourceGroup().id, prefix, shortCode), 0, 6)
var cleanPrefix = toLower(replace(prefix, '-', ''))
var cleanShort = toLower(replace(shortCode, '-', ''))
var hostStorageName = take('st${cleanPrefix}${cleanShort}${uniqueSuffix}', 24)
var workerOpenAiName = 'cog-${prefix}-${shortCode}-${uniqueSuffix}'
var planName = 'plan-${prefix}-${shortCode}'
var funcName = 'func-${prefix}-${shortCode}'
var isFlex = computePlanSku == 'FC1'

resource workerHostStorage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: hostStorageName
  location: location
  sku: {
    name: 'Standard_LRS'
  }
  kind: 'StorageV2'
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    supportsHttpsTrafficOnly: true
    accessTier: 'Hot'
  }
}

resource sharedStorageRef 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: sharedStorageAccountName
  scope: resourceGroup(sharedStorageResourceGroup)
}

resource workerBlobServices 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: workerHostStorage
  name: 'default'
}

resource workerDeployContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: workerBlobServices
  name: 'deployment-package'
  properties: {
    publicAccess: 'None'
  }
}

// Dedicated per-workflow Azure AI Foundry / OpenAI resource so each RG independently bills [$1.03, $1.10]/day
resource workerOpenAiAccount 'Microsoft.CognitiveServices/accounts@2024-10-01' = {
  name: workerOpenAiName
  location: location
  kind: 'OpenAI'
  sku: {
    name: 'S0'
  }
  tags: {
    workflowId: workflowId
    shortCode: shortCode
  }
  properties: {
    customSubDomainName: workerOpenAiName
    publicNetworkAccess: 'Enabled'
  }
}

resource workerAiDeployment 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = {
  parent: workerOpenAiAccount
  name: openAiModelName
  sku: {
    name: openAiModelSku
    capacity: workerOpenAiCapacity
  }
  properties: {
    model: {
      format: 'OpenAI'
      name: openAiModelName
      version: openAiModelVersion
    }
  }
}

resource workerPlan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: planName
  location: location
  sku: isFlex ? {
    name: 'FC1'
    tier: 'FlexConsumption'
  } : {
    name: 'Y1'
    tier: 'Dynamic'
  }
  kind: 'functionapp'
  properties: {
    reserved: true
  }
}

var hostStorageConn = 'DefaultEndpointsProtocol=https;AccountName=${workerHostStorage.name};EndpointSuffix=${environment().suffixes.storage};AccountKey=${workerHostStorage.listKeys().keys[0].value}'
var sharedStorageConn = 'DefaultEndpointsProtocol=https;AccountName=${sharedStorageRef.name};EndpointSuffix=${environment().suffixes.storage};AccountKey=${sharedStorageRef.listKeys().keys[0].value}'

var baseWorkerSettings = [
  { name: 'AzureWebJobsStorage', value: hostStorageConn }
  { name: 'AZUREREUPPER_ROLE', value: 'worker' }
  { name: 'AZUREREUPPER_WORKFLOW_ID', value: workflowId }
  { name: 'AZUREREUPPER_RESOURCE_PREFIX', value: prefix }
  { name: 'AZURE_SUBSCRIPTION_ID', value: subscriptionId }
  { name: 'AZURE_TENANT_ID', value: tenantId }
  { name: 'AZURE_LOCATION', value: location }
  { name: 'AZUREREUPPER_STORAGE_CONNECTION_STRING', value: sharedStorageConn }
  { name: 'AZUREREUPPER_STORAGE_ACCOUNT_NAME', value: sharedStorageAccountName }
  { name: 'AZURE_OPENAI_ENDPOINT', value: workerOpenAiAccount.properties.endpoint }
  { name: 'AZURE_OPENAI_DEPLOYMENT', value: workerAiDeployment.name }
  { name: 'AZURE_OPENAI_MODEL_SKU', value: openAiModelSku }
  { name: 'AZUREREUPPER_CAMPAIGN_START_DATE', value: campaignStartDate }
  { name: 'AZUREREUPPER_CAMPAIGN_DAYS', value: '60' }
  { name: 'AZUREREUPPER_DAILY_TARGET_FLOOR_USD', value: dailyTargetFloorUsd }
  { name: 'AZUREREUPPER_DAILY_HARD_LIMIT_USD', value: dailyHardLimitUsd }
  { name: 'AZUREREUPPER_DAILY_SOFT_LIMIT_USD', value: dailySoftLimitUsd }
  { name: 'AZUREREUPPER_GLOBAL_CAMPAIGN_CAP_USD', value: globalCampaignCapUsd }
]

var modeWorkerSettings = isFlex ? [
  { name: 'DEPLOYMENT_STORAGE_CONNECTION_STRING', value: hostStorageConn }
] : [
  { name: 'FUNCTIONS_EXTENSION_VERSION', value: '~4' }
  { name: 'FUNCTIONS_WORKER_RUNTIME', value: 'node' }
]

resource workerFunc 'Microsoft.Web/sites@2024-04-01' = {
  name: funcName
  location: location
  kind: 'functionapp,linux'
  dependsOn: [
    workerDeployContainer
  ]
  identity: {
    type: 'SystemAssigned'
  }
  tags: {
    workflowId: workflowId
    shortCode: shortCode
    dailyFloorUsd: dailyTargetFloorUsd
    dailyCapUsd: dailyHardLimitUsd
  }
  properties: {
    serverFarmId: workerPlan.id
    httpsOnly: true
    functionAppConfig: isFlex ? {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${workerHostStorage.properties.primaryEndpoints.blob}deployment-package'
          authentication: {
            type: 'StorageAccountConnectionString'
            storageAccountConnectionStringName: 'DEPLOYMENT_STORAGE_CONNECTION_STRING'
          }
        }
      }
      scaleAndConcurrency: {
        maximumInstanceCount: 40
        instanceMemoryMB: 512
      }
      runtime: {
        name: 'node'
        version: nodeRuntimeVersion
      }
    } : null
    siteConfig: isFlex ? {
      appSettings: concat(baseWorkerSettings, modeWorkerSettings)
    } : {
      linuxFxVersion: 'NODE|${nodeRuntimeVersion}'
      ftpsState: 'Disabled'
      minTlsVersion: '1.2'
      appSettings: concat(baseWorkerSettings, modeWorkerSettings)
    }
  }
}

var openAiUserRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd')

resource workerLocalOpenAiRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(workerOpenAiAccount.id, workerFunc.id, 'local-openai-user')
  scope: workerOpenAiAccount
  properties: {
    roleDefinitionId: openAiUserRole
    principalId: workerFunc.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

output workerFunctionAppName string = workerFunc.name
output workerPrincipalId string = workerFunc.identity.principalId
output workerOpenAiEndpoint string = workerOpenAiAccount.properties.endpoint
