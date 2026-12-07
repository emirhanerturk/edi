import { menuKeys } from '../components/keys';
import { Fragment, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BranchInfo, BranchList, RemoteBranchInfo } from '../../shared/api';
import { BranchIcon, CheckIcon, FetchIcon, PlusIcon, SearchIcon, Spinner } from '../components/icons';
import { age } from '../format';
import { type Placement, placeMenu } from '../components/placeMenu';
import { usePopover } from '../components/usePopover';

export interface BranchMenuProps {
  /** The branch's name; on a detached HEAD, the commit's short id. */
  current: string;
  /** The button's tooltip; defaults to `current`. */
  title?: string;
  disabled?: boolean;
  load(): Promise<BranchList>;
  /** Fetches the repository, then reads the list again, so the remote's new branches come in. None without a remote. */
  fetch?(): Promise<BranchList>;
  onSwitch(branch: string): void;
  /** A branch only on a remote, by its ref (`origin/claude/x`): switching to it makes a local branch that tracks it. */
  onTrack?(ref: string): void;
  onCreate(branch: string): void;
}

/** The menu can be wider than the panel so long branch names (claude/…) fit without truncation. */
const MENU_SIZE = { width: 500, maxHeight: 460 };
/** Without a search, each remote's newest branches; the rest are a search away. */
export const REMOTE_SHOWN = 30;

/** Whether a branch matches the search: each of its words is somewhere in the name, ignoring case. */
export function matchesBranch(name: string, query: string): boolean {
  const lower = name.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '')
    .every((word) => lower.includes(word));
}

/** The current branch on top, the rest as listed (most recently committed to first). */
function currentFirst(branches: BranchInfo[], current: string | null): BranchInfo[] {
  const top = branches.filter((branch) => branch.name === current);
  return [...top, ...branches.filter((branch) => branch.name !== current)];
}

/** The remote branches by remote, each remote's in the list's order. */
function byRemote(branches: RemoteBranchInfo[]): [string, RemoteBranchInfo[]][] {
  const groups = new Map<string, RemoteBranchInfo[]>();
  for (const branch of branches) groups.set(branch.remote, [...(groups.get(branch.remote) ?? []), branch]);
  return [...groups];
}

function branchTitle(branch: BranchInfo, now: number): string {
  const counts = [branch.ahead > 0 && `${branch.ahead} to push`, branch.behind > 0 && `${branch.behind} to pull`].filter(Boolean);
  return [branch.name, ...counts, `last commit ${age(branch.updatedAt, now)}`].join(' · ');
}

function remoteTitle(branch: RemoteBranchInfo, now: number): string {
  return [branch.ref, `last commit ${age(branch.updatedAt, now)}`, 'switching to it makes a local branch that tracks it'].join(' · ');
}

/** Branch button and its menu: a search, the local branches, the remotes' other branches and "New branch…". */
export function BranchMenu({ current, title, disabled, load, fetch, onSwitch, onTrack, onCreate }: BranchMenuProps) {
  const menu = usePopover<HTMLDivElement>();
  const [list, setList] = useState<BranchList | null>(null);
  // The time the list was read: the ages are relative to it.
  const [readAt, setReadAt] = useState(0);
  const [query, setQuery] = useState('');
  const [fetching, setFetching] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  const listBox = useRef<HTMLDivElement>(null);
  // Bumped on every open and close: a list or fetch that comes back after it belongs to a menu that is gone.
  const opening = useRef(0);
  const [place, setPlace] = useState<Placement | null>(null);

  // The menu is fixed relative to the window: the Git panel's scroll area can't clip it.
  useLayoutEffect(() => {
    if (!menu.open) {
      setPlace(null);
      return;
    }
    const update = () => {
      const anchor = button.current?.getBoundingClientRect();
      if (anchor) setPlace(placeMenu(anchor, { width: window.innerWidth, height: window.innerHeight }, MENU_SIZE));
    };
    // Only a scroll that moves the button matters (not the terminal's or a file's): the menu follows the
    // button, and closes once the button scrolls out of sight so it isn't left floating.
    const onScroll = (event: Event) => {
      const scrolled = event.target === document ? document.documentElement : event.target;
      const anchor = button.current;
      if (!(scrolled instanceof Element) || !anchor || !scrolled.contains(anchor) || menu.ref.current?.contains(scrolled)) return;
      const view = scrolled.getBoundingClientRect();
      const rect = anchor.getBoundingClientRect();
      if (rect.bottom <= view.top || rect.top >= view.bottom) menu.setOpen(false);
      else update();
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', onScroll, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu.open]);

  useEffect(() => {
    const session = ++opening.current;
    if (!menu.open) return;
    setList(null);
    setQuery('');
    setFetching(false);
    setCreating(false);
    setName('');
    void load().then((result) => {
      if (session !== opening.current) return;
      setReadAt(Date.now());
      setList(result);
    });
    // The menu rereads the list on every open; `load` may be a new function on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu.open]);

  const pick = (action: () => void) => {
    menu.setOpen(false);
    action();
  };

  const runFetch = () => {
    if (!fetch || fetching) return;
    const session = opening.current;
    setFetching(true);
    void fetch().then((result) => {
      if (session !== opening.current) return;
      setReadAt(Date.now());
      setList(result);
      setFetching(false);
    });
  };

  const search = query.trim();
  const local = list?.ok ? currentFirst(list.branches, list.current).filter((branch) => matchesBranch(branch.name, search)) : [];
  const remotes = list?.ok ? byRemote(list.remote.filter((branch) => matchesBranch(branch.ref, search))) : [];
  // A search shows every match; without one, a remote shows its newest branches.
  const shown = (branches: RemoteBranchInfo[]) => (search === '' ? branches.slice(0, REMOTE_SHOWN) : branches);
  const currentName = list?.ok ? list.current : null;
  // Enter in the search field: the first branch it shows other than the current one, else a new branch by that name.
  const canCreate = search !== '' && list?.ok === true && !list.branches.some((branch) => branch.name === search);
  const firstLocal = search === '' ? undefined : local.find((branch) => branch.name !== currentName);
  const firstRemote = search === '' || firstLocal || !onTrack ? undefined : remotes[0]?.[1][0];
  const enter = (): (() => void) | null => {
    if (firstLocal) return () => onSwitch(firstLocal.name);
    if (firstRemote && onTrack) return () => onTrack(firstRemote.ref);
    if (canCreate) return () => onCreate(search);
    return null;
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      listBox.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    } else if (event.key === 'Enter') {
      const action = enter();
      if (action) pick(action);
    }
  };

  const nothing = list?.ok === true && search !== '' && local.length === 0 && remotes.length === 0;

  return (
    <div className="branch" ref={menu.ref} onKeyDown={menuKeys}>
      <button
        ref={button}
        className="branch-chip mono"
        data-testid="branch-button"
        title={title ?? current}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        disabled={disabled}
        onClick={() => menu.setOpen(!menu.open)}
      >
        <BranchIcon size={11} />
        <span className="branch-name">{current}</span>
      </button>
      {menu.open && place && (
        <div className="menu branch-menu" role="menu" style={place}>
          <div className="branch-search">
            <span className="branch-search-icon">
              <SearchIcon size={12} />
            </span>
            <input
              className="menu-input mono"
              data-testid="branch-search"
              placeholder="Search branches"
              aria-label="Search branches"
              autoFocus
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onSearchKey}
            />
            {fetch && (
              <button
                className="icon-button"
                data-testid="branch-fetch"
                aria-label="Fetch"
                title={fetching ? 'Fetching…' : 'Fetch: bring in the remote’s new branches'}
                disabled={fetching}
                onClick={runFetch}
              >
                {fetching ? <Spinner size={13} /> : <FetchIcon size={13} />}
              </button>
            )}
          </div>
          <div className="branch-list" ref={listBox}>
            {list === null && <div className="menu-label">Loading…</div>}
            {list && !list.ok && <div className="menu-label menu-error">{list.error}</div>}
            {local.map((branch) => (
              <button
                key={branch.name}
                className="menu-item mono branch-item"
                data-current={branch.name === currentName}
                data-active={branch === firstLocal}
                role="menuitem"
                title={branchTitle(branch, readAt)}
                onClick={() => pick(() => branch.name !== currentName && onSwitch(branch.name))}
              >
                <span className="menu-check">{branch.name === currentName && <CheckIcon size={12} />}</span>
                <span className="menu-item-text">{branch.name}</span>
                {branch.ahead > 0 && <span className="branch-ahead">↑{branch.ahead}</span>}
                {branch.behind > 0 && <span className="branch-behind">↓{branch.behind}</span>}
                <span className="branch-age">{age(branch.updatedAt, readAt)}</span>
              </button>
            ))}
            {onTrack &&
              remotes.map(([remote, branches]) => {
                const more = branches.length - shown(branches).length;
                return (
                  <Fragment key={remote}>
                    <div className="menu-label branch-remote" data-testid="branch-remote">
                      {remote}
                    </div>
                    {shown(branches).map((branch) => (
                      <button
                        key={branch.ref}
                        className="menu-item mono branch-item remote-branch"
                        data-active={branch === firstRemote}
                        role="menuitem"
                        title={remoteTitle(branch, readAt)}
                        onClick={() => pick(() => onTrack(branch.ref))}
                      >
                        <span className="menu-check" />
                        <span className="menu-item-text">{branch.name}</span>
                        <span className="branch-age">{age(branch.updatedAt, readAt)}</span>
                      </button>
                    ))}
                    {more > 0 && (
                      <div className="menu-label branch-more">
                        {more} more on {remote}: search to find them
                      </div>
                    )}
                  </Fragment>
                );
              })}
            {nothing && <div className="menu-label branch-none">No branch matches “{search}”</div>}
          </div>
          <div className="menu-divider" />
          {canCreate ? (
            <button className="menu-item branch-create" data-active={!firstLocal && !firstRemote} role="menuitem" onClick={() => pick(() => onCreate(search))}>
              <span className="menu-check">
                <PlusIcon size={12} />
              </span>
              <span className="menu-item-text">
                New branch <span className="mono">{search}</span>
              </span>
            </button>
          ) : creating ? (
            <input
              className="menu-input mono"
              placeholder="Branch name"
              aria-label="New branch name"
              autoFocus
              spellCheck={false}
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && name.trim() !== '') pick(() => onCreate(name.trim()));
              }}
            />
          ) : (
            <button className="menu-item" role="menuitem" onClick={() => setCreating(true)}>
              <span className="menu-check">
                <PlusIcon size={12} />
              </span>
              <span className="menu-item-text">New branch…</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
