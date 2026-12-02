#!/usr/bin/env node
// The npm bin: runs one command. goke prints errors thrown by a command and exits 1.
import { cli } from './cli.ts'

await cli.parse(process.argv)
