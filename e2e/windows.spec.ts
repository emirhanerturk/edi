import { basename } from 'node:path';
import { type ElectronApplication, type Page, expect, test } from '@playwright/test';
import { answerDialogs, askedDialogs, clickAppMenu, closeWindowTitled, launch, makeRepo, tmpDir, windowTitles } from './helpers.js';

/** Two folders, each a project already; the first opens in the window. */
async function twoProjects(): Promise<{ app: ElectronApplication; page: Page; first: string; second: string }> {
  const first = await tmpDir();
  await makeRepo(first, 'first-repo');
  const second = await tmpDir();
  await makeRepo(second, 'second-repo');
  const before = await launch({ openDir: second });
  await expect(before.page.getByText('second-repo')).toBeVisible();
  await before.app.close();
  const { app, page } = await launch({ openDir: first, userData: before.userData });
  await expect(page.getByText('first-repo')).toBeVisible();
  return { app, page, first, second };
}

const card = (page: Page, name: string) => page.locator(`[data-testid="project-card"][data-project="${name}"]`);

test("File > New Window opens on the Projects screen; each window has a project of its own, and one open in the other isn't opened twice", async () => {
  const { app, page, first, second } = await twoProjects();
  try {
    const opened = app.waitForEvent('window');
    await clickAppMenu(app, 'File', 'New Window');
    const other = await opened;
    await expect(other.getByTestId('projects')).toBeVisible();
    expect(await windowTitles(app)).toEqual([basename(first), 'edi'].sort());

    // The first window's project is marked; a click brings that window forward instead of opening it here.
    await expect(card(other, basename(first))).toContainText('Other window');
    await card(other, basename(first)).getByRole('button').first().click();
    await expect(other.getByTestId('projects')).toBeVisible();

    await card(other, basename(second)).getByRole('button').first().click();
    await expect(other.getByText('second-repo')).toBeVisible();
    await expect(page.getByText('first-repo')).toBeVisible();
    await expect(page.getByText('second-repo')).toHaveCount(0);
    expect(await windowTitles(app)).toEqual([basename(first), basename(second)].sort());
    expect(app.windows()).toHaveLength(2);
  } finally {
    await app.close();
  }
});

test('⌘-click on a project opens it in a new window; closing that window asks only about its own terminals, and the other keeps running', async () => {
  const { app, page, first, second } = await twoProjects();
  try {
    await page.getByTestId('project-button').click();
    await page.getByTestId('project-menu').getByRole('menuitem', { name: /All projects/ }).click();
    const opened = app.waitForEvent('window');
    await card(page, basename(second)).getByRole('button').first().click({ modifiers: ['Meta'] });
    const other = await opened;
    await expect(other.getByText('second-repo')).toBeVisible();
    // The first window still has its project.
    await page.keyboard.press('Escape');
    await expect(page.getByText('first-repo')).toBeVisible();

    await other.locator('.term-host.active').click();
    await other.keyboard.type('sleep 60\n');
    await expect(other.getByTestId('tab')).toContainText('sleep', { timeout: 10_000 });

    await answerDialogs(app, 1); // Cancel
    await closeWindowTitled(app, basename(second));
    await expect.poll(() => askedDialogs(app)).toEqual([
      { message: 'Close the window?', detail: '1 terminal still has a running process. Closing it closes its terminals.', buttons: ['Close', 'Cancel'] },
    ]);
    await expect(other.getByTestId('tab')).toContainText('sleep');
    expect(await windowTitles(app)).toEqual([basename(first), basename(second)].sort());

    await answerDialogs(app, 0); // Close
    await closeWindowTitled(app, basename(second));
    await expect.poll(() => windowTitles(app)).toEqual([basename(first)]);
    // The project is free again: the first window's Projects screen no longer marks it.
    await page.getByTestId('project-button').click();
    await page.getByTestId('project-menu').getByRole('menuitem', { name: /All projects/ }).click();
    await expect(card(page, basename(second))).not.toContainText('Other window');
  } finally {
    await answerDialogs(app, 0);
    await app.close();
  }
});
