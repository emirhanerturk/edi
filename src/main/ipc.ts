import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, ipcMain, powerSaveBlocker, protocol, screen, shell } from 'electron';
import { discoverRepos } from '../git/discover.js';
import { locateInRepo } from '../git/files.js';
import { remoteWebUrl } from '../git/remoteUrl.js';
import { readUsage, usageFile } from './claudeUsage.js';
import { LOGO_EXTENSIONS, LogoCandidates, checkLogo, dropLogo, findLogos, logoUrl, serveLogo, storeLogo } from './logos.js';
import { serveMedia } from './media.js';
import { type ProjectTemplate, byOpened, cleanInput, markOpened } from './projects.js';
import {
  busyQuestion,
  discardChangesQuestion,
  discardQuestion,
  discardTarget,
  deleteSnippetQuestion,
  dropStashQuestion,
  replaceAllQuestion,
  runSnippetQuestion,
  removeProjectQuestion,
  revertCommitQuestion,
  undoCommitQuestion,
} from './questions.js';
import { MEDIA_SCHEME } from '../shared/media.js';
import { LOGO_SCHEME, linkName } from '../shared/projects.js';
import type {
  AppState,
  ChosenLogo,
  ClaudeUsage,
  EdiEvents,
  GitOp,
  Layout,
  OpenResult,
  Project,
  ProjectDraft,
  ProjectInput,
  ProjectLogo,
  ProjectMenuAction,
  ProjectView,
  SnippetMenuAction,
  SnippetResult,
  SnippetRun,
  StashMenuAction,
  TerminalCreated,
} from '../shared/api.js';
import { KeepAwake } from './keepAwake.js';
import { gitFileMenuItems, gitFileMenuState } from './gitMenu.js';
import { type Persisted, loadState, mergeLayout, saveState, saveStateSync } from './store.js';
import { duplicateSnippet, placeOf, saveSnippet, typedCommand } from './snippets.js';
import { openUrl } from './openUrl.js';
import { WindowSession } from './session.js';
import { type Rect, cascadePlace, visiblePlace } from './windowPlace.js';

/** How often the Claude usage file is checked; this is also how a window that has reset drops out. */
const USAGE_MS = 5000;
/** How long to wait for the command to start in a newly opened tab; then one early poll runs. */
const AFTER_CREATE_MS = 700;
/** Rapid layout changes, such as dragging, are held this long and written once. */
const LAYOUT_SAVE_MS = 400;

const CANCELLED = { ok: false, error: 'Cancelled', cancelled: true } as const;
const NO_PROJECT = { ok: false, error: 'Project not found' } as const;
const isDir = (path: string) => stat(path).then((info) => info.isDirectory(), () => false);
/** The folder's real path, or null if it isn't a folder. */
const realDir = async (path: string): Promise<string | null> => {
  try {
    const real = await realpath(path);
    return (await isDir(real)) ? real : null;
  } catch {
    return null;
  }
};
const takenBy = (project: Project) => ({ ok: false, error: `This folder is already the project ${project.name}` }) as const;

/** What the app needs to make a window: main.ts knows the page and the window's options. */
export interface WindowFactory {
  /** A new window, its page not loaded yet, at `place` if given. */
  create(place: Rect | undefined): BrowserWindow;
  /** Loads the page into a window. */
  load(window: BrowserWindow): void;
  /** Windows are never shown (tests). */
  hidden: boolean;
}

/**
 * The main process's state and everything it talks to the pages about. Each window has a session of its
 * own (its folder, repos, terminals and questions); the projects, the settings, Keep Mac Awake and the
 * Claude usage are the app's. A project is open in one window at a time.
 */
export class AppCore {
  private readonly keepAwake: KeepAwake;
  private state: Persisted;
  private readonly sessions = new Map<number, WindowSession>();
  /** The window last in front: questions about the whole app go to it, and a new window steps down from it. */
  private front: WindowSession | null = null;
  /** Folders being opened, by window: another window asking for one meanwhile brings that one forward. */
  private readonly claims = new Map<string, WindowSession>();
  /** Windows whose close question is up: a second click on the close button doesn't ask again. */
  private readonly closing = new Set<WindowSession>();
  private saving: Promise<void> = Promise.resolve();
  private usageTimer: NodeJS.Timeout | null = null;
  private usageSent = 'null';
  private readonly usagePath = usageFile(process.env, os.homedir());
  private layoutTimer: NodeJS.Timeout | null = null;
  /** Where edi keeps its copies of the projects' logos. */
  private readonly logoFolder: string;
  /** The images offered in the sheet: the only ones, besides edi's copies, the page can show or have copied. */
  private readonly logos = new LogoCandidates();
  /** The latest projects list being put together: an older one finishing later isn't sent over it. */
  private projectsSent = 0;

  private constructor(
    private readonly stateFile: string,
    state: Persisted,
    private readonly windows: WindowFactory,
  ) {
    this.state = state;
    this.logoFolder = join(dirname(stateFile), 'logos');
    this.keepAwake = new KeepAwake(powerSaveBlocker, state.keepAwake);
  }

  static async create(stateFile: string, windows: WindowFactory): Promise<AppCore> {
    return new AppCore(stateFile, await loadState(stateFile), windows);
  }

  get persisted(): Persisted {
    return this.state;
  }

  /** Writes the state to disk; writes are queued so none overlaps another. */
  update(change: (state: Persisted) => Persisted): void {
    this.state = change(this.state);
    const snapshot = this.state;
    this.saving = this.saving.then(() => saveState(this.stateFile, snapshot)).catch(() => undefined);
  }

  /**
   * Writes the state to disk before returning, for an exit that can't wait. A write still queued would
   * carry an older state: once the queue is done, the current one is written again.
   */
  saveNow(): void {
    if (this.layoutTimer) clearTimeout(this.layoutTimer);
    this.layoutTimer = null;
    const snapshot = this.state;
    try {
      saveStateSync(this.stateFile, snapshot);
    } catch {
      // Nothing to be done about it while the app exits.
    }
    this.saving = this.saving.then(() => saveStateSync(this.stateFile, snapshot)).catch(() => undefined);
  }

  flush(): Promise<void> {
    if (this.layoutTimer) {
      clearTimeout(this.layoutTimer);
      this.layoutTimer = null;
      this.update((state) => state);
    }
    return this.saving;
  }

  /** Sends an event to every window's page. */
  private broadcast<K extends keyof EdiEvents>(channel: K, ...args: EdiEvents[K]): void {
    for (const session of this.all()) session.send(channel, ...args);
  }

  /** View > Fetch Automatically: in every window. */
  setAutoFetch(enabled: boolean): void {
    for (const session of this.all()) session.autoFetch.setEnabled(enabled);
    this.update((state) => ({ ...state, autoFetch: enabled }));
  }

  /** View > Keep Mac Awake. */
  setKeepAwake(enabled: boolean): void {
    this.keepAwake.setEnabled(enabled);
    this.update((state) => ({ ...state, keepAwake: enabled }));
  }

  /** View > Layout: which side the terminal panel is on. Every window follows at once. */
  setTerminalSide(side: Layout['terminals']): void {
    this.setLayout({ terminals: side });
    this.broadcast('layout', this.state.layout);
  }

  /** Applies a layout change in memory right away and writes it to disk with a delay. */
  setLayout(patch: unknown): void {
    this.state = { ...this.state, layout: mergeLayout(this.state.layout, patch) };
    if (this.layoutTimer) clearTimeout(this.layoutTimer);
    this.layoutTimer = setTimeout(() => {
      this.layoutTimer = null;
      this.update((state) => state);
    }, LAYOUT_SAVE_MS);
  }

  // ── Windows ──────────────────────────────────────────────────────────────────────────────────────

  private all(): WindowSession[] {
    return [...this.sessions.values()];
  }

  /** The window a page's message came from; null once it has closed. */
  private from(event: IpcMainEvent | IpcMainInvokeEvent): WindowSession | null {
    return this.sessions.get(event.sender.id) ?? null;
  }

  /** The window showing the folder, or opening it; null if none does. */
  private owner(dir: string): WindowSession | null {
    return this.all().find((session) => session.dir === dir) ?? this.claims.get(dir) ?? null;
  }

  /**
   * A new window, with a session of its own. `prepare` runs before its page loads, so a folder it opens
   * is ready when the page asks for its first state.
   */
  async openWindow(prepare?: (session: WindowSession) => Promise<void>): Promise<WindowSession> {
    const window = this.windows.create(this.nextPlace());
    const session = new WindowSession(window, { usage: () => readUsage(this.usagePath), autoFetch: this.state.autoFetch, hidden: this.windows.hidden });
    this.sessions.set(session.id, session);
    this.front ??= session;
    // The window is named after its project, not by its page.
    window.on('page-title-updated', (event) => event.preventDefault());
    // Back at the window: it is the one in front, and its repos not fetched for a minute are fetched now.
    window.on('focus', () => {
      this.front = session;
      void session.autoFetch.focus();
    });
    window.on('closed', () => this.forget(session));
    session.start();
    this.retitle(session);
    await prepare?.(session).catch(() => undefined);
    if (!window.isDestroyed()) this.windows.load(window);
    return session;
  }

  /** A closed window's session ends: its terminals close, and its project is free for another window. */
  private forget(session: WindowSession): void {
    session.dispose();
    this.sessions.delete(session.id);
    this.closing.delete(session);
    for (const [dir, owner] of this.claims) if (owner === session) this.claims.delete(dir);
    if (this.front === session) this.front = this.all().at(-1) ?? null;
    void this.sendProjects();
  }

  /** The first window opens where the last one closed; a new one a step down and right of the window in front. */
  private nextPlace(): Rect | undefined {
    const areas = screen.getAllDisplays().map((display) => display.workArea);
    const from = this.front?.window;
    if (from && !from.isDestroyed() && !from.isMinimized() && !from.isFullScreen()) return cascadePlace(from.getBounds(), areas);
    return visiblePlace(this.state.window, areas);
  }

  /** File > New Window: a window on the Projects screen. */
  newWindow(): Promise<WindowSession> {
    return this.openWindow();
  }

  /** The window in front comes forward (`edi` alone). */
  bringToFront(): void {
    (this.front ?? this.all()[0])?.focus();
  }

  /** Where a window is, for the next window to open there: not while minimized or full screen. */
  private savePlace(window: BrowserWindow): void {
    if (window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return;
    const bounds = window.getBounds();
    this.update((state) => ({ ...state, window: bounds }));
  }

  /** On quit: the window in front's place is kept. */
  saveWindowPlace(): void {
    const window = this.front?.window;
    if (window) this.savePlace(window);
  }

  /** The number of windows open. */
  get windowCount(): number {
    return this.sessions.size;
  }

  /**
   * A window's close button while another window stays open: asks first if something runs in it, then it
   * closes with its terminals. (The last window's close quits edi, which asks about everything.)
   */
  async closeWindow(window: BrowserWindow): Promise<void> {
    const session = this.all().find((candidate) => candidate.window === window);
    if (!session) {
      if (!window.isDestroyed()) window.destroy();
      return;
    }
    if (this.closing.has(session)) return;
    this.closing.add(session);
    try {
      if (!(await session.confirmBusy('window'))) return;
    } finally {
      this.closing.delete(session);
    }
    this.savePlace(window);
    if (!window.isDestroyed()) window.destroy();
  }

  /** Quitting: asks, on the window in front, if a process, a git operation or an unsaved file is left in any window. */
  async confirmQuit(): Promise<boolean> {
    const sessions = this.all();
    const busy = (await Promise.all(sessions.map((session) => session.busyTerminals().catch(() => 0)))).reduce((sum, count) => sum + count, 0);
    const unsaved = sessions.reduce((sum, session) => sum + session.unsavedFiles, 0);
    const question = busyQuestion('quit', busy, unsaved, sessions.flatMap((session) => session.gitRepos()));
    const asker = this.front ?? sessions[0];
    return question === null || !asker || (await asker.ask(question));
  }

  /**
   * Whether quitting would ask anything, answered at once: the terminals as of the last process poll
   * (at most a few seconds old) instead of a fresh read.
   */
  wouldAskToQuit(): boolean {
    const sessions = this.all();
    const busy = sessions.reduce((sum, session) => sum + session.busyTabs, 0);
    const unsaved = sessions.reduce((sum, session) => sum + session.unsavedFiles, 0);
    return busyQuestion('quit', busy, unsaved, sessions.flatMap((session) => session.gitRepos())) !== null;
  }

  /**
   * At startup one window opens, on the Projects screen. `requested` (from `edi <folder>`) opens that
   * folder's project in it, or the New project sheet for a folder that isn't one. `direct` (EDI_OPEN_DIR,
   * for tests and development) opens the folder as it is, making it a project if needed.
   */
  async openFirstWindow(requested: string | undefined, direct: string | undefined): Promise<void> {
    await this.openWindow(async (session) => {
      if (requested !== undefined) await this.openRequestedIn(session, requested);
      else if (direct !== undefined && (await isDir(direct))) await this.openFolder(session, direct);
    });
  }

  /**
   * `edi <folder>` while edi runs: the window showing the folder's project comes to the front. Otherwise
   * the project opens in the window in front if that one shows the Projects screen, else in a new window;
   * a folder that isn't a project yet gets the New project sheet there.
   */
  async openRequested(dir: string): Promise<void> {
    const real = await realDir(dir);
    if (real === null) {
      this.bringToFront();
      return;
    }
    const owner = this.owner(real);
    if (owner) {
      owner.focus();
      return;
    }
    const front = this.front && this.sessions.has(this.front.id) && this.front.dir === null && !this.claimed(this.front) ? this.front : null;
    if (front) {
      front.focus();
      await this.openRequestedIn(front, real);
      return;
    }
    await this.openWindow((session) => this.openRequestedIn(session, real));
  }

  /** The window is opening a folder. */
  private claimed(session: WindowSession): boolean {
    return [...this.claims.values()].includes(session);
  }

  /** In a window: the folder's project opens, or the New project sheet offers to make it one. */
  private async openRequestedIn(session: WindowSession, dir: string): Promise<void> {
    const real = await realDir(dir);
    if (real === null) return;
    if (this.projectFor(real)) {
      await this.openFolder(session, real);
      return;
    }
    const draft = await this.draftFor(real, null);
    if (session.pageLoaded) session.send('project:draft', draft);
    else session.pendingDraft = draft;
  }

  /** A window is named after its project, as the Window menu and Mission Control show it; without one, edi. */
  private retitle(session: WindowSession): void {
    if (session.window.isDestroyed()) return;
    const dir = session.dir;
    session.window.setTitle((dir === null ? null : this.projectFor(dir))?.name ?? 'edi');
  }

  // ── Folders ──────────────────────────────────────────────────────────────────────────────────────

  /**
   * Opens a folder in a window. A window's requests run one at a time: two at once could mix one folder's
   * repos into the other, and the second's terminal cleanup could kill a terminal just opened in the first.
   * A request for a folder already being opened (a double click) shares that one's result. A folder open in
   * another window isn't opened twice: that window comes to the front. Once open, the folder's project is
   * marked opened; a folder without one gets one, from `template` if given.
   */
  openFolder(session: WindowSession, dir: string, template?: ProjectTemplate): Promise<OpenResult> {
    return session.opening.run(resolve(dir), () => this.openFolderNow(session, dir, template));
  }

  private async openFolderNow(session: WindowSession, dir: string, template?: ProjectTemplate): Promise<OpenResult> {
    const real = await realDir(dir);
    const owner = real === null ? null : this.owner(real);
    if (owner && owner !== session) {
      owner.focus();
      return { ok: true };
    }
    const previous = session.dir;
    // Changing folders closes the terminals: if a process is running, ask first.
    if (previous !== null && real !== null && real !== previous) {
      if (!(await session.confirmBusy('switch'))) return CANCELLED;
    }
    if (real !== null) this.claims.set(real, session);
    try {
      // The project's repo order and ignored repos: the sheet's for a new project, else the folder's project's.
      const repos = template?.repos ?? this.projectFor(real ?? dir)?.repos;
      const result = await session.workspace.open(dir, repos);
      if (!result.ok) return result;
      const opened = session.dir ?? dir;
      // Terminals belong to the open folder: they close when it changes, and the page opens new ones.
      if (opened !== previous) session.closeTerminals();
      const now = Date.now();
      this.update((state) => ({ ...state, projects: markOpened(state.projects, opened, result.repoCount, now, template) }));
      session.send('workspace', session.workspace.view());
      this.retitle(session);
      void this.sendProjects();
      void session.pollProcesses();
      return { ok: true };
    } finally {
      if (real !== null && this.claims.get(real) === session) this.claims.delete(real);
    }
  }

  /** Closes a window's folder and its terminals: the page shows the Projects screen. */
  private closeFolder(session: WindowSession): Promise<OpenResult> {
    return session.opening.run('\0close', async () => {
      session.workspace.close();
      session.folderClosed();
      session.send('workspace', session.workspace.view());
      this.retitle(session);
      void this.sendProjects();
      return { ok: true };
    });
  }

  async appState(session: WindowSession): Promise<AppState> {
    session.pageLoaded = true;
    const draft = session.pendingDraft;
    session.pendingDraft = null;
    return { home: os.homedir(), workspace: session.workspace.view(), projects: await this.projectViews(session), draft, layout: this.state.layout };
  }

  // ── Projects ─────────────────────────────────────────────────────────────────────────────────────

  private project(id: unknown): Project | null {
    return typeof id === 'string' ? (this.state.projects.find((project) => project.id === id) ?? null) : null;
  }

  private projectFor(dir: string): Project | null {
    return this.state.projects.find((project) => project.dir === dir) ?? null;
  }

  /** Open in some window. */
  private isOpen(project: Project): boolean {
    return this.owner(project.dir) !== null;
  }

  /** A project as a window's page sees it: open in this window, or in another one. */
  private viewOf(project: Project, exists: boolean, session: WindowSession): ProjectView {
    const owner = this.owner(project.dir);
    return {
      ...project,
      logoUrl: project.logo.kind === 'image' ? logoUrl(project.logo.file) : null,
      exists,
      open: owner === session,
      elsewhere: owner !== null && owner !== session,
    };
  }

  /** The projects as a window sees them: last opened first, with whether each folder is still there. */
  private async projectViews(session: WindowSession): Promise<ProjectView[]> {
    const projects = byOpened(this.state.projects);
    const exists = await Promise.all(projects.map((project) => isDir(project.dir)));
    return projects.map((project, index) => this.viewOf(project, exists[index] ?? false, session));
  }

  /** Every window gets the list again, each seeing which project is its own. */
  private async sendProjects(): Promise<void> {
    const serial = ++this.projectsSent;
    const projects = byOpened(this.state.projects);
    const exists = await Promise.all(projects.map((project) => isDir(project.dir)));
    if (serial !== this.projectsSent) return;
    for (const session of this.all()) session.send('projects', projects.map((project, index) => this.viewOf(project, exists[index] ?? false, session)));
  }

  private changeProjects(change: (projects: Project[]) => Project[]): void {
    this.update((state) => ({ ...state, projects: change(state.projects) }));
    void this.sendProjects();
  }

  /** The folder panel on a window; the chosen folder's real path, or null if cancelled. */
  private async pickFolder(session: WindowSession, title: string, defaultPath: string): Promise<string | null> {
    const picked = await session.choose({ title, buttonLabel: 'Choose', defaultPath, properties: ['openDirectory', 'createDirectory'] });
    const dir = picked?.[0];
    return dir ? realDir(dir) : null;
  }

  /** Where the folder panel starts for a new project: beside the last one opened, as projects tend to sit together. */
  private async newProjectPlace(): Promise<string> {
    const last = byOpened(this.state.projects)[0];
    return last && (await isDir(dirname(last.dir))) ? dirname(last.dir) : os.homedir();
  }

  /** What the sheet starts with for a folder: its name and repos, the images that look like its logo, its repository's page. */
  private async draftFor(dir: string, selfId: string | null): Promise<ProjectDraft> {
    const repos = await discoverRepos(dir);
    // A folder that is itself a repo has nothing to order.
    const self = repos.length === 1 && repos[0]!.path === dir;
    const [found, web] = await Promise.all([findLogos(dir, repos), repos.length === 1 ? remoteWebUrl(repos[0]!.path) : Promise.resolve(null)]);
    const taken = this.state.projects.find((project) => project.dir === dir && project.id !== selfId);
    return {
      dir,
      name: basename(dir) || dir,
      repoCount: repos.length,
      repoNames: self ? [] : repos.map((repo) => repo.name),
      logos: found.map((path) => this.logos.add(join(dir, path), path)),
      links: web ? [web] : [],
      taken: taken ? { id: taken.id, name: taken.name } : null,
    };
  }

  /** New project (⌘O): the folder panel, then either the folder's project opens or the sheet gets its starting values. */
  async newProject(session: WindowSession): Promise<ProjectDraft | null> {
    const dir = await this.pickFolder(session, 'New project', await this.newProjectPlace());
    if (dir === null) return null;
    if (this.projectFor(dir)) {
      await this.openFolder(session, dir);
      return null;
    }
    return this.draftFor(dir, null);
  }

  /** Change… in the sheet. */
  async chooseProjectFolder(session: WindowSession, projectId: unknown): Promise<ProjectDraft | null> {
    const self = projectId === null ? null : this.project(projectId);
    if (projectId !== null && (!self || this.isOpen(self))) return null;
    const dir = await this.pickFolder(session, 'Choose the project’s folder', self ? dirname(self.dir) : await this.newProjectPlace());
    return dir === null ? null : this.draftFor(dir, self?.id ?? null);
  }

  /** Edit project…: the images and repos of the project's folder. */
  async projectDraft(projectId: unknown): Promise<ProjectDraft | null> {
    const project = this.project(projectId);
    if (!project) return null;
    if (!(await isDir(project.dir))) return { dir: project.dir, name: project.name, repoCount: project.repoCount, repoNames: [], logos: [], links: [], taken: null };
    return this.draftFor(project.dir, project.id);
  }

  /** Choose… in the sheet: any image the user picks, checked before it is offered. */
  async chooseLogo(session: WindowSession): Promise<ChosenLogo> {
    const picked = await session.choose({
      title: 'Choose a logo',
      buttonLabel: 'Choose',
      defaultPath: await this.newProjectPlace(),
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: LOGO_EXTENSIONS }],
    });
    const path = picked?.[0];
    if (!path) return null;
    const checked = await checkLogo(path);
    return checked.ok ? { ok: true, logo: this.logos.add(checked.real, basename(path)) } : { ok: false, error: checked.error };
  }

  /**
   * The logo the sheet picked, as it is kept: an image is copied into edi's folder first (`copied`, to
   * delete if it ends up unused). `current` is the project's logo now, for `keep`.
   */
  private async logoFrom(
    choice: ProjectInput['logo'],
    projectId: string,
    current: ProjectLogo | null,
  ): Promise<{ ok: true; logo: ProjectLogo; copied: string | null } | { ok: false; error: string }> {
    if (choice.kind === 'letter') return { ok: true, logo: { kind: 'letter', color: choice.color }, copied: null };
    if (choice.kind === 'keep') return current ? { ok: true, logo: current, copied: null } : { ok: false, error: 'Invalid request' };
    const source = this.logos.path(choice.id);
    if (source === null) return { ok: false, error: 'The image is no longer offered; choose it again' };
    const stored = await storeLogo(this.logoFolder, projectId, source);
    return stored.ok ? { ok: true, logo: { kind: 'image', file: stored.file }, copied: stored.file } : stored;
  }

  /** The New project sheet's Create project: the project is made as its folder opens in the window. */
  async createProject(session: WindowSession, input: unknown): Promise<OpenResult> {
    const clean = cleanInput(input);
    if (!clean.ok) return clean;
    const dir = await realDir(clean.input.dir);
    if (dir === null) return { ok: false, error: 'Folder not found' };
    const taken = this.projectFor(dir);
    if (taken) return takenBy(taken);
    const id = randomUUID();
    const logo = await this.logoFrom(clean.input.logo, id, null);
    if (!logo.ok) return logo;
    const result = await this.openFolder(session, dir, { id, name: clean.input.name, logo: logo.logo, links: clean.input.links, repos: clean.input.repos });
    // Not opened (cancelled, or another request for the folder came first): the copy isn't anyone's.
    if (logo.copied !== null && !this.project(id)) void dropLogo(this.logoFolder, logo.copied);
    return result;
  }

  /** Edit project…'s Save. An open project keeps its folder. */
  async updateProject(projectId: unknown, input: unknown): Promise<OpenResult> {
    const project = this.project(projectId);
    if (!project) return NO_PROJECT;
    const clean = cleanInput(input);
    if (!clean.ok) return clean;
    let dir = project.dir;
    if (clean.input.dir !== project.dir) {
      if (this.isOpen(project)) return { ok: false, error: 'The open project stays in its folder' };
      const real = await realDir(clean.input.dir);
      if (real === null) return { ok: false, error: 'Folder not found' };
      const taken = this.projectFor(real);
      if (taken && taken.id !== project.id) return takenBy(taken);
      dir = real;
    }
    const logo = await this.logoFrom(clean.input.logo, project.id, project.logo);
    if (!logo.ok) return logo;
    if (!this.project(project.id)) {
      // Removed while the image was copied.
      if (logo.copied !== null) void dropLogo(this.logoFolder, logo.copied);
      return NO_PROJECT;
    }
    const { name, links, repos } = clean.input;
    this.changeProjects((projects) => projects.map((other) => (other.id === project.id ? { ...other, dir, name, logo: logo.logo, links, repos } : other)));
    const owner = this.owner(dir);
    if (owner) this.retitle(owner);
    // The open project lists its repos again at once; its card and menu count the ones kept. In turn with
    // opening folders in its window: an open in flight finishes first, and the settings are read afresh once it has.
    if (owner && JSON.stringify(repos) !== JSON.stringify(project.repos)) {
      await owner.opening.run(`\0repos:${project.id}`, async () => {
        const current = this.project(project.id);
        if (!current || owner.dir !== current.dir) return { ok: true };
        const repoCount = await owner.workspace.setRepoSettings(current.repos);
        if (repoCount !== null) this.changeProjects((projects) => projects.map((other) => (other.id === current.id ? { ...other, repoCount } : other)));
        return { ok: true };
      });
    }
    const old = project.logo;
    if (old.kind === 'image' && (logo.logo.kind !== 'image' || logo.logo.file !== old.file)) void dropLogo(this.logoFolder, old.file);
    return { ok: true };
  }

  /** Remove from list: after asking. An open project closes first, in its window (asking too if a terminal is busy there). */
  async removeProject(session: WindowSession, projectId: unknown): Promise<OpenResult> {
    const project = this.project(projectId);
    if (!project) return NO_PROJECT;
    if (!(await session.ask(removeProjectQuestion(project.name)))) return CANCELLED;
    const owner = this.owner(project.dir);
    if (owner) {
      if (!(await owner.confirmBusy('close'))) return CANCELLED;
      await this.closeFolder(owner);
    }
    this.changeProjects((projects) => projects.filter((other) => other.id !== project.id));
    if (project.logo.kind === 'image') void dropLogo(this.logoFolder, project.logo.file);
    return { ok: true };
  }

  /** A window's open project as kept; null with none open. */
  private openRecord(session: WindowSession): Project | null {
    const dir = session.dir;
    return dir === null ? null : this.projectFor(dir);
  }

  private setSnippets(projectId: string, snippets: Project['snippets']): void {
    this.changeProjects((projects) => projects.map((other) => (other.id === projectId ? { ...other, snippets } : other)));
  }

  /** The open project's repositories a snippet can run in, by folder name (not the project folder itself). */
  private snippetRepos(session: WindowSession, project: Project) {
    return session.workspace.view().repos.filter((repo) => repo.path !== project.dir);
  }

  async saveSnippet(session: WindowSession, input: unknown): Promise<SnippetResult> {
    const project = this.openRecord(session);
    if (!project) return NO_PROJECT;
    const saved = saveSnippet(
      project.snippets,
      input,
      this.snippetRepos(session, project).map((repo) => repo.name),
    );
    if (!saved.ok) return saved;
    this.setSnippets(project.id, saved.snippets);
    return { ok: true, id: saved.id };
  }

  async deleteSnippet(session: WindowSession, id: unknown): Promise<SnippetResult> {
    const project = this.openRecord(session);
    const snippet = project?.snippets.find((candidate) => candidate.id === id);
    if (!project || !snippet) return { ok: false, error: 'Snippet not found' };
    if (!(await session.ask(deleteSnippetQuestion(snippet.name)))) return CANCELLED;
    const current = this.project(project.id);
    if (current) this.setSnippets(current.id, current.snippets.filter((candidate) => candidate.id !== snippet.id));
    return { ok: true, id: snippet.id };
  }

  duplicateSnippet(session: WindowSession, id: unknown): SnippetResult {
    const project = this.openRecord(session);
    if (!project || typeof id !== 'string') return { ok: false, error: 'Snippet not found' };
    const copied = duplicateSnippet(project.snippets, id);
    if (!copied.ok) return copied;
    this.setSnippets(project.id, copied.snippets);
    return { ok: true, id: copied.id };
  }

  /**
   * Opens a terminal where the snippet runs and types its command there, line by line, as if typed: the
   * command comes from the saved project, never from the page. A snippet marked so asks first.
   */
  async runSnippet(session: WindowSession, id: unknown, size: unknown): Promise<SnippetRun> {
    const project = this.openRecord(session);
    const snippet = project?.snippets.find((candidate) => candidate.id === id);
    if (!project || !snippet) return { ok: false, error: 'Snippet not found' };
    const place = placeOf(snippet, project.dir, session.workspace.view().repos);
    if (!place.ok) return place;
    if (snippet.ask && !(await session.ask(runSnippetQuestion(snippet.name, place.label, snippet.command)))) return CANCELLED;
    // The project may have closed while the question was up.
    if (session.dir !== project.dir) return { ok: false, error: 'The project is no longer open' };
    const cwd = place.cwd;
    if (!(await isDir(cwd))) return { ok: false, error: 'Folder not found' };
    const s = (typeof size === 'object' && size !== null ? size : {}) as Record<string, unknown>;
    const terminal = session.ptys.create({ cols: Number(s.cols), rows: Number(s.rows), cwd, command: typedCommand(snippet.command) });
    setTimeout(() => void session.pollProcesses(), AFTER_CREATE_MS);
    return { ok: true, terminal: { id: terminal, title: snippet.name } };
  }

  /** Opens the project in the window; one open in another window brings that window to the front instead. */
  async openProject(session: WindowSession, projectId: unknown): Promise<OpenResult> {
    const project = this.project(projectId);
    if (!project) return NO_PROJECT;
    if (!(await isDir(project.dir))) {
      void this.sendProjects();
      return { ok: false, error: 'Folder not found' };
    }
    return this.openFolder(session, project.dir);
  }

  /** Open in New Window (and ⌘-click): the project gets a window of its own; one open already brings its window forward. */
  async openProjectInNewWindow(projectId: unknown): Promise<OpenResult> {
    const project = this.project(projectId);
    if (!project) return NO_PROJECT;
    if (!(await isDir(project.dir))) {
      void this.sendProjects();
      return { ok: false, error: 'Folder not found' };
    }
    const owner = this.owner(project.dir);
    if (owner) {
      owner.focus();
      return { ok: true };
    }
    let result: OpenResult = { ok: true };
    await this.openWindow(async (session) => {
      result = await this.openFolder(session, project.dir);
    });
    return result;
  }

  /** Locate…: for a project whose folder has moved, the folder panel to find it. */
  async locateProject(session: WindowSession, projectId: unknown): Promise<OpenResult> {
    const project = this.project(projectId);
    if (!project) return NO_PROJECT;
    if (this.isOpen(project)) return { ok: false, error: 'The open project stays in its folder' };
    const parent = dirname(project.dir);
    const dir = await this.pickFolder(session, `Locate ${project.name}`, (await isDir(parent)) ? parent : os.homedir());
    if (dir === null) return CANCELLED;
    const taken = this.projectFor(dir);
    if (taken && taken.id !== project.id) return takenBy(taken);
    this.changeProjects((projects) => projects.map((other) => (other.id === project.id ? { ...other, dir } : other)));
    return { ok: true };
  }

  async revealProject(projectId: unknown): Promise<void> {
    const project = this.project(projectId);
    if (project && (await isDir(project.dir))) shell.showItemInFolder(project.dir);
  }

  /** The right-click menu of a project card. */
  async projectMenu(session: WindowSession, projectId: unknown): Promise<ProjectMenuAction | null> {
    const project = this.project(projectId);
    if (!project) return null;
    const exists = await isDir(project.dir);
    const owner = this.owner(project.dir);
    const items: { id: ProjectMenuAction | null; label: string; enabled?: boolean }[] = [
      { id: 'open', label: 'Open', enabled: exists },
      // Open in another window already: that window comes forward.
      { id: 'window', label: owner && owner !== session ? 'Show Its Window' : 'Open in New Window', enabled: exists && owner !== session },
    ];
    if (project.links.length > 0) {
      items.push({ id: null, label: '-' });
      project.links.forEach((link, index) => items.push({ id: `link:${index}`, label: `Open ${linkName(link)}` }));
    }
    items.push(
      { id: null, label: '-' },
      { id: 'edit', label: 'Edit Project…' },
      { id: 'reveal', label: 'Reveal in Finder', enabled: exists },
      { id: null, label: '-' },
      { id: 'remove', label: 'Remove from List…' },
    );
    return session.popup(items);
  }

  /** A discovered repo's path, in any window: images and videos are served only from those. */
  private repoPath(repoPath: string): string | null {
    for (const session of this.all()) {
      const repo = session.workspace.repo(repoPath);
      if (repo) return repo.path;
    }
    return null;
  }

  register(): void {
    // Images and videos in the file view: only from inside discovered repos.
    protocol.handle(MEDIA_SCHEME, (request) => serveMedia((repoPath) => this.repoPath(repoPath), request.url, request.headers.get('range')));
    // Logos: edi's own copies, and the images offered in the sheet.
    protocol.handle(LOGO_SCHEME, (request) => serveLogo(this.logoFolder, this.logos, request.url));

    // Every message names its window by the page it came from: each works on that window's folder.
    const handle = (channel: string, run: (session: WindowSession, ...args: unknown[]) => unknown) =>
      ipcMain.handle(channel, (event, ...args: unknown[]) => {
        const session = this.from(event);
        if (!session) throw new Error('The window is closed');
        return run(session, ...args);
      });
    const on = (channel: string, run: (session: WindowSession, ...args: unknown[]) => void) =>
      ipcMain.on(channel, (event, ...args: unknown[]) => {
        const session = this.from(event);
        if (session) run(session, ...args);
      });

    handle('state:get', (session) => this.appState(session));
    handle('window:new', async () => {
      await this.newWindow();
    });
    // A project is named by its id; only the main process turns it into a folder.
    handle('project:new', (session) => this.newProject(session));
    handle('project:chooseFolder', (session, projectId) => this.chooseProjectFolder(session, projectId));
    handle('project:sheet', (_session, projectId) => this.projectDraft(projectId));
    handle('project:chooseLogo', (session) => this.chooseLogo(session));
    handle('project:create', (session, input) => this.createProject(session, input));
    handle('project:update', (_session, projectId, input) => this.updateProject(projectId, input));
    handle('project:remove', (session, projectId) => this.removeProject(session, projectId));
    handle('project:open', (session, projectId) => this.openProject(session, projectId));
    handle('project:openWindow', (_session, projectId) => this.openProjectInNewWindow(projectId));
    handle('project:locate', (session, projectId) => this.locateProject(session, projectId));
    handle('project:reveal', (_session, projectId) => this.revealProject(projectId));
    handle('project:menu', (session, projectId) => this.projectMenu(session, projectId));
    handle('workspace:rescan', (session) => session.workspace.rescan());
    on('layout:set', (_session, patch) => this.setLayout(patch));

    // The repo path and operation are validated in GitOps; nothing free-form reaches git from here.
    handle('git:run', (session, repoPath, op) => session.gitOps.run(repoPath as string, op as GitOp));
    handle('git:fetchAll', (session) => session.gitOps.fetchAll());
    handle('git:branches', (session, repoPath) => session.gitOps.branches(repoPath as string));
    handle('git:unpushed', (session, repoPath) => session.gitOps.unpushed(repoPath));
    handle('git:incoming', (session, repoPath) => session.gitOps.incoming(repoPath));
    handle('git:stashes', (session, repoPath) => session.gitOps.stashes(repoPath));
    handle('git:stash', (session, repoPath, oid) => session.gitOps.stash(repoPath, oid));
    handle('git:stashMenu', (session, canApply) => {
      const apply = canApply === true;
      return session.popup<StashMenuAction>([
        { id: 'pop', label: 'Pop', enabled: apply },
        { id: 'apply', label: 'Apply', enabled: apply },
        { id: null, label: '-' },
        { id: 'drop', label: 'Drop…' },
      ]);
    });
    handle('git:fileMenu', (session, state) => {
      const valid = gitFileMenuState(state);
      return valid ? session.popup(gitFileMenuItems(valid)) : null;
    });
    handle('git:confirmDropStash', (session, label) => session.ask(dropStashQuestion(typeof label === 'string' ? label : 'this stash')));
    // Read-only view operations: paths are validated in ViewOps.
    handle('view:diff', (session, repoPath, filePath) => session.viewOps.diff(repoPath, filePath));
    on('edits:unsaved', (session, count) => {
      session.unsavedFiles = typeof count === 'number' && Number.isInteger(count) && count >= 0 ? count : 0;
    });
    handle('git:confirmUndo', (session, subject) => session.ask(undoCommitQuestion(typeof subject === 'string' ? subject : 'this commit')));
    handle('git:confirmDiscardChanges', (session, target) => {
      const valid = discardTarget(target);
      return valid ? session.ask(discardChangesQuestion(valid)) : false;
    });
    handle('git:confirmRevert', (session, subject) => session.ask(revertCommitQuestion(typeof subject === 'string' ? subject : 'this commit')));
    handle('edits:confirmDiscard', (session, name) => session.ask(discardQuestion(typeof name === 'string' ? name : 'this file')));
    handle('view:read', (session, repoPath, filePath) => session.viewOps.readFile(repoPath, filePath));
    handle('view:mediaSize', (session, repoPath, filePath, rev) => session.viewOps.mediaSize(repoPath, filePath, rev));
    handle('files:create', (session, repoPath, path, kind) => session.fileOps.create(repoPath, path, kind));
    handle('files:rename', (session, repoPath, path, name, unsaved) => session.fileOps.rename(repoPath, path, name, unsaved));
    handle('files:trash', (session, repoPath, path, unsaved) => session.fileOps.trash(repoPath, path, unsaved));
    handle('files:reveal', (session, repoPath, path) => session.fileOps.reveal(repoPath, path));
    handle('files:copy', (session, repoPath, path) => session.fileOps.copy(repoPath, path));
    handle('files:paste', (session, repoPath, dir) => session.fileOps.paste(repoPath, dir));
    handle('files:duplicate', (session, repoPath, path) => session.fileOps.duplicate(repoPath, path));
    handle('files:menu', (session, kind) => session.fileOps.menu(kind));
    handle('files:saveNew', (session, text, repoPath) => session.fileOps.saveNew(text, repoPath));
    handle('view:headText', (session, repoPath, filePath) => session.viewOps.headText(repoPath, filePath));
    handle('view:blame', (session, repoPath, filePath, text) => session.viewOps.blame(repoPath, filePath, text));
    handle('view:write', (session, repoPath, filePath, text, expected) => session.viewOps.writeFile(repoPath, filePath, text, expected));
    handle('view:list', (session, repoPath) => session.viewOps.listFiles(repoPath));
    handle('search:run', (session, repoPath, query, id) => session.searchOps.search(repoPath, query, id));
    on('search:stop', (session, id) => session.searchOps.stop(id));
    handle('search:replace', (session, repoPath, path, query, replacement, stamp, lines) => session.searchOps.replace(repoPath, path, query, replacement, stamp, lines));
    handle('snippet:save', (session, input) => this.saveSnippet(session, input));
    handle('snippet:delete', (session, id) => this.deleteSnippet(session, id));
    handle('snippet:duplicate', (session, id) => this.duplicateSnippet(session, id));
    handle('snippet:run', (session, id, size) => this.runSnippet(session, id, size));
    handle('snippet:menu', (session) =>
      session.popup<SnippetMenuAction>([
        { id: 'run', label: 'Run' },
        { id: 'type', label: 'Type into the Open Terminal' },
        { id: null, label: '-' },
        { id: 'edit', label: 'Edit…' },
        { id: 'duplicate', label: 'Duplicate' },
        { id: null, label: '-' },
        { id: 'delete', label: 'Delete…' },
      ]),
    );
    handle('search:confirmReplaceAll', (session, summary) => {
      const question = replaceAllQuestion(summary);
      return question ? session.ask(question) : false;
    });
    handle('view:listDir', (session, repoPath, dirPath) => session.viewOps.listDir(repoPath, dirPath));
    handle('view:openIn', (session, editor, repoPath, filePath) => session.viewOps.openIn(editor, repoPath, filePath));
    handle('shell:openUrl', (_session, url) => openUrl(url));
    handle('history:log', (session, repoPath, count) => session.historyOps.log(repoPath, count));
    handle('history:commit', (session, repoPath, oid) => session.historyOps.commit(repoPath, oid));
    handle('history:file', (session, repoPath, path, count) => session.historyOps.fileHistory(repoPath, path, count));
    handle('history:fileChange', (session, repoPath, oid, path, origPath) => session.historyOps.fileChange(repoPath, oid, path, origPath));
    handle('history:commitMenu', (session, repoPath, oid, opts) => session.historyOps.commitMenu(repoPath, oid, opts));

    handle('pty:create', async (session, o): Promise<TerminalCreated> => {
      const opts = (typeof o === 'object' && o !== null ? o : {}) as Record<string, unknown>;
      const dir = session.dir;
      if (dir === null) throw new Error('No folder is open');
      // The path from the page isn't free: only a discovered repo or the open folder, or a folder inside the repo.
      const repo = typeof opts.repoPath === 'string' ? session.workspace.repo(opts.repoPath) : null;
      if (typeof opts.repoPath === 'string' && !repo) throw new Error('Unknown repository');
      let cwd = repo?.path ?? dir;
      if (repo && typeof opts.dir === 'string' && opts.dir !== '') {
        const folder = await locateInRepo(repo.path, opts.dir);
        if (!folder.ok || !(await isDir(folder.target))) throw new Error('Folder not found');
        cwd = folder.target;
      }
      const id = session.ptys.create({
        cols: Number(opts.cols),
        rows: Number(opts.rows),
        cwd,
        command: opts.claude === true ? 'claude' : undefined,
      });
      setTimeout(() => void session.pollProcesses(), AFTER_CREATE_MS);
      return { id, title: basename(session.ptys.info(id)?.shell ?? 'shell') };
    });
    on('pty:write', (session, id, data) => {
      if (typeof id === 'number' && typeof data === 'string') session.ptys.write(id, data);
    });
    on('pty:resize', (session, id, cols, rows) => {
      if (typeof id === 'number' && typeof cols === 'number' && typeof rows === 'number') session.ptys.resize(id, cols, rows);
    });
    on('pty:close', (session, id) => {
      if (typeof id !== 'number') return;
      session.ptys.kill(id);
      session.terminalGone(id);
    });

    handle('usage:get', () => this.readUsage());
    handle('claude:summarize', (session, id, request) => session.summaryOps.summarize(id, request));
    on('claude:cancel', (session, id) => session.summaryOps.cancel(id));
    handle('code:definition', (session, repoPath, fromPath, query) => session.goToOps.definition(repoPath, fromPath, query));
    this.usageTimer = setInterval(() => void this.pollUsage(), USAGE_MS);
  }

  private async readUsage(): Promise<ClaudeUsage | null> {
    const usage = await readUsage(this.usagePath);
    this.usageSent = JSON.stringify(usage);
    return usage;
  }

  /** Sent to every window when the usage file changes (or a window resets). */
  private async pollUsage(): Promise<void> {
    const usage = await readUsage(this.usagePath);
    const json = JSON.stringify(usage);
    if (json === this.usageSent) return;
    this.usageSent = json;
    this.broadcast('usage', usage);
  }

  /** Every window's terminals and timers end, and the app's own. */
  dispose(): void {
    if (this.usageTimer) clearInterval(this.usageTimer);
    this.usageTimer = null;
    for (const session of this.all()) session.dispose();
    this.keepAwake.dispose();
  }
}
