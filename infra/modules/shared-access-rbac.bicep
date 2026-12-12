param sharedStorageAccountName string
param openAiAccountName string
param workerPrincipalId string
param shortCode string

resource sharedStorage 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: sharedStorageAccountName
}

resource openAiAccount 'Microsoft.CognitiveServices/accounts@2024-04-01-preview' existing = {
  name: openAiAccountName
}

var blobDataContributorRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')
var tableDataContributorRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3')
var openAiUserRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd')

resource workerBlobBinding 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(sharedStorage.id, shortCode, 'worker-blob')
  scope: sharedStorage
  properties: {
    roleDefinitionId: blobDataContributorRole
    principalId: workerPrincipalId
    principalType: 'ServicePrincipal'
  }
}

resource workerTableBinding 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(sharedStorage.id, shortCode, 'worker-table')
  scope: sharedStorage
  properties: {
    roleDefinitionId: tableDataContributorRole
    principalId: workerPrincipalId
    principalType: 'ServicePrincipal'
  }
}

resource workerOpenAiBinding 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(openAiAccount.id, shortCode, 'worker-openai')
  scope: openAiAccount
  properties: {
    roleDefinitionId: openAiUserRole
    principalId: workerPrincipalId
    principalType: 'ServicePrincipal'
  }
}
