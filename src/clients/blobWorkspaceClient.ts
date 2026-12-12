import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { DefaultAzureCredential, type TokenCredential } from '@azure/identity';
import { BlobServiceClient } from '@azure/storage-blob';
import { ConfigurationError } from '../config/env.js';

export interface BlobArtifactSummary {
  readonly containerName: string;
  readonly name: string;
  readonly contentLength: number;
  readonly contentType: string;
  readonly lastModified: Date;
  readonly accessTier: string;
  readonly contentMd5Hex?: string;
  readonly metadata: Record<string, string>;
}

export interface StorageWorkspaceClient {
  ensureContainer(containerName: string): Promise<void>;
  listBlobs(containerName: string, maxItems?: number): Promise<BlobArtifactSummary[]>;
  readBlobText(containerName: string, blobName: string, maxBytes?: number): Promise<string>;
  readBlobBuffer(containerName: string, blobName: string, maxBytes?: number): Promise<Buffer>;
  computeSha256Hex(containerName: string, blobName: string): Promise<string>;
  setBlobMetadata(
    containerName: string,
    blobName: string,
    metadata: Record<string, string>,
  ): Promise<void>;
  setBlobAccessTier(
    containerName: string,
    blobName: string,
    tier: 'Hot' | 'Cool' | 'Archive',
  ): Promise<void>;
  relocateBlob(
    containerName: string,
    sourceName: string,
    destinationName: string,
    extraMetadata?: Record<string, string>,
  ): Promise<void>;
  writeBufferBlob(
    containerName: string,
    blobName: string,
    content: Buffer,
    contentType: string,
    metadata?: Record<string, string>,
  ): Promise<void>;
  writeGzipTextBlob(
    containerName: string,
    blobName: string,
    plainText: string,
    metadata?: Record<string, string>,
  ): Promise<number>;
}

function sanitizeMetadataValue(v: string): string {
  // Azure Blob metadata headers require ASCII printable characters without newlines
  return v.replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 250);
}

export class AzureBlobWorkspaceClient implements StorageWorkspaceClient {
  private readonly serviceClient: BlobServiceClient;

  constructor(options: {
    connectionString?: string;
    accountName?: string;
    credential?: TokenCredential;
  }) {
    if (options.connectionString && options.connectionString.trim().length > 0) {
      this.serviceClient = BlobServiceClient.fromConnectionString(options.connectionString);
    } else if (options.accountName && options.accountName.trim().length > 0) {
      const cred = options.credential ?? new DefaultAzureCredential();
      this.serviceClient = new BlobServiceClient(
        `https://${options.accountName}.blob.core.windows.net`,
        cred,
      );
    } else {
      throw new ConfigurationError(
        'Either AZUREREUPPER_STORAGE_CONNECTION_STRING or AZUREREUPPER_STORAGE_ACCOUNT_NAME is required for Azure Blob operations.',
      );
    }
  }

  public async ensureContainer(containerName: string): Promise<void> {
    const container = this.serviceClient.getContainerClient(containerName);
    await container.createIfNotExists();
  }

  public async listBlobs(
    containerName: string,
    maxItems = 250,
  ): Promise<BlobArtifactSummary[]> {
    const container = this.serviceClient.getContainerClient(containerName);
    const exists = await container.exists();
    if (!exists) {
      return [];
    }

    const items: BlobArtifactSummary[] = [];
    for await (const blob of container.listBlobsFlat({ includeMetadata: true })) {
      const md5Bytes = blob.properties.contentMD5;
      const contentMd5Hex = md5Bytes ? Buffer.from(md5Bytes).toString('hex') : undefined;
      items.push({
        containerName,
        name: blob.name,
        contentLength: blob.properties.contentLength ?? 0,
        contentType: blob.properties.contentType ?? 'application/octet-stream',
        lastModified: blob.properties.lastModified ?? new Date(0),
        accessTier: blob.properties.accessTier ?? 'Hot',
        contentMd5Hex,
        metadata: { ...(blob.metadata ?? {}) },
      });
      if (items.length >= maxItems) {
        break;
      }
    }
    return items;
  }

  public async readBlobBuffer(
    containerName: string,
    blobName: string,
    maxBytes = 5 * 1024 * 1024,
  ): Promise<Buffer> {
    const blob = this.serviceClient.getContainerClient(containerName).getBlobClient(blobName);
    const props = await blob.getProperties();
    const totalLen = props.contentLength ?? 0;
    if (totalLen === 0) {
      return Buffer.alloc(0);
    }
    const count = Math.min(totalLen, maxBytes);
    return await blob.downloadToBuffer(0, count);
  }

  public async readBlobText(
    containerName: string,
    blobName: string,
    maxBytes = 64 * 1024,
  ): Promise<string> {
    const buf = await this.readBlobBuffer(containerName, blobName, maxBytes);
    return buf.toString('utf8');
  }

  public async computeSha256Hex(containerName: string, blobName: string): Promise<string> {
    const blob = this.serviceClient.getContainerClient(containerName).getBlobClient(blobName);
    const download = await blob.download(0);
    const hash = crypto.createHash('sha256');
    const stream = download.readableStreamBody;
    if (!stream) {
      return hash.digest('hex');
    }
    for await (const chunk of stream) {
      hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return hash.digest('hex');
  }

  public async setBlobMetadata(
    containerName: string,
    blobName: string,
    metadata: Record<string, string>,
  ): Promise<void> {
    const blob = this.serviceClient.getContainerClient(containerName).getBlobClient(blobName);
    const props = await blob.getProperties();
    const merged: Record<string, string> = { ...(props.metadata ?? {}) };
    for (const [k, v] of Object.entries(metadata)) {
      const cleanKey = k.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
      merged[cleanKey] = sanitizeMetadataValue(v);
    }
    await blob.setMetadata(merged);
  }

  public async setBlobAccessTier(
    containerName: string,
    blobName: string,
    tier: 'Hot' | 'Cool' | 'Archive',
  ): Promise<void> {
    const blob = this.serviceClient.getContainerClient(containerName).getBlobClient(blobName);
    await blob.setAccessTier(tier);
  }

  public async relocateBlob(
    containerName: string,
    sourceName: string,
    destinationName: string,
    extraMetadata: Record<string, string> = {},
  ): Promise<void> {
    if (sourceName === destinationName) {
      return;
    }
    const container = this.serviceClient.getContainerClient(containerName);
    const src = container.getBlobClient(sourceName);
    const dst = container.getBlockBlobClient(destinationName);

    const srcProps = await src.getProperties();
    const mergedMeta: Record<string, string> = {
      ...(srcProps.metadata ?? {}),
      original_blob_path: sanitizeMetadataValue(sourceName),
    };
    for (const [k, v] of Object.entries(extraMetadata)) {
      const cleanKey = k.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
      mergedMeta[cleanKey] = sanitizeMetadataValue(v);
    }

    // Read and upload within account (safe for consumption runtime without needing public SAS tokens)
    const content = await src.downloadToBuffer();
    await dst.uploadData(content, {
      blobHTTPHeaders: {
        blobContentType: srcProps.contentType ?? 'application/octet-stream',
      },
      metadata: mergedMeta,
    });
    await src.deleteIfExists({ deleteSnapshots: 'include' });
  }

  public async writeBufferBlob(
    containerName: string,
    blobName: string,
    content: Buffer,
    contentType: string,
    metadata: Record<string, string> = {},
  ): Promise<void> {
    const container = this.serviceClient.getContainerClient(containerName);
    await container.createIfNotExists();
    const sanitized: Record<string, string> = {};
    for (const [k, v] of Object.entries(metadata)) {
      sanitized[k.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase()] = sanitizeMetadataValue(v);
    }
    const blockBlob = container.getBlockBlobClient(blobName);
    await blockBlob.uploadData(content, {
      blobHTTPHeaders: { blobContentType: contentType },
      metadata: sanitized,
    });
  }

  public async writeGzipTextBlob(
    containerName: string,
    blobName: string,
    plainText: string,
    metadata: Record<string, string> = {},
  ): Promise<number> {
    const compressed = zlib.gzipSync(Buffer.from(plainText, 'utf8'), { level: 6 });
    await this.writeBufferBlob(
      containerName,
      blobName,
      compressed,
      'application/gzip',
      metadata,
    );
    return compressed.byteLength;
  }
}
