#!/usr/bin/env node
import { main } from './src/cli.mjs'

export { main }

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
