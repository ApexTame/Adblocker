import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { defineConfig } from 'eslint/config';

export default defineConfig(
  { ignores: ['dist/**'] },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommended],
    rules: { '@typescript-eslint/consistent-type-imports': 'error' },
  },
  { files: ['**/*.mjs', 'eslint.config.js'], languageOptions: { globals: globals.node } },
  {
    files: ['tests/extension.mjs'],
    languageOptions: {
      globals: {
        chrome: 'readonly',
        Worker: 'readonly',
        document: 'readonly',
        requestAnimationFrame: 'readonly',
        history: 'readonly',
        getComputedStyle: 'readonly',
        XMLHttpRequest: 'readonly',
      },
    },
  },
);
