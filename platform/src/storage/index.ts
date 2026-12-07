import { createReadStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Config } from '../config.js';

export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Returns a stream for local storage, or null when a redirect URL should be used. */
  get(key: string): Promise<Readable | null>;
  /** Presigned download URL (S3 only). */
  signedUrl(key: string, filename: string, opts?: { inline?: boolean; ttlSec?: number }): Promise<string | null>;
  delete(key: string): Promise<void>;
}

class LocalStorage implements Storage {
  constructor(private root: string) {}
  private p(key: string) {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root) + path.sep)) throw new Error('bad key');
    return full;
  }
  async put(key: string, body: Buffer) {
    const f = this.p(key);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, body);
  }
  async get(key: string) {
    const f = this.p(key);
    await stat(f);
    return createReadStream(f);
  }
  async signedUrl() {
    return null;
  }
  async delete(key: string) {
    await rm(this.p(key), { force: true });
  }
}

class S3Storage implements Storage {
  private s3: S3Client;
  private signer: S3Client;
  constructor(private cfg: Config) {
    this.s3 = this.client(cfg.S3_ENDPOINT);
    this.signer = cfg.S3_PUBLIC_ENDPOINT ? this.client(cfg.S3_PUBLIC_ENDPOINT) : this.s3;
  }
  private client(endpoint?: string) {
    const cfg = this.cfg;
    return new S3Client({
      region: cfg.S3_REGION,
      endpoint,
      forcePathStyle: cfg.S3_FORCE_PATH_STYLE,
      credentials:
        cfg.S3_ACCESS_KEY_ID && cfg.S3_SECRET_ACCESS_KEY
          ? { accessKeyId: cfg.S3_ACCESS_KEY_ID, secretAccessKey: cfg.S3_SECRET_ACCESS_KEY }
          : undefined,
    });
  }
  async put(key: string, body: Buffer, contentType: string) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.cfg.S3_BUCKET, Key: key, Body: body, ContentType: contentType }));
  }
  async get() {
    return null;
  }
  async signedUrl(key: string, filename: string, { inline = false, ttlSec = 300 }: { inline?: boolean; ttlSec?: number } = {}) {
    return getSignedUrl(
      this.signer,
      new GetObjectCommand({
        Bucket: this.cfg.S3_BUCKET,
        Key: key,
        // only validated images are served inline; anything else (user-chosen content-type) is forced to download
        ResponseContentDisposition: `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename)}`,
      }),
      { expiresIn: ttlSec },
    );
  }
  async delete(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.cfg.S3_BUCKET, Key: key }));
  }
}

export function createStorage(cfg: Config): Storage {
  return cfg.STORAGE_DRIVER === 's3' ? new S3Storage(cfg) : new LocalStorage(cfg.STORAGE_LOCAL_DIR);
}
