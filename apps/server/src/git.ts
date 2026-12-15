import { execFile, execFileSync } from 'node:child_process'
import type { Link } from '@autopilot/contracts'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'

/** A folder git knows as a checkout: what a workstream's `repo` must be for worktrees. */
export const isGitCheckout = (path: string): boolean => {
  if (!existsSync(path)) return false
  try {
    execFileSync('git', ['-C', path, 'rev-parse', '--is-inside-work-tree'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/**
 * Whether a checkout has a remote on GitHub for `owner/repo`: Claude Code's Auto-fix starts its
 * cloud session from the checkout it is typed in, so a pull request in another repository fails.
 */
export const hasGitHubRemote = (path: string, repo: string): boolean => {
  try {
    const remotes = execFileSync('git', ['-C', path, 'remote', '-v'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return remotes
      .split('\n')
      .some((line) => /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\s/i.exec(line)?.[1]?.toLowerCase() === repo.toLowerCase())
  } catch {
    return false
  }
}

/** The folders of a checkout's worktrees (the checkout itself first), each with the branch it has out. */
export const worktreesOf = (path: string): { dir: string; branch: string | null }[] => {
  try {
    const out = execFileSync('git', ['-C', path, 'worktree', 'list', '--porcelain'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return out
      .split('\n\n')
      .map((block) => ({
        dir: /^worktree (.+)$/m.exec(block)?.[1] ?? '',
        branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null,
      }))
      .filter((w) => w.dir && existsSync(w.dir))
  } catch {
    return []
  }
}

/** What Auto-fix needs to know of a pull request: its branch, whether it is the owner's, whether it is open. */
export type PullRequestHead = { branch: string; mine: boolean; open: boolean }

let viewer: string | null | undefined
/** Who `gh` is signed in as, asked once. */
const ghLogin = (): string | null => {
  if (viewer !== undefined) return viewer
  try {
    viewer =
      execFileSync('gh', ['api', 'user', '-q', '.login'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 20_000,
      }).trim() || null
  } catch {
    viewer = null
  }
  return viewer
}

/** A pull request's branch, author and state, asked of GitHub; null when `gh` cannot say. */
export const pullRequestHead = (url: string): PullRequestHead | null => {
  try {
    const out = execFileSync('gh', ['pr', 'view', url, '--json', 'headRefName,author,state'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 20_000,
    })
    const pr = JSON.parse(out) as { headRefName?: string; author?: { login?: string }; state?: string }
    if (!pr.headRefName) return null
    const me = ghLogin()
    // Unknown who is signed in: treat it as the owner's, as before.
    return { branch: pr.headRefName, mine: !me || pr.author?.login?.toLowerCase() === me.toLowerCase(), open: pr.state === 'OPEN' }
  } catch {
    return null
  }
}

/** The branch a checkout has out; null when detached or not a checkout. */
export const currentBranch = (path: string): string | null => {
  try {
    return (
      execFileSync('git', ['-C', path, 'branch', '--show-current'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() ||
      null
    )
  } catch {
    return null
  }
}

const run = (file: string, args: string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 10 * 60_000 }, (error, _out, stderr) =>
      error ? reject(new Error(String(stderr).trim() || error.message)) : resolve(),
    )
  })

/**
 * Makes `dir` a checkout of `repo` with `branch` out, for Auto-fix when no worktree on this Mac has
 * it (the session cloned into its scratchpad, or removed its worktree): a worktree of `base` when
 * there is a checkout of the repository, else a shallow clone of that branch. Never blocks the server.
 */
export const makeAutofixCheckout = async (repo: string, branch: string, dir: string, base: string | null): Promise<void> => {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true })
    if (base) await run('git', ['-C', base, 'worktree', 'prune']).catch(() => {})
  }
  mkdirSync(dirname(dir), { recursive: true })
  if (!base) return run('gh', ['repo', 'clone', repo, dir, '--', '-q', '--depth', '1', '--branch', branch])
  await run('git', ['-C', base, 'fetch', '-q', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`])
  const local = await run('git', ['-C', base, 'rev-parse', '-q', '--verify', `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  )
  await run('git', ['-C', base, 'worktree', 'add', '-q', ...(local ? [dir, branch] : ['-b', branch, dir, `origin/${branch}`])])
  // Its upstream, which `gh pr view` reads to find the pull request (set by hand: a single-branch
  // clone does not fetch the branch by default, so `--track` refuses it).
  await run('git', ['-C', dir, 'config', `branch.${branch}.remote`, 'origin'])
  await run('git', ['-C', dir, 'config', `branch.${branch}.merge`, `refs/heads/${branch}`])
}

/**
 * Where Auto-fix for a pull request in `repo` can start. `/autofix-pr` finds its pull request by
 * the branch the folder it is typed in has out (`gh pr view` with no number) and refuses on the
 * default branch, so it is a worktree with the pull request's `branch` out, in a checkout with the
 * repository's GitHub remote: where the session that opened it worked. `clones` are the checkouts
 * of `repo` on this Mac; each one's worktrees are looked through, wherever they are.
 */
export const autofixCheckout = (repo: string, branch: string, clones: string[]): string | null => {
  for (const clone of clones) {
    if (!hasGitHubRemote(clone, repo)) continue
    const on = worktreesOf(clone).find((w) => w.branch === branch)
    if (on) return on.dir
  }
  return null
}

export type PullRequestStatus = NonNullable<Link['status']>

/** Where a pull request stands, asked of GitHub; null when `gh` cannot say. Never blocks the server. */
export const pullRequestStatus = (url: string): Promise<PullRequestStatus | null> =>
  new Promise((resolve) => {
    execFile('gh', ['pr', 'view', url, '--json', 'state,isDraft'], { encoding: 'utf8', timeout: 20_000 }, (error, stdout) => {
      if (error) return resolve(null)
      try {
        const pr = JSON.parse(stdout) as { state?: string; isDraft?: boolean }
        if (pr.state === 'MERGED') return resolve('merged')
        if (pr.state === 'CLOSED') return resolve('closed')
        if (pr.state === 'OPEN') return resolve(pr.isDraft ? 'draft' : 'open')
        resolve(null)
      } catch {
        resolve(null)
      }
    })
  })
