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
param sharedStorageAccountName string
param openAiEndpoint string
param openAiDeploymentName string
param campaignStartDate string
param dailyHardLimitUsd string
param dailySoftLimitUsd string
param globalCampaignCapUsd string

var uniqueSuffix = substring(uniqueString(resourceGroup().id, prefix, shortCode), 0, 6)
var cleanPrefix = toLower(replace(prefix, '-', ''))
var cleanShort = toLower(replace(shortCode, '-', ''))
var hostStorageName = take('st${cleanPrefix}${cleanShort}${uniqueSuffix}', 24)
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

var baseWorkerSettings = [
  { name: 'AzureWebJobsStorage', value: hostStorageConn }
  { name: 'AZUREREUPPER_ROLE', value: 'worker' }
  { name: 'AZUREREUPPER_WORKFLOW_ID', value: workflowId }
  { name: 'AZUREREUPPER_RESOURCE_PREFIX', value: prefix }
  { name: 'AZURE_SUBSCRIPTION_ID', value: subscriptionId }
  { name: 'AZURE_TENANT_ID', value: tenantId }
  { name: 'AZURE_LOCATION', value: location }
  { name: 'AZUREREUPPER_STORAGE_ACCOUNT_NAME', value: sharedStorageAccountName }
  { name: 'AZURE_OPENAI_ENDPOINT', value: openAiEndpoint }
  { name: 'AZURE_OPENAI_DEPLOYMENT', value: openAiDeploymentName }
  { name: 'AZUREREUPPER_CAMPAIGN_START_DATE', value: campaignStartDate }
  { name: 'AZUREREUPPER_CAMPAIGN_DAYS', value: '60' }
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

output workerFunctionAppName string = workerFunc.name
output workerPrincipalId string = workerFunc.identity.principalId
