# CI scripts

Two shell scripts in `scripts/` watch CI for a commit after a push. They share `scripts/lib/github.sh` (the repository name, the retrying GitHub request and the lookup of a commit's branch run). Both only read from GitHub through the `gh` CLI's REST API (`gh api`), so they work where GraphQL is blocked. Run them as background tasks: they wait for CI, which takes up to a few minutes.

| Script                 | Run with                          | What it does                                                                                                                           |
| ---------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/ci-watch.sh`  | `bun run ci:watch <sha> [branch]` | Waits for every CI check on a commit (or only that branch's run), then prints each job's result and times.                             |
| `scripts/ship-main.sh` | `bun run ci:ship <sha> [branch]`  | Waits for the branch CI. If it is all green and `main` can be fast-forwarded, pushes the commit to `main`, then watches the `main` CI. |

## Before you start

- `gh` must be installed and logged in with access to the repository.
- The repository comes from `repository` in `package.json` (`github:owner/name`), so a stale `origin` URL cannot break the GitHub requests. If that field is missing, it comes from the `origin` remote. To use another repository, set `REPO=owner/name` before the command. After renaming the repository, update `repository` in `package.json`.
- Use the full commit sha of the commit you pushed: `git rev-parse HEAD`. GitHub's runs lookup only matches a full sha, so `ci:watch` with a short one (and a branch) finds no run and gives up after a minute. `ci:ship` resolves a short sha itself.

## Watching CI: `ci:watch`

```sh
sha=$(git rev-parse HEAD)
bun run ci:watch "$sha"
```

The script waits up to a minute for GitHub to register the runs, then waits until every run and every check has completed. Waiting for the runs matters on `main`: the "Deploy to dev" job has no check until the jobs it needs have finished. It prints one line per job: name, result, and start and end times.

```
Integration tests: success  2026-12-12T00:01:48Z -> 2026-12-12T00:03:46Z
Typecheck and unit tests: success  2026-12-12T00:01:48Z -> 2026-12-12T00:02:23Z
```

The duration of a job is the end time minus the start time. Above, integration took 1 m 58 s and typecheck and unit tests took 35 s.

### When a job fails

The script prints the failing test names and error lines from the job log, up to 25 lines for each failed job:

```
Typecheck and unit tests: failure  2026-12-11T23:56:13Z -> 2026-12-11T23:56:22Z
Integration tests: cancelled  2026-12-11T23:56:13Z -> 2026-12-11T23:57:01Z
--- failure details (job 150394771898)
2026-12-11T23:56:21.1501255Z error: script "lint" exited with code 1
```

A `cancelled` job means a newer push to the same branch replaced the run. Watch the newest commit instead.

### After a push to `main`

The workflow skips a job on `main` when the same commit already passed it on a branch. A skipped job still reports `success`, but finishes in a few seconds:

```
Typecheck and unit tests: success  2026-12-12T00:04:10Z -> 2026-12-12T00:04:13Z
Integration tests: success  2026-12-12T00:04:10Z -> 2026-12-12T00:04:16Z
```

If a commit reaches `main` before its branch run has finished, `main` runs every job in full.

The `main` run adds two more check runs, so a commit that went through both shows four lines. To see one branch's run only, name the branch:

```sh
bun run ci:watch "$sha" main      # only the main run
bun run ci:watch "$sha" bhvr-dev  # only the branch run
```

With a branch, the script waits up to a minute for that branch's run of the commit to appear (its newest run, if there are several), then watches only that run's jobs. Without one, a commit already on another branch would report that branch's finished jobs at once, before the new run has even started. If no run for the commit appears on the branch, it says so and exits 1. `ci:ship` watches the `main` run this way after pushing `main`.

## Shipping to `main`: `ci:ship`

```sh
sha=$(git rev-parse HEAD)
bun run ci:ship "$sha"
```

Run it right after pushing the branch. The script:

1. Finds the commit's branch run: its newest workflow run on the branch you name, or on any branch but `main` when you name none. It waits up to a minute for GitHub to register it, then stops without pushing if none appeared. Only that run's checks count, so a run of the same commit on another branch cannot make it look green or red.
2. Waits until that run has completed, then stops without pushing if any of its checks failed or was cancelled, or it has none. A skipped job counts as green: on a branch the "Deploy to dev" job is always skipped, since it runs only on `main`.
3. Fetches `origin/main` and stops without pushing if `main` is not an ancestor of the commit, which means a fast-forward is not possible.
4. Pushes the commit to `main` (never forced).
5. Waits for the `main` run to register, then runs `ci-watch.sh` on it. That run includes the "Deploy to dev" job, so a green `main` run means dev is serving the commit.
6. Fetches again and confirms `origin/main` equals the commit.
7. Does not run the smoke test itself: after a green `main` run, the README's smoke test (the two `curl` checks) is run separately and its result reported with the CI result.

A successful run looks like this:

```
Branch CI for 1862bcde9d73b1e081cb0eb2badbc489e44e22f7:
  Integration tests: success  2026-12-12T00:01:48Z -> 2026-12-12T00:03:46Z
  Typecheck and unit tests: success  2026-12-12T00:01:48Z -> 2026-12-12T00:02:23Z
To https://github.com/cwkummer/BHVR
   7b76d89..1862bcd  1862bcd -> main
Main CI for 1862bcde9d73b1e081cb0eb2badbc489e44e22f7:
Typecheck and unit tests: success  2026-12-12T00:04:10Z -> 2026-12-12T00:04:13Z
Integration tests: success  2026-12-12T00:04:10Z -> 2026-12-12T00:04:16Z
...
origin/main is 1862bcde9d73b1e081cb0eb2badbc489e44e22f7; commit is 1862bcde9d73b1e081cb0eb2badbc489e44e22f7
main is up to date with the commit.
```

When it stops early it says why and exits with status 1:

```
Branch CI is not green: main NOT pushed.
main is not an ancestor of <sha>: not a fast-forward, main NOT pushed.
```

Do not run `ci:watch` and `ci:ship` on the same commit at once. `ci:ship` already watches the branch run and the `main` run itself.

## Which one to use

| Situation                                                    | Use                   |
| ------------------------------------------------------------ | --------------------- |
| You pushed a branch and want to see the results              | `ci:watch`            |
| You pushed a branch and want `main` to follow if CI is green | `ci:ship`             |
| You pushed `main` by hand and want its result                | `ci:watch <sha> main` |

## Running in the background

Both scripts wait with `timeout N tail -f /dev/null` and never use `sleep`. In a tool that has background tasks, start the script itself as the background task (for example `bun run ci:ship "$(git rev-parse HEAD)"` with the tool's background option). Do not wrap it in a subshell or end it with `&`: the task then ends when the launcher exits, so the completion notification fires before CI has finished.

In a plain shell, redirect the output and read it when the job ends:

```sh
bun run ci:ship "$(git rev-parse HEAD)" > /tmp/ci-ship.out 2>&1 &
```

## Exit status

- `ci:watch` exits 0 once the checks have completed, whatever their results. Read the printed lines to see whether any failed. It exits 1 if GitHub requests keep failing (see below) or, with a branch, if no run of the commit appears on that branch within a minute, and 2 if no sha is given.
- `ci:ship` takes a short or a full sha, and resolves it to the full one before it compares anything. It exits 1 if it stopped before pushing (including when no branch run appeared within a minute), if GitHub requests keep failing (see below) or if the push to `main` is refused, and 2 if no sha is given or the sha is not a commit. After a push, its status comes from the last line: 0 when `origin/main` equals the commit, 1 if it does not.

### When GitHub requests fail

Both scripts try a failed GitHub request three times, five seconds apart. If it still fails they print `gh`'s message and exit 1, so a background run ends instead of waiting for an answer that never comes. A renamed or transferred repository is the usual cause: see [troubleshooting.md](troubleshooting.md#ci-scripts). `ci:ship` also waits up to a minute for the `main` run to appear after its push. If none does (the push changed nothing), it says so and shows the runs that exist.
