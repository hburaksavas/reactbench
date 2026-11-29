const { spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const root = mkdtempSync(join(tmpdir(), 'reactbench-vscode-'));
try {
  const marker = join(root, 'passed.txt');
  const executable = process.env.VSCODE_EXECUTABLE
    || (process.platform === 'win32' ? 'C:\\Program Files\\Microsoft VS Code\\Code.exe' : 'code');
  const env = { ...process.env, REACTBENCH_TEST_RESULT: marker };
  delete env.ELECTRON_RUN_AS_NODE;
  const workspace = join(root, 'workspace');
  const extra = join(root, 'extra');
  const workspaceFile = join(root, 'fixture.code-workspace');
  mkdirSync(extra);
  writeFileSync(workspaceFile, JSON.stringify({ folders: [{ path: workspace }, { path: extra }] }));
  mkdirSync(join(workspace, 'src'), { recursive: true });
  mkdirSync(join(workspace, '.vscode'));
  writeFileSync(join(workspace, 'src', 'CreditForm.js'), 'export function CreditForm(){return <div/>}');
  writeFileSync(join(workspace, 'src', 'Profile.jsx'), 'export function Profile({ title, tone }) { return <h1>{title}</h1>; }');
  writeFileSync(join(workspace, 'src', 'widgets.js'), 'export * from "./Profile";');
  writeFileSync(join(workspace, 'src', 'index.js'), 'export * from "./widgets";');
  writeFileSync(join(workspace, 'Quick.jsx'), 'export const page = <Profile />;');
  writeFileSync(join(workspace, 'Usage.jsx'), 'import { Profile as Card } from "@ui";\nexport const page = <Card title="Hi" to />;');
  writeFileSync(join(workspace, 'src', 'Other.jsx'), 'export function Profile() { return <aside />; }');
  writeFileSync(join(workspace, 'OtherUsage.jsx'), 'import { Profile as Card } from "./src/Other";\nexport const page = <Card />;');
  writeFileSync(join(workspace, 'Extract.jsx'), '"use client";\nexport function Page({ user }) { return <section>{user.name}</section>; }');
  writeFileSync(join(workspace, 'Page.jsx'), 'export const page = <Credit disabled>Content</Credit>;');
  mkdirSync(join(workspace, 'admin'));
  for (const folder of [join(workspace, 'src'), join(workspace, 'admin'), extra]) {
    writeFileSync(join(folder, 'SharedControl.jsx'), 'export const SharedControl = () => <button />;');
  }
  writeFileSync(join(workspace, 'SharedPage.jsx'), 'export const page = <Shared />;');
  writeFileSync(join(workspace, 'admin', 'Views.jsx'), [
    'const Control = () => <button />;',
    'export { Control as AdminControl };',
    'export default Control;'
  ].join('\n'));
  writeFileSync(join(workspace, 'admin', 'index.js'), [
    'export { default as Button, AdminControl as Card } from "./Views";'
  ].join('\n'));
  writeFileSync(join(workspace, 'jsconfig.json'), JSON.stringify({
    compilerOptions: { baseUrl: '.', paths: { '@admin': ['admin/index.js'], '@views/*': ['admin/*'] } }
  }));
  writeFileSync(join(workspace, 'Dashboard.jsx'), [
    'import { Card } from "@admin";',
    'const Button = 1;',
    'export const dashboard = <But disabled>OK</But>;'
  ].join('\n'));
  writeFileSync(join(workspace, '.prettierrc.json'), JSON.stringify({ semi: false }));
  writeFileSync(join(workspace, '.vscode', 'settings.json'), JSON.stringify({
    'reactbench.aliases': { '@ui': 'src' },
    'reactbench.preferredEntrypoints': ['@ui']
  }));
  const run = spawnSync(executable, [
    '--new-window', '--skip-welcome', '--skip-release-notes',
    '--user-data-dir=' + join(root, 'profile'),
    '--extensions-dir=' + join(root, 'extensions'),
    '--extensionDevelopmentPath=' + (env.REACTBENCH_EXTENSION_PATH || resolve(__dirname, '..')),
    '--extensionTestsPath=' + join(__dirname, 'vscode-suite.cjs'),
    workspaceFile
  ], { stdio: 'inherit', env, timeout: 60_000 });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`VS Code exited with status ${run.status} and signal ${run.signal}`);
  console.log(readFileSync(marker, 'utf8'));
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
