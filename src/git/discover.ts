import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';

export interface Repo {
  /** The repo's folder relative to the opened folder, '/'-separated: `api`, or `services/api` for a nested one. */
  name: string;
  path: string;
}

/** How many folders down a repo is looked for: `dir/a/b/c/d` is found, anything deeper isn't. */
export const MAX_DEPTH = 4;

/** Folders not searched for repos: they rarely hold a project's own repos but can hold thousands of folders. A repo named so is still found. */
const SKIPPED = new Set(['node_modules', 'bower_components', 'vendor', 'dist', 'build', 'out', 'target', 'Pods', 'DerivedData', '__pycache__', 'venv']);

const skipped = (name: string) => name.startsWith('.') || SKIPPED.has(name);

async function hasGit(path: string): Promise<boolean> {
  return stat(join(path, '.git')).then(
    () => true,
    () => false,
  );
}

/**
 * Returns just `dir` if it is a git repo; otherwise the repos below it, up to `MAX_DEPTH` folders down,
 * sorted by name. A repo's own folders aren't searched (its submodules and nested clones belong to it),
 * nor are hidden folders or ones like `node_modules`, though such a folder that is itself a repo is listed. A symlinked folder is followed once.
 * `.git` can be a directory or a file (worktree, submodule).
 */
export async function discoverRepos(dir: string): Promise<Repo[]> {
  if (await hasGit(dir)) return [{ name: basename(dir), path: dir }];

  const repos: Repo[] = [];
  const seen = new Set<string>();

  async function walk(folder: string, prefix: string, depth: number): Promise<void> {
    const real = await realpath(folder).catch(() => null);
    if (real === null || seen.has(real)) return;
    seen.add(real);

    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      return;
    }
    await Promise.all(
      entries.map(async (entry) => {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) return;
        const path = join(folder, entry.name);
        const name = prefix + entry.name;
        if (await hasGit(path)) {
          repos.push({ name, path });
        } else if (depth < MAX_DEPTH && !skipped(entry.name)) {
          if (entry.isSymbolicLink() && !(await stat(path).then((s) => s.isDirectory(), () => false))) return;
          await walk(path, `${name}/`, depth + 1);
        }
      }),
    );
  }

  await walk(dir, '', 1);
  return repos.sort((a, b) => a.name.localeCompare(b.name));
}
