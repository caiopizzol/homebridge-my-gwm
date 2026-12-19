const EXACT_MATCHERS = new Set(['toBe', 'toEqual', 'toStrictEqual', 'toContain'])
const EXPECT_MODIFIERS = new Set(['not', 'resolves', 'rejects'])
const ASSERT_METHODS = new Set([
  'equal',
  'notEqual',
  'strictEqual',
  'notStrictEqual',
  'deepEqual',
  'notDeepEqual',
  'deepStrictEqual',
  'notDeepStrictEqual',
])
const COPIED_LINES = 4

function propertyName(node) {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name
  if (node.property.type === 'Literal' && typeof node.property.value === 'string')
    return node.property.value
  return null
}

const isNullLiteral = (node) => node.type === 'Literal' && node.raw === 'null'

function staticKind(node) {
  if (node?.type === 'Literal' && !node.regex)
    return typeof node.value === 'string' ? 'string' : 'primitive'
  if (node?.type === 'TemplateLiteral' && node.expressions.every(staticKind)) return 'string'
  if (node?.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticKind(node.left)
    const right = staticKind(node.right)
    if (left && right) return left === 'string' || right === 'string' ? 'string' : 'primitive'
  }
}

function writtenText(node) {
  if (node.type === 'Literal') {
    const { value } = node
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
      return String(value)
    return isNullLiteral(node) ? 'null' : ''
  }
  if (node.type === 'TemplateLiteral')
    return node.quasis
      .map((quasi, index) => {
        const value = node.expressions[index]
        return (quasi.value.cooked ?? '') + (value ? writtenText(value) : '')
      })
      .join('')
  if (node.type === 'BinaryExpression' && node.operator === '+')
    return writtenText(node.left) + writtenText(node.right)
  if (
    node.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    node.callee.object.type === 'ArrayExpression' &&
    propertyName(node.callee) === 'join'
  ) {
    const [separator] = node.arguments
    return node.callee.object.elements
      .filter((element) => element?.type !== 'SpreadElement')
      .map((element) => (element && !isNullLiteral(element) ? writtenText(element) : ''))
      .join(separator ? writtenText(separator) : '')
  }
  return ''
}

function outputLines(node) {
  let text
  if (node.type === 'ArrayExpression') {
    if (!node.elements.every((item) => staticKind(item) === 'string')) return 0
    text = node.elements.map(writtenText).join('\n')
  } else {
    text = writtenText(node)
  }
  return text.trim().split(/\r\n?|\n/).length
}

function onExpect(node) {
  let receiver = node
  while (receiver.type === 'MemberExpression' && EXPECT_MODIFIERS.has(propertyName(receiver) ?? ''))
    receiver = receiver.object
  if (receiver.type !== 'CallExpression') return false
  const { callee } = receiver
  if (callee.type === 'Identifier') return callee.name === 'expect'
  return (
    callee.type === 'MemberExpression' &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'expect' &&
    propertyName(callee) === 'soft'
  )
}

function expectedValue({ callee, arguments: args }) {
  if (callee.type !== 'MemberExpression') return
  const method = propertyName(callee)
  const { object } = callee
  if (ASSERT_METHODS.has(method) && object.type === 'Identifier' && object.name === 'assert')
    return args[1]
  if (EXACT_MATCHERS.has(method) && onExpect(object)) return args[0]
}

const noHandCopiedOutput = {
  meta: {
    type: 'suggestion',
    messages: {
      copied:
        "Don't write out output by hand. Record it to a file with the test runner's file snapshot, then read the recording, so a change in behavior shows up as a diff.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const expected = expectedValue(node)
        if (expected && outputLines(expected) >= COPIED_LINES)
          context.report({ messageId: 'copied', node: expected })
      },
    }
  },
}

export default {
  meta: { name: 'test-output' },
  rules: { 'no-hand-copied-output': noHandCopiedOutput },
}
