// The only door into the page. It holds only narrow, named operations; the page can't send
// free-form commands or channel names.
import { contextBridge, ipcRenderer } from 'electron';
import type { EdiApi, EdiEvents } from '../shared/api.js' with { 'resolution-mode': 'import' };

const EVENTS: ReadonlySet<string> = new Set<keyof EdiEvents>([
  'workspace',
  'projects',
  'project:draft',
  'pty:data',
  'pty:exit',
  'tabs',
  'servers',
  'usage',
  'layout',
]);

const api: EdiApi = {
  getState: () => ipcRenderer.invoke('state:get'),
  newProject: () => ipcRenderer.invoke('project:new'),
  chooseProjectFolder: (projectId) => ipcRenderer.invoke('project:chooseFolder', projectId),
  projectDraft: (projectId) => ipcRenderer.invoke('project:sheet', projectId),
  chooseLogo: () => ipcRenderer.invoke('project:chooseLogo'),
  createProject: (input) => ipcRenderer.invoke('project:create', input),
  updateProject: (projectId, input) => ipcRenderer.invoke('project:update', projectId, input),
  removeProject: (projectId) => ipcRenderer.invoke('project:remove', projectId),
  openProject: (projectId) => ipcRenderer.invoke('project:open', projectId),
  openProjectInNewWindow: (projectId) => ipcRenderer.invoke('project:openWindow', projectId),
  newWindow: () => ipcRenderer.invoke('window:new'),
  locateProject: (projectId) => ipcRenderer.invoke('project:locate', projectId),
  revealProject: (projectId) => ipcRenderer.invoke('project:reveal', projectId),
  projectMenu: (projectId) => ipcRenderer.invoke('project:menu', projectId),
  rescan: () => ipcRenderer.invoke('workspace:rescan'),
  setLayout: (patch) => ipcRenderer.send('layout:set', patch),
  git: (repoPath, op) => ipcRenderer.invoke('git:run', repoPath, op),
  fetchAll: () => ipcRenderer.invoke('git:fetchAll'),
  branches: (repoPath) => ipcRenderer.invoke('git:branches', repoPath),
  unpushed: (repoPath) => ipcRenderer.invoke('git:unpushed', repoPath),
  incoming: (repoPath) => ipcRenderer.invoke('git:incoming', repoPath),
  confirmUndo: (subject) => ipcRenderer.invoke('git:confirmUndo', subject),
  confirmRevert: (subject) => ipcRenderer.invoke('git:confirmRevert', subject),
  confirmDiscardChanges: (target) => ipcRenderer.invoke('git:confirmDiscardChanges', target),
  commitMenu: (repoPath, oid, opts) => ipcRenderer.invoke('history:commitMenu', repoPath, oid, opts),
  stashes: (repoPath) => ipcRenderer.invoke('git:stashes', repoPath),
  stash: (repoPath, oid) => ipcRenderer.invoke('git:stash', repoPath, oid),
  stashMenu: (canApply) => ipcRenderer.invoke('git:stashMenu', canApply),
  gitFileMenu: (state) => ipcRenderer.invoke('git:fileMenu', state),
  confirmDropStash: (label) => ipcRenderer.invoke('git:confirmDropStash', label),
  diff: (repoPath, filePath) => ipcRenderer.invoke('view:diff', repoPath, filePath),
  readFile: (repoPath, filePath) => ipcRenderer.invoke('view:read', repoPath, filePath),
  mediaSize: (repoPath, filePath, rev) => ipcRenderer.invoke('view:mediaSize', repoPath, filePath, rev),
  writeFile: (repoPath, filePath, text, expected) => ipcRenderer.invoke('view:write', repoPath, filePath, text, expected),
  createEntry: (repoPath, path, kind) => ipcRenderer.invoke('files:create', repoPath, path, kind),
  renameEntry: (repoPath, path, name, unsaved) => ipcRenderer.invoke('files:rename', repoPath, path, name, unsaved),
  trashEntry: (repoPath, path, unsaved) => ipcRenderer.invoke('files:trash', repoPath, path, unsaved),
  revealEntry: (repoPath, path) => ipcRenderer.invoke('files:reveal', repoPath, path),
  copyEntry: (repoPath, path) => ipcRenderer.invoke('files:copy', repoPath, path),
  pasteEntry: (repoPath, dir) => ipcRenderer.invoke('files:paste', repoPath, dir),
  duplicateEntry: (repoPath, path) => ipcRenderer.invoke('files:duplicate', repoPath, path),
  filesMenu: (kind) => ipcRenderer.invoke('files:menu', kind),
  saveNew: (text, repoPath) => ipcRenderer.invoke('files:saveNew', text, repoPath),
  headText: (repoPath, filePath) => ipcRenderer.invoke('view:headText', repoPath, filePath),
  blame: (repoPath, filePath, text) => ipcRenderer.invoke('view:blame', repoPath, filePath, text),
  setUnsaved: (count) => ipcRenderer.send('edits:unsaved', count),
  confirmDiscard: (name) => ipcRenderer.invoke('edits:confirmDiscard', name),
  listFiles: (repoPath) => ipcRenderer.invoke('view:list', repoPath),
  searchText: (repoPath, query, id) => ipcRenderer.invoke('search:run', repoPath, query, id),
  stopSearch: (id) => ipcRenderer.send('search:stop', id),
  replaceText: (repoPath, path, query, replacement, stamp, lines) => ipcRenderer.invoke('search:replace', repoPath, path, query, replacement, stamp, lines),
  confirmReplaceAll: (summary) => ipcRenderer.invoke('search:confirmReplaceAll', summary),
  saveSnippet: (input) => ipcRenderer.invoke('snippet:save', input),
  deleteSnippet: (id) => ipcRenderer.invoke('snippet:delete', id),
  duplicateSnippet: (id) => ipcRenderer.invoke('snippet:duplicate', id),
  runSnippet: (id, size) => ipcRenderer.invoke('snippet:run', id, size),
  snippetMenu: () => ipcRenderer.invoke('snippet:menu'),
  listDir: (repoPath, dirPath) => ipcRenderer.invoke('view:listDir', repoPath, dirPath),
  claudeUsage: () => ipcRenderer.invoke('usage:get'),
  summarize: (id, request) => ipcRenderer.invoke('claude:summarize', id, request),
  cancelSummary: (id) => ipcRenderer.send('claude:cancel', id),
  findDefinition: (repoPath, fromPath, query) => ipcRenderer.invoke('code:definition', repoPath, fromPath, query),
  openIn: (editor, repoPath, filePath) => ipcRenderer.invoke('view:openIn', editor, repoPath, filePath),
  openUrl: (url) => ipcRenderer.invoke('shell:openUrl', url),
  log: (repoPath, count) => ipcRenderer.invoke('history:log', repoPath, count),
  fileHistory: (repoPath, path, count) => ipcRenderer.invoke('history:file', repoPath, path, count),
  fileChange: (repoPath, oid, path, origPath) => ipcRenderer.invoke('history:fileChange', repoPath, oid, path, origPath),
  commit: (repoPath, oid) => ipcRenderer.invoke('history:commit', repoPath, oid),
  pty: {
    create: (o) => ipcRenderer.invoke('pty:create', o),
    write: (id, data) => ipcRenderer.send('pty:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
    close: (id) => ipcRenderer.send('pty:close', id),
  },
  on: (channel, listener) => {
    if (!EVENTS.has(channel)) return () => undefined;
    const wrapped = (_event: unknown, ...args: unknown[]) => (listener as (...a: unknown[]) => void)(...args);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('edi', api);
