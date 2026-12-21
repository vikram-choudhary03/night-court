import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TEMP_SUFFIX,
  errorCode,
  fsyncDir,
  nodeFs,
  writeFileAtomic,
  type FsOps,
  type SyncedFile,
} from './fs.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'nc-store-fs-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Wraps the real file system and records every call the atomic write makes. */
function recordingFs(calls: string[]): FsOps {
  const label = (path: string): string => (path.endsWith(TEMP_SUFFIX) ? 'temp' : path);
  return {
    ...nodeFs,
    mkdirp: async (path) => {
      const created = await nodeFs.mkdirp(path);
      calls.push(`mkdirp ${path}`);
      return created;
    },
    open: async (path, flags): Promise<SyncedFile> => {
      const handle = await nodeFs.open(path, flags);
      const name = label(path);
      calls.push(`open ${name}`);
      return {
        writeFile: async (data, encoding) => {
          calls.push(`write ${name}`);
          await handle.writeFile(data, encoding);
        },
        sync: async () => {
          calls.push(`fsync ${name}`);
          await handle.sync();
        },
        close: async () => {
          calls.push(`close ${name}`);
          await handle.close();
        },
      };
    },
    rename: async (from, to) => {
      calls.push(`rename ${label(from)} -> ${to}`);
      await nodeFs.rename(from, to);
    },
  };
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

describe('writeFileAtomic', () => {
  it('writes, fsyncs and closes the temp file, renames it, then fsyncs the directory', async () => {
    const target = join(root, 'value.json');
    const calls: string[] = [];
    await writeFileAtomic(recordingFs(calls), target, 'hello');

    expect(calls).toEqual([
      `mkdirp ${root}`,
      'open temp',
      'write temp',
      'fsync temp',
      'close temp',
      `rename temp -> ${target}`,
      `open ${root}`,
      `fsync ${root}`,
      `close ${root}`,
    ]);
    expect(await readFile(target, 'utf8')).toBe('hello');
    expect(await readdir(root)).toEqual(['value.json']);
  });

  it('fsyncs the parent of every directory it creates', async () => {
    const target = join(root, 'a', 'b', 'value.json');
    const calls: string[] = [];
    await writeFileAtomic(recordingFs(calls), target, 'x');

    const dirSyncs = calls.filter((c) => c.startsWith('fsync /'));
    expect(dirSyncs).toEqual([
      `fsync ${root}`,
      `fsync ${join(root, 'a')}`,
      `fsync ${join(root, 'a', 'b')}`,
    ]);
  });

  it('replaces an existing file', async () => {
    const target = join(root, 'value.json');
    await writeFileAtomic(nodeFs, target, 'old');
    await writeFileAtomic(nodeFs, target, 'new');
    expect(await readFile(target, 'utf8')).toBe('new');
  });

  it('keeps the old content and removes the temp file when the rename fails', async () => {
    const target = join(root, 'value.json');
    await writeFile(target, 'old');
    const failing: FsOps = {
      ...nodeFs,
      rename: () => Promise.reject(errno('EIO')),
    };

    await expect(writeFileAtomic(failing, target, 'new')).rejects.toThrow('EIO');
    expect(await readFile(target, 'utf8')).toBe('old');
    expect(await readdir(root)).toEqual(['value.json']);
  });

  it('still reports the original error when the temp file cannot be removed', async () => {
    const failing: FsOps = {
      ...nodeFs,
      rename: () => Promise.reject(errno('EIO')),
      remove: () => Promise.reject(errno('EBUSY')),
    };
    await expect(writeFileAtomic(failing, join(root, 'v.json'), 'x')).rejects.toThrow('EIO');
  });

  it('closes the temp file and fails when fsync fails', async () => {
    const calls: string[] = [];
    const recording = recordingFs(calls);
    const failing: FsOps = {
      ...recording,
      open: async (path, flags) => {
        const handle = await recording.open(path, flags);
        return { ...handle, sync: () => Promise.reject(errno('EIO')) };
      },
    };

    await expect(writeFileAtomic(failing, join(root, 'v.json'), 'x')).rejects.toThrow('EIO');
    expect(calls).toContain('close temp');
    expect(calls.some((c) => c.startsWith('rename'))).toBe(false);
    expect(await readdir(root)).toEqual([]);
  });

  it('leaves a valid file when many writers race on the same target', async () => {
    const target = join(root, 'value.json');
    const values = Array.from({ length: 30 }, (_, i) => JSON.stringify({ writer: i }));
    await Promise.all(values.map((v) => writeFileAtomic(nodeFs, target, v)));

    expect(values).toContain(await readFile(target, 'utf8'));
    expect(await readdir(root)).toEqual(['value.json']);
  });
});

describe('fsyncDir', () => {
  it('ignores platforms that cannot fsync a directory', async () => {
    const unsupported: FsOps = { ...nodeFs, open: () => Promise.reject(errno('EISDIR')) };
    await expect(fsyncDir(unsupported, root)).resolves.toBeUndefined();
  });

  it('propagates real I/O errors', async () => {
    const broken: FsOps = { ...nodeFs, open: () => Promise.reject(errno('EIO')) };
    await expect(fsyncDir(broken, root)).rejects.toThrow('EIO');
  });
});

describe('errorCode', () => {
  it.each([
    [errno('ENOENT'), 'ENOENT'],
    [Object.assign(new Error('x'), { code: 42 }), undefined],
    [new Error('plain'), undefined],
    ['text', undefined],
    [null, undefined],
  ])('reads the code of %o', (error, code) => {
    expect(errorCode(error)).toBe(code);
  });
});
