const vscode = require('vscode');
const { parse } = require('@babel/parser');

const languages = ['javascript', 'javascriptreact'];
const selector = languages.map((language) => ({ language, scheme: 'file' }));

async function formatDocument(document, token) {
  const prettier = require('prettier');
  const filepath = document.uri.fsPath;
  const source = document.getText();
  const version = document.version;
  const options = await prettier.resolveConfig(filepath, { editorconfig: true });
  if (token.isCancellationRequested) return [];
  const formatted = await prettier.format(source, { parser: 'babel', ...options, filepath });
  if (token.isCancellationRequested || document.version !== version || formatted === source) return [];
  return [vscode.TextEdit.replace(new vscode.Range(document.positionAt(0), document.positionAt(source.length)), formatted)];
}

function registerEditing(context) {
  const diagnostics = vscode.languages.createDiagnosticCollection('ReactBench');
  const pending = new Map();
  function cancel(document) {
    clearTimeout(pending.get(document.uri.toString()));
    pending.delete(document.uri.toString());
  }
  function schedule(document) {
    if (document.uri.scheme !== 'file' || !languages.includes(document.languageId)) return;
    cancel(document);
    pending.set(document.uri.toString(), setTimeout(() => {
      pending.delete(document.uri.toString());
      try {
        parse(document.getText(), { sourceType: 'unambiguous', plugins: ['jsx'] });
        diagnostics.delete(document.uri);
      } catch (error) {
        if (!(error instanceof SyntaxError) || !Number.isInteger(error.pos)) return;
        const start = document.positionAt(error.pos);
        const end = document.positionAt(error.pos + 1);
        const issue = new vscode.Diagnostic(new vscode.Range(start, end), error.message);
        issue.source = 'ReactBench';
        diagnostics.set(document.uri, [issue]);
      }
    }, 250));
  }
  context.subscriptions.push(
    diagnostics,
    { dispose() { for (const timer of pending.values()) clearTimeout(timer); } },
    vscode.workspace.onDidOpenTextDocument(schedule),
    vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length) schedule(document);
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      cancel(document);
      diagnostics.delete(document.uri);
    }),
    vscode.languages.registerDocumentFormattingEditProvider(selector, {
      provideDocumentFormattingEdits: (document, _options, token) => formatDocument(document, token)
    }),
    vscode.commands.registerCommand('reactbench.projectStatus', async () => {
      const files = await vscode.workspace.findFiles(
        '**/{webpack.config.*,webpack.*.js,babel.config.*,.babelrc,.babelrc.*,jsconfig.json}',
        '**/{node_modules,dist,build}/**',
        100
      );
      const items = files.map((uri) => ({ label: vscode.workspace.asRelativePath(uri), uri }));
      if (!items.length) return vscode.window.showInformationMessage('ReactBench: Yapılandırma dosyası bulunamadı.');
      const item = await vscode.window.showQuickPick(items, { placeHolder: 'Proje yapılandırma dosyası seç' });
      if (item) await vscode.window.showTextDocument(item.uri);
    })
  );
  for (const document of vscode.workspace.textDocuments) schedule(document);
}

module.exports = { registerEditing, formatDocument };
