import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'dist-server']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      'react-hooks/refs': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
    },
  },
  // Reducers do not read a clock (design A.3): the time comes in as `now`, or
  // from serverNowMs() at the two entry points.
  {
    files: [
      'src/session-commands/**/*.ts',
      'src/training-scenarios/**/*.ts',
      'src/scenario.ts',
      'src/scenarioWorkflow.ts',
      'src/sessionState.ts',
      'src/trainingScenarios.ts',
      'src/alarmAcknowledgement.ts',
      'src/backgroundAlarms.ts',
      'src/trainDelay.ts',
      'server/sessionStore.ts',
    ],
    rules: {
      'no-restricted-syntax': ['error',
        {
          selector: "MemberExpression[object.name='Date'][property.name='now']",
          message: 'Reducers do not read the clock: take `now`, or use serverNowMs() at an entry point.',
        },
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'Reducers do not read the clock: take `now`, or use serverNowMs() at an entry point.',
        },
      ],
    },
  },
])
