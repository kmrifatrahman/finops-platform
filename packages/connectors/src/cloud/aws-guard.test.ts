import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AWS_READ_OPERATIONS, readOnlyClient } from './aws-guard.js';

// The real SDK client against a local HTTP server that records what reaches it.
const requests: string[] = [];
const server = createServer((req, res) => {
  requests.push(`${req.method ?? ''} ${req.url ?? ''}`);
  res.writeHead(200, { 'content-type': 'application/xml' });
  res.end(
    '<ListBucketResult><KeyCount>0</KeyCount><IsTruncated>false</IsTruncated></ListBucketResult>',
  );
});
beforeAll(() => new Promise<void>((done) => server.listen(0, '127.0.0.1', done)));
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const client = () =>
  readOnlyClient(
    new S3Client({
      region: 'us-east-1',
      endpoint: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
      forcePathStyle: true,
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    }),
  );

describe('readOnlyClient', () => {
  it('sends read operations', async () => {
    await client().send(new ListObjectsV2Command({ Bucket: 'b' }));
    expect(requests).toHaveLength(1);
  });

  it('blocks writes and deletes before anything is sent', async () => {
    const before = requests.length;
    await expect(
      client().send(new PutObjectCommand({ Bucket: 'b', Key: 'k', Body: 'x' })),
    ).rejects.toThrow('Blocked: PutObjectCommand');
    await expect(client().send(new DeleteObjectCommand({ Bucket: 'b', Key: 'k' }))).rejects.toThrow(
      'Blocked: DeleteObjectCommand',
    );
    expect(requests).toHaveLength(before);
  });

  it('allows nothing but reads and sign-in', () => {
    for (const name of AWS_READ_OPERATIONS) expect(name).toMatch(/^(Get|List|Describe|AssumeRole)/);
  });
});
