import js from '@eslint/js';
import globals from 'globals';

const common = {
  ecmaVersion: 'latest',
  sourceType: 'module',
  globals: {
    ...globals.node,
    ...globals.browser,
    tower: 'writable',
    see: 'readonly',
    F: 'readonly',
    put: 'readonly',
    same: 'readonly',
    axe: 'readonly',
    frame: 'readonly',
    jump: 'readonly',
    stream: 'readonly',
    PUSHED: 'writable',
  },
};

export default [
  {
    ignores: ['node_modules/', 'docs/'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: common,
    rules: {
      ...js.configs.recommended.rules,
      'no-cond-assign': 'off',
      'no-inner-declarations': 'off',
      'no-control-regex': 'off',
      'no-empty': ['error', {allowEmptyCatch: true}],
      'no-unused-vars': 'off',
      'no-useless-escape': 'off',
      'no-useless-assignment': 'off',
    },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: {...common, sourceType: 'commonjs'},
    rules: {
      ...js.configs.recommended.rules,
      'no-cond-assign': 'off',
      'no-inner-declarations': 'off',
      'no-empty': ['error', {allowEmptyCatch: true}],
      'no-unused-vars': 'off',
      'no-useless-assignment': 'off',
    },
  },
];
