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
  mkdirSync(join(workspace, 'src'), { recursive: true });
  mkdirSync(join(workspace, '.vscode'));
  writeFileSync(join(workspace, 'src', 'CreditForm.js'), 'export function CreditForm(){return <div/>}');
  writeFileSync(join(workspace, 'Page.jsx'), 'export const page = <Credit disabled>Content</Credit>;');
  writeFileSync(join(workspace, '.prettierrc.json'), JSON.stringify({ semi: false }));
  writeFileSync(join(workspace, '.vscode', 'settings.json'), JSON.stringify({
    'reactbench.aliases': { '@ui': 'src' }
  }));
  const run = spawnSync(executable, [
    '--new-window', '--skip-welcome', '--skip-release-notes',
    '--user-data-dir=' + join(root, 'profile'),
    '--extensions-dir=' + join(root, 'extensions'),
    '--extensionDevelopmentPath=' + (env.REACTBENCH_EXTENSION_PATH || resolve(__dirname, '..')),
    '--extensionTestsPath=' + join(__dirname, 'vscode-suite.cjs'),
    workspace
  ], { stdio: 'inherit', env, timeout: 60_000 });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`VS Code exited with status ${run.status} and signal ${run.signal}`);
  console.log(readFileSync(marker, 'utf8'));
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
