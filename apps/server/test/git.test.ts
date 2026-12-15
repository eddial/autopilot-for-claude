import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { currentBranch, makeAutofixCheckout } from '../src/git.ts'

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' })

describe('a checkout for Auto-fix', () => {
  it('is a worktree of a checkout with the pull request’s branch out, fetched from origin, and can be made again', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ap-git-'))
    // Where the session pushed from: a clone in its scratchpad, gone since.
    const origin = join(root, 'origin.git')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
    const pusher = join(root, 'pusher')
    execFileSync('git', ['clone', '-q', origin, pusher], { stdio: 'ignore' })
    git(pusher, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first')
    git(pusher, 'push', '-q', 'origin', 'HEAD:main')
    git(pusher, 'checkout', '-q', '-b', 'claude/changelog')
    git(pusher, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'change')
    git(pusher, 'push', '-q', 'origin', 'claude/changelog')
    // The owner's checkout, which has never seen the branch.
    const base = join(root, 'base')
    execFileSync('git', ['clone', '-q', '--single-branch', origin, base], { stdio: 'ignore' })

    const dir = join(root, 'autofix', 'acme-api-pull-42')
    await makeAutofixCheckout('acme/api', 'claude/changelog', dir, base)
    expect(currentBranch(dir)).toBe('claude/changelog')
    await makeAutofixCheckout('acme/api', 'claude/changelog', dir, base)
    expect(currentBranch(dir)).toBe('claude/changelog')
  })
})
