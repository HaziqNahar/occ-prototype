import { useEffect, useState } from 'react'
import { createCommandRunner, getCommandResultText, IDLE_COMMAND_RESULT, isCommandOpen } from './commandResult'
import type { CommandResult } from './commandResult'

// A dialog's view of its last command (commandResult.ts): Pending, then what
// became of it. Every train, route and call dialog uses this one handler.
export function useCommandResult() {
  const [result, setResult] = useState<CommandResult>(IDLE_COMMAND_RESULT)
  const [runner] = useState(() => createCommandRunner(setResult))

  useEffect(() => {
    runner.attach()

    return () => runner.dispose()
  }, [runner])

  return {
    // On its way or not confirmed yet: its control stays disabled (R5).
    pending: isCommandOpen(result),
    reset: runner.reset,
    result,
    run: runner.run,
    text: getCommandResultText(result),
  }
}

export type CommandResultHandle = ReturnType<typeof useCommandResult>
