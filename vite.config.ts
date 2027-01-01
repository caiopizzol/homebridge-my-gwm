import { defineConfig } from 'vite-plus'

export default defineConfig({
  fmt: {
    singleQuote: true,
    semi: false,
    printWidth: 100,
    ignorePatterns: ['.github/workflows/pullfrog.yml'],
  },
  lint: {
    jsPlugins: [
      { name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' },
      './lint/no-hand-copied-output.js',
      './lint/no-comments.js',
    ],
    rules: {
      'test-output/no-hand-copied-output': 'error',
      'comments/no-comments': 'error',
      'no-console': 'error',
      'vite-plus/prefer-vite-plus-imports': 'error',
    },
    overrides: [
      {
        files: ['**/*.{ts,tsx,mts,cts}'],
        rules: {
          'typescript/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
          'typescript/no-explicit-any': 'error',
          'typescript/no-non-null-assertion': 'error',
          'typescript/no-unsafe-argument': 'error',
          'typescript/no-unsafe-assignment': 'error',
          'typescript/no-unsafe-call': 'error',
          'typescript/no-unsafe-member-access': 'error',
          'typescript/no-unsafe-return': 'error',
          'typescript/switch-exhaustiveness-check': 'error',
        },
      },
    ],
    options: { typeAware: true, typeCheck: true },
  },
  staged: {
    '*.{js,mjs,cjs,ts}': 'vp check --deny-warnings',
    '*.{json,yml,yaml}': 'vp fmt --check --no-error-on-unmatched-pattern',
  },
  test: {
    projects: [
      { test: { name: 'tooling', include: ['test/output-guards.test.mjs'] } },
      ...['homebridge', 'homebridge-2'].map((host) => ({
        test: {
          name: host,
          include: ['test/traffic.test.mjs'],
          env: { HOMEBRIDGE_PACKAGE: host },
        },
      })),
    ],
  },
  pack: {
    entry: ['src/**/*.ts'],
    format: 'cjs',
    target: 'node20',
    unbundle: true,
    fixedExtension: false,
    cjsDefault: false,
    dts: true,
  },
})
