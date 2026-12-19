import { defineConfig } from 'vite-plus'

export default defineConfig({
  fmt: {
    singleQuote: true,
    semi: false,
    printWidth: 100,
    ignorePatterns: ['README.md', '.github/workflows/pullfrog.yml'],
  },
  lint: {
    jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
    rules: { 'vite-plus/prefer-vite-plus-imports': 'error' },
    options: { typeAware: true, typeCheck: true },
  },
  staged: {
    '*.{js,mjs,cjs,ts}': 'vp check --deny-warnings',
    '*.{json,yml,yaml}': 'vp fmt --check --no-error-on-unmatched-pattern',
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
