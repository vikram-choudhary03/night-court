/** `npm run --silent mcp`: the server on stdio. stdout carries the protocol and nothing else. */
import { Writable, type Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { McpDeps } from './context.js';
import { createMcpServer } from './server.js';

export interface Streams {
  stdout: Pick<NodeJS.WriteStream, 'write'>;
  stderr: Pick<NodeJS.WriteStream, 'write'>;
}

/**
 * Takes stdout for the protocol: anything else that writes to it from now on (a library, a stray
 * console.log) lands on stderr.
 */
export function claimStdout({ stdout, stderr }: Streams): Writable {
  const write = stdout.write.bind(stdout);
  stdout.write = stderr.write.bind(stderr);
  return new Writable({
    write: (chunk: Buffer, _encoding, done) => {
      write(chunk, (error) => done(error));
    },
  });
}

export async function serve(input: Readable, output: Writable, deps: McpDeps = {}) {
  const server = createMcpServer(deps);
  await server.connect(new StdioServerTransport(input, output));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await serve(process.stdin, claimStdout(process));
}
