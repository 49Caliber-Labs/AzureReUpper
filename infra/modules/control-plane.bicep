param prefix string
param location string
param subscriptionId string
param tenantId string
param campaignStartDate string
param dailyHardLimitUsd string
param dailySoftLimitUsd string
param globalCampaignCapUsd string
param openAiModelName string
param openAiModelVersion string
param openAiModelSku string
param openAiCapacity int
param reportWebhookUrl string
param reportEmailTo string

var uniqueSuffix = substring(uniqueString(resourceGroup().id, prefix), 0, 6)
var cleanPrefix = toLower(replace(prefix, '-', ''))
var storageName = take('st${cleanPrefix}${uniqueSuffix}', 24)
var openAiName = 'cog-${prefix}-${uniqueSuffix}'
var logWorkspaceName = 'log-${prefix}-${uniqueSuffix}'
var appInsightsName = 'appi-${prefix}-${uniqueSuffix}'
var planName = 'plan-${prefix}-ctrl'
var funcName = 'func-${prefix}-ctrl'

resource sharedStorage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageName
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

resource blobServices 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: sharedStorage
  name: 'default'
}

var defaultContainers = [
  'incoming'
  'documents'
  'exports'
  'logs-staging'
  'azurereupper-reports'
]

resource containers 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = [for c in defaultContainers: {
  parent: blobServices
  name: c
  properties: {
    publicAccess: 'None'
  }
}]

resource logWorkspace 'Microsoft.OperationalInsights/workspaces@2022-10-01' = {
  name: logWorkspaceName
  location: location
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
    workspaceCapping: {
      dailyQuotaGb: json('0.2')
    }
  }
}

resource appInsights 'Microsoft.Insights/components@2020-02-02' = {
  name: appInsightsName
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logWorkspace.id
    SamplingPercentage: 25
  }
}

resource openAiAccount 'Microsoft.CognitiveServices/accounts@2024-10-01' = {
  name: openAiName
  location: location
  kind: 'OpenAI'
  sku: {
    name: 'S0'
  }
  properties: {
    customSubDomainName: openAiName
    publicNetworkAccess: 'Enabled'
  }
}

resource aiModelDeployment 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = {
  parent: openAiAccount
  name: openAiModelName
  sku: {
    name: openAiModelSku
    capacity: openAiCapacity
  }
  properties: {
    model: {
      format: 'OpenAI'
      name: openAiModelName
      version: openAiModelVersion
    }
  }
}

resource ctrlPlan 'Microsoft.Web/serverfarms@2023-12-01' = {
  name: planName
  location: location
  sku: {
    name: 'Y1'
    tier: 'Dynamic'
  }
  kind: 'functionapp'
  properties: {
    reserved: true
  }
}

var storageConnString = 'DefaultEndpointsProtocol=https;AccountName=${sharedStorage.name};EndpointSuffix=${environment().suffixes.storage};AccountKey=${sharedStorage.listKeys().keys[0].value}'

resource ctrlFunc 'Microsoft.Web/sites@2023-12-01' = {
  name: funcName
  location: location
  kind: 'functionapp,linux'
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    serverFarmId: ctrlPlan.id
    httpsOnly: true
    siteConfig: {
      linuxFxVersion: 'NODE|20'
      ftpsState: 'Disabled'
      minTlsVersion: '1.2'
      appSettings: [
        { name: 'AzureWebJobsStorage', value: storageConnString }
        { name: 'FUNCTIONS_EXTENSION_VERSION', value: '~4' }
        { name: 'FUNCTIONS_WORKER_RUNTIME', value: 'node' }
        { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: appInsights.properties.ConnectionString }
        { name: 'AZUREREUPPER_ROLE', value: 'controller' }
        { name: 'AZUREREUPPER_RESOURCE_PREFIX', value: prefix }
        { name: 'AZURE_SUBSCRIPTION_ID', value: subscriptionId }
        { name: 'AZURE_TENANT_ID', value: tenantId }
        { name: 'AZURE_LOCATION', value: location }
        { name: 'AZUREREUPPER_STORAGE_ACCOUNT_NAME', value: sharedStorage.name }
        { name: 'AZURE_OPENAI_ENDPOINT', value: openAiAccount.properties.endpoint }
        { name: 'AZURE_OPENAI_DEPLOYMENT', value: aiModelDeployment.name }
        { name: 'AZUREREUPPER_CAMPAIGN_START_DATE', value: campaignStartDate }
        { name: 'AZUREREUPPER_CAMPAIGN_DAYS', value: '60' }
        { name: 'AZUREREUPPER_DAILY_HARD_LIMIT_USD', value: dailyHardLimitUsd }
        { name: 'AZUREREUPPER_DAILY_SOFT_LIMIT_USD', value: dailySoftLimitUsd }
        { name: 'AZUREREUPPER_GLOBAL_CAMPAIGN_CAP_USD', value: globalCampaignCapUsd }
        { name: 'AZUREREUPPER_REPORT_WEBHOOK_URL', value: reportWebhookUrl }
        { name: 'AZUREREUPPER_EMAIL_TO', value: reportEmailTo }
      ]
    }
  }
}

var blobDataContributorRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')
var tableDataContributorRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3')

resource ctrlBlobRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(sharedStorage.id, ctrlFunc.id, 'ctrl-blob')
  scope: sharedStorage
  properties: {
    roleDefinitionId: blobDataContributorRole
    principalId: ctrlFunc.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

resource ctrlTableRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(sharedStorage.id, ctrlFunc.id, 'ctrl-table')
  scope: sharedStorage
  properties: {
    roleDefinitionId: tableDataContributorRole
    principalId: ctrlFunc.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

output controllerFunctionAppName string = ctrlFunc.name
output controllerPrincipalId string = ctrlFunc.identity.principalId
output sharedStorageAccountName string = sharedStorage.name
output openAiAccountName string = openAiAccount.name
output openAiEndpoint string = openAiAccount.properties.endpoint
output openAiDeploymentName string = aiModelDeployment.name
