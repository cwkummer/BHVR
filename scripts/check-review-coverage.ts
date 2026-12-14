// Checks that docs/code-review.md assigns every tracked file to exactly one chunk.
//
// Usage: bun scripts/check-review-coverage.ts [--exclude <glob>]...
//
// Reads each chunk's list of backticked paths and globs under its "**Files**" heading,
// matches them against `git ls-files`, and reports:
//   - tracked files that no chunk lists,
//   - files that two or more chunks list,
//   - listed paths that match no tracked file.
// It also prints the lines per chunk, to keep the plan's status table honest.
// Files kept deliberately outside the plan are passed with --exclude.
// Exit code 1 on any problem.
import { Glob } from "bun";

const root = new URL("..", import.meta.url).pathname;
const args = process.argv.slice(2);
const excludes: Glob[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--exclude" && args[i + 1]) excludes.push(new Glob(args[++i]));
  else {
    console.error(`Unknown argument: ${args[i]}`);
    process.exit(2);
  }
}

const doc = await Bun.file(`${root}docs/code-review.md`).text();
const tracked = (await Bun.$`git -C ${root} ls-files`.text())
  .trim()
  .split("\n")
  .filter((f) => !excludes.some((g) => g.match(f)));

const owners = new Map<string, string[]>();
const unmatched: string[] = [];
const report: string[] = [];

// Chunk sections start with "### <number>. <name>"; the file list sits between
// "**Files**" and the next bold heading.
for (const section of doc.split(/^### (?=\d+\. )/m).slice(1)) {
  const name = section.split("\n")[0];
  const list = section.split("**Files**")[1]?.split(/\n\*\*/)[0] ?? "";
  const patterns = [...list.matchAll(/^- `([^`]+)`/gm)].map((m) => m[1]);
  let lines = 0;
  for (const pattern of patterns) {
    const glob = new Glob(pattern);
    const hits = tracked.filter((f) => glob.match(f));
    if (hits.length === 0) unmatched.push(`${name}: ${pattern}`);
    for (const file of hits) {
      owners.set(file, [...(owners.get(file) ?? []), name]);
      lines += (await Bun.file(`${root}${file}`).text()).split("\n").length - 1;
    }
  }
  report.push(`${name}: ${lines.toLocaleString("en-US")} lines`);
}

const unassigned = tracked.filter((f) => !owners.has(f));
const doubled = [...owners].filter(([, chunks]) => chunks.length > 1);

console.log(report.join("\n"));
if (unassigned.length) console.log(`\nIn no chunk:\n  ${unassigned.join("\n  ")}`);
for (const [file, chunks] of doubled) console.log(`\nIn several chunks: ${file}\n  ${chunks.join("\n  ")}`);
if (unmatched.length) console.log(`\nListed but matching no tracked file:\n  ${unmatched.join("\n  ")}`);

const bad = unassigned.length + doubled.length + unmatched.length;
console.log(bad === 0 ? `\nOK: ${tracked.length} tracked files, each in exactly one chunk.` : `\n${bad} problem(s).`);
process.exit(bad === 0 ? 0 : 1);
