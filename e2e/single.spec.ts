import { execFile } from 'node:child_process';
import { basename, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { NO_SANDBOX, launch, makeRepo, tmpDir, windowTitles } from './helpers.js';

const root = join(import.meta.dirname, '..');
const electron = join(root, 'node_modules', '.bin', 'electron');

/** Starts a second instance, as the `edi <folder>` command does; it hands the folder over and quits. */
function secondInstance(userData: string, args: string[]): Promise<number> {
  const env: NodeJS.ProcessEnv = { ...process.env, EDI_USER_DATA: userData, EDI_HIDDEN: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve) => {
    execFile(electron, [...NO_SANDBOX, root, ...args], { env, timeout: 20_000 }, (error) => resolve(error ? Number(error.code ?? 1) : 0));
  });
}

test("a second instance hands over a project's folder and quits: as the open window has a project, a new window opens it", async () => {
  const first = await tmpDir();
  await makeRepo(first, 'first-repo');
  const second = await tmpDir();
  await makeRepo(second, 'second-repo');
  // The second folder is a project already: it opened once.
  const before = await launch({ openDir: second });
  await expect(before.page.getByText('second-repo')).toBeVisible();
  await before.app.close();

  const { app, page, userData } = await launch({ openDir: first, userData: before.userData });
  try {
    await expect(page.getByText('first-repo')).toBeVisible();
    const opened = app.waitForEvent('window');
    expect(await secondInstance(userData, [`--open=${second}`])).toBe(0);
    const other = await opened;
    await expect(other.getByText('second-repo')).toBeVisible();
    // The open window keeps its project.
    await expect(page.getByText('first-repo')).toBeVisible();
    await expect(page.getByText('second-repo')).toHaveCount(0);
    expect(await windowTitles(app)).toEqual([basename(first), basename(second)].sort());
    // Windows running hidden in tests do not become visible on hand-over.
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()))).toEqual([false, false]);

    // Asked for again, the project's window comes forward: no third window.
    expect(await secondInstance(userData, [`--open=${second}`])).toBe(0);
    expect(await secondInstance(userData, [`--open=${first}`])).toBe(0);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2);
  } finally {
    await app.close();
  }
});

test('a window on the Projects screen takes the handed-over project; no new window opens', async () => {
  const second = await tmpDir();
  await makeRepo(second, 'second-repo');
  const before = await launch({ openDir: second });
  await expect(before.page.getByText('second-repo')).toBeVisible();
  await before.app.close();

  const { app, page, userData } = await launch({ userData: before.userData });
  try {
    await expect(page.getByTestId('projects')).toBeVisible();
    expect(await secondInstance(userData, [`--open=${second}`])).toBe(0);
    await expect(page.getByText('second-repo')).toBeVisible();
    expect(app.windows()).toHaveLength(1);
  } finally {
    await app.close();
  }
});

test("a folder that isn't a project yet gets the New project sheet in a new window, and opens there once it is made", async () => {
  const first = await tmpDir();
  await makeRepo(first, 'first-repo');
  const second = await tmpDir();
  await makeRepo(second, 'second-repo');
  const { app, page, userData } = await launch({ openDir: first });
  try {
    await expect(page.getByText('first-repo')).toBeVisible();
    const opened = app.waitForEvent('window');
    expect(await secondInstance(userData, [`--open=${second}`])).toBe(0);
    const other = await opened;
    const sheet = other.getByTestId('project-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('sheet-folder')).toContainText(basename(second));
    await sheet.getByRole('button', { name: 'Create project' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(other.getByText('second-repo')).toBeVisible();
    await expect(other.getByTestId('project-button')).toContainText(basename(second));
    // The first window keeps its project.
    await expect(page.getByText('first-repo')).toBeVisible();
    await expect(page.getByTestId('project-button')).toContainText(basename(first));
  } finally {
    await app.close();
  }
});
