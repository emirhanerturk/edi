import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_DEPTH, discoverRepos } from '../src/git/discover.js';
import { initRepo, makeTmpDir } from './helpers/tmpRepo.js';

describe('discoverRepos', () => {
  it('lists child repos sorted by name', async () => {
    const parent = await makeTmpDir();
    // Create them out of order so the sort is really tested.
    await mkdir(join(parent, 'c'));
    await writeFile(join(parent, 'c', '.git'), 'gitdir: /elsewhere\n'); // worktree/submodule: .git is a file
    await mkdir(join(parent, 'b'));
    await initRepo(parent, 'a');
    await writeFile(join(parent, 'file.txt'), 'x');

    expect(await discoverRepos(parent)).toEqual([
      { name: 'a', path: join(parent, 'a') },
      { name: 'c', path: join(parent, 'c') },
    ]);
  });

  it('finds nested repos, named by their path, without searching inside a repo', async () => {
    const parent = await makeTmpDir();
    await initRepo(parent, 'web');
    await initRepo(join(parent, 'web'), 'inner'); // belongs to `web`
    await initRepo(join(parent, 'services'), 'api');
    await initRepo(join(parent, 'tools', 'cli'), 'api'); // same folder name, another path
    await mkdir(join(parent, 'empty', 'deeper'), { recursive: true });

    expect(await discoverRepos(parent)).toEqual([
      { name: 'services/api', path: join(parent, 'services', 'api') },
      { name: 'tools/cli/api', path: join(parent, 'tools', 'cli', 'api') },
      { name: 'web', path: join(parent, 'web') },
    ]);
  });

  it(`looks ${MAX_DEPTH} folders down and no further`, async () => {
    const parent = await makeTmpDir();
    const levels = Array.from({ length: MAX_DEPTH - 1 }, (_, i) => `l${i + 1}`);
    await initRepo(join(parent, ...levels), 'deep');
    await initRepo(join(parent, ...levels, 'more'), 'too-deep');

    expect(await discoverRepos(parent)).toEqual([{ name: [...levels, 'deep'].join('/'), path: join(parent, ...levels, 'deep') }]);
  });

  it('skips hidden and dependency folders, but lists one that is itself a repo', async () => {
    const parent = await makeTmpDir();
    await initRepo(join(parent, 'node_modules'), 'pkg');
    await initRepo(join(parent, '.cache'), 'clone');
    await initRepo(parent, 'vendor');

    expect(await discoverRepos(parent)).toEqual([{ name: 'vendor', path: join(parent, 'vendor') }]);
  });

  it('follows a symlinked folder without looping', async () => {
    const parent = await makeTmpDir();
    const elsewhere = await makeTmpDir();
    await initRepo(join(elsewhere, 'group'), 'linked');
    await symlink(elsewhere, join(parent, 'link'));
    await symlink(parent, join(parent, 'loop'));

    expect(await discoverRepos(parent)).toEqual([{ name: 'link/group/linked', path: join(parent, 'link', 'group', 'linked') }]);
  });

  it('returns only the folder itself when it is a repo', async () => {
    const parent = await makeTmpDir();
    const repoA = await initRepo(parent, 'a');
    await initRepo(repoA, 'inner-repo');
    expect(await discoverRepos(repoA)).toEqual([{ name: 'a', path: repoA }]);
  });

  it('returns an empty list when there are no repos', async () => {
    expect(await discoverRepos(await makeTmpDir())).toEqual([]);
  });

  it('returns an empty list for a missing folder', async () => {
    expect(await discoverRepos('/no/such/place')).toEqual([]);
  });
});
