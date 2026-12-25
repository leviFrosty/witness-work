#!/usr/bin/env node

import { cli } from './jobs.mjs'
import {
  recordStamp,
  stampNameForJob,
  worktreeFingerprint,
} from '../lib/check-stamp.mjs'

const args = process.argv.slice(2)
const split = args.indexOf('--')
const head = split === -1 ? [] : args.slice(0, split)
const argv = split === -1 ? [] : args.slice(split + 1)
const classIdx = head.indexOf('--class')
const cls = classIdx === -1 ? undefined : head[classIdx + 1]
const stampName = process.env.CI ? null : stampNameForJob(cls, argv)
const before = stampName ? worktreeFingerprint() : null

const status = await cli(args)
process.exitCode = status

if (status === 0 && stampName && before && worktreeFingerprint() === before) {
  try {
    recordStamp(stampName, { fingerprint: before })
  } catch {}
}
