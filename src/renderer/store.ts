import type { EditorId } from '../shared/editors';
import { create } from 'zustand';
import type {
  ClaudeUsage,
  CommitMenuChoice,
  DiscardTarget,
  FileChange,
  GitOp,
  Layout,
  LogResult,
  ProjectDraft,
  ProjectView,
  ServerInfo,
  Snippet,
  SnippetMenuAction,
  StashEntry,
  StashMenuAction,
  StashRetry,
  TabState,
  TerminalCreated,
  WorkspaceView,
} from '../shared/api';
import { type ClaudeTitleState, claudeTitleState } from '../shared/claudeTitle';
import type { FilesEdit } from './files/filesEdit';
import { edi } from './bridge';
import {
  type CenterState,
  type CenterTarget,
  EMPTY_CENTER,
  activateCenterTab,
  closeCenterTab,
  moveCenterTab,
  moveFileTabs,
  openTarget,
  openUntitled,
  replaceCenterTab,
  pinCenterTab,
  relabelCenterTab,
  setPanelOpen,
  syncCenter,
  tabId,
} from './center/tabs';
import { clampWidths } from './components/Splitter';
import { moveItem } from './components/tabDrag';
import { discardHow, goesToTrash } from '../git/discardKind';
import { groupFiles, isBlockedByLocalChanges, stashTitle } from './git/model';
import { HISTORY_MAX, HISTORY_PAGE, historyKey } from './history/model';
import {
  disposeAllTerminals,
  disposeTerminal,
  onTerminalLink,
  onTerminalTitle,
  openTerminal,
  openTerminalWith,
  pasteTerminal,
  showTerminal,
  writeTerminal,
} from './terminals/terminals';

export interface Tab {
  id: number;
  title: string;
  /** Claude Code is running in the foreground. */
  claude: boolean;
  /** Claude Code is waiting for a reply (shown only on a background tab). */
  waiting: boolean;
  /** A process other than the shell is running: ask before closing. */
  busy: boolean;
  /** The shell exited; the tab stays in place so its output can be read. */
  exited: boolean;
  /**
   * A tab opened with the Claude Code button stays "claude" for a few seconds until the command starts;
   * any "only the shell in the foreground" report until then is ignored.
   */
  claudeUntil: number;
  /** Last Claude Code state read from the terminal title; null if no title has arrived yet. */
  titleState: ClaudeTitleState | null;
  /** Opened by a snippet: it keeps the snippet's name and shows its mark. */
  snippet?: boolean;
  /** The repository it started in, by name; absent for the project folder. */
  place?: string;
}

/** Time allowed for Claude Code to start. */
const CLAUDE_START_MS = 8000;

/** Applies process states from the main process to the tabs. */
export function applyTabStates(tabs: Tab[], states: TabState[], now: number): Tab[] {
  const byId = new Map(states.map((state) => [state.id, state]));
  return tabs.map((tab) => {
    const state = byId.get(tab.id);
    if (!state || tab.exited) return tab;
    if (!state.claude && now < tab.claudeUntil) return tab;
    // If Claude Code exited, both the bell and the state read from the title are stale.
    const waiting = state.claude ? tab.waiting : false;
    const titleState = state.claude ? tab.titleState : null;
    // A snippet's tab keeps the snippet's name, whatever runs in it.
    const title = tab.snippet ? tab.title : state.title;
    if (
      tab.title === title &&
      tab.claude === state.claude &&
      tab.busy === state.busy &&
      tab.waiting === waiting &&
      tab.titleState === titleState
    ) {
      return tab;
    }
    return { ...tab, title, claude: state.claude, busy: state.busy, waiting, titleState };
  });
}

/**
 * Updates the tab when the terminal title changes. The bell lights only for something that happens
 * while the user isn't looking: when a background Claude tab goes from working to waiting. A freshly
 * opened empty session, or a reply that finishes in front of the user, doesn't light the bell.
 */
export function applyTitle(tab: Tab, title: string, active: boolean): Tab {
  const next = claudeTitleState(title);
  if (next === null || tab.exited || next === tab.titleState) return tab;
  const waiting = next === 'waiting' && tab.titleState === 'working' && tab.claude && !active;
  return { ...tab, titleState: next, waiting };
}

/**
 * Removes the tab from the list. If the active tab closed, the one to its right (or else its left)
 * comes to the front and, as if brought forward with `activate`, its bell goes out.
 */
export function removeTab(tabs: Tab[], activeTab: number | null, id: number): { tabs: Tab[]; activeTab: number | null } {
  const index = tabs.findIndex((tab) => tab.id === id);
  if (index === -1) return { tabs, activeTab };
  const rest = tabs.filter((tab) => tab.id !== id);
  if (activeTab !== id) return { tabs: rest, activeTab };
  const next = rest[Math.min(index, rest.length - 1)]?.id ?? null;
  return { tabs: rest.map((tab) => (tab.id === next && tab.waiting ? { ...tab, waiting: false } : tab)), activeTab: next };
}

/** Moves tab `id` to `index`, its place once moved; the others keep their order. */
export function moveTab(tabs: Tab[], id: number, index: number): Tab[] {
  return moveItem(
    tabs,
    tabs.findIndex((tab) => tab.id === id),
    index,
  );
}

export interface HistoryEntry {
  limit: number;
  /** The `historyKey` value: the log is reread when it changes. */
  key: string;
  /** Null until it arrives; the old one stays while rereading. */
  log: LogResult | null;
  /** The count `log` was read with: below `limit` while a longer log is on its way. */
  logLimit: number;
}

/** Whether "Load 50 more" has anything to add for this repo: more commits, below the largest count. */
export const canLoadMore = (entry: HistoryEntry | undefined): boolean =>
  entry !== undefined && entry.log?.ok === true && entry.log.hasMore && entry.limit < HISTORY_MAX;

/** The New project or Edit project sheet. */
export interface SheetState {
  mode: 'new' | 'edit';
  /** The project being edited; null for a new one. */
  projectId: string | null;
  /** The folder and what was found in it. */
  draft: ProjectDraft;
  /** A new number for every sheet opened: the form starts over. */
  serial: number;
}

/** Where in a file to scroll to: 1-based line and column, and how much to select. */
export interface RevealTarget {
  repoPath: string;
  path: string;
  line: number;
  column: number;
  length: number;
  /** A new number for every request: the same place can be asked for twice. */
  serial: number;
}

let revealSerial = 0;

/** A file opened in the center panel, for Quick open's recent list. */
export interface RecentFile {
  repoPath: string;
  path: string;
}

const RECENT_KEPT = 30;

/** Puts the file first in the recent list (newest first), once. */
export function addRecent(recent: RecentFile[], file: RecentFile): RecentFile[] {
  if (recent[0]?.repoPath === file.repoPath && recent[0].path === file.path) return recent;
  return [file, ...recent.filter((other) => other.repoPath !== file.repoPath || other.path !== file.path)].slice(0, RECENT_KEPT);
}

let sheetSerial = 0;
const newSheet = (draft: ProjectDraft): SheetState => ({ mode: 'new', projectId: null, draft, serial: ++sheetSerial });

/** Latest request per repo: a stale reply that arrives late doesn't overwrite the newer one. */
const historyRequests = new Map<string, number>();
let historySerial = 0;

interface AppStore {
  /** Whether the initial state has arrived from the main process. */
  ready: boolean;
  home: string;
  workspace: WorkspaceView;
  /** Last opened first. */
  projects: ProjectView[];
  layout: Layout;
  /** Why the project couldn't be opened (shown on the Projects screen). */
  openError: string | null;
  openProject(projectId: string): Promise<void>;
  /** Open in New Window (⌘-click): the project in a window of its own; one open in another window comes forward. */
  openProjectInNewWindow(projectId: string): Promise<void>;
  dismissOpenError(): void;
  /** The Projects screen is shown over the open project (All projects, ⇧⌘O). */
  projectsShown: boolean;
  showProjects(shown: boolean): void;
  /** The New project or Edit project sheet; null when none is open. */
  sheet: SheetState | null;
  /** New project (⌘O): the folder panel, then the sheet (or the folder's project opens). */
  startNewProject(): Promise<void>;
  /** Edit project…: the sheet for the project. */
  startEditProject(projectId: string): Promise<void>;
  closeSheet(): void;
  /** Remove from list (the main process asks first); a failure shows on the Projects screen. True if it went. */
  removeProject(projectId: string): Promise<boolean>;
  /** Locate…: the folder panel, for a project whose folder has moved. */
  locateProject(projectId: string): Promise<void>;
  /** Opens one of a project's links from the Projects screen; a failure shows there. */
  openProjectLink(url: string): Promise<void>;
  /** Changes the right panel's width, fitting it into an area `total` wide. */
  resizeRight(right: number, total: number): void;
  /** Changes the left panel's (terminals) width for when the center panel is open. */
  resizeLeft(left: number, total: number): void;
  /** Writes the panel widths to persistent state. */
  saveLayout(): void;

  /** Center panel: open file and diff tabs. */
  center: CenterState;
  /** A single click opens a preview (`pin` false), a double click a permanent tab; opens the panel if closed. */
  openInCenter(target: CenterTarget, pin: boolean): void;
  /** Closes a tab; one with unsaved edits asks first. */
  closeCenterTab(id: string): Promise<void>;
  /** A new "Untitled-N" editor; saving it starts in the active tab's repo (or the only repo). */
  newUntitled(): void;
  /** Puts `target` in the place of tab `id` (an untitled tab once saved). */
  replaceCenterTab(id: string, target: CenterTarget): void;
  activateCenterTab(id: string): void;
  pinCenterTab(id: string): void;
  /** Puts tab `id` at `index` (dragged in the tab bar). */
  reorderCenterTab(id: string, index: number): void;
  setCenterOpen(open: boolean): void;
  /** Tab ids of files with unsaved edits. */
  unsaved: Record<string, true>;
  /** Marks a file tab as having unsaved edits (pins it) or not. */
  setUnsaved(id: string, unsaved: boolean): void;
  /** Changes the diff view's layout and remembers it. */
  setDiffMode(mode: Layout['diffMode']): void;
  /** Short info on what's open in the center panel, at the right of the status bar; null if nothing. */
  centerInfo: string | null;
  setCenterInfo(info: string | null): void;

  /** Selected tab in the right panel. */
  rightTab: 'git' | 'history' | 'files' | 'search';
  setRightTab(tab: 'git' | 'history' | 'files' | 'search'): void;
  /** A place in a file the editor scrolls to and selects when it shows the file (a search result). */
  reveal: RevealTarget | null;
  revealInFile(target: Omit<RevealTarget, 'serial'>): void;

  /** Quick open (⌘P) is showing. */
  quickOpen: boolean;
  showQuickOpen(open: boolean): void;
  /** Files opened in the center panel, newest first (for Quick open). */
  recent: RecentFile[];

  /** History: repo path → the log read, how many commits were requested and which state it was read for. */
  history: Record<string, HistoryEntry>;
  /** The repo History is filtered to; null for all. */
  historyFilter: string | null;
  /** Reads the repo's log (default: the previous count). */
  loadHistory(repoPath: string, limit?: number): Promise<void>;
  /** Reads 50 more commits from every shown repo that has more. */
  loadMoreHistory(): void;
  /** Rereads all logs that have been read. */
  refreshHistory(): void;
  setHistoryFilter(path: string | null): void;
  /** Changes the History layout and remembers it. */
  setHistoryLayout(layout: Layout['historyLayout']): void;
  /** Open folders in the Files tab (`repoPath\nrelativePath`; the relative path is empty for the repo root). */
  filesOpen: Record<string, boolean>;
  toggleFilesDir(key: string, open: boolean): void;
  collapseFiles(): void;
  /** A name being typed in the Files tab (new file or folder, or a rename); null if none. */
  filesEdit: FilesEdit | null;
  /** Starts typing a name; a new entry's folder opens so the field shows. */
  startFilesEdit(edit: FilesEdit): void;
  endFilesEdit(): void;
  /** After a rename (`to`) or a move to the Trash (`to` null): file tabs follow or close. */
  moveFileTabs(repoPath: string, from: string, to: string | null): void;

  /** Last error in the center panel (such as "Could not open Zed"); null if none. */
  centerError: string | null;
  dismissCenterError(): void;
  /** Opens the file (or the repo folder if the path is null) in an editor; on failure, shows the error in the center panel. */
  openIn(editor: EditorId, repoPath: string, path: string | null): Promise<void>;
  /** Opens a web link in the browser; if that fails, says so in the error bar. */
  openUrl(url: string): Promise<void>;

  tabs: Tab[];
  /** Localhost ports listening in the terminals. */
  servers: ServerInfo[];
  /** Claude usage limits (from the status line bridge); null if unknown. */
  usage: ClaudeUsage | null;
  activeTab: number | null;
  /** A terminal in the open folder, or in a repo (`dir`: a folder inside it); `claude` starts Claude Code. */
  newTab(opts?: { claude?: boolean; repoPath?: string; dir?: string }): Promise<void>;
  closeTab(id: number): void;
  activate(id: number): void;
  /** Puts tab `id` at `index` (dragged in the tab bar); ⌘1–⌘9 follow the new order. */
  reorderTab(id: number, index: number): void;
  /** Closes all tabs (when the folder changes). */
  resetTabs(): void;
  /** The list of places a new terminal (`shell`) or Claude Code session starts in, beside + and ✳+; null when closed. */
  placeMenu: 'shell' | 'claude' | null;
  showPlaceMenu(kind: 'shell' | 'claude' | null): void;

  /** Runs a snippet in a new terminal tab named after it (the main process asks first if the snippet says so). */
  runSnippet(snippet: Snippet): Promise<void>;
  /** Types the snippet's command at the open terminal's prompt without running it. */
  typeSnippet(snippet: Snippet): void;
  /** The New snippet or Edit snippet sheet; null when none is open. */
  snippetSheet: { snippet: Snippet | null; serial: number } | null;
  /** Opens the sheet for `snippet`, or for a new one. */
  editSnippet(snippet: Snippet | null): void;
  closeSnippetSheet(): void;
  /** What was picked in a snippet's right-click menu. */
  snippetAction(snippet: Snippet, action: SnippetMenuAction): Promise<void>;

  /** Repos in the Git tab that the user expanded or collapsed by hand (for the session). */
  expanded: Record<string, boolean>;
  toggleRepo(repoPath: string, open: boolean): void;

  /** Commit messages being written (repo path → text). */
  drafts: Record<string, string>;
  /** Error from the last git operation (repo path → git's line). */
  errors: Record<string, string>;
  /** A switch or pull git refused because of local changes (repo path → the operation): "Stash and switch" runs it again. */
  retries: Record<string, StashRetry>;
  setDraft(repoPath: string, message: string): void;
  dismissError(repoPath: string): void;
  gitOp(repoPath: string, op: GitOp): Promise<void>;
  /** Pops, applies or (after asking) drops a stash. */
  stashAction(repoPath: string, stash: StashEntry, action: StashMenuAction): Promise<void>;
  /** Asks, then reverts the commit; if it fails, the Git tab shows with the repo expanded, so the error is seen. */
  revertCommit(repoPath: string, commit: { oid: string; subject: string }): Promise<void>;
  /** Asks, then discards the file's unstaged changes, or every change in CHANGES when `file` is null. */
  discardChanges(repoPath: string, file: FileChange | null): Promise<void>;
  /** What was picked in a commit's menu: copy its hash, open its GitHub page, or revert it. */
  commitAction(repoPath: string, commit: { oid: string; subject: string }, choice: CommitMenuChoice): Promise<void>;
  /** Gives a stash a new message; its tab takes the new name. */
  renameStash(repoPath: string, stash: StashEntry, message: string): Promise<void>;
  fetchAll(): Promise<void>;
}

const without = <T,>(record: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _removed, ...rest } = record;
  return rest;
};

const EMPTY: WorkspaceView = { dir: null, repos: [], ignored: 0, rootSessions: 0, refreshedAt: 0 };

/** A snippet the main process didn't run; `cancelled`: its question was answered no. */
class SnippetRefused extends Error {
  constructor(
    message: string,
    readonly cancelled: boolean,
  ) {
    super(message);
  }
}

/** A tab for the terminal just opened, in front; its title follows the terminal's (Claude Code's state). */
function addTab(created: TerminalCreated, kind: { claude?: boolean; snippet?: boolean; place?: string }): void {
  const claude = kind.claude === true;
  const tab: Tab = {
    id: created.id,
    title: claude ? 'claude' : created.title,
    claude,
    waiting: false,
    busy: false,
    exited: false,
    claudeUntil: claude ? Date.now() + CLAUDE_START_MS : 0,
    titleState: null,
    ...(kind.snippet ? { snippet: true } : {}),
    ...(kind.place ? { place: kind.place } : {}),
  };
  useApp.setState((state) => ({ tabs: [...state.tabs, tab], activeTab: tab.id }));
  onTerminalTitle(tab.id, (title) =>
    useApp.setState((state) => ({ tabs: state.tabs.map((other) => (other.id === tab.id ? applyTitle(other, title, state.activeTab === tab.id) : other)) })),
  );
}

export const useApp = create<AppStore>((set, get) => ({
  ready: false,
  home: '',
  workspace: EMPTY,
  projects: [],
  layout: { left: 492, right: 372, diffMode: 'split', historyLayout: 'timeline', terminals: 'left' },
  openError: null,
  async openProject(projectId) {
    const project = get().projects.find((other) => other.id === projectId);
    // The open project: back to it.
    if (project?.open) {
      set({ projectsShown: false, openError: null });
      return;
    }
    const result = await edi.openProject(projectId);
    if (!result.ok && result.cancelled) return; // The user cancelled: not an error.
    set(result.ok ? { openError: null, projectsShown: false } : { openError: `${project?.name ?? 'Project'}: ${result.error}` });
  },
  async openProjectInNewWindow(projectId) {
    const project = get().projects.find((other) => other.id === projectId);
    const result = await edi.openProjectInNewWindow(projectId);
    if (!result.ok && result.cancelled) return;
    set({ openError: result.ok ? null : `${project?.name ?? 'Project'}: ${result.error}` });
  },
  projectsShown: false,
  showProjects: (shown) => set({ projectsShown: shown && get().workspace.dir !== null, openError: null }),
  sheet: null,
  async startNewProject() {
    if (get().sheet !== null) return;
    const draft = await edi.newProject();
    // A folder that already was a project opened; the screen goes back to it.
    if (draft === null) {
      if (get().workspace.dir !== null) set({ projectsShown: false });
      return;
    }
    set({ sheet: newSheet(draft) });
  },
  async startEditProject(projectId) {
    if (get().sheet !== null) return;
    const draft = await edi.projectDraft(projectId);
    if (draft === null || !get().projects.some((project) => project.id === projectId)) return;
    set({ sheet: { mode: 'edit', projectId, draft, serial: ++sheetSerial } });
  },
  closeSheet: () => set({ sheet: null }),
  async removeProject(projectId) {
    const name = get().projects.find((project) => project.id === projectId)?.name ?? 'Project';
    const result = await edi.removeProject(projectId);
    if (!result.ok && !result.cancelled) set({ openError: `${name}: ${result.error}` });
    return result.ok;
  },
  async locateProject(projectId) {
    const name = get().projects.find((project) => project.id === projectId)?.name ?? 'Project';
    const result = await edi.locateProject(projectId);
    if (!result.ok && !result.cancelled) set({ openError: `${name}: ${result.error}` });
    else if (result.ok) set({ openError: null });
  },
  async openProjectLink(url) {
    const result = await edi.openUrl(url);
    if (!result.ok) set({ openError: `${result.error}: ${url}` });
  },
  // The dragged panel's width changes; the other's saved value is kept (CSS shrinks it in a narrow window).
  resizeRight(right, total) {
    set((state) => ({ layout: { ...state.layout, right: clampWidths({ left: state.layout.left, right, total, center: state.center.open }).right } }));
  },
  resizeLeft(left, total) {
    set((state) => ({ layout: { ...state.layout, left: clampWidths({ left, right: state.layout.right, total, center: true }).left } }));
  },
  saveLayout() {
    const { left, right } = get().layout;
    edi.setLayout({ left, right });
  },

  center: EMPTY_CENTER,
  openInCenter: (target, pin) => set((state) => ({ center: openTarget(state.center, target, pin) })),
  async closeCenterTab(id) {
    const tab = get().center.tabs.find((other) => other.id === id);
    if (!tab) return;
    if (get().unsaved[id] && !(await edi.confirmDiscard(tab.path.slice(tab.path.lastIndexOf('/') + 1)))) return;
    set((state) => ({ center: closeCenterTab(state.center, id) }));
  },
  newUntitled() {
    set((state) => {
      const active = state.center.tabs.find((tab) => tab.id === state.center.active);
      const { repos, dir } = state.workspace;
      const suggested = active && active.repoPath !== '' ? active.repoPath : repos.length === 1 && repos[0]!.path === dir ? repos[0]!.path : null;
      return { center: openUntitled(state.center, suggested) };
    });
  },
  replaceCenterTab: (id, target) => set((state) => ({ center: replaceCenterTab(state.center, id, target) })),
  activateCenterTab: (id) => set((state) => ({ center: activateCenterTab(state.center, id) })),
  pinCenterTab: (id) => set((state) => ({ center: pinCenterTab(state.center, id) })),
  reorderCenterTab: (id, index) => set((state) => ({ center: moveCenterTab(state.center, id, index) })),
  setCenterOpen: (open) => set((state) => ({ center: setPanelOpen(state.center, open) })),
  unsaved: {},
  setUnsaved(id, unsaved) {
    const state = get();
    if (Boolean(state.unsaved[id]) === unsaved || !state.center.tabs.some((tab) => tab.id === id)) return;
    const next = { ...state.unsaved };
    if (unsaved) next[id] = true;
    else delete next[id];
    // The first edit makes a preview tab permanent: a single click elsewhere must not replace it.
    set({ unsaved: next, center: unsaved ? pinCenterTab(state.center, id) : state.center });
  },
  setDiffMode(mode) {
    set((state) => ({ layout: { ...state.layout, diffMode: mode } }));
    edi.setLayout({ diffMode: mode });
  },
  centerInfo: null,
  setCenterInfo: (info) => {
    if (get().centerInfo !== info) set({ centerInfo: info });
  },

  rightTab: 'git',
  setRightTab: (tab) => set({ rightTab: tab }),

  reveal: null,
  revealInFile: (target) => set({ reveal: { ...target, serial: ++revealSerial } }),

  quickOpen: false,
  showQuickOpen: (open) => set({ quickOpen: open && get().workspace.dir !== null }),
  recent: [],

  history: {},
  historyFilter: null,
  async loadHistory(repoPath, limit) {
    const repo = get().workspace.repos.find((r) => r.path === repoPath);
    if (!repo) return;
    const previous = get().history[repoPath];
    const entry: HistoryEntry = {
      limit: limit ?? previous?.limit ?? HISTORY_PAGE,
      key: historyKey(repo),
      log: previous?.log ?? null,
      logLimit: previous?.logLimit ?? 0,
    };
    const request = ++historySerial;
    historyRequests.set(repoPath, request);
    set((state) => ({ history: { ...state.history, [repoPath]: entry } }));
    let log: LogResult;
    try {
      log = await edi.log(repoPath, entry.limit);
    } catch (error) {
      log = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (historyRequests.get(repoPath) !== request || !get().history[repoPath]) return;
    set((state) => ({ history: { ...state.history, [repoPath]: { ...entry, log, logLimit: entry.limit } } }));
  },
  loadMoreHistory() {
    const { history, historyFilter, loadHistory } = get();
    for (const [path, entry] of Object.entries(history)) {
      if (historyFilter !== null && path !== historyFilter) continue;
      // A page still on its way: asking again would add a second one.
      if (canLoadMore(entry) && entry.logLimit === entry.limit) void loadHistory(path, Math.min(entry.limit + HISTORY_PAGE, HISTORY_MAX));
    }
  },
  refreshHistory() {
    const { history, loadHistory } = get();
    for (const path of Object.keys(history)) void loadHistory(path);
  },
  setHistoryFilter: (path) => set({ historyFilter: path }),
  setHistoryLayout(layout) {
    set((state) => ({ layout: { ...state.layout, historyLayout: layout } }));
    edi.setLayout({ historyLayout: layout });
  },
  filesOpen: {},
  toggleFilesDir: (key, open) => set((state) => ({ filesOpen: { ...state.filesOpen, [key]: open } })),
  collapseFiles: () => set({ filesOpen: {} }),
  filesEdit: null,
  startFilesEdit(edit) {
    set((state) => ({
      filesEdit: edit,
      filesOpen: edit.mode === 'new' ? { ...state.filesOpen, [`${edit.repoPath}\n${edit.parent}`]: true } : state.filesOpen,
    }));
  },
  endFilesEdit: () => set({ filesEdit: null }),
  moveFileTabs: (repoPath, from, to) => set((state) => ({ center: moveFileTabs(state.center, repoPath, from, to) })),

  centerError: null,
  dismissCenterError: () => set({ centerError: null }),
  async openIn(editor, repoPath, path) {
    const result = await edi.openIn(editor, repoPath, path);
    set({ centerError: result.ok ? null : result.error });
  },
  async openUrl(url) {
    const result = await edi.openUrl(url);
    if (!result.ok) set({ centerError: `${result.error}: ${url}` });
  },
  dismissOpenError: () => set({ openError: null }),

  tabs: [],
  servers: [],
  usage: null,
  activeTab: null,
  async newTab(opts = {}) {
    const dir = get().workspace.dir;
    if (dir === null) return;
    let created;
    try {
      created = await openTerminal(opts);
    } catch {
      return; // The folder closed in the meantime, or the terminal area doesn't exist yet.
    }
    if (get().workspace.dir !== dir) {
      // The folder changed while the terminal was opening: this terminal belongs to the old folder.
      edi.pty.close(created.id);
      disposeTerminal(created.id);
      return;
    }
    // A tab started in a repository says which; the project folder's (or the only repository's, when that is the folder) says nothing.
    const repo = opts.repoPath === undefined ? undefined : get().workspace.repos.find((candidate) => candidate.path === opts.repoPath);
    addTab(created, { claude: opts.claude === true, place: repo && repo.path !== dir ? repo.name : undefined });
  },
  closeTab(id) {
    const { tabs, activeTab } = get();
    const index = tabs.findIndex((tab) => tab.id === id);
    const tab = tabs[index];
    if (!tab) return;
    if (tab.busy && !tab.exited && !window.confirm('A process is still running in this terminal. Close it?')) return;
    edi.pty.close(id);
    disposeTerminal(id);
    const next = removeTab(tabs, activeTab, id);
    set(next);
    showTerminal(next.activeTab);
  },
  activate(id) {
    if (!get().tabs.some((tab) => tab.id === id)) return;
    set((state) => ({ activeTab: id, tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, waiting: false } : tab)) }));
    showTerminal(id);
  },
  reorderTab: (id, index) => set((state) => ({ tabs: moveTab(state.tabs, id, index) })),
  resetTabs() {
    disposeAllTerminals();
    set({ tabs: [], activeTab: null });
  },
  placeMenu: null,
  showPlaceMenu: (kind) => set({ placeMenu: kind }),

  async runSnippet(snippet) {
    const dir = get().workspace.dir;
    if (dir === null) return;
    let created: TerminalCreated;
    try {
      created = await openTerminalWith(async (size) => {
        const result = await edi.runSnippet(snippet.id, size);
        if (!result.ok) throw new SnippetRefused(result.error, result.cancelled === true);
        return result.terminal;
      });
    } catch (error) {
      if (!(error instanceof SnippetRefused) || !error.cancelled) set({ centerError: `${snippet.name}: ${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    if (get().workspace.dir !== dir) {
      edi.pty.close(created.id);
      disposeTerminal(created.id);
      return;
    }
    addTab(created, { snippet: true });
  },
  typeSnippet(snippet) {
    const id = get().activeTab;
    if (id === null || !pasteTerminal(id, snippet.command)) set({ centerError: 'Open a terminal to type the snippet into' });
  },
  snippetSheet: null,
  editSnippet: (snippet) => set({ snippetSheet: { snippet, serial: ++sheetSerial } }),
  closeSnippetSheet: () => set({ snippetSheet: null }),
  async snippetAction(snippet, action) {
    if (action === 'run') return get().runSnippet(snippet);
    if (action === 'type') return get().typeSnippet(snippet);
    if (action === 'edit') return get().editSnippet(snippet);
    const result = action === 'duplicate' ? await edi.duplicateSnippet(snippet.id) : await edi.deleteSnippet(snippet.id);
    if (!result.ok && !result.cancelled) set({ centerError: `${snippet.name}: ${result.error}` });
  },

  expanded: {},
  toggleRepo: (repoPath, open) => set((state) => ({ expanded: { ...state.expanded, [repoPath]: open } })),

  drafts: {},
  errors: {},
  retries: {},
  setDraft: (repoPath, message) => set((state) => ({ drafts: { ...state.drafts, [repoPath]: message } })),
  dismissError: (repoPath) => set((state) => ({ errors: without(state.errors, repoPath), retries: without(state.retries, repoPath) })),
  async gitOp(repoPath, op) {
    // These can leave the repo without changes, which would close a repo that opened by itself because it
    // had some: it stays open. A repo opened or closed by hand keeps that.
    const keepsOpen = op.op === 'discard' || op.op === 'discardAll' || op.op === 'commit' || op.op === 'stash';
    if (keepsOpen && get().expanded[repoPath] === undefined) get().toggleRepo(repoPath, true);
    set((state) => ({ errors: without(state.errors, repoPath), retries: without(state.retries, repoPath) }));
    const result = await edi.git(repoPath, op);
    // A switch or pull refused because of local changes can be run again once they are stashed.
    const retry: StashRetry | null =
      result.ok || !isBlockedByLocalChanges(result.error) ? null : op.op === 'switch' || op.op === 'track' || op.op === 'pull' ? op : null;
    // A stash that was popped or dropped is gone: its tab closes.
    const gone = result.ok && (op.op === 'stashPop' || op.op === 'stashDrop') ? tabId({ kind: 'stash', repoPath, path: op.oid }) : null;
    set((state) => ({
      errors: result.ok ? without(state.errors, repoPath) : { ...state.errors, [repoPath]: result.error },
      retries: retry ? { ...state.retries, [repoPath]: retry } : without(state.retries, repoPath),
      // If the commit went through, the message is cleared (the commit stays even if its push failed);
      // so is a stash's, which takes the commit box's text. Only if the box still holds what was used:
      // text typed while a hook ran is kept.
      drafts:
        ((op.op === 'commit' && (result.ok || result.error.startsWith('Committed, but'))) || (op.op === 'stash' && result.ok)) &&
        state.drafts[repoPath] === op.message
          ? without(state.drafts, repoPath)
          : state.drafts,
      center: gone ? closeCenterTab(state.center, gone) : state.center,
    }));
  },
  async stashAction(repoPath, stash, action) {
    if (action === 'drop' && !(await edi.confirmDropStash(stashTitle(stash)))) return;
    const op: GitOp = action === 'pop' ? { op: 'stashPop', oid: stash.oid } : action === 'apply' ? { op: 'stashApply', oid: stash.oid } : { op: 'stashDrop', oid: stash.oid };
    await get().gitOp(repoPath, op);
  },
  async revertCommit(repoPath, commit) {
    if (!(await edi.confirmRevert(commit.subject))) return;
    await get().gitOp(repoPath, { op: 'revertCommit', oid: commit.oid });
    if (get().errors[repoPath] === undefined) return;
    get().setRightTab('git');
    get().toggleRepo(repoPath, true);
  },
  async discardChanges(repoPath, file) {
    const repo = get().workspace.repos.find((candidate) => candidate.path === repoPath);
    if (!repo?.status) return;
    const { changes } = groupFiles(repo.status);
    let target: DiscardTarget;
    if (file) {
      if (discardHow(file).how === 'refuse') return;
      target = { kind: 'file', name: file.path.slice(file.path.lastIndexOf('/') + 1), untracked: goesToTrash(file) };
    } else {
      const doable = changes.filter((f) => discardHow(f).how !== 'refuse');
      if (doable.length === 0) return;
      const untracked = doable.filter(goesToTrash).length;
      target = { kind: 'all', repo: repo.name, changed: doable.length - untracked, untracked };
    }
    if (!(await edi.confirmDiscardChanges(target))) return;
    // What the user was asked about goes along: the main process refuses if the changes moved on since.
    await get().gitOp(repoPath, file ? { op: 'discard', file } : { op: 'discardAll', files: changes });
  },
  async commitAction(repoPath, commit, choice) {
    if (choice.action === 'copy') await navigator.clipboard.writeText(commit.oid).catch(() => undefined);
    else if (choice.action === 'github') await get().openUrl(choice.url);
    else await get().revertCommit(repoPath, commit);
  },
  async renameStash(repoPath, stash, message) {
    await get().gitOp(repoPath, { op: 'stashRename', oid: stash.oid, message });
    if (get().errors[repoPath] !== undefined) return;
    const id = tabId({ kind: 'stash', repoPath, path: stash.oid });
    const label = message.replace(/\s+/g, ' ').trim();
    set((state) => ({ center: relabelCenterTab(state.center, id, label) }));
  },
  async fetchAll() {
    const results = await edi.fetchAll();
    set((state) => {
      let errors = state.errors;
      for (const { repoPath, result } of results) {
        errors = result.ok ? without(errors, repoPath) : { ...errors, [repoPath]: result.error };
      }
      return { errors };
    });
  },
}));

function keepHistory(state: AppStore, workspace: WorkspaceView): Pick<AppStore, 'history' | 'historyFilter'> {
  if (workspace.dir !== state.workspace.dir) return { history: {}, historyFilter: null };
  const paths = new Set(workspace.repos.map((repo) => repo.path));
  const history = Object.fromEntries(Object.entries(state.history).filter(([path]) => paths.has(path)));
  const historyFilter = state.historyFilter !== null && paths.has(state.historyFilter) ? state.historyFilter : null;
  return { history, historyFilter };
}

// Tabs that closed any way (the close button, a folder switch, a vanished repo) drop their unsaved mark, and
// the main process always knows the count for its quit and folder-switch questions.
useApp.subscribe((state, prev) => {
  if (state.center.tabs !== prev.center.tabs) {
    const open = new Set(state.center.tabs.map((tab) => tab.id));
    const stale = Object.keys(state.unsaved).filter((id) => !open.has(id));
    if (stale.length > 0) {
      const next = { ...state.unsaved };
      for (const id of stale) delete next[id];
      useApp.setState({ unsaved: next });
      return; // The nested update reports the count.
    }
  }
  const count = Object.keys(state.unsaved).length;
  if (count !== Object.keys(prev.unsaved).length) edi.setUnsaved(count);
});

// A file or diff tab that comes to the front goes first in Quick open's recent list. A place to reveal in
// another file is dropped: it would jump when that file is opened some other way.
useApp.subscribe((state, prev) => {
  if (state.center.active === prev.center.active || state.center.active === null) return;
  const tab = state.center.tabs.find((other) => other.id === state.center.active);
  const { reveal } = state;
  if (reveal && (tab?.kind !== 'file' || tab.repoPath !== reveal.repoPath || tab.path !== reveal.path)) useApp.setState({ reveal: null });
  if (!tab || (tab.kind !== 'file' && tab.kind !== 'diff')) return;
  const recent = addRecent(state.recent, { repoPath: tab.repoPath, path: tab.path });
  if (recent !== state.recent) useApp.setState({ recent });
});

/** Gets the initial state from the main process and subscribes to changes. The returned function unsubscribes. */
export function connect(): () => void {
  onTerminalLink((url) => void useApp.getState().openUrl(url));
  const off = [
    edi.on('workspace', (workspace) =>
      useApp.setState((state) => ({
        workspace,
        // If the folder changed or a repo disappeared, its tabs close.
        center: syncCenter(state.center, state.workspace.dir, workspace.dir, workspace.repos.map((repo) => repo.path)),
        // Switching to another folder starts the Files tree collapsed.
        filesOpen: workspace.dir === state.workspace.dir ? state.filesOpen : {},
        filesEdit: workspace.dir === state.workspace.dir ? state.filesEdit : null,
        // The old folder's error means nothing in the new folder.
        centerError: workspace.dir === state.workspace.dir ? state.centerError : null,
        // History: starts over in another folder; logs and the filter of vanished repos are dropped.
        ...keepHistory(state, workspace),
        // The old folder's terminals closed; their servers go too (the next poll also sends an empty list).
        servers: workspace.dir === state.workspace.dir ? state.servers : [],
        // Another project opened, or none is open: the Projects screen isn't over one any more.
        projectsShown: workspace.dir === state.workspace.dir ? state.projectsShown : false,
        // Quick open and its recent files belong to the folder, and so does a snippet being edited.
        quickOpen: workspace.dir === state.workspace.dir ? state.quickOpen : false,
        snippetSheet: workspace.dir === state.workspace.dir ? state.snippetSheet : null,
        placeMenu: workspace.dir === state.workspace.dir ? state.placeMenu : null,
        recent: workspace.dir === state.workspace.dir ? state.recent : [],
      })),
    ),
    edi.on('projects', (projects) =>
      useApp.setState((state) => ({
        projects,
        // The project being edited is gone: its sheet closes.
        sheet: state.sheet?.projectId && !projects.some((project) => project.id === state.sheet?.projectId) ? null : state.sheet,
      })),
    ),
    // `edi <folder>` for a folder that isn't a project yet.
    edi.on('project:draft', (draft) => useApp.setState({ sheet: newSheet(draft) })),
    edi.on('servers', (servers) => useApp.setState({ servers })),
    edi.on('usage', (usage) => useApp.setState({ usage })),
    // Only the side: the widths here may be newer than the main process's (a drag not saved yet).
    edi.on('layout', (layout) => useApp.setState((state) => ({ layout: { ...state.layout, terminals: layout.terminals } }))),
    edi.on('pty:data', (id, data) => writeTerminal(id, data)),
    edi.on('tabs', (states) => useApp.setState((state) => ({ tabs: applyTabStates(state.tabs, states, Date.now()) }))),
    edi.on('pty:exit', (id) =>
      useApp.setState((state) => ({
        tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, exited: true, busy: false, waiting: false } : tab)),
      })),
    ),
  ];
  void edi.getState().then(({ draft, ...state }) =>
    useApp.setState((current) => ({ ...state, ready: true, sheet: draft ? newSheet(draft) : current.sheet })),
  );
  void edi.claudeUsage().then((usage) => useApp.setState({ usage }));
  return () => off.forEach((unsubscribe) => unsubscribe());
}
