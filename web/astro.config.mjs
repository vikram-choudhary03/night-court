// @ts-check
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';

const REPO_SRC = fileURLToPath(new URL('../src/', import.meta.url));

/**
 * The pages import the reporter's tested code from ../src at build time. Vite bundles that code,
 * which would make `import.meta.url` point at the bundle instead of the source file (the fixture
 * loader finds its JSON next to itself). Pin it to the original file.
 */
function keepSourceUrls() {
  return {
    name: 'night-court:keep-source-urls',
    enforce: /** @type {const} */ ('pre'),
    /** @param {string} code @param {string} id */
    transform(code, id) {
      const file = id.split('?')[0] ?? id;
      if (!file.startsWith(REPO_SRC) || !code.includes('import.meta.url')) return null;
      return code.replaceAll('import.meta.url', JSON.stringify(pathToFileURL(file).href));
    },
  };
}

/** @param {string} dir @returns {Promise<string[]>} */
async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])),
  );
  return nested.flat();
}

/**
 * Every asset URL becomes relative, so the same dist/ works from file://, from any GitHub Pages
 * base path (/night-court/), and from a dated sub-folder, with no base setting to get wrong.
 */
function relativeAssets() {
  return {
    name: 'night-court:relative-assets',
    hooks: {
      /** @param {{ dir: URL }} options */
      'astro:build:done': async ({ dir }) => {
        const out = fileURLToPath(dir);
        for (const file of await walk(out)) {
          if (!/\.(html|css)$/.test(file)) continue;
          const text = await readFile(file, 'utf8');
          let prefix = relative(dirname(file), join(out, '_astro')).split(sep).join('/');
          prefix = prefix === '' ? '.' : prefix;
          if (!prefix.startsWith('.')) prefix = `./${prefix}`;
          const next = text.replace(/(["'(])\/_astro\//g, `$1${prefix}/`);
          if (next !== text) await writeFile(file, next, 'utf8');
        }
      },
    },
  };
}

export default defineConfig({
  output: 'static',
  outDir: './dist',
  build: {
    format: 'file',
    inlineStylesheets: 'never',
  },
  devToolbar: { enabled: false },
  integrations: [relativeAssets()],
  vite: {
    plugins: [keepSourceUrls(), tailwindcss()],
    build: { assetsInlineLimit: 0 },
  },
});
