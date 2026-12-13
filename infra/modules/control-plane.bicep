param prefix string
param location string
@allowed([
  'FC1'
  'Y1'
])
param computePlanSku string = 'FC1'
param nodeRuntimeVersion string = '22'
param subscriptionId string
param tenantId string
param campaignStartDate string
param dailyTargetFloorUsd string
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
var emailServiceName = 'acs-email-${prefix}-${uniqueSuffix}'
var commServiceName = 'acs-${prefix}-${uniqueSuffix}'
var planName = 'plan-${prefix}-ctrl'
var funcName = 'func-${prefix}-ctrl'
var isFlex = computePlanSku == 'FC1'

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
  'deployment-package'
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

// Automated Zero-Password Daily Email Transport (Azure Communication Services + Free Managed Domain)
resource emailService 'Microsoft.Communication/emailServices@2023-04-01' = {
  name: emailServiceName
  location: 'global'
  properties: {
    dataLocation: 'United States'
  }
}

resource emailDomain 'Microsoft.Communication/emailServices/domains@2023-04-01' = {
  parent: emailService
  name: 'AzureManagedDomain'
  location: 'global'
  properties: {
    domainManagement: 'AzureManaged'
    userEngagementTracking: 'Disabled'
  }
}

resource commService 'Microsoft.Communication/communicationServices@2023-04-01' = {
  name: commServiceName
  location: 'global'
  properties: {
    dataLocation: 'United States'
    linkedDomains: [
      emailDomain.id
    ]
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

resource ctrlPlan 'Microsoft.Web/serverfarms@2024-04-01' = {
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

var storageConnString = 'DefaultEndpointsProtocol=https;AccountName=${sharedStorage.name};EndpointSuffix=${environment().suffixes.storage};AccountKey=${sharedStorage.listKeys().keys[0].value}'
var acsEndpointUrl = 'https://${commService.properties.hostName}'
var acsSenderEmail = 'DoNotReply@${emailDomain.properties.fromSenderDomain}'

var baseAppSettings = [
  { name: 'AzureWebJobsStorage', value: storageConnString }
  { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: appInsights.properties.ConnectionString }
  { name: 'AZUREREUPPER_ROLE', value: 'controller' }
  { name: 'AZUREREUPPER_RESOURCE_PREFIX', value: prefix }
  { name: 'AZURE_SUBSCRIPTION_ID', value: subscriptionId }
  { name: 'AZURE_TENANT_ID', value: tenantId }
  { name: 'AZURE_LOCATION', value: location }
  { name: 'AZUREREUPPER_STORAGE_CONNECTION_STRING', value: storageConnString }
  { name: 'AZUREREUPPER_STORAGE_ACCOUNT_NAME', value: sharedStorage.name }
  { name: 'AZURE_OPENAI_ENDPOINT', value: openAiAccount.properties.endpoint }
  { name: 'AZURE_OPENAI_DEPLOYMENT', value: aiModelDeployment.name }
  { name: 'AZURE_OPENAI_MODEL_SKU', value: openAiModelSku }
  { name: 'AZUREREUPPER_CAMPAIGN_START_DATE', value: campaignStartDate }
  { name: 'AZUREREUPPER_CAMPAIGN_DAYS', value: '60' }
  { name: 'AZUREREUPPER_DAILY_TARGET_FLOOR_USD', value: dailyTargetFloorUsd }
  { name: 'AZUREREUPPER_DAILY_HARD_LIMIT_USD', value: dailyHardLimitUsd }
  { name: 'AZUREREUPPER_DAILY_SOFT_LIMIT_USD', value: dailySoftLimitUsd }
  { name: 'AZUREREUPPER_GLOBAL_CAMPAIGN_CAP_USD', value: globalCampaignCapUsd }
  { name: 'AZUREREUPPER_REPORT_WEBHOOK_URL', value: reportWebhookUrl }
  { name: 'AZUREREUPPER_EMAIL_TO', value: reportEmailTo }
  { name: 'AZUREREUPPER_ACS_ENDPOINT', value: acsEndpointUrl }
  { name: 'AZUREREUPPER_ACS_SENDER_ADDRESS', value: acsSenderEmail }
]

var modeAppSettings = isFlex ? [
  { name: 'DEPLOYMENT_STORAGE_CONNECTION_STRING', value: storageConnString }
] : [
  { name: 'FUNCTIONS_EXTENSION_VERSION', value: '~4' }
  { name: 'FUNCTIONS_WORKER_RUNTIME', value: 'node' }
]

resource ctrlFunc 'Microsoft.Web/sites@2024-04-01' = {
  name: funcName
  location: location
  kind: 'functionapp,linux'
  dependsOn: [
    containers
  ]
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    serverFarmId: ctrlPlan.id
    httpsOnly: true
    functionAppConfig: isFlex ? {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${sharedStorage.properties.primaryEndpoints.blob}deployment-package'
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
      appSettings: concat(baseAppSettings, modeAppSettings)
    } : {
      linuxFxVersion: 'NODE|${nodeRuntimeVersion}'
      ftpsState: 'Disabled'
      minTlsVersion: '1.2'
      appSettings: concat(baseAppSettings, modeAppSettings)
    }
  }
}

var blobDataContributorRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')
var tableDataContributorRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3')
var contributorRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b24988ac-6180-42a0-ab88-20f7382dd24c')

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

resource ctrlAcsRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(commService.id, ctrlFunc.id, 'ctrl-acs-send')
  scope: commService
  properties: {
    roleDefinitionId: contributorRole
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
output acsSenderEmail string = acsSenderEmail
