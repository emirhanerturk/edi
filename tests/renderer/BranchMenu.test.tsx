// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BranchList } from '../../src/shared/api';
import { BranchMenu } from '../../src/renderer/git/BranchMenu';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const NOW = new Date(2026, 10, 25, 12, 0).getTime();
const HOUR = 3_600_000;

const list: BranchList = {
  ok: true,
  current: 'feat/ranking-filter',
  branches: [
    { name: 'fix/score-rounding', ahead: 1, behind: 0, updatedAt: NOW - 20 * 60_000 },
    { name: 'feat/ranking-filter', ahead: 0, behind: 2, updatedAt: NOW - 3 * HOUR },
    { name: 'main', ahead: 0, behind: 0, updatedAt: NOW - 5 * 24 * HOUR },
  ],
  remote: [],
};

/** Branches Claude Code on the web pushed, and a remote of a fork's. */
const withRemote: BranchList = {
  ...list,
  remote: [
    { ref: 'origin/claude/fix-login-a1b2', remote: 'origin', name: 'claude/fix-login-a1b2', updatedAt: NOW - 5 * 60_000 },
    { ref: 'origin/claude/ranking-cache-c3d4', remote: 'origin', name: 'claude/ranking-cache-c3d4', updatedAt: NOW - 2 * HOUR },
    { ref: 'origin/release/2.4', remote: 'origin', name: 'release/2.4', updatedAt: NOW - 9 * 24 * HOUR },
    { ref: 'fork/feat/ranking-filter-v2', remote: 'fork', name: 'feat/ranking-filter-v2', updatedAt: NOW - 24 * HOUR },
  ],
};

const texts = (selector: string) => [...document.querySelectorAll(selector)].map((element) => element.textContent);

async function openMenu(props: Partial<Parameters<typeof BranchMenu>[0]> = {}) {
  const handlers = { onSwitch: vi.fn(), onTrack: vi.fn(), onCreate: vi.fn() };
  render(<BranchMenu current="feat/ranking-filter" load={async () => withRemote} {...handlers} {...props} />);
  fireEvent.click(screen.getByTestId('branch-button'));
  await screen.findByRole('menuitem', { name: /main/ });
  return handlers;
}

describe('BranchMenu', () => {
  it('lists the current branch first, then each with its counts and the age of its last commit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const onSwitch = vi.fn();
    render(<BranchMenu current="feat/ranking-filter" load={async () => list} onSwitch={onSwitch} onCreate={vi.fn()} />);
    fireEvent.click(screen.getByTestId('branch-button'));
    await screen.findByRole('menuitem', { name: /main/ });
    const items = screen.getAllByRole('menuitem').filter((item) => item.classList.contains('branch-item'));
    expect(items.map((item) => item.textContent)).toEqual(['feat/ranking-filter↓23h ago', 'fix/score-rounding↑120m ago', 'main5d ago']);
    expect(items[0]!.querySelector('.menu-check svg')).not.toBeNull();
    expect(items[0]!.title).toBe('feat/ranking-filter · 2 to pull · last commit 3h ago');
    expect(items[1]!.title).toBe('fix/score-rounding · 1 to push · last commit 20m ago');
    fireEvent.click(items[2]!);
    expect(onSwitch).toHaveBeenCalledWith('main');
  });

  it('stays open when something else scrolls; follows the button, and closes once it scrolls out of sight', async () => {
    render(
      <>
        <div data-testid="terminal" />
        <div data-testid="list">
          <BranchMenu current="main" load={async () => list} onSwitch={vi.fn()} onCreate={vi.fn()} />
        </div>
      </>,
    );
    const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 200, width: 200, height, x: 0, y: top, toJSON: () => ({}) });
    const button = screen.getByTestId('branch-button');
    const scroller = screen.getByTestId('list');
    let buttonTop = 100;
    button.getBoundingClientRect = () => rect(buttonTop, 22);
    scroller.getBoundingClientRect = () => rect(50, 400);
    fireEvent.click(button);
    await screen.findByRole('menuitem', { name: /main/ });

    fireEvent.scroll(screen.getByTestId('terminal'));
    expect(screen.queryByRole('menu')).not.toBeNull();
    buttonTop = 200;
    fireEvent.scroll(scroller);
    expect(screen.queryByRole('menu')).not.toBeNull();
    buttonTop = 20;
    fireEvent.scroll(scroller);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it("lists the remotes' other branches under each remote, newest first, with their age", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { onTrack, onSwitch } = await openMenu();
    expect(texts('.branch-remote')).toEqual(['origin', 'fork']);
    expect(texts('.remote-branch')).toEqual(['claude/fix-login-a1b25m ago', 'claude/ranking-cache-c3d42h ago', 'release/2.49d ago', 'feat/ranking-filter-v21d ago']);
    const fix = screen.getByRole('menuitem', { name: /fix-login/ });
    expect(fix.title).toBe('origin/claude/fix-login-a1b2 · last commit 5m ago · switching to it makes a local branch that tracks it');
    fireEvent.click(fix);
    expect(onTrack).toHaveBeenCalledWith('origin/claude/fix-login-a1b2');
    expect(onSwitch).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('the search keeps the branches with every word of it, local and remote, and says when none does', async () => {
    await openMenu();
    const search = screen.getByTestId('branch-search');
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: 'RANKING' } });
    expect(texts('.branch-item:not(.remote-branch) .menu-item-text')).toEqual(['feat/ranking-filter']);
    expect(texts('.remote-branch .menu-item-text')).toEqual(['claude/ranking-cache-c3d4', 'feat/ranking-filter-v2']);
    fireEvent.change(search, { target: { value: 'fork filter' } });
    expect(texts('.branch-item .menu-item-text')).toEqual(['feat/ranking-filter-v2']);
    expect(texts('.branch-remote')).toEqual(['fork']);
    fireEvent.change(search, { target: { value: 'nothing-like-it' } });
    expect(texts('.branch-item')).toEqual([]);
    expect(screen.getByText('No branch matches “nothing-like-it”')).toBeTruthy();
  });

  it('Enter picks the first match that is not the current branch; with none, makes a branch of that name', async () => {
    const first = await openMenu();
    const search = screen.getByTestId('branch-search');
    fireEvent.change(search, { target: { value: 'ranking' } });
    // The current branch matches too, but is no switch: the remote one after it is picked.
    expect(screen.getByRole('menuitem', { name: /ranking-cache/ }).dataset.active).toBe('true');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(first.onTrack).toHaveBeenCalledWith('origin/claude/ranking-cache-c3d4');
    cleanup();

    const second = await openMenu();
    fireEvent.change(screen.getByTestId('branch-search'), { target: { value: 'score' } });
    fireEvent.keyDown(screen.getByTestId('branch-search'), { key: 'Enter' });
    expect(second.onSwitch).toHaveBeenCalledWith('fix/score-rounding');
    cleanup();

    const third = await openMenu();
    fireEvent.change(screen.getByTestId('branch-search'), { target: { value: ' feat/daily-quiz ' } });
    const create = screen.getByRole('menuitem', { name: /New branch/ });
    expect(create.textContent).toBe('New branch feat/daily-quiz');
    expect(create.dataset.active).toBe('true');
    fireEvent.keyDown(screen.getByTestId('branch-search'), { key: 'Enter' });
    expect(third.onCreate).toHaveBeenCalledWith('feat/daily-quiz');
  });

  it("Enter with nothing typed does nothing; Down goes from the search to the first branch", async () => {
    const { onSwitch, onTrack, onCreate } = await openMenu();
    const search = screen.getByTestId('branch-search');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect([onSwitch, onTrack, onCreate].every((handler) => handler.mock.calls.length === 0)).toBe(true);
    expect(screen.queryByRole('menu')).not.toBeNull();
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    // The first branch: the current one, on top.
    expect(document.activeElement).toBe(document.querySelector('.branch-item[data-current="true"]'));
  });

  it("shows a remote's newest branches, and how many more a search finds", async () => {
    const many: BranchList = {
      ...list,
      remote: Array.from({ length: 45 }, (_, index) => ({ ref: `origin/claude/task-${index}`, remote: 'origin', name: `claude/task-${index}`, updatedAt: NOW - index * HOUR })),
    };
    await openMenu({ load: async () => many });
    expect(document.querySelectorAll('.remote-branch')).toHaveLength(30);
    expect(screen.getByText('15 more on origin: search to find them')).toBeTruthy();
    fireEvent.change(screen.getByTestId('branch-search'), { target: { value: 'task-4' } });
    expect(texts('.remote-branch .menu-item-text')).toEqual(['claude/task-4', 'claude/task-40', 'claude/task-41', 'claude/task-42', 'claude/task-43', 'claude/task-44']);
  });

  it("Fetch brings in the remote's new branches while the menu stays open", async () => {
    let fetched: (list: BranchList) => void = () => undefined;
    const fetch = vi.fn(() => new Promise<BranchList>((resolve) => (fetched = resolve)));
    await openMenu({ load: async () => list, fetch });
    expect(texts('.remote-branch')).toEqual([]);
    const button = screen.getByTestId('branch-fetch');
    fireEvent.click(button);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fetched(withRemote);
    await screen.findByRole('menuitem', { name: /fix-login/ });
    expect((screen.getByTestId('branch-fetch') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('menu')).not.toBeNull();
  });

  it('has no Fetch without a remote, and no remote branches without a way to switch to them', async () => {
    render(<BranchMenu current="main" load={async () => withRemote} onSwitch={vi.fn()} onCreate={vi.fn()} />);
    fireEvent.click(screen.getByTestId('branch-button'));
    await screen.findByRole('menuitem', { name: /main/ });
    expect(screen.queryByTestId('branch-fetch')).toBeNull();
    expect(texts('.remote-branch')).toEqual([]);
  });
});
