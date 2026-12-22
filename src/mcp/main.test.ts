import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { claimStdout, serve } from './main.js';

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 't', version: '0' },
  },
};

const firstLine = (stream: NodeJS.ReadableStream): Promise<string> =>
  new Promise((resolve, reject) => {
    let text = '';
    stream.on('data', (chunk: Buffer) => {
      text += chunk.toString();
      if (text.includes('\n')) resolve(text);
    });
    stream.on('error', reject);
  });

describe('claimStdout', () => {
  it('keeps the real stdout for the protocol and sends other writes to stderr', async () => {
    const real = vi.fn((_chunk: unknown, done?: (error?: Error) => void) => {
      done?.();
      return true;
    });
    const noise = vi.fn(() => true);
    const streams = {
      stdout: { write: real } as unknown as NodeJS.WriteStream,
      stderr: { write: noise } as unknown as NodeJS.WriteStream,
    };
    const protocol = claimStdout(streams);
    streams.stdout.write('stray');
    await new Promise<void>((done) => protocol.write('frame', () => done()));
    expect(noise).toHaveBeenCalledWith('stray');
    expect(real).toHaveBeenCalledOnce();
    expect(String(real.mock.calls[0]?.[0])).toBe('frame');
  });
});

describe('serve', () => {
  it('answers the protocol on the streams it is given', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const server = await serve(input, output, { env: {} });
    const answer = firstLine(output);
    input.write(`${JSON.stringify(INITIALIZE)}\n`);
    expect(JSON.parse(await answer)).toMatchObject({
      result: { serverInfo: { name: 'night-court' } },
    });
    await server.close();
  });

  it('as a process writes only protocol frames to stdout', { timeout: 30_000 }, async () => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(new URL('./main.ts', import.meta.url))],
      { env: { PATH: process.env.PATH }, stdio: ['pipe', 'pipe', 'ignore'] },
    );
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    const closed = new Promise((resolve) => child.on('close', resolve));
    const answer = firstLine(child.stdout);
    child.stdin.write(`${JSON.stringify(INITIALIZE)}\n`);
    await answer;
    child.stdin.end();
    expect(await closed).toBe(0);
    for (const line of stdout.trim().split('\n')) {
      expect(JSON.parse(line)).toMatchObject({ jsonrpc: '2.0' });
    }
  });
});
