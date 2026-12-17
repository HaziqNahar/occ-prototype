import assert from 'node:assert/strict'
import { ESLint } from 'eslint'

// Reducers do not read a clock (design A.3): the lint rule fails a planted
// Date.now() or argument-less new Date() there, and leaves the rest alone.

const eslint = new ESLint({ cwd: process.cwd() })
const planted = 'export const stamp = () => Date.now()\nexport const today = () => new Date()\nexport const fixed = new Date(0)\n'
const ruleHits = async (filePath: string) => {
  const [result] = await eslint.lintText(planted, { filePath })

  return result.messages.filter((message) => message.ruleId === 'no-restricted-syntax').length
}

for (const filePath of [
  'src/session-commands/planted.ts',
  'src/training-scenarios/planted.ts',
  'src/scenario.ts',
  'src/trainingScenarios.ts',
  'server/sessionStore.ts',
]) {
  assert.equal(await ruleHits(filePath), 2, `${filePath}: Date.now() and new Date() are refused; new Date(0) is not`)
}

assert.equal(await ruleHits('src/components/planted.ts'), 0, 'screens may read the clock')
