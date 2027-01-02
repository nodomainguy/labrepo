const PYODIDE_CDN = 'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/';
const SQLJS_CDN = 'https://cdn.jsdelivr.net/npm/sql.js@1.13.0/dist/';

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const SHARED_BRIDGE_JS = `
  const MAX_ITEMS = 500;
  const MAX_BYTES = 262144;
  let itemCount = 0;
  let byteCount = 0;
  let truncated = false;

  function safeFormat(arg) {
    if (typeof arg === 'string') return arg;
    if (typeof arg === 'number' || typeof arg === 'boolean' || arg === null || arg === undefined) {
      return String(arg);
    }
    if (arg instanceof Error) {
      return arg.stack || (arg.name + ': ' + arg.message);
    }
    try {
      const seen = new WeakSet();
      return JSON.stringify(arg, (_k, v) => {
        if (typeof v === 'bigint') return v.toString() + 'n';
        if (typeof v === 'object' && v !== null) {
          if (seen.has(v)) return '[Circular]';
          seen.add(v);
        }
        return v;
      }, 2);
    } catch {
      return String(arg);
    }
  }

  function post(payload) {
    if (truncated && payload.type !== 'done') return;
    if (payload.type === 'log' || payload.type === 'error' || payload.type === 'image' || payload.type === 'table') {
      const approxLen = JSON.stringify(payload).length;
      if (itemCount >= MAX_ITEMS || byteCount + approxLen > MAX_BYTES) {
        truncated = true;
        window.parent.postMessage({ source: 'labrepo-sandbox', runId: RUN_ID, type: 'truncated' }, '*');
        return;
      }
      itemCount += 1;
      byteCount += approxLen;
    }
    window.parent.postMessage({ source: 'labrepo-sandbox', runId: RUN_ID, ...payload }, '*');
  }

  const origConsole = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
    table: console.table ? console.table.bind(console) : console.log.bind(console),
  };

  for (const level of ['log', 'info', 'warn', 'error']) {
    console[level] = (...args) => {
      post({ type: 'log', level, text: args.map(safeFormat).join(' ') });
    };
  }
  console.table = (data) => {
    if (Array.isArray(data) && data.length > 0 && typeof data[0] === 'object' && data[0] !== null) {
      const columns = Array.from(new Set(data.flatMap((row) => Object.keys(row || {}))));
      const values = data.slice(0, 100).map((row) => columns.map((c) => safeFormat(row?.[c])));
      post({ type: 'table', columns, values });
    } else {
      post({ type: 'log', level: 'log', text: safeFormat(data) });
    }
  };

  window.addEventListener('error', (event) => {
    post({ type: 'log', level: 'error', text: event.message || String(event.error || 'Runtime error') });
  });
  window.addEventListener('unhandledrejection', (event) => {
    post({ type: 'log', level: 'error', text: 'Unhandled rejection: ' + safeFormat(event.reason) });
  });
`;

export function buildJsSandboxSrcdoc(params: { runId: string; code: string }): string {
  const runIdJson = safeJsonForScript(params.runId);
  const codeJson = safeJsonForScript(params.code);

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; connect-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; frame-src 'none';" />
</head>
<body>
<script>
const RUN_ID = ${runIdJson};
const USER_CODE = ${codeJson};
${SHARED_BRIDGE_JS}
(async () => {
  const t0 = performance.now();
  try {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const fn = new AsyncFunction(USER_CODE);
    const result = await fn();
    if (result !== undefined) {
      post({ type: 'log', level: 'info', text: '→ ' + safeFormat(result) });
    }
    post({ type: 'done', durationMs: Math.round(performance.now() - t0), ok: true });
  } catch (err) {
    post({ type: 'log', level: 'error', text: safeFormat(err) });
    post({ type: 'done', durationMs: Math.round(performance.now() - t0), ok: false });
  }
})();
</script>
</body>
</html>`;
}

export function buildHtmlSandboxSrcdoc(params: {
  runId: string;
  html: string;
  allowExternalAssets: boolean;
}): string {
  const runIdJson = safeJsonForScript(params.runId);
  const csp = params.allowExternalAssets
    ? "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; connect-src 'none'; frame-src 'none';"
    : "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none';";

  const injectedHead = `
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<script>
const RUN_ID = ${runIdJson};
${SHARED_BRIDGE_JS}
window.addEventListener('DOMContentLoaded', () => {
  post({ type: 'done', durationMs: 0, ok: true });
});
</script>`;

  if (/<head[^>]*>/i.test(params.html)) {
    return params.html.replace(/<head[^>]*>/i, (match) => `${match}${injectedHead}`);
  }
  return `<!doctype html><html><head><meta charset="utf-8" />${injectedHead}</head><body>${params.html}</body></html>`;
}

export function buildCssSandboxSrcdoc(params: { runId: string; css: string }): string {
  const safeCss = params.css.replace(/<\/style/gi, '<\\/style');
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body { font-family: system-ui, -apple-system, sans-serif; padding: 20px; margin: 0; color: #09090b; background: #fafafa; }
  .demo-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); margin-top: 16px; }
  .card { border: 1px solid #d4d4d8; padding: 14px; background: #fff; }
  button { padding: 8px 14px; border: 1px solid #09090b; background: #09090b; color: #fff; cursor: pointer; }
</style>
<style>${safeCss}</style>
</head>
<body>
  <header>
    <h1>CSS Live Preview</h1>
    <p class="subtitle">Sample elements below respond instantly to your stylesheet.</p>
  </header>
  <main class="container">
    <div class="demo-grid">
      <div class="card"><h2>Card Title</h2><p>Paragraph text inside a card container.</p><button>Action</button></div>
      <div class="card box"><h2>Secondary Box</h2><p>Links like <a href="#demo">this one</a> and <code>inline code</code>.</p><ul><li>Item One</li><li>Item Two</li></ul></div>
    </div>
  </main>
</body>
</html>`;

  return buildHtmlSandboxSrcdoc({ runId: params.runId, html, allowExternalAssets: false });
}

export function buildPythonSandboxSrcdoc(params: {
  runId: string;
  code: string;
  stdin: string;
}): string {
  const runIdJson = safeJsonForScript(params.runId);
  const codeJson = safeJsonForScript(params.code);
  const stdinJson = safeJsonForScript(params.stdin);

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: https://cdn.jsdelivr.net; connect-src https://cdn.jsdelivr.net; img-src data: blob:; style-src 'unsafe-inline'; frame-src 'none';" />
<script src="${PYODIDE_CDN}pyodide.js"></script>
</head>
<body>
<script>
const RUN_ID = ${runIdJson};
const USER_CODE = ${codeJson};
const USER_STDIN = ${stdinJson};
${SHARED_BRIDGE_JS}

(async () => {
  const t0 = performance.now();
  try {
    post({ type: 'status', text: 'Loading Python runtime (Pyodide)...' });
    const pyodide = await loadPyodide({ indexURL: ${safeJsonForScript(PYODIDE_CDN)} });

    const stdinLines = USER_STDIN.replace(/\\r\\n/g, '\\n').split('\\n');
    let stdinIdx = 0;

    pyodide.setStdout({
      batched: (msg) => post({ type: 'log', level: 'log', text: msg }),
    });
    pyodide.setStderr({
      batched: (msg) => post({ type: 'log', level: 'error', text: msg }),
    });
    pyodide.setStdin({
      stdin: () => {
        if (stdinIdx >= stdinLines.length) return undefined;
        return stdinLines[stdinIdx++] + '\\n';
      },
    });

    // Load matplotlib only if code imports it
    if (/\\b(import\\s+matplotlib|from\\s+matplotlib)/.test(USER_CODE)) {
      post({ type: 'status', text: 'Loading matplotlib...' });
      await pyodide.loadPackage(['matplotlib']);
    } else if (/\\b(import\\s+numpy|from\\s+numpy)/.test(USER_CODE)) {
      post({ type: 'status', text: 'Loading numpy...' });
      await pyodide.loadPackage(['numpy']);
    }

    post({ type: 'status', text: 'Running Python...' });
    await pyodide.runPythonAsync(USER_CODE);

    // Export any open matplotlib figures as PNG data URLs
    if (/\\b(import\\s+matplotlib|from\\s+matplotlib)/.test(USER_CODE)) {
      const plots = await pyodide.runPythonAsync(\`
import io, base64
_imgs = []
try:
    import matplotlib.pyplot as _plt
    for _num in _plt.get_fignums():
        _fig = _plt.figure(_num)
        _buf = io.BytesIO()
        _fig.savefig(_buf, format='png', bbox_inches='tight')
        _imgs.append(base64.b64encode(_buf.getvalue()).decode('ascii'))
    _plt.close('all')
except Exception:
    pass
_imgs
\`);
      if (plots && plots.toJs) {
        for (const b64 of plots.toJs()) {
          post({ type: 'image', dataUrl: 'data:image/png;base64,' + b64 });
        }
      }
    }

    post({ type: 'done', durationMs: Math.round(performance.now() - t0), ok: true });
  } catch (err) {
    post({ type: 'log', level: 'error', text: safeFormat(err) });
    post({ type: 'done', durationMs: Math.round(performance.now() - t0), ok: false });
  }
})();
</script>
</body>
</html>`;
}

export function buildSqlSandboxSrcdoc(params: { runId: string; sql: string }): string {
  const runIdJson = safeJsonForScript(params.runId);
  const sqlJson = safeJsonForScript(params.sql);

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: https://cdn.jsdelivr.net; connect-src https://cdn.jsdelivr.net; img-src data: blob:; style-src 'unsafe-inline'; frame-src 'none';" />
<script src="${SQLJS_CDN}sql-wasm.js"></script>
</head>
<body>
<script>
const RUN_ID = ${runIdJson};
const USER_SQL = ${sqlJson};
${SHARED_BRIDGE_JS}

(async () => {
  const t0 = performance.now();
  try {
    post({ type: 'status', text: 'Loading SQLite runtime (sql.js)...' });
    const SQL = await initSqlJs({
      locateFile: (file) => ${safeJsonForScript(SQLJS_CDN)} + file,
    });
    const db = new SQL.Database();
    post({ type: 'status', text: 'Executing SQL...' });
    const results = db.exec(USER_SQL);
    if (!results || results.length === 0) {
      post({ type: 'log', level: 'info', text: 'Query executed successfully (0 result sets).' });
    } else {
      for (const r of results) {
        post({
          type: 'table',
          columns: r.columns,
          values: r.values.slice(0, 200).map((row) => row.map((v) => (v === null ? 'NULL' : String(v)))),
        });
      }
    }
    db.close();
    post({ type: 'done', durationMs: Math.round(performance.now() - t0), ok: true });
  } catch (err) {
    post({ type: 'log', level: 'error', text: safeFormat(err) });
    post({ type: 'done', durationMs: Math.round(performance.now() - t0), ok: false });
  }
})();
</script>
</body>
</html>`;
}
