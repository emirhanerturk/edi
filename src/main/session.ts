import { pathToFileURL } from 'node:url';
import { type BrowserWindow, ClipboardItem, Menu, type MenuItemConstructorOptions, type OpenDialogOptions, clipboard, dialog, net, shell } from 'electron';
import { listPs } from '../procs.js';
import { listServers } from '../servers.js';
import { listClaudePids, listClaudeSessions } from '../sessions.js';
import type { ClaudeUsage, EdiEvents, OpenResult, ProjectDraft, ServerInfo } from '../shared/api.js';
import { AutoFetch } from './autoFetch.js';
import { FileOps } from './fileOps.js';
import { GitOps } from './gitOps.js';
import { GoToOps } from './goTo.js';
import { HistoryOps } from './historyOps.js';
import { PtyManager } from './pty.js';
import { type BusyKind, type Question, busyQuestion } from './questions.js';
import { SearchOps } from './searchOps.js';
import { Serial } from './serial.js';
import { SummaryOps } from './summaryOps.js';
import { tabStates } from './tabs.js';
import { ViewOps } from './viewOps.js';
import { Workspace } from './workspace.js';

/** Process polling: tab names and Claude Code sessions. */
const PROCESSES_MS = 3000;

/** An item of a native menu: a separator without an id or submenu. */
export interface PopupItem<T extends string> {
  id: T | null;
  label: string;
  enabled?: boolean;
  /** The key shown beside it. */
  accelerator?: string;
  submenu?: PopupItem<T>[];
}

export interface SessionOptions {
  /** The Claude usage file's numbers, for the summaries. */
  usage(): Promise<ClaudeUsage | null>;
  /** View > Fetch Automatically, as it is when the window opens. */
  autoFetch: boolean;
  /** The window is never shown (tests): bringing it forward doesn't show it. */
  hidden: boolean;
}

/**
 * One window: its open folder, the folder's repos and what runs on them, its terminals, and the questions,
 * menus and panels it shows. Every window has one; the app's projects and settings are shared.
 */
export class WindowSession {
  readonly workspace: Workspace;
  readonly ptys: PtyManager;
  readonly gitOps: GitOps;
  readonly autoFetch: AutoFetch;
  readonly viewOps: ViewOps;
  readonly fileOps: FileOps;
  readonly historyOps: HistoryOps;
  readonly searchOps: SearchOps;
  readonly summaryOps: SummaryOps;
  readonly goToOps: GoToOps;
  /** Opening and closing the window's folder, one request at a time. */
  readonly opening = new Serial<OpenResult>();
  /** Open files with unsaved edits, as the page last reported. */
  unsavedFiles = 0;
  /** Terminals running a process other than the shell, as of the last process poll. */
  busyTabs = 0;
  /** The page asked for its first state: from then on a New project sheet goes to it as an event. */
  pageLoaded = false;
  /** The sheet asked for before the page had loaded; handed over with the first state. */
  pendingDraft: ProjectDraft | null = null;
  private processTimer: NodeJS.Timeout | null = null;
  private pollingProcesses = false;
  /**
   * Moves on whenever the terminals change (one is closed or exits, the folder switches): a process poll
   * that began before is out of date, so its result is dropped and the poll runs again.
   */
  private terminalsChanged = 0;
  private tabsSent = '';
  private servers: ServerInfo[] = [];
  private serversSent = '[]';
  private disposed = false;
  /** The page's id: events from the page are matched to their window by it. Kept, as the page goes with the window. */
  readonly id: number;

  constructor(
    readonly window: BrowserWindow,
    private readonly options: SessionOptions,
  ) {
    this.id = window.webContents.id;
    this.workspace = new Workspace({ onChange: (view) => this.send('workspace', view) });
    this.gitOps = new GitOps(this.workspace, { trash: (target) => shell.trashItem(target) });
    this.autoFetch = new AutoFetch(
      {
        repos: () => this.workspace.view().repos,
        fetch: (repoPath) => this.gitOps.fetchQuietly(repoPath),
        isOnline: () => net.isOnline(),
      },
      options.autoFetch,
    );
    this.viewOps = new ViewOps(this.workspace);
    this.fileOps = new FileOps(this.workspace, {
      ask: (question) => this.ask(question),
      trash: (target) => shell.trashItem(target),
      reveal: (target) => shell.showItemInFolder(target),
      // Finder pastes the file from its URL on the pasteboard; a terminal or an editor gets its path.
      copyToClipboard: (target) => {
        const item = new ClipboardItem({ 'text/plain': target, 'electron application/osclipboard;format="public.file-url"': pathToFileURL(target).href });
        void clipboard.write([item]).catch(() => clipboard.writeText(target).catch(() => undefined));
      },
      menu: (items) => this.popup(items),
      choosePath: async (defaultPath) => {
        const result = await (this.live() ? dialog.showSaveDialog(this.window, { defaultPath, properties: ['createDirectory', 'showOverwriteConfirmation'] }) : null);
        return !result || result.canceled || !result.filePath ? null : result.filePath;
      },
    });
    this.historyOps = new HistoryOps(this.workspace, { menu: (items) => this.popup(items) });
    this.searchOps = new SearchOps(this.workspace);
    this.summaryOps = new SummaryOps(this.workspace, { usage: () => options.usage() });
    this.goToOps = new GoToOps(this.workspace);
    this.ptys = new PtyManager({
      // A shell set through EDI_SHELL is the tests': it doesn't read the profile of whoever runs them.
      shell: process.env.EDI_SHELL,
      login: process.env.EDI_SHELL === undefined,
      onData: (id, data) => this.send('pty:data', id, data),
      onExit: (id) => {
        this.send('pty:exit', id);
        this.terminalGone(id);
      },
    });
  }

  /** The window's open folder; null on the Projects screen. */
  get dir(): string | null {
    return this.workspace.view().dir;
  }

  private live(): boolean {
    return !this.disposed && !this.window.isDestroyed();
  }

  /** Sends an event to the window's page; does nothing once the window is closed. */
  send<K extends keyof EdiEvents>(channel: K, ...args: EdiEvents[K]): void {
    if (this.live()) this.window.webContents.send(channel, ...args);
  }

  /** Brings the window to the front, out of the Dock if minimized. A window kept hidden (tests) stays so. */
  focus(): void {
    if (!this.live()) return;
    if (this.window.isMinimized()) this.window.restore();
    if (this.options.hidden) return;
    this.window.show();
    this.window.focus();
  }

  /** Starts the process polling and the automatic fetch. */
  start(): void {
    this.processTimer ??= setInterval(() => void this.pollProcesses(), PROCESSES_MS);
    this.autoFetch.start();
  }

  dispose(): void {
    this.disposed = true;
    if (this.processTimer) clearInterval(this.processTimer);
    this.processTimer = null;
    this.autoFetch.dispose();
    this.summaryOps.dispose();
    this.workspace.dispose();
    this.ptys.killAll();
  }

  /**
   * A native context menu at the mouse; resolves with the picked item's id, or null when it closes without
   * one. An item with a `submenu` opens it; one without an id and submenu is a separator. `accelerator`
   * only shows the key: the page handles it.
   */
  popup<T extends string>(items: PopupItem<T>[]): Promise<T | null> {
    return new Promise((resolve) => {
      let picked = false;
      const build = (list: PopupItem<T>[]): MenuItemConstructorOptions[] =>
        list.map((item) => {
          if (item.submenu) return { label: item.label, enabled: item.enabled !== false, submenu: build(item.submenu) };
          if (item.id === null) return { type: 'separator' as const };
          const id = item.id;
          return {
            label: item.label,
            enabled: item.enabled !== false,
            ...(item.accelerator ? { accelerator: item.accelerator, registerAccelerator: false } : {}),
            click: () => {
              picked = true;
              resolve(id);
            },
          };
        });
      const menu = Menu.buildFromTemplate(build(items));
      // The click handler can run just after the close callback: wait a moment before reporting "nothing".
      const callback = () => setTimeout(() => !picked && resolve(null), 100);
      if (this.live()) menu.popup({ window: this.window, callback });
      else resolve(null);
    });
  }

  /** Shows a native question on the window; true if the first (confirm) button was picked. */
  async ask(question: Question): Promise<boolean> {
    if (!this.live()) return false;
    const { response } = await dialog.showMessageBox(this.window, question);
    return response === 0;
  }

  /** An open panel on the window; the picked paths, or null if cancelled. */
  async choose(options: OpenDialogOptions): Promise<string[] | null> {
    if (!this.live()) return null;
    const picked = await dialog.showOpenDialog(this.window, options);
    return picked.canceled || picked.filePaths.length === 0 ? null : picked.filePaths;
  }

  ptyInfos() {
    return this.ptys.ids().flatMap((id) => {
      const info = this.ptys.info(id);
      return info ? [{ id, ...info }] : [];
    });
  }

  /** The number of terminals running a process other than the shell; the process list is read now. */
  async busyTerminals(): Promise<number> {
    const ptys = this.ptyInfos();
    if (ptys.length === 0) return 0;
    const [ps, pids] = await Promise.all([listPs(), listClaudePids()]);
    return tabStates(ptys, ps, new Set(pids)).filter((tab) => tab.busy).length;
  }

  /** The repos running an operation the user started: a busy label (the automatic fetch shows none). */
  gitRepos(): string[] {
    return this.workspace.view().repos.filter((repo) => repo.busy !== null).map((repo) => repo.name);
  }

  /** Asks on the window if a process or a git operation runs in it. True if none does, or if the user confirms. */
  async confirmBusy(kind: BusyKind): Promise<boolean> {
    const busy = await this.busyTerminals().catch(() => 0);
    const question = busyQuestion(kind, busy, this.unsavedFiles, this.gitRepos());
    return question === null || (await this.ask(question));
  }

  /** The folder changed or closed: its terminals close, and their servers leave the list. */
  closeTerminals(): void {
    this.ptys.killAll();
    this.terminalsChanged++;
    this.sendServers([]);
  }

  /** The folder closed: no terminal is left to ask about. */
  folderClosed(): void {
    this.closeTerminals();
    this.busyTabs = 0;
  }

  /** A terminal closed or exited: its servers leave the list now, not at the next poll. */
  terminalGone(id: number): void {
    this.terminalsChanged++;
    this.sendServers(this.servers.filter((server) => server.tabId !== id));
    void this.pollProcesses();
  }

  /** Sent only on change, so the page isn't redrawn needlessly. */
  private sendServers(servers: ServerInfo[]): void {
    this.servers = servers;
    const json = JSON.stringify(servers);
    if (json === this.serversSent) return;
    this.serversSent = json;
    this.send('servers', servers);
  }

  /** Reads the process list once and derives both the tab states and the Claude Code sessions from it. */
  async pollProcesses(): Promise<void> {
    if (this.disposed || this.pollingProcesses || this.workspace.view().dir === null) return;
    this.pollingProcesses = true;
    const started = this.terminalsChanged;
    try {
      const [ps, pids] = await Promise.all([listPs(), listClaudePids()]);
      const ptys = this.ptyInfos();
      // Localhost ports opened for listening in the terminals, and the Claude Code sessions.
      const [servers, sessions] = await Promise.all([listServers(ptys, ps), listClaudeSessions(ps, pids)]);
      // A terminal closed or the folder switched meanwhile: the old terminals' servers would come back.
      if (started !== this.terminalsChanged || this.disposed) return;

      const tabs = tabStates(ptys, ps, new Set(pids));
      this.busyTabs = tabs.filter((tab) => tab.busy).length;
      // Sent only on change, so the page isn't needlessly redrawn every three seconds.
      const serialized = JSON.stringify(tabs);
      if (serialized !== this.tabsSent) {
        this.tabsSent = serialized;
        this.send('tabs', tabs);
      }
      this.sendServers(servers);
      this.workspace.setSessionCwds(sessions.map((session) => session.cwd));
    } finally {
      this.pollingProcesses = false;
      if (started !== this.terminalsChanged && !this.disposed) void this.pollProcesses();
    }
  }
}
