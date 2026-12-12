// A stand-in for the preload bridge with a demo of the Quizei project, so the built page renders in a plain browser
// for the README's screenshots (see shoot.mjs). The repositories are named after Quizei's; the people, commits and
// code are made up.
(() => {
  const now = Date.now();
  const M = 60_000;
  const H = 60 * M;
  const D = 24 * H;
  const home = '/Users/demo';
  const dir = `${home}/code/quizei`;
  const at = (name) => `${dir}/${name}`;
  const people = {
    deniz: ['Deniz Kaya', 'deniz@quizei.example'],
    mert: ['Mert Aydın', 'mert@quizei.example'],
    ece: ['Ece Demir', 'ece@quizei.example'],
    you: ['Demo User', 'demo@quizei.example'],
  };

  // ── Files: as committed (HEAD) and as they are now ────────────────────────────────────────────────
  const SCORE_V1 = `// Score helpers shared by the game screens.

/** Points for a round: 10 for each correct answer, minus the hints used. */
export function points(correct: number, hints: number): number {
  return Math.max(0, correct * 10 - hints * 5);
}
`;
  const SCORE_HEAD = `${SCORE_V1}
export function percent(value: number): string {
  return \`\${Math.round(value * 100)}%\`;
}
`;
  const SCORE_NOW = `${SCORE_V1}
/** The medal for a place in the ranking: the top three get one. */
export function tierOf(place: number): 'gold' | 'silver' | 'bronze' | null {
  return place === 1 ? 'gold' : place === 2 ? 'silver' : place === 3 ? 'bronze' : null;
}

export function percent(value: number): string {
  return \`\${Math.round(value * 100)}%\`;
}
`;
  const BADGE_HEAD = `import { StyleSheet, Text, View } from 'react-native';
import { percent } from '@/lib/score';

type Props = { place: number; accuracy: number };

export function RankBadge({ place, accuracy }: Props) {
  return (
    <View style={styles.badge}>
      <Text style={styles.place}>#{place}</Text>
      <Text style={styles.accuracy}>{percent(accuracy)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  place: { fontWeight: '700' },
  accuracy: { opacity: 0.6 },
});
`;
  const BADGE_NOW = `import { StyleSheet, Text, View } from 'react-native';
import { percent, tierOf } from '@/lib/score';
import { Medal } from './Medal';

type Props = { place: number; accuracy: number };

export function RankBadge({ place, accuracy }: Props) {
  const tier = tierOf(place);
  return (
    <View style={[styles.badge, tier && styles[tier]]}>
      {tier ? (
        <Medal tier={tier} />
      ) : (
        <Text style={styles.place}>#{place}</Text>
      )}
      <Text style={styles.accuracy}>{percent(accuracy)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  place: { fontWeight: '700' },
  accuracy: { opacity: 0.6 },
  gold: { backgroundColor: '#f5c542' },
  silver: { backgroundColor: '#c0c6cf' },
  bronze: { backgroundColor: '#d08b5b' },
});
`;
  const BADGE_TEST = `import { render, screen } from '@testing-library/react-native';
import { RankBadge } from './RankBadge';

it('gives the winner a gold medal', () => {
  render(<RankBadge place={1} accuracy={0.9} />);
  expect(screen.getByLabelText('gold medal')).toBeTruthy();
});
`;
  const MEDAL = `import { Image } from 'react-native';

const SOURCES = {
  gold: require('../../assets/medals/gold.png'),
  silver: require('../../assets/medals/silver.png'),
  bronze: require('../../assets/medals/bronze.png'),
};

export function Medal({ tier }: { tier: keyof typeof SOURCES }) {
  return <Image source={SOURCES[tier]} accessibilityLabel={\`\${tier} medal\`} />;
}
`;
  const RANKING_SCREEN = `import { FlatList } from 'react-native';
import { RankBadge } from '@/components/RankBadge';
import { useRanking } from '@/hooks/useRanking';

export function RankingScreen() {
  const { players } = useRanking();
  return (
    <FlatList
      data={players}
      keyExtractor={(player) => player.id}
      renderItem={({ item }) => <RankBadge place={item.place} accuracy={item.accuracy} />}
    />
  );
}
`;
  const PLAY_SCREEN = `import { Text, View } from 'react-native';
import { percent } from '@/lib/score';
import { useGame } from '@/hooks/useGame';

export function PlayScreen() {
  const { question, progress } = useGame();
  return (
    <View>
      <Text>{question.text}</Text>
      <Text>{percent(progress)} done</Text>
    </View>
  );
}
`;
  const SCORING_HEAD = `import type { Answer } from '../models/answer.model';

/** Points for one correct answer. */
export const CORRECT = 10;

export function scoreOf(answers: Answer[]): number {
  return answers.filter((answer) => answer.correct).length * CORRECT;
}
`;
  const SCORING_NOW = `import type { Answer } from '../models/answer.model';

/** Points for one correct answer. */
export const CORRECT = 10;
/** Extra points for each answer in a streak, up to MAX_STREAK answers. */
export const STREAK_BONUS = 2;
export const MAX_STREAK = 5;

export function scoreOf(answers: Answer[]): number {
  let streak = 0;
  return answers.reduce((total, answer) => {
    streak = answer.correct ? streak + 1 : 0;
    if (!answer.correct) return total;
    return total + CORRECT + Math.min(streak, MAX_STREAK) * STREAK_BONUS;
  }, 0);
}
`;
  const RANKING_HEAD = `import type { Player } from '../models/user.model';

/** Players by score, best first, each with a place. */
export function rank(players: Player[]) {
  return [...players]
    .sort((a, b) => b.score - a.score)
    .map((player, index) => ({ ...player, place: index + 1 }));
}
`;
  const RANKING_NOW = `import type { Player } from '../models/user.model';

/** Players by score, best first, each with a place; a tie shares one. */
export function rank(players: Player[]) {
  const sorted = [...players].sort((a, b) => b.score - a.score);
  return sorted.map((player) => ({
    ...player,
    place: sorted.findIndex((other) => other.score === player.score) + 1,
  }));
}
`;
  const SHARE_HEAD = `import { shareLink } from './share-link';

export function ShareCard({ score, quizId }: { score: number; quizId: string }) {
  return (
    <div className="share-card">
      <p>I scored {score} on Quizei!</p>
      <a href={shareLink(quizId)}>Play the same quiz</a>
    </div>
  );
}
`;
  const SHARE_NOW = SHARE_HEAD.replace("from './share-link';", "from './share-link';\nimport { CopyButton } from '@/components/CopyButton';").replace(
    '</a>\n',
    '</a>\n      <CopyButton text={shareLink(quizId)} />\n',
  );

  const FILES = {
    'quizei-app': {
      'src/lib/score.ts': [SCORE_HEAD, SCORE_NOW],
      'src/components/RankBadge.tsx': [BADGE_HEAD, BADGE_NOW],
      'src/components/RankBadge.test.tsx': [null, BADGE_TEST],
      'src/components/Medal.tsx': MEDAL,
      'src/screens/RankingScreen.tsx': RANKING_SCREEN,
      'src/screens/PlayScreen.tsx': PLAY_SCREEN,
      'src/hooks/useRanking.ts': "import { useQuery } from '@tanstack/react-query';\nimport { api } from '@/api/client';\n\nexport const useRanking = () => useQuery({ queryKey: ['ranking'], queryFn: api.ranking }).data ?? { players: [] };\n",
      'src/hooks/useGame.ts': "export { useGame } from '@/store/game';\n",
      'src/api/client.ts': "export const api = {\n  ranking: () => fetch('/api/ranking').then((response) => response.json()),\n};\n",
      'src/api/models.ts': 'export interface Player {\n  id: string;\n  name: string;\n  score: number;\n  place: number;\n  accuracy: number;\n}\n',
      'assets/medals/gold.png': '',
      'assets/medals/silver.png': '',
      'assets/medals/bronze.png': '',
      'app.json': '{\n  "expo": { "name": "Quizei" }\n}\n',
      'package.json': '{\n  "name": "quizei-app",\n  "private": true\n}\n',
      'tsconfig.json': '{\n  "extends": "expo/tsconfig.base",\n  "compilerOptions": { "paths": { "@/*": ["./src/*"] } }\n}\n',
      'README.md': '# quizei-app\n\nThe Quizei app for iOS and Android.\n',
    },
    'quizei-backend': {
      // As they are before a pull: the change to them is in the incoming commits.
      'src/services/scoring.ts': SCORING_HEAD,
      'src/routes/ranking.ts': RANKING_HEAD,
      'src/models/user.model.ts': 'export interface Player {\n  id: string;\n  score: number;\n}\n',
      'src/models/answer.model.ts': 'export interface Answer {\n  questionId: string;\n  correct: boolean;\n}\n',
      'src/server.ts': "import Fastify from 'fastify';\n\nconst app = Fastify();\nawait app.listen({ port: 4000 });\n",
      'prisma/schema.prisma': 'model Player {\n  id    String @id\n  score Int\n}\n',
      'package.json': '{\n  "name": "quizei-backend"\n}\n',
    },
    'quizei-admin': {
      'src/pages/Users.tsx': 'export function Users() {\n  return <UserTable />;\n}\n',
      'src/pages/Questions.tsx': 'export function Questions() {\n  return <QuestionImport />;\n}\n',
      'src/components/UserTable.tsx': 'export function UserTable() {\n  return <table />;\n}\n',
      'package.json': '{\n  "name": "quizei-admin"\n}\n',
    },
    'quizei-frontend': {
      'src/modules/share/share-card.tsx': [SHARE_HEAD, SHARE_NOW],
      'src/modules/share/share-link.ts': "export const shareLink = (quizId: string) => `https://quizei.com/play/${quizId}`;\n",
      'src/components/CopyButton.tsx': "export function CopyButton({ text }: { text: string }) {\n  return <button onClick={() => navigator.clipboard.writeText(text)}>Copy</button>;\n}\n",
      'src/app/page.tsx': 'export default function Home() {\n  return <h1>Quizei</h1>;\n}\n',
      'package.json': '{\n  "name": "quizei-frontend"\n}\n',
    },
    'quizei-marketing': {
      'src/pages/index.astro': '<h1>Quizei</h1>\n',
      'src/pages/press.astro': '<h1>Press</h1>\n',
      'astro.config.mjs': "import { defineConfig } from 'astro/config';\n\nexport default defineConfig({});\n",
      'package.json': '{\n  "name": "quizei-marketing"\n}\n',
    },
  };
  const IGNORED = {
    'quizei-app': ['node_modules', '.expo', 'ios', 'android'],
    'quizei-backend': ['node_modules', 'dist'],
    'quizei-admin': ['node_modules', 'dist'],
    'quizei-frontend': ['node_modules', '.next'],
    'quizei-marketing': ['node_modules', 'dist'],
  };
  const textOf = (repo, path, version) => {
    const file = FILES[repo]?.[path];
    if (file === undefined) return null;
    return Array.isArray(file) ? file[version === 'head' ? 0 : 1] : file;
  };
  const repoName = (repoPath) => repoPath.slice(repoPath.lastIndexOf('/') + 1);

  // ── Diffs: a line diff with three lines of context ──────────────────────────────────────────────────
  function makeDiff(before, after) {
    const a = before === null ? [] : before.replace(/\n$/, '').split('\n');
    const b = after === null ? [] : after.replace(/\n$/, '').split('\n');
    const n = a.length;
    const m = b.length;
    const lcs = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    const ops = [];
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) ops.push({ kind: 'context', oldNo: ++i, newNo: ++j, text: a[i - 1] });
      else if (j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j])) ops.push({ kind: 'add', newNo: ++j, text: b[j - 1] });
      else ops.push({ kind: 'del', oldNo: ++i, text: a[i - 1] });
    }
    const hunks = [];
    let current = null;
    ops.forEach((op, index) => {
      const near = ops.slice(Math.max(0, index - 3), index + 4).some((other) => other.kind !== 'context');
      if (!near) {
        current = null;
        return;
      }
      if (!current) {
        current = { lines: [] };
        hunks.push(current);
      }
      current.lines.push(op);
    });
    for (const hunk of hunks) {
      const first = hunk.lines[0];
      const oldStart = first.oldNo ?? hunk.lines.find((line) => line.oldNo)?.oldNo ?? 0;
      const newStart = first.newNo ?? hunk.lines.find((line) => line.newNo)?.newNo ?? 0;
      const oldCount = hunk.lines.filter((line) => line.kind !== 'add').length;
      const newCount = hunk.lines.filter((line) => line.kind !== 'del').length;
      hunk.header = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`;
    }
    return { hunks, added: ops.filter((op) => op.kind === 'add').length, removed: ops.filter((op) => op.kind === 'del').length, binary: false };
  }

  // ── Repositories ─────────────────────────────────────────────────────────────────────────────────
  const change = (path, x, y, kind = 'changed') => ({ path, origPath: null, x, y, kind });
  const status = (head, over = {}) => ({ head, headOid: 'a'.repeat(40), detached: false, unborn: false, upstream: `origin/${head}`, ahead: 0, behind: 0, stashes: 0, files: [], ...over });
  const repo = (name, st, over = {}) => ({ name, path: at(name), status: st, error: null, busy: null, claude: 0, hasRemote: true, ...over });
  const repos = [
    repo('quizei-app', status('feat/rank-badge', {
      ahead: 1,
      stashes: 2,
      files: [change('src/lib/score.ts', 'M', '.'), change('src/components/RankBadge.tsx', '.', 'M'), change('src/components/RankBadge.test.tsx', '?', '?', 'untracked')],
    }), { claude: 1 }),
    repo('quizei-backend', status('main', { behind: 3 })),
    repo('quizei-admin', status('main')),
    repo('quizei-frontend', status('feat/share-card', { ahead: 2, files: [change('src/modules/share/share-card.tsx', '.', 'M')] })),
    repo('quizei-marketing', status('feat/press-page', { upstream: null, ahead: null, behind: null })),
  ];
  const workspace = { dir, repos, ignored: 0, rootSessions: 0, refreshedAt: now };

  // ── Commits ──────────────────────────────────────────────────────────────────────────────────────
  let serial = 0;
  const COMMITS = {};
  const commit = (repoNameValue, subject, who, ago, over = {}) => {
    serial++;
    const oid = (serial.toString(16) + 'c0ffee42').padEnd(40, '7');
    const [authorName, authorEmail] = people[who];
    const summary = { oid, short: oid.slice(0, 7), subject, authorName, authorEmail, date: now - ago, parents: 1, tags: [], ...over };
    COMMITS[oid] = { repo: repoNameValue, summary, body: over.body ?? '', files: over.files ?? [] };
    return summary;
  };
  const fileChange = (path, before, after, letter = 'M') => ({ path, origPath: null, letter, diff: makeDiff(before, after) });

  const incomingBackend = [
    commit('quizei-backend', 'Merge pull request #212 from mert/streak-bonus', 'mert', 18 * M, {
      parents: 2,
      body: 'A bonus for answer streaks, and a tie shares its place in the ranking.',
      files: [fileChange('src/services/scoring.ts', SCORING_HEAD, SCORING_NOW), fileChange('src/routes/ranking.ts', RANKING_HEAD, RANKING_NOW)],
    }),
    commit('quizei-backend', 'feat(scoring): a bonus for answer streaks', 'mert', 3 * H, { files: [fileChange('src/services/scoring.ts', SCORING_HEAD, SCORING_NOW)] }),
    commit('quizei-backend', 'fix(ranking): a tie shares its place', 'ece', 5 * H, { files: [fileChange('src/routes/ranking.ts', RANKING_HEAD, RANKING_NOW)] }),
  ];
  const unpushedApp = [commit('quizei-app', 'test(score): cover hints and the percent', 'you', 40 * M, { files: [fileChange('src/lib/score.test.ts', null, "it('never goes below zero', () => {});\n", 'A')] })];
  const unpushedFrontend = [
    commit('quizei-frontend', 'feat(share): a share card for results', 'you', 2 * H, { files: [fileChange('src/modules/share/share-card.tsx', null, SHARE_HEAD, 'A')] }),
    commit('quizei-frontend', 'feat(share): copy the link in one tap', 'you', 2.5 * H),
  ];
  const LOGS = {
    'quizei-app': [
      ...unpushedApp,
      commit('quizei-app', 'feat(results): show accuracy as a percent', 'deniz', 2 * D, {
        body: 'The results screen shows how many answers were right, as a percent.',
        files: [fileChange('src/lib/score.ts', SCORE_V1, SCORE_HEAD)],
      }),
      commit('quizei-app', '2.3.0', 'deniz', 2 * D + 2 * H, { tags: ['v2.3.0'] }),
      commit('quizei-app', 'feat(play): a hint costs 5 points', 'ece', 3 * D),
      commit('quizei-app', 'feat(play): points for each correct answer', 'deniz', 5 * D),
    ],
    'quizei-backend': [
      commit('quizei-backend', '2.4.0', 'mert', 1 * D, { tags: ['v2.4.0'] }),
      commit('quizei-backend', 'feat(questions): search questions by topic', 'mert', 1 * D + 3 * H),
      commit('quizei-backend', 'fix(auth): refresh tokens a minute early', 'ece', 4 * D),
    ],
    'quizei-admin': [
      commit('quizei-admin', 'feat(users): filter the users table by country', 'ece', 30 * M),
      commit('quizei-admin', 'Merge pull request #48 from ece/question-import', 'ece', 1 * D, { parents: 2 }),
      commit('quizei-admin', 'feat(questions): import questions from a CSV', 'ece', 1 * D + 2 * H),
    ],
    'quizei-frontend': [...unpushedFrontend, commit('quizei-frontend', 'fix(results): round the accuracy like the app', 'deniz', 6 * H)],
    'quizei-marketing': [commit('quizei-marketing', 'feat(press): a press page with the logo kit', 'you', 50 * M)],
  };
  const STASHES = [
    { oid: 'd'.repeat(40), index: 0, subject: 'WIP on feat/rank-badge: 3c0ffee feat(ranking): medal colors', message: null, branch: 'feat/rank-badge', baseSubject: 'feat(ranking): medal colors', date: now - 1 * D, untracked: false },
    { oid: 'e'.repeat(40), index: 1, subject: 'On main: try a bigger timer', message: 'try a bigger timer', branch: 'main', baseSubject: null, date: now - 6 * D, untracked: false },
  ];
  /** Who changed a file's lines last, for the editor: the repository's latest commit that is pushed and isn't a version. */
  const blameOf = (name) => (LOGS[name] ?? []).find((c) => c.tags.length === 0 && !unpushedOf(at(name)).includes(c)) ?? LOGS['quizei-app'][1];

  // ── Projects ─────────────────────────────────────────────────────────────────────────────────────
  const project = (id, name, color, opened, repoCount, links = [], over = {}) => ({
    id,
    dir: `${home}/code/${id}`,
    name,
    logo: { kind: 'letter', color },
    links,
    openedAt: now - opened,
    repoCount,
    repos: { order: [], ignored: [] },
    snippets: [],
    logoUrl: null,
    exists: true,
    open: false,
    elsewhere: false,
    ...over,
  });
  const snippets = [
    { id: 's1', name: 'Install everything', group: '', where: '', command: 'for repo in quizei-*; do (cd "$repo" && npm install); done', ask: false },
    { id: 's2', name: 'App: start Expo', group: 'Dev', where: 'quizei-app', command: 'npx expo start --clear', ask: false },
    { id: 's3', name: 'Web: dev server', group: 'Dev', where: 'quizei-frontend', command: 'npm run dev', ask: false },
    { id: 's4', name: 'Backend: dev server', group: 'Dev', where: 'quizei-backend', command: 'npm run dev', ask: false },
    { id: 's5', name: 'Migrate', group: 'Database', where: 'quizei-backend', command: 'npx prisma migrate dev', ask: false },
    { id: 's6', name: 'Seed test data', group: 'Database', where: 'quizei-backend', command: 'npm run db:seed -- --users 50', ask: false },
    { id: 's7', name: 'Deploy marketing site', group: 'Release', where: 'quizei-marketing', command: 'npm run build && npx wrangler pages deploy dist', ask: true },
  ];
  const projects = [
    project('quizei', 'Quizei', 'purple', 0, 5, [{ url: 'https://quizei.com/', label: '' }, { url: 'https://quizei.com/admin', label: 'Admin' }], { dir, snippets, open: true }),
    // Open in another window: its card says so.
    project('atlas', 'Atlas', 'blue', 1 * D, 3, [{ url: 'https://atlas.example/', label: '' }], { elsewhere: true }),
    project('lumen', 'Lumen', 'orange', 3 * D, 2, [{ url: 'https://lumen.example/', label: '' }]),
    project('fieldnotes', 'Field Notes', 'green', 8 * D, 1),
    project('kite', 'Kite', 'cyan', 20 * D, 4, [{ url: 'https://kite.example/', label: '' }]),
    project('harbor', 'Harbor', 'gray', 45 * D, 2, [{ url: 'https://harbor.example/', label: '' }]),
  ];

  // ── Claude summaries (edi writes them in Turkish; a commit message follows the repository) ─────────
  const changed = repos[0].status.files.map((file) => makeDiff(textOf('quizei-app', file.path, 'head'), textOf('quizei-app', file.path, 'now')));
  const changedLines = changed.reduce((sum, diff) => sum + diff.added + diff.removed, 0);
  const SUMMARIES = {
    incoming: { about: '3 commits', text: "- **Seri bonusu:** Üst üste doğru cevaplar artık soru başına 2 puan ek getiriyor, en fazla 5 seriye kadar (`STREAK_BONUS`).\n- **Sıralama:** Aynı puanı alan oyuncular artık aynı sırayı paylaşıyor.\n- Mert'in #212 numaralı PR'ı bu ikisini `main`'e birleştiriyor; çektikten sonra çalıştırman gereken bir migrasyon yok." },
    changes: { about: `3 files, ${changedLines} lines`, text: '- **Madalya:** `RankBadge` ilk üç oyuncuya altın, gümüş ve bronz madalya gösteriyor; diğerlerinde sıra numarası kalıyor.\n- `score.ts`’e sıradan madalyayı bulan `tierOf` yardımcısı eklendi.\n- Yeni bir test, birinciye altın madalya verildiğini kontrol ediyor.' },
    message: { about: `3 files, ${changedLines} lines`, text: 'feat(ranking): medals for the top three\n\nRankBadge shows a gold, silver or bronze\nmedal in place of the number.\nscore.ts gets a tierOf() helper.' },
    unpushed: { about: '1 commit', text: '- **Testler:** Puan hesabı için testler eklendi; ipucu cezasının puanı sıfırın altına düşürmediği ve yüzdenin yuvarlandığı kontrol ediliyor.' },
    stash: { about: '1 file', text: 'Madalya rengi denemesi: rozetin arka planı renkli, kenarlık henüz son hâlinde değil' },
    commit: { about: '2 commits, 2 files', text: 'Bu birleştirme, Mert’in seri bonusunu ve Ece’nin sıralama düzeltmesini `main`’e getiriyor. Üst üste doğru cevaplar artık soru başına 2 puan ek getiriyor, en fazla 5 seriye kadar; aynı puanı alan oyuncular da artık aynı sırayı paylaşıyor.\n\n**Dikkat:** Uygulama sıra numarasını kendisi sayıyorsa, eşit puanlarda aynı numarayı göstermek için `place` alanını kullanmalı.' },
    day: { about: '6 commits in 4 repositories', text: '- **quizei-app:** Puan hesabı için testler eklendi, henüz gönderilmedi.\n- **quizei-frontend:** Sonuçlar için bir paylaşım kartı geldi, bağlantı tek dokunuşla kopyalanıyor; ikisi henüz gönderilmedi. Doğruluk oranı artık uygulamadaki gibi yuvarlanıyor.\n- **quizei-admin:** Kullanıcılar tablosu ülkeye göre süzülebiliyor.\n- **quizei-marketing:** Logo kitiyle bir basın sayfası eklendi.' },
  };

  // ── Go to: where ⌘-click on an import goes ───────────────────────────────────────────────────────
  const lineOf = (text, part) => text.split('\n').findIndex((line) => line.includes(part)) + 1;
  const DEFINITIONS = {
    '@/lib/score|tierOf': { path: 'src/lib/score.ts', line: lineOf(SCORE_NOW, 'function tierOf'), column: 17, length: 6 },
    '@/lib/score|percent': { path: 'src/lib/score.ts', line: lineOf(SCORE_NOW, 'function percent'), column: 17, length: 7 },
    '@/lib/score|null': { path: 'src/lib/score.ts', line: 1, column: 1, length: 0 },
    './Medal|Medal': { path: 'src/components/Medal.tsx', line: lineOf(MEDAL, 'function Medal'), column: 17, length: 5 },
    '@/components/RankBadge|RankBadge': { path: 'src/components/RankBadge.tsx', line: lineOf(BADGE_NOW, 'function RankBadge'), column: 17, length: 9 },
    '@/hooks/useRanking|useRanking': { path: 'src/hooks/useRanking.ts', line: 4, column: 14, length: 10 },
  };

  // ── The bridge ───────────────────────────────────────────────────────────────────────────────────
  const handlers = {};
  let ptyId = 0;
  // What a scene asks for before the page loads: the Projects screen (`closed`), panel widths, the diff layout.
  const demo = { handlers, summaryDelay: 700, terminals: [], ...(window.__demoFlags ?? {}) };
  window.__demo = demo;
  demo.emit = (channel, ...args) => handlers[channel]?.(...args);

  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const unpushedOf = (repoPath) => ({ 'quizei-app': unpushedApp, 'quizei-frontend': unpushedFrontend })[repoName(repoPath)] ?? [];
  const files = (repoPath) => Object.keys(FILES[repoName(repoPath)] ?? {});
  const bridge = {
    getState: async () => ({
      home,
      workspace: demo.closed ? { dir: null, repos: [], ignored: 0, rootSessions: 0, refreshedAt: now } : workspace,
      projects: demo.closed ? projects.map((p) => ({ ...p, open: false })) : projects,
      draft: null,
      layout: { left: demo.left ?? 470, right: demo.right ?? 440, diffMode: demo.diffMode ?? 'split', historyLayout: 'timeline', terminals: 'left' },
    }),
    on: (channel, handler) => {
      handlers[channel] = handler;
      return () => undefined;
    },
    claudeUsage: async () => ({ fiveHour: { percent: 34, resetsAt: now + 2 * H + 10 * M }, week: { percent: 41, resetsAt: now + 3 * D + 4 * H }, updatedAt: now - 2 * M }),
    setLayout: () => undefined,
    setUnsaved: () => undefined,
    stopSearch: () => undefined,
    cancelSummary: () => undefined,
    pty: {
      create: async (opts) => {
        const id = ++ptyId;
        demo.terminals.push({ id, ...opts });
        return { id, title: 'zsh' };
      },
      write: () => undefined,
      resize: () => undefined,
      close: () => undefined,
    },
    incoming: async (repoPath) => ({ ok: true, commits: repoName(repoPath) === 'quizei-backend' ? incomingBackend : [] }),
    unpushed: async (repoPath) => ({ ok: true, commits: unpushedOf(repoPath), canUndo: true }),
    stashes: async (repoPath) => ({ ok: true, stashes: repoName(repoPath) === 'quizei-app' ? STASHES : [] }),
    stash: async (_repoPath, oid) => {
      const entry = STASHES.find((stash) => stash.oid === oid) ?? STASHES[0];
      const file = fileChange('src/components/RankBadge.tsx', BADGE_HEAD, BADGE_HEAD.replace('  place: {', "  badge: { backgroundColor: '#f5c542' },\n  place: {"));
      return { ok: true, stash: { entry, short: entry.oid.slice(0, 7), files: [file], added: file.diff.added, removed: file.diff.removed, tooLarge: false } };
    },
    branches: async () => ({
      ok: true,
      current: 'feat/rank-badge',
      branches: [{ name: 'feat/rank-badge', ahead: 1, behind: 0, updatedAt: now - 40 * M }, { name: 'main', ahead: 0, behind: 0, updatedAt: now - 2 * D }, { name: 'feat/daily-challenge', ahead: 3, behind: 1, updatedAt: now - 4 * D }],
      // Pushed by Claude Code on the web, and a release branch nobody has here yet.
      remote: [
        ['claude/streak-badge-k3x9p', 6 * M],
        ['claude/fix-timer-pause-2m7qd', 1 * H],
        ['claude/ranking-cache-8hw2c', 5 * H],
        ['release/2.3', 9 * D],
      ].map(([name, ago]) => ({ ref: `origin/${name}`, remote: 'origin', name, updatedAt: now - ago })),
    }),
    diff: async (repoPath, path) => {
      const name = repoName(repoPath);
      const st = repos.find((r) => r.name === name)?.status;
      const file = st?.files.find((f) => f.path === path);
      if (!file) return { ok: false, error: 'File is not in the list of changes' };
      return { ok: true, diff: makeDiff(textOf(name, path, 'head'), textOf(name, path, 'now')), file };
    },
    readFile: async (repoPath, path) => {
      const text = textOf(repoName(repoPath), path, 'now');
      if (text !== null) return { ok: true, kind: 'text', text, size: text.length };
      if (path.endsWith('index.d.ts')) return { ok: true, kind: 'text', text: 'export {};\n', size: 11 };
      return { ok: false, error: 'File not found' };
    },
    headText: async (repoPath, path) => ({ ok: true, text: textOf(repoName(repoPath), path, 'head') }),
    blame: async (repoPath, path, text) => {
      const head = (textOf(repoName(repoPath), path, 'head') ?? '').split('\n');
      const blameCommit = blameOf(repoName(repoPath));
      const lines = text.split('\n').map((line) => (head.includes(line) ? blameCommit.oid : null));
      return { ok: true, lines, commits: { [blameCommit.oid]: { authorName: blameCommit.authorName, authorEmail: blameCommit.authorEmail, date: blameCommit.date, summary: blameCommit.subject } } };
    },
    mediaSize: async () => null,
    listFiles: async (repoPath) => ({ ok: true, files: files(repoPath).sort(), ignored: IGNORED[repoName(repoPath)] ?? [], dirs: [] }),
    listDir: async () => ({ ok: true, entries: [], more: 0 }),
    searchText: async (repoPath, query) => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      let source = query.regex ? query.pattern : escape(query.pattern);
      if (query.wholeWord) source = `\\b(?:${source})\\b`;
      const pattern = new RegExp(source, query.matchCase ? 'g' : 'gi');
      const found = [];
      let count = 0;
      for (const path of files(repoPath)) {
        const text = textOf(repoName(repoPath), path, 'now');
        if (text === null) continue;
        const lines = [];
        text.split('\n').forEach((line, index) => {
          const ranges = [];
          pattern.lastIndex = 0;
          let match;
          while ((match = pattern.exec(line))) {
            if (!match[0]) {
              pattern.lastIndex++;
              continue;
            }
            ranges.push([match.index, match.index + match[0].length]);
          }
          if (ranges.length > 0) {
            lines.push({ line: index + 1, text: line, from: 0, cut: false, ranges, count: ranges.length });
            count += ranges.length;
          }
        });
        if (lines.length > 0) found.push({ path, stamp: 'f'.repeat(40), lines });
      }
      return { ok: true, files: found, count, truncated: false };
    },
    log: async (repoPath) => {
      const commits = LOGS[repoName(repoPath)] ?? [];
      const unpushed = unpushedOf(repoPath).map((c) => c.oid);
      return { ok: true, commits, hasMore: false, unpushed, upstream: repoName(repoPath) === 'quizei-marketing' ? null : 'origin/main', userEmail: people.you[1] };
    },
    commit: async (_repoPath, oid) => {
      const found = COMMITS[oid];
      if (!found) return { ok: false, error: 'Commit not found' };
      const { summary, body, files: changed } = found;
      const added = changed.reduce((sum, file) => sum + file.diff.added, 0);
      const removed = changed.reduce((sum, file) => sum + file.diff.removed, 0);
      return { ok: true, webUrl: `https://github.com/quizei/${found.repo}/commit/${oid}`, commit: { ...summary, tooLarge: false, body, files: changed, added, removed } };
    },
    fileHistory: async () => {
      const entries = [LOGS['quizei-app'][1], LOGS['quizei-app'][3], LOGS['quizei-app'][4]].map((c, index) => ({ commit: c, path: 'src/lib/score.ts', origPath: null, added: 4 - index, removed: index, binary: false }));
      return { ok: true, entries, hasMore: false };
    },
    fileChange: async () => ({ ok: true, diff: makeDiff(SCORE_V1, SCORE_HEAD) }),
    summarize: async (_id, request) => {
      await new Promise((resolve) => setTimeout(resolve, demo.summaryDelay));
      return { ok: true, at: Date.now(), ...SUMMARIES[request.kind] };
    },
    findDefinition: async (_repoPath, _from, query) => {
      const found = DEFINITIONS[`${query.specifier}|${query.name}`];
      return found ? { ok: true, exact: true, ...found } : { ok: false, error: 'Not found' };
    },
    openUrl: async () => ({ ok: true }),
  };
  window.edi = new Proxy(bridge, { get: (target, key) => (key in target ? target[key] : async () => ({ ok: false, error: 'Not in the demo' })) });
})();
