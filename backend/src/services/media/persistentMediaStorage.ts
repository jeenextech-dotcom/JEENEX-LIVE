import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import type {ReadableStream as NodeWebReadableStream} from 'node:stream/web';
import {getStorage} from 'firebase-admin/storage';
import {getEnv} from '../../config/env.js';
import {getFirebaseAdminApp, getFirebaseAdminStatus} from '../../config/firebaseAdmin.js';
import {AppError} from '../../utils/errors.js';
import {logger} from '../../utils/logger.js';

export type PersistentMediaBackendType =
  | 's3'
  | 'firebase_storage'
  | 'persistent_disk'
  | 'ephemeral_local';

export const R2_PREFIX_TEMP = 'temp/';
export const R2_PREFIX_SCHEDULED = 'scheduled/';
export const R2_PREFIX_PROCESSED = 'processed/';
export const R2_PREFIX_PUBLISHED_BACKUP = 'published-backup/';
export const R2_PREFIX_FAILED = 'failed/';
export const LEGACY_PREFIX_IG_SCHEDULED = 'ig-scheduled/';

export const ALLOWED_R2_PREFIXES = [
  R2_PREFIX_TEMP,
  R2_PREFIX_SCHEDULED,
  R2_PREFIX_PROCESSED,
  R2_PREFIX_PUBLISHED_BACKUP,
  R2_PREFIX_FAILED,
  LEGACY_PREFIX_IG_SCHEDULED,
] as const;

export const MIN_PRESIGNED_URL_TTL_SECONDS = 60;
export const DEFAULT_PRESIGNED_URL_TTL_SECONDS = 1800; // 30 minutes
export const MAX_PRESIGNED_URL_TTL_SECONDS = 3600; // 1 hour

export function sanitizeR2KeySegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'unknown';
  }
  return cleaned.slice(0, 128);
}

export function isAllowedR2ObjectKey(key: string): boolean {
  if (!key || typeof key !== 'string') return false;
  if (key.startsWith('/') || key.includes('\\') || key.includes('\0')) return false;
  if (/[\x00-\x1F\x7F]/.test(key)) return false;
  const segments = key.split('/');
  if (segments.some((seg) => seg === '..' || seg === '.' || seg.length === 0)) return false;
  return ALLOWED_R2_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function assertSafeObjectKey(key: string): string {
  if (!key || typeof key !== 'string') {
    throw new AppError('Cloud storage object key must be a non-empty string.', {
      statusCode: 400,
      code: 'CLOUD_STORAGE_INVALID_KEY',
      expose: true,
    });
  }
  if (
    key.startsWith('/') ||
    key.includes('\\') ||
    key.includes('\0') ||
    /[\x00-\x1F\x7F]/.test(key)
  ) {
    throw new AppError('Cloud storage object key contains disallowed characters.', {
      statusCode: 400,
      code: 'CLOUD_STORAGE_INVALID_KEY',
      expose: true,
    });
  }
  const segments = key.split('/');
  if (segments.some((seg) => seg === '..' || seg === '.' || seg.length === 0)) {
    throw new AppError('Cloud storage object key contains invalid path segments.', {
      statusCode: 400,
      code: 'CLOUD_STORAGE_INVALID_KEY',
      expose: true,
    });
  }
  return key;
}

export function buildR2JobPrefix(
  prefix:
    | typeof R2_PREFIX_TEMP
    | typeof R2_PREFIX_SCHEDULED
    | typeof R2_PREFIX_PROCESSED
    | typeof R2_PREFIX_PUBLISHED_BACKUP
    | typeof R2_PREFIX_FAILED
    | typeof LEGACY_PREFIX_IG_SCHEDULED,
  userId: string,
  jobId: string
): string {
  return `${prefix}${sanitizeR2KeySegment(userId)}/${sanitizeR2KeySegment(jobId)}/`;
}

export function buildR2ObjectKeys(params: {
  prefix:
    | typeof R2_PREFIX_TEMP
    | typeof R2_PREFIX_SCHEDULED
    | typeof R2_PREFIX_PROCESSED
    | typeof R2_PREFIX_PUBLISHED_BACKUP
    | typeof R2_PREFIX_FAILED;
  userId: string;
  jobId: string;
  fileName: string;
  metaFileName?: string;
}): {jobPrefix: string; objectKey: string; metaObjectKey: string} {
  const jobPrefix = buildR2JobPrefix(params.prefix, params.userId, params.jobId);
  const safeFile = sanitizeR2KeySegment(params.fileName);
  const safeMeta = params.metaFileName ? sanitizeR2KeySegment(params.metaFileName) : `${safeFile}.meta.json`;
  return {
    jobPrefix,
    objectKey: `${jobPrefix}${safeFile}`,
    metaObjectKey: `${jobPrefix}${safeMeta}`,
  };
}

export interface ObjectMetadataInfo {
  exists: boolean;
  sizeBytes: number;
  contentType: string | null;
}

export interface ListedStorageObject {
  key: string;
  sizeBytes: number;
}

export interface ObjectReadRange {
  start: number;
  end: number;
}

export interface PersistentObjectStorageClient {
  readonly backend: 's3' | 'firebase_storage';
  readonly bucketName: string;
  readonly isR2?: boolean;
  putObject(params: {
    key: string;
    body: Buffer | string;
    filePath?: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<void>;
  headObject(key: string): Promise<ObjectMetadataInfo>;
  getObjectStream(
    key: string,
    range?: ObjectReadRange
  ): Promise<{
    stream: Readable;
    contentLength: number;
    totalBytes: number;
  }>;
  getObjectBuffer(key: string, maxBytes?: number): Promise<Buffer | null>;
  deleteObject(key: string): Promise<boolean>;
  listObjects(prefix: string): Promise<ListedStorageObject[]>;
  copyObject?(sourceKey: string, destinationKey: string): Promise<void>;
  createPresignedGetUrl?(key: string, expiresInSeconds?: number): string;
}

let testCloudStorageOverride: PersistentObjectStorageClient | null = null;

export function setPersistentCloudStorageForTests(
  client: PersistentObjectStorageClient | null
): void {
  testCloudStorageOverride = client;
}

export function isPathInsideTempDir(targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  const candidates = new Set<string>([
    path.resolve(os.tmpdir()),
    '/tmp',
    '/private/tmp',
  ]);
  for (const tmpRoot of candidates) {
    if (resolved === tmpRoot || resolved.startsWith(`${tmpRoot}${path.sep}`)) {
      return true;
    }
  }
  return false;
}

function sha256Hex(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeS3ObjectKey(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function encodeQueryValue(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseListObjectsV2Xml(xml: string): {
  objects: ListedStorageObject[];
  isTruncated: boolean;
  nextContinuationToken: string | null;
} {
  const objects: ListedStorageObject[] = [];
  const contentsRegex = /<Contents>([\s\S]*?)<\/Contents>/g;
  let match: RegExpExecArray | null;
  while ((match = contentsRegex.exec(xml)) !== null) {
    const block = match[1] ?? '';
    const keyMatch = /<Key>([\s\S]*?)<\/Key>/.exec(block);
    const sizeMatch = /<Size>(\d+)<\/Size>/.exec(block);
    if (keyMatch?.[1]) {
      objects.push({
        key: decodeXmlEntities(keyMatch[1]),
        sizeBytes: sizeMatch?.[1] ? Number(sizeMatch[1]) : 0,
      });
    }
  }
  const truncatedMatch = /<IsTruncated>(true|false)<\/IsTruncated>/i.exec(xml);
  const tokenMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
  return {
    objects,
    isTruncated: truncatedMatch?.[1]?.toLowerCase() === 'true',
    nextContinuationToken: tokenMatch?.[1] ? decodeXmlEntities(tokenMatch[1]) : null,
  };
}

export interface S3CompatibleClientConfig {
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  endpoint?: string;
  forcePathStyle: boolean;
  isR2?: boolean;
  fetchFn?: typeof fetch;
}

export class S3CompatibleObjectStorageClient implements PersistentObjectStorageClient {
  readonly backend = 's3' as const;
  readonly bucketName: string;
  readonly isR2: boolean;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly region: string;
  private readonly baseUrl: URL;
  private readonly forcePathStyle: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(config: S3CompatibleClientConfig) {
    this.bucketName = config.bucket;
    this.isR2 = Boolean(config.isR2);
    this.accessKeyId = config.accessKeyId;
    this.secretAccessKey = config.secretAccessKey;
    this.region = config.region || 'auto';
    this.forcePathStyle = config.forcePathStyle;
    this.fetchFn = config.fetchFn ?? fetch;

    const rawEndpoint =
      config.endpoint?.trim() || `https://s3.${this.region}.amazonaws.com`;
    this.baseUrl = new URL(rawEndpoint);
  }

  private buildRequestTarget(
    objectKey?: string,
    queryParams?: Record<string, string>
  ): {url: URL; canonicalUri: string; canonicalQuery: string} {
    const encodedKey = objectKey ? encodeS3ObjectKey(objectKey) : '';
    const basePath = this.baseUrl.pathname.replace(/\/+$/, '');
    let host = this.baseUrl.host;
    let pathname: string;

    if (this.forcePathStyle) {
      pathname = encodedKey
        ? `${basePath}/${encodeURIComponent(this.bucketName)}/${encodedKey}`
        : `${basePath}/${encodeURIComponent(this.bucketName)}`;
    } else {
      host = `${this.bucketName}.${this.baseUrl.host}`;
      pathname = encodedKey ? `${basePath}/${encodedKey}` : basePath || '/';
    }

    if (!pathname.startsWith('/')) {
      pathname = `/${pathname}`;
    }

    const sortedQueryEntries = Object.entries(queryParams ?? {}).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    const canonicalQuery = sortedQueryEntries
      .map(([k, v]) => `${encodeQueryValue(k)}=${encodeQueryValue(v)}`)
      .join('&');

    const url = new URL(`${this.baseUrl.protocol}//${host}${pathname}`);
    if (canonicalQuery) {
      url.search = canonicalQuery;
    }

    return {
      url,
      canonicalUri: pathname,
      canonicalQuery,
    };
  }

  private signHeaders(params: {
    method: string;
    canonicalUri: string;
    canonicalQuery: string;
    host: string;
    payloadHash: string;
    extraHeaders?: Record<string, string>;
  }): Record<string, string> {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);

    const headers: Record<string, string> = {
      host: params.host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': params.payloadHash,
    };

    for (const [k, v] of Object.entries(params.extraHeaders ?? {})) {
      headers[k.toLowerCase()] = v.trim();
    }

    const sortedHeaderNames = Object.keys(headers).sort();
    const canonicalHeaders = sortedHeaderNames
      .map((name) => `${name}:${headers[name]}\n`)
      .join('');
    const signedHeaders = sortedHeaderNames.join(';');

    const canonicalRequest = [
      params.method.toUpperCase(),
      params.canonicalUri,
      params.canonicalQuery,
      canonicalHeaders,
      signedHeaders,
      params.payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = hmacSha256(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = crypto
      .createHmac('sha256', kSigning)
      .update(stringToSign, 'utf8')
      .digest('hex');

    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) {
      if (k === 'host') continue;
      result[k] = v;
    }
    result.authorization =
      `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return result;
  }

  async putObject(params: {
    key: string;
    body: Buffer | string;
    filePath?: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<void> {
    const safeKey = assertSafeObjectKey(params.key);
    const target = this.buildRequestTarget(safeKey);
    const usingFile = Boolean(params.filePath);
    const bufBody = usingFile
      ? null
      : Buffer.isBuffer(params.body)
        ? params.body
        : Buffer.from(params.body, 'utf8');
    const payloadHash = usingFile ? 'UNSIGNED-PAYLOAD' : sha256Hex(bufBody!);
    const headers = this.signHeaders({
      method: 'PUT',
      canonicalUri: target.canonicalUri,
      canonicalQuery: target.canonicalQuery,
      host: target.url.host,
      payloadHash,
      extraHeaders: {
        'content-type': params.contentType,
        'content-length': String(params.sizeBytes),
      },
    });

    const requestBody = usingFile
      ? (Readable.toWeb(fs.createReadStream(params.filePath!)) as unknown as BodyInit)
      : (bufBody! as unknown as BodyInit);

    const init: RequestInit & {duplex?: 'half'} = {
      method: 'PUT',
      headers,
      body: requestBody,
      ...(usingFile ? {duplex: 'half' as const} : {}),
      signal: AbortSignal.timeout(10 * 60 * 1000),
    };

    const res = await this.fetchFn(target.url.toString(), init);
    if (!res.ok) {
      const errText = (await res.text().catch(() => '')).slice(0, 240);
      throw new AppError(
        `Cloud object storage upload failed (HTTP ${res.status})${errText ? `: ${errText}` : '.'}`,
        {
          statusCode: 502,
          code: 'CLOUD_STORAGE_UPLOAD_FAILED',
          expose: true,
        }
      );
    }
  }

  async headObject(key: string): Promise<ObjectMetadataInfo> {
    const safeKey = assertSafeObjectKey(key);
    const target = this.buildRequestTarget(safeKey);
    const headers = this.signHeaders({
      method: 'HEAD',
      canonicalUri: target.canonicalUri,
      canonicalQuery: target.canonicalQuery,
      host: target.url.host,
      payloadHash: sha256Hex(''),
    });
    const res = await this.fetchFn(target.url.toString(), {
      method: 'HEAD',
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 404) {
      return {exists: false, sizeBytes: 0, contentType: null};
    }
    if (!res.ok) {
      throw new AppError(`Cloud object storage metadata check failed (HTTP ${res.status}).`, {
        statusCode: 502,
        code: 'CLOUD_STORAGE_HEAD_FAILED',
        expose: true,
      });
    }
    const contentLength = Number(res.headers.get('content-length') ?? '0');
    return {
      exists: true,
      sizeBytes: Number.isFinite(contentLength) ? contentLength : 0,
      contentType: res.headers.get('content-type'),
    };
  }

  async getObjectStream(
    key: string,
    range?: ObjectReadRange
  ): Promise<{stream: Readable; contentLength: number; totalBytes: number}> {
    const safeKey = assertSafeObjectKey(key);
    const target = this.buildRequestTarget(safeKey);
    const extraHeaders: Record<string, string> = {};
    if (range) {
      extraHeaders.range = `bytes=${range.start}-${range.end}`;
    }
    const headers = this.signHeaders({
      method: 'GET',
      canonicalUri: target.canonicalUri,
      canonicalQuery: target.canonicalQuery,
      host: target.url.host,
      payloadHash: sha256Hex(''),
      extraHeaders,
    });
    const res = await this.fetchFn(target.url.toString(), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });
    if (!res.ok || !res.body) {
      throw new AppError(`Cloud object storage read failed (HTTP ${res.status}).`, {
        statusCode: res.status === 404 ? 404 : 502,
        code: res.status === 404 ? 'CLOUD_STORAGE_NOT_FOUND' : 'CLOUD_STORAGE_READ_FAILED',
        expose: true,
      });
    }
    const contentLength = Number(res.headers.get('content-length') ?? '0');
    const contentRange = res.headers.get('content-range') ?? '';
    const totalMatch = /\/(\d+)$/.exec(contentRange);
    const totalBytes = totalMatch?.[1] ? Number(totalMatch[1]) : contentLength;
    return {
      stream: Readable.fromWeb(res.body as unknown as NodeWebReadableStream),
      contentLength: Number.isFinite(contentLength) ? contentLength : 0,
      totalBytes: Number.isFinite(totalBytes) ? totalBytes : 0,
    };
  }

  async getObjectBuffer(key: string, maxBytes = 1024 * 1024): Promise<Buffer | null> {
    const safeKey = assertSafeObjectKey(key);
    const target = this.buildRequestTarget(safeKey);
    const headers = this.signHeaders({
      method: 'GET',
      canonicalUri: target.canonicalUri,
      canonicalQuery: target.canonicalQuery,
      host: target.url.host,
      payloadHash: sha256Hex(''),
    });
    const res = await this.fetchFn(target.url.toString(), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw new AppError(`Cloud object storage read failed (HTTP ${res.status}).`, {
        statusCode: 502,
        code: 'CLOUD_STORAGE_READ_FAILED',
        expose: true,
      });
    }
    const arr = await res.arrayBuffer();
    if (arr.byteLength > maxBytes) {
      throw new AppError('Cloud metadata object exceeds safe size limit.', {
        statusCode: 502,
        code: 'CLOUD_STORAGE_READ_FAILED',
        expose: true,
      });
    }
    return Buffer.from(arr);
  }

  async deleteObject(key: string): Promise<boolean> {
    const safeKey = assertSafeObjectKey(key);
    const target = this.buildRequestTarget(safeKey);
    const headers = this.signHeaders({
      method: 'DELETE',
      canonicalUri: target.canonicalUri,
      canonicalQuery: target.canonicalQuery,
      host: target.url.host,
      payloadHash: sha256Hex(''),
    });
    const res = await this.fetchFn(target.url.toString(), {
      method: 'DELETE',
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 404) {
      return false;
    }
    if (!res.ok) {
      logger.warn('Failed deleting object from S3-compatible storage', {
        statusCode: res.status,
      });
      return false;
    }
    return true;
  }

  async listObjects(prefix: string): Promise<ListedStorageObject[]> {
    const results: ListedStorageObject[] = [];
    let continuationToken: string | null = null;

    for (let page = 0; page < 20; page++) {
      const query: Record<string, string> = {
        'list-type': '2',
        prefix,
      };
      if (continuationToken) {
        query['continuation-token'] = continuationToken;
      }
      const target = this.buildRequestTarget(undefined, query);
      const headers = this.signHeaders({
        method: 'GET',
        canonicalUri: target.canonicalUri,
        canonicalQuery: target.canonicalQuery,
        host: target.url.host,
        payloadHash: sha256Hex(''),
      });
      const res = await this.fetchFn(target.url.toString(), {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        throw new AppError(`Cloud object storage list failed (HTTP ${res.status}).`, {
          statusCode: 502,
          code: 'CLOUD_STORAGE_LIST_FAILED',
          expose: true,
        });
      }
      const xml = await res.text();
      const parsed = parseListObjectsV2Xml(xml);
      results.push(...parsed.objects);
      if (!parsed.isTruncated || !parsed.nextContinuationToken) {
        break;
      }
      continuationToken = parsed.nextContinuationToken;
    }

    return results;
  }

  async copyObject(sourceKey: string, destinationKey: string): Promise<void> {
    const safeSource = assertSafeObjectKey(sourceKey);
    const safeDestination = assertSafeObjectKey(destinationKey);
    const target = this.buildRequestTarget(safeDestination);
    const copySourceHeader = `/${encodeURIComponent(this.bucketName)}/${encodeS3ObjectKey(safeSource)}`;
    const headers = this.signHeaders({
      method: 'PUT',
      canonicalUri: target.canonicalUri,
      canonicalQuery: target.canonicalQuery,
      host: target.url.host,
      payloadHash: sha256Hex(''),
      extraHeaders: {
        'x-amz-copy-source': copySourceHeader,
        'x-amz-metadata-directive': 'COPY',
      },
    });

    const res = await this.fetchFn(target.url.toString(), {
      method: 'PUT',
      headers,
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const errText = (await res.text().catch(() => '')).slice(0, 240);
      throw new AppError(
        `Cloud object storage copy failed (HTTP ${res.status})${errText ? `: ${errText}` : '.'}`,
        {
          statusCode: 502,
          code: 'CLOUD_STORAGE_COPY_FAILED',
          expose: true,
        }
      );
    }
  }

  createPresignedGetUrl(
    key: string,
    expiresInSeconds: number = DEFAULT_PRESIGNED_URL_TTL_SECONDS
  ): string {
    const safeKey = assertSafeObjectKey(key);
    const clampedTtl = Math.min(
      MAX_PRESIGNED_URL_TTL_SECONDS,
      Math.max(MIN_PRESIGNED_URL_TTL_SECONDS, Math.floor(expiresInSeconds))
    );
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;

    const queryParams: Record<string, string> = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${this.accessKeyId}/${credentialScope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(clampedTtl),
      'X-Amz-SignedHeaders': 'host',
    };

    const target = this.buildRequestTarget(safeKey, queryParams);
    const canonicalHeaders = `host:${target.url.host}\n`;
    const canonicalRequest = [
      'GET',
      target.canonicalUri,
      target.canonicalQuery,
      canonicalHeaders,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = hmacSha256(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = crypto
      .createHmac('sha256', kSigning)
      .update(stringToSign, 'utf8')
      .digest('hex');

    target.url.search = `${target.canonicalQuery}&X-Amz-Signature=${signature}`;
    return target.url.toString();
  }
}

class FirebaseStorageObjectClient implements PersistentObjectStorageClient {
  readonly backend = 'firebase_storage' as const;
  readonly bucketName: string;

  constructor(bucketName: string) {
    this.bucketName = bucketName;
  }

  private getBucket() {
    const app = getFirebaseAdminApp();
    if (!app) {
      throw new AppError(
        'Firebase Admin SDK is not configured for Firebase Storage access.',
        {
          statusCode: 503,
          code: 'PERSISTENT_MEDIA_STORAGE_NOT_CONFIGURED',
          expose: true,
        }
      );
    }
    return getStorage(app).bucket(this.bucketName);
  }

  async putObject(params: {
    key: string;
    body: Buffer | string;
    filePath?: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<void> {
    const file = this.getBucket().file(params.key);
    if (params.filePath) {
      await new Promise<void>((resolve, reject) => {
        const readStream = fs.createReadStream(params.filePath!);
        const writeStream = file.createWriteStream({
          resumable: false,
          contentType: params.contentType,
          metadata: {
            contentType: params.contentType,
            cacheControl: 'no-store, private',
          },
        });
        readStream.on('error', reject);
        writeStream.on('error', reject);
        writeStream.on('finish', resolve);
        readStream.pipe(writeStream);
      });
      return;
    }

    const buf = Buffer.isBuffer(params.body)
      ? params.body
      : Buffer.from(params.body, 'utf8');
    await file.save(buf, {
      resumable: false,
      contentType: params.contentType,
      metadata: {
        contentType: params.contentType,
        cacheControl: 'no-store, private',
      },
    });
  }

  async headObject(key: string): Promise<ObjectMetadataInfo> {
    const file = this.getBucket().file(key);
    const [exists] = await file.exists();
    if (!exists) {
      return {exists: false, sizeBytes: 0, contentType: null};
    }
    const [metadata] = await file.getMetadata();
    const sizeBytes = Number(metadata.size ?? 0);
    return {
      exists: true,
      sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : 0,
      contentType: typeof metadata.contentType === 'string' ? metadata.contentType : null,
    };
  }

  async getObjectStream(
    key: string,
    range?: ObjectReadRange
  ): Promise<{stream: Readable; contentLength: number; totalBytes: number}> {
    const file = this.getBucket().file(key);
    const [metadata] = await file.getMetadata();
    const totalBytes = Number(metadata.size ?? 0);
    const contentLength = range ? Math.max(0, range.end - range.start + 1) : totalBytes;
    const stream = file.createReadStream(
      range ? {start: range.start, end: range.end} : undefined
    );
    return {
      stream,
      contentLength,
      totalBytes,
    };
  }

  async getObjectBuffer(key: string, maxBytes = 1024 * 1024): Promise<Buffer | null> {
    const file = this.getBucket().file(key);
    const [exists] = await file.exists();
    if (!exists) {
      return null;
    }
    const [metadata] = await file.getMetadata();
    const size = Number(metadata.size ?? 0);
    if (size > maxBytes) {
      throw new AppError('Cloud metadata object exceeds safe size limit.', {
        statusCode: 502,
        code: 'CLOUD_STORAGE_READ_FAILED',
        expose: true,
      });
    }
    const [data] = await file.download();
    return data;
  }

  async deleteObject(key: string): Promise<boolean> {
    const file = this.getBucket().file(key);
    const [exists] = await file.exists();
    if (!exists) {
      return false;
    }
    await file.delete({ignoreNotFound: true});
    return true;
  }

  async listObjects(prefix: string): Promise<ListedStorageObject[]> {
    const [files] = await this.getBucket().getFiles({prefix});
    return files.map((f) => ({
      key: f.name,
      sizeBytes: Number(f.metadata?.size ?? 0),
    }));
  }

  async copyObject(sourceKey: string, destinationKey: string): Promise<void> {
    const safeSource = assertSafeObjectKey(sourceKey);
    const safeDestination = assertSafeObjectKey(destinationKey);
    const bucket = this.getBucket();
    await bucket.file(safeSource).copy(bucket.file(safeDestination));
  }
}

export interface PersistentStorageDiagnostics {
  activeBackend: PersistentMediaBackendType;
  persistentStorageConfigured: boolean;
  r2Configured: boolean;
  r2PartialConfig: boolean;
  r2EndpointSource: 'R2_ENDPOINT' | 'R2_ACCOUNT_ID' | 'none';
  r2MissingVars: string[];
  envLoadError: boolean;
  reason: string | null;
}

let lastLoggedStorageWarningKey: string | null = null;

function warnOnceForStorageConfig(key: string, message: string, meta?: Record<string, unknown>): void {
  if (lastLoggedStorageWarningKey === key) {
    return;
  }
  lastLoggedStorageWarningKey = key;
  logger.warn(message, meta);
}

export function resolveR2Endpoint(
  accountId: string | undefined,
  explicitEndpoint: string | undefined,
  bucketName: string | undefined
): {
  endpoint: string | null;
  source: 'R2_ENDPOINT' | 'R2_ACCOUNT_ID' | 'none';
  invalidReason: string | null;
} {
  const cleanedExplicit = explicitEndpoint?.trim();
  if (cleanedExplicit) {
    let parsed: URL;
    try {
      parsed = new URL(cleanedExplicit);
    } catch {
      return {
        endpoint: null,
        source: 'none',
        invalidReason: 'R2_ENDPOINT is not a valid URL.',
      };
    }
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      !parsed.hostname.toLowerCase().endsWith('.r2.cloudflarestorage.com')
    ) {
      return {
        endpoint: null,
        source: 'none',
        invalidReason:
          'R2_ENDPOINT must be a valid https://<account>.r2.cloudflarestorage.com URL without credentials, query parameters, or fragments.',
      };
    }

    let pathname = parsed.pathname.replace(/\/+$/, '');
    if (bucketName) {
      const escapedBucket = encodeURIComponent(bucketName);
      if (pathname === `/${bucketName}` || pathname === `/${escapedBucket}`) {
        pathname = '';
      }
    }

    return {
      endpoint: pathname && pathname !== '/' ? `${parsed.origin}${pathname}` : parsed.origin,
      source: 'R2_ENDPOINT',
      invalidReason: null,
    };
  }

  const cleanedAccountId = accountId?.trim();
  if (cleanedAccountId) {
    return {
      endpoint: `https://${cleanedAccountId}.r2.cloudflarestorage.com`,
      source: 'R2_ACCOUNT_ID',
      invalidReason: null,
    };
  }

  return {
    endpoint: null,
    source: 'none',
    invalidReason: null,
  };
}

function inspectR2Configuration(): {
  client: S3CompatibleObjectStorageClient | null;
  r2Configured: boolean;
  r2PartialConfig: boolean;
  r2EndpointSource: 'R2_ENDPOINT' | 'R2_ACCOUNT_ID' | 'none';
  r2MissingVars: string[];
  envLoadError: boolean;
  reason: string | null;
} {
  let env;
  try {
    env = getEnv();
  } catch (error) {
    const errName = error instanceof Error ? error.name : 'EnvError';
    warnOnceForStorageConfig(
      `env_load_error:${errName}`,
      'Cloudflare R2 storage could not initialize because environment validation failed.',
      {errorType: errName}
    );
    return {
      client: null,
      r2Configured: false,
      r2PartialConfig: false,
      r2EndpointSource: 'none',
      r2MissingVars: [],
      envLoadError: true,
      reason: 'Backend environment configuration failed validation.',
    };
  }

  const hasAnyR2Var = Boolean(
    env.R2_ACCOUNT_ID ||
      env.R2_ENDPOINT ||
      env.R2_ACCESS_KEY_ID ||
      env.R2_SECRET_ACCESS_KEY ||
      env.R2_BUCKET_NAME
  );

  const resolvedEndpoint = resolveR2Endpoint(
    env.R2_ACCOUNT_ID,
    env.R2_ENDPOINT,
    env.R2_BUCKET_NAME
  );

  const missingVars: string[] = [];
  if (!resolvedEndpoint.endpoint) missingVars.push('R2_ACCOUNT_ID or R2_ENDPOINT');
  if (!env.R2_ACCESS_KEY_ID) missingVars.push('R2_ACCESS_KEY_ID');
  if (!env.R2_SECRET_ACCESS_KEY) missingVars.push('R2_SECRET_ACCESS_KEY');
  if (!env.R2_BUCKET_NAME) missingVars.push('R2_BUCKET_NAME');

  if (missingVars.length > 0) {
    if (hasAnyR2Var) {
      const reason =
        resolvedEndpoint.invalidReason ??
        `Missing required Cloudflare R2 environment variable(s): ${missingVars.join(', ')}.`;
      warnOnceForStorageConfig(
        `r2_partial:${missingVars.join(',')}:${resolvedEndpoint.invalidReason ?? ''}`,
        'Cloudflare R2 storage is partially configured and cannot be initialized.',
        {
          missingVars,
          hasInvalidEndpoint: Boolean(resolvedEndpoint.invalidReason),
        }
      );
      return {
        client: null,
        r2Configured: false,
        r2PartialConfig: true,
        r2EndpointSource: 'none',
        r2MissingVars: missingVars,
        envLoadError: false,
        reason,
      };
    }

    return {
      client: null,
      r2Configured: false,
      r2PartialConfig: false,
      r2EndpointSource: 'none',
      r2MissingVars: missingVars,
      envLoadError: false,
      reason: 'Cloudflare R2 environment variables are not set.',
    };
  }

  try {
    const client = new S3CompatibleObjectStorageClient({
      bucket: env.R2_BUCKET_NAME!,
      accessKeyId: env.R2_ACCESS_KEY_ID!,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
      region: 'auto',
      endpoint: resolvedEndpoint.endpoint!,
      forcePathStyle: true,
      isR2: true,
    });
    lastLoggedStorageWarningKey = null;
    return {
      client,
      r2Configured: true,
      r2PartialConfig: false,
      r2EndpointSource: resolvedEndpoint.source,
      r2MissingVars: [],
      envLoadError: false,
      reason: null,
    };
  } catch (error) {
    const errName = error instanceof Error ? error.name : 'ClientInitError';
    warnOnceForStorageConfig(
      `r2_init_error:${errName}`,
      'Cloudflare R2 S3-compatible client failed to initialize.',
      {errorType: errName}
    );
    return {
      client: null,
      r2Configured: false,
      r2PartialConfig: true,
      r2EndpointSource: 'none',
      r2MissingVars: [],
      envLoadError: false,
      reason: 'Cloudflare R2 client initialization failed.',
    };
  }
}

export function getConfiguredCloudStorageClient(): PersistentObjectStorageClient | null {
  if (testCloudStorageOverride) {
    return testCloudStorageOverride;
  }

  // Primary: Cloudflare R2 via S3-compatible endpoint (supports R2_ENDPOINT or R2_ACCOUNT_ID)
  const r2Status = inspectR2Configuration();
  if (r2Status.client) {
    return r2Status.client;
  }
  if (r2Status.envLoadError) {
    return null;
  }

  let env;
  try {
    env = getEnv();
  } catch {
    return null;
  }

  if (env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY) {
    const hasCustomEndpoint = Boolean(env.S3_ENDPOINT);
    const inferredR2 = Boolean(env.S3_ENDPOINT?.includes('.r2.cloudflarestorage.com'));
    return new S3CompatibleObjectStorageClient({
      bucket: env.S3_BUCKET,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      region: env.S3_REGION ?? 'auto',
      endpoint: env.S3_ENDPOINT,
      forcePathStyle: env.S3_FORCE_PATH_STYLE ?? hasCustomEndpoint,
      isR2: inferredR2,
    });
  }

  if (env.FIREBASE_STORAGE_BUCKET) {
    const firebaseStatus = getFirebaseAdminStatus();
    if (firebaseStatus.firestoreReady) {
      return new FirebaseStorageObjectClient(env.FIREBASE_STORAGE_BUCKET);
    }
  }

  return null;
}

export function getPersistentStorageDiagnostics(
  explicitStorageDir?: string
): PersistentStorageDiagnostics {
  if (testCloudStorageOverride) {
    return {
      activeBackend: testCloudStorageOverride.backend,
      persistentStorageConfigured: true,
      r2Configured: Boolean(testCloudStorageOverride.isR2),
      r2PartialConfig: false,
      r2EndpointSource: testCloudStorageOverride.isR2 ? 'R2_ENDPOINT' : 'none',
      r2MissingVars: [],
      envLoadError: false,
      reason: null,
    };
  }

  const r2Status = inspectR2Configuration();
  const activeBackend = resolveActiveMediaStorageBackend(explicitStorageDir);
  return {
    activeBackend,
    persistentStorageConfigured: activeBackend !== 'ephemeral_local',
    r2Configured: r2Status.r2Configured,
    r2PartialConfig: r2Status.r2PartialConfig,
    r2EndpointSource: r2Status.r2EndpointSource,
    r2MissingVars: r2Status.r2MissingVars,
    envLoadError: r2Status.envLoadError,
    reason: activeBackend === 'ephemeral_local' ? r2Status.reason : null,
  };
}

export function resolveActiveMediaStorageBackend(
  explicitStorageDir?: string
): PersistentMediaBackendType {
  const cloud = getConfiguredCloudStorageClient();
  if (cloud) {
    return cloud.backend;
  }

  let configuredEnvDir: string | undefined;
  try {
    configuredEnvDir = getEnv().MEDIA_STORAGE_DIR;
  } catch {
    configuredEnvDir = undefined;
  }

  const candidateDir = explicitStorageDir?.trim() || configuredEnvDir?.trim();
  if (candidateDir && !isPathInsideTempDir(candidateDir)) {
    return 'persistent_disk';
  }

  return 'ephemeral_local';
}

export function isProductionEnvironment(): boolean {
  try {
    return getEnv().NODE_ENV === 'production';
  } catch {
    return process.env.NODE_ENV === 'production';
  }
}
