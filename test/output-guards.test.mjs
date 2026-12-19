import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vite-plus/test'

test('lint reports copied output only in expected values', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'output-guard-'))
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'cases.mjs')
  const copied = [
    "expect(actual).toBe('a\\nb\\n\\nd')",
    "assert.deepEqual(actual, ['a', '', 'b', 'c'])",
    "assert.equal(actual, 'a\\nb\\nc\\nd')",
    "assert.strictEqual(actual, 'a\\nb' + '\\nc\\nd')",
    "assert.deepEqual(actual, ['a', 'b', 'c', 'd'])",
    "assert.deepStrictEqual(actual, ['a\\nb', 'c', `d`])",
    "assert.notEqual(actual, 'a\\nb\\nc\\nd')",
    "assert.notStrictEqual(actual, 'a\\nb\\nc\\nd')",
    "assert.notDeepEqual(actual, ['a', 'b', 'c', 'd'])",
    "assert.notDeepStrictEqual(actual, ['a', 'b', 'c', 'd'])",
    "expect(actual).toEqual(['a', 'b', 'c', 'd' + ('e' + 'f')])",
    "expect(actual).toEqual(['a', 'b', 'c', 'line ' + 4])",
    "expect(actual).toEqual(['a', 'b', 'c', `line ${2 + 2}`])",
    "assert.deepEqual(actual, ['a' + '\\nb', 'c', 'd'])",
    "expect(actual).toEqual(['a', 'b', 'c', 'd'])",
    "expect.soft(actual).resolves.not.toStrictEqual(['a', 'b', 'c', 'd'].join('\\n'))",
    'expect(actual).toBe(`a\\nb\\nc\\nd`)',
  ]
  const allowed = [
    "assert.equal('a\\nb\\nc\\nd', 'short', 'a\\nb\\nc\\nd')",
    "other.equal(actual, 'a\\nb\\nc\\nd')",
    "expect(actual).toBe('\\na\\nb\\nc\\n')",
    "expect(actual).toEqual(['a', 'b', 'c'])",
    'assert.deepEqual(actual, [1, 2, 3, 4])',
    "assert.deepEqual(actual, ['a', 'b', 'c', value])",
    "expect(actual).toEqual(['a', 'b', 'c', 'd' + ('e' + value)])",
    "assert.notDeepStrictEqual(actual, ['a', 'b', 'c', 1 + 2])",
    "assert.notEqual('a\\nb\\nc\\nd', 'short', 'a\\nb\\nc\\nd')",
    "expect(actual).toEqual(['a', 'b', 'c', `d${value}`])",
    "expect(actual).toEqual(['a', 'b', 'c', ...rest])",
  ]
  writeFileSync(file, [...copied, ...allowed].join('\n'))
  const result = spawnSync('vp', ['lint', file, '--format=json'], { encoding: 'utf8' })
  assert.equal(result.status, 1, result.stderr)
  const { diagnostics } = JSON.parse(result.stdout)
  const lines = diagnostics
    .filter((item) => item.code === 'test-output(no-hand-copied-output)')
    .map((item) => item.labels[0].span.line)
    .sort((a, b) => a - b)
  assert.deepEqual(
    lines,
    copied.map((_, index) => index + 1),
  )
})

test('the suppression check fails when git cannot search the repository', () => {
  const result = spawnSync('sh', ['scripts/check-suppressions.sh'], {
    env: { ...process.env, GIT_DIR: '/dev/null' },
  })
  assert.equal(result.status, 128)
})
