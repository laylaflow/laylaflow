/* Exact financial formatting checks; runs with Node + TypeScript without app dependencies. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'src/lib/money.ts'), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
const sandbox = { exports: {} }
vm.runInNewContext(compiled, sandbox, { filename: 'src/lib/money.ts' })
const { formatUsdMicrousd, compareMicrousd } = sandbox.exports
const cases = [
  ['0', '$0.000000'],
  ['1', '$0.000001'],
  ['-1', '-$0.000001'],
  ['12340001', '$12.340001'],
  ['-1250000', '-$1.250000'],
  ['9007199254740991', '$9,007,199,254.740991'],
  ['1000000000000000000', '$1,000,000,000,000.000000'],
  ['-1000000000000000000', '-$1,000,000,000,000.000000'],
]
for (const [input, expected] of cases) assert.equal(formatUsdMicrousd(input), expected, `format ${input}`)
assert.equal(compareMicrousd('9007199254740993', '9007199254740992'), 1)
assert.equal(compareMicrousd('-1000000000000000000', '-999999999999999999'), -1)
assert.equal(compareMicrousd('0', '0'), 0)
assert.throws(() => formatUsdMicrousd(9007199254740992), /safe integer/)
assert.throws(() => formatUsdMicrousd('1.25'), /integer decimal string/)
console.log(`AI exact money runtime checks passed (${cases.length + 5} assertions).`)
