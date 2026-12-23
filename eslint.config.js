import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
  {
    // web/ is the Astro site: its own package, checked by its own build.
    ignores: ['dist/', 'coverage/', 'node_modules/', '.omega/', 'runs/', 'site/', 'web/'],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: { globals: globals.node },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'no-console': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
    },
  },
  {
    // CLI entry points may write to the terminal.
    files: ['src/cli/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    // Spike scripts are throwaway CLI programs that print their evidence.
    files: ['spikes/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  prettier,
);
