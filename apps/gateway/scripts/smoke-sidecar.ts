/**
 * 编译后 Gateway sidecar 二进制冒烟验收：
 * 1. 以隔离临时目录拉起独立编译产物（不依赖开发源码或默认库）；
 * 2. 校验 /api/health、OTel X-Trace-Id、SQLite/Drizzle 档案查询与 ToolRegistry；
 * 3. 创建英语小测并重放交卷，验证学情、活动计数与在线备份；
 * 4. 经 stdin 发送 `shutdown\n` 验证与 Tauri 桌面壳一致的优雅退出协议。
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const TRIPLES: Record<string, string> = {
  'win32-x64': 'x86_64-pc-windows-msvc',
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
};

const CANCEL_PDF = process.env['LEXDISTILL_LUNA_PROBE'] === 'pdf-exam-cancel-sidecar';
const PDF_SERIES = process.env['LEXDISTILL_LUNA_PROBE'] === 'pdf-exam-series-sidecar';
const LIVE_PDF = CANCEL_PDF || PDF_SERIES || process.env['LEXDISTILL_LUNA_PROBE'] === 'pdf-exam-sidecar';
const LIVE_MATERIAL = process.env['LEXDISTILL_LUNA_PROBE'] === 'material-sidecar';
const LIVE_ASSESSMENT = LIVE_PDF || LIVE_MATERIAL || process.env['LEXDISTILL_LUNA_PROBE'] === 'assessment-sidecar';
const material = {
  label: 'Synthetic schedule', url: 'https://study.example/week1', rights: 'original', type: 'choice',
  text: 'The island library is closed on Mondays. On Tuesday, the reading room opens at nine. The cafe opens at eleven.',
};
const STARTUP_TIMEOUT_MS = 15_000;
const SHUTDOWN_TIMEOUT_MS = 30_000;

// Optional path to a locally built Debian package extracted with dpkg-deb -x.
const packageRoot = process.env['LEXDISTILL_SMOKE_DEB_ROOT'];
function resolveSidecarBinary(): string {
  if (packageRoot) return join(packageRoot, 'usr/bin/lexdistill-gateway');
  const key = `${process.platform}-${process.arch}`;
  const triple = TRIPLES[key];
  if (!triple) {
    throw new Error(`unsupported platform for sidecar smoke test: ${key}`);
  }
  const ext = process.platform === 'win32' ? '.exe' : '';
  return Bun.fileURLToPath(
    new URL(`../../desktop/src-tauri/binaries/lexdistill-gateway-${triple}${ext}`, import.meta.url),
  );
}

function resolvePdfRuntimeDir(): string {
  if (packageRoot) return join(packageRoot, 'usr/lib/LexDistill/pdf-runtime');
  return Bun.fileURLToPath(
    new URL('../../desktop/src-tauri/resources/pdf-runtime/', import.meta.url),
  );
}

async function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('无法分配临时本地端口')));
        return;
      }
      const { port } = address;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(baseUrl: string, childExited: () => number | null): Promise<void> {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  let lastError = 'no response';
  while (Date.now() < deadline) {
    const exitCode = childExited();
    if (exitCode !== null) {
      throw new Error(`sidecar 在健康检查通过前提前退出（exit=${exitCode}）`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) {
        const traceId = res.headers.get('x-trace-id');
        const body = (await res.json()) as Record<string, unknown>;
        if (body.status !== 'ok' || typeof body.bootId !== 'string' || !body.bootId) {
          throw new Error(`/api/health 响应格式异常：${JSON.stringify(body)}`);
        }
        if (!traceId) {
          throw new Error('/api/health 缺少 X-Trace-Id 响应头（OTel 遥测未生效）');
        }
        return;
      }
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await Bun.sleep(150);
  }
  throw new Error(`等待 sidecar /api/health 超时（${STARTUP_TIMEOUT_MS}ms）：${lastError}`);
}

// Exercise the external speech sub-app through the packaged gateway, without a provider request.
async function checkSpeechRoutes(baseUrl: string) {
  const url = baseUrl + '/api/tts-studio';
  const providers = await fetch(url + '/providers', { signal: AbortSignal.timeout(5000) });
  if (!providers.ok || !providers.headers.has('X-Trace-Id')) {
    throw new Error('语音子应用未通过网关路由或追踪中间件');
  }
  const catalog = await providers.json() as { providers?: { id: string }[] };
  const defaults = await fetch(url + '/defaults', { signal: AbortSignal.timeout(5000) });
  const settings = await defaults.json() as { defaultProvider?: string };
  if (!defaults.ok || !settings.defaultProvider || !catalog.providers?.some(p => p.id === settings.defaultProvider)) {
    throw new Error('网关默认语音服务未出现在语音子应用的目录中');
  }
  const preflight = await fetch(url + '/tts', {
    method: 'OPTIONS', signal: AbortSignal.timeout(5000),
    headers: {
      Origin: 'tauri://localhost', 'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type,x-tts-region',
    },
  });
  const allowed = preflight.headers.get('Access-Control-Allow-Headers')?.toLowerCase().split(/,\s*/);
  if (!preflight.ok || !allowed?.includes('x-tts-region')) {
    throw new Error('语音接口预检未放行服务商请求头');
  }
}

async function checkFlashcards(baseUrl: string) {
  const userId = 'smoke_fsrs';
  const url = baseUrl + '/api/cards/' + userId;
  const post = async (path: string, data: object) => {
    const response = await fetch(url + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5000), body: JSON.stringify(data),
    });
    assert(response.ok, `闪卡 ${path} 返回 HTTP ${response.status}`);
    await response.arrayBuffer();
  };
  await post('', { id: 'smoke-card', userId, language: 'en', type: 'VOCABULARY', front: 'book', back: '书', tags: [] });
  await post('/smoke-card/review', { rating: 'GOOD' });
  await post('/smoke-card/review', { rating: 'GOOD' });
}

async function checkAssessment(baseUrl: string): Promise<string> {
  const read = async (path: string, body?: object) => {
    const res = await fetch(baseUrl + '/api/assessment/smoke_user_01/en/' + path, {
      method: body ? 'POST' : 'GET',
      signal: AbortSignal.timeout(5000),
      ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    assert(res.ok, `测验 ${path} 返回 HTTP ${res.status}`);
    const value: unknown = await res.json();
    assert(value && typeof value === 'object' && !Array.isArray(value), '测验响应格式异常');
    return value;
  };
  const { type: _type, ...source } = material;
  const original = { ...source, category: 'Synthetic' };
  const saved = await read('materials', original);
  assert('id' in saved && typeof saved.id === 'string');
  assert.deepEqual(await read('materials', original), saved);
  const restored = await read('materials/' + saved.id);
  assert('material' in restored);
  assert.deepEqual(restored.material, original);
  const localPreview = await read('material/preview', material);
  assert('token' in localPreview && typeof localPreview.token === 'string');
  assert('material' in localPreview);
  assert.deepEqual(localPreview.material, material);
  const paper = await read('papers', { mode: 'check', requestId: 'sidecar-check' });
  assert('id' in paper && typeof paper.id === 'string' && paper.id);
  assert('status' in paper && paper.status === 'open');
  assert('items' in paper && Array.isArray(paper.items) && paper.items.length === 3);
  assert.doesNotMatch(JSON.stringify(paper), /"(answer|correct|review|explanation|results)"\s*:/);
  const path = 'papers/' + encodeURIComponent(paper.id) + '/submit';
  const input = { revision: 0, answers: ['A', 'B', 'C'], assistance: 'declared-solo' };
  const result = await read(path, input);
  assert('status' in result && result.status === 'submitted');
  assert('review' in result && Array.isArray(result.review) && result.review.length === 3);
  assert.deepEqual(await read(path, input), result, '相同交卷没有重放原始回执');
  const profile = await read('profile');
  assert('first' in profile && profile.first && typeof profile.first === 'object'
    && 'total' in profile.first && profile.first.total === 3, '重复请求造成学情计数异常');
  return paper.id;
}

// Explicit opt-in only. Use the CLI login through CODEX_HOME, never copy credentials into the fixture.
async function checkNativeAssessment(baseUrl: string, paperId: string, workDir: string) {
  const model = { runtimeId: 'codex-native', modelId: 'gpt-6-luna', effort: 'low' };
  const base = baseUrl + '/api/assessment/smoke_user_01/en/';
  const post = async (path: string, body: object) => {
    const start = Date.now();
    const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(155_000), body: JSON.stringify(body) });
    const data: unknown = await res.json();
    console.info(`[smoke-luna] ${path} HTTP ${res.status} ${Date.now() - start} ms`);
    if (!res.ok && data && typeof data === 'object' && 'error' in data) {
      const failure = data.error;
      if (failure && typeof failure === 'object' && 'code' in failure && typeof failure.code === 'string'
          && /^E_[A-Z_]+$/.test(failure.code)) {
        const reason = failure.code === 'E_ASSESSMENT_INPUT' && 'userMessage' in failure
          && typeof failure.userMessage === 'string' ? failure.userMessage.slice(0, 150) : '';
        console.error('[smoke-luna]', failure.code, reason);
      }
    }
    assert(res.ok && data && typeof data === 'object', `原生测验请求失败 ${path} (HTTP ${res.status})`);
    return data;
  };
  if (LIVE_PDF) {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    doc.addPage([420,500]).drawText('Cover - do not send');
    const addQuestion = (lines: string[]) => {
      const page = doc.addPage([420,500]);
      lines.forEach((text,i) => page.drawText(text,{x:35,y:450-i*45,size:18}));
    };
    addQuestion(['1. She ___ a teacher.', 'A. am', 'B. is', 'C. are', 'Answer key: 1. B']);
    if (PDF_SERIES) addQuestion(['1. They ___ students.', 'A. am', 'B. is', 'C. are', 'Answer key: 1. C']);
    const selection = {pdf:Buffer.from(await doc.save()).toString('base64'),
      start:2,end:2,label:'Synthetic exam',rights:'original'};
    const preview = await post('pdf-preview',selection);
    assert('packet' in preview && 'token' in preview);
    const input = { packet:preview.packet,token:preview.token,model,requestId:'pdf-test',consent:true };
    if (CANCEL_PDF) {
      // Exercise the normal HTTP cancellation endpoint against a disposable profile.
      // The delay only schedules the stop. Both the original request and the receipt must confirm it.
      const response = fetch(base + 'pdf-exam', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(155_000), body: JSON.stringify(input),
      });
      const engineActive = () => readdirSync(workDir).some(name => name.startsWith('lex-exam-engine-'));
      const stopWhenReady = async () => {
        const deadline = Date.now() + 30_000;
        while (!engineActive() && Date.now() < deadline) await Bun.sleep(50);
        assert(engineActive(), '未观察到本次试卷引擎目录');
        await Bun.sleep(4000);
        assert(engineActive(), '取消前试卷引擎已退出');
        return post('model-requests/pdf-test/cancel', {});
      };
      const [original, receipt] = await Promise.all([
        response,
        stopWhenReady(),
      ]);
      const result = await original.json() as { error?: { code?: string } };
      assert('status' in receipt);
      console.info('[smoke-luna] PDF stop', receipt.status, result.error?.code);
      assert(!original.ok);
      assert.equal(result.error?.code, 'E_TEXT_CANCELLED');
      assert.equal(receipt.status, 'cancelled');
      assert(!engineActive(), '取消后仍有试卷引擎目录');
      const reopened = await post('pdf-preview', selection);
      assert('progress' in reopened && reopened.progress && typeof reopened.progress === 'object');
      assert('completed' in reopened.progress && 'blocked' in reopened.progress);
      assert.deepEqual(reopened.progress.completed, []);
      assert.equal(reopened.progress.blocked, null);
      return;
    }
    const verifyPage = async (page: typeof selection, request: typeof input, completed: number[]) => {
      const receipt = await post('pdf-exam', request);
      assert('versionIds' in receipt && Array.isArray(receipt.versionIds) && receipt.versionIds.length === 1);
      assert.deepEqual(await post('pdf-exam', request), receipt);
      const reopened = await post('pdf-preview', page);
      assert('progress' in reopened && reopened.progress && typeof reopened.progress === 'object');
      assert('completed' in reopened.progress && 'blocked' in reopened.progress);
      assert.equal(reopened.progress.blocked, 'completed');
      assert.deepEqual(reopened.progress.completed, completed);
    };
    await verifyPage(selection, input, [2]);
    if (PDF_SERIES) {
      const next = { ...selection, start: 3, end: 3 };
      const fresh = await post('pdf-preview', next);
      assert('packet' in fresh && 'token' in fresh);
      await verifyPage(next, { ...input, packet: fresh.packet, token: fresh.token, requestId: 'pdf-test-2' }, [2, 3]);
    }
    return;
  }
  if (LIVE_MATERIAL) {
    const plan = await post('material/preview', material);
    assert('token' in plan);
    const generation = { requestId: 'material1', model, consent: true, token: plan.token, material };
    const created = await post('generate', generation);
    assert('versionIds' in created && Array.isArray(created.versionIds) && created.versionIds.length === 1);
    assert.deepEqual(await post('generate', generation), created);
    return;
  }
  const syllabus = { title: 'Local practice', version: '1', language: 'en', source: 'Fixture', materials: 'unopened',
    rows: [{ skillId: 'en.reading.detail', type: 'fill', level: 'B1', count: 1, points: 1 }] };
  const plan = await post('coverage', syllabus);
  assert('missing' in plan && plan.missing === 1 && 'token' in plan);
  const generation = { requestId: 'fill1', model, consent: true, token: plan.token, syllabus };
  const created = await post('generate', generation);
  assert('versionIds' in created && Array.isArray(created.versionIds) && created.versionIds.length === 1);
  assert.deepEqual(await post('generate', generation), created);
  const after = await post('coverage', syllabus);
  assert('missing' in after && after.missing === 1, '待审题不能直接组卷');

  const preview = await post('coach-preview', { paperId });
  assert('token' in preview && 'context' in preview && preview.context && typeof preview.context === 'object');
  assert('breakdown' in preview.context && preview.context.breakdown);
  assert.doesNotMatch(JSON.stringify(preview.context), /smoke_user_01|paperId|answer|passage|prompt|explanation|token|source/i);
  const reply = await post('coach', { paperId, token: preview.token, requestId: 'advice1', consent: true, model });
  assert('method' in reply && typeof reply.method === 'string' && reply.method.trim());
  assert('evidenceKeys' in reply && Array.isArray(reply.evidenceKeys) && reply.evidenceKeys.length > 0);
  console.info('[smoke-luna] synthetic advice', JSON.stringify(reply));
}

function verifyNativeBackup(db: Database) {
  const receipts = db.query('SELECT action, status FROM assessment_model_requests ORDER BY action').all();
  if (CANCEL_PDF) {
    assert.deepEqual(receipts, [{ action: 'questions', status: 'cancelled' }]);
    assert.deepEqual(db.query("SELECT 1 FROM assessment_versions WHERE state='pending'").all(), []);
    return;
  }
  if (LIVE_PDF) {
    const pages = PDF_SERIES ? [2, 3] : [2];
    assert.deepEqual(receipts, pages.map(() => ({ action: 'questions', status: 'completed' })));
    assert.deepEqual(db.query('SELECT first_page,last_page FROM assessment_pdf_ranges ORDER BY first_page').all(),
      pages.map(page => ({ first_page: page, last_page: page })));
    const drafts = db.query("SELECT json_extract(content_json,'$.answer') AS answer FROM assessment_versions WHERE state='pending' ORDER BY answer").all();
    assert.deepEqual(drafts, PDF_SERIES ? [{ answer: 'B' }, { answer: 'C' }] : [{ answer: 'B' }]);
  } else if (LIVE_MATERIAL) {
    assert.deepEqual(receipts, [{ action: 'questions', status: 'completed' }]);
    const source = db.query<{ passage: string; url: string; quote: string }, []>(`SELECT
      json_extract(v.content_json, '$.passage') AS passage,
      json_extract(o.provenance_json, '$.url') AS url,
      json_extract(o.provenance_json, '$.evidence.quote') AS quote
      FROM assessment_versions v JOIN assessment_origins o ON v.id=o.version_id WHERE v.state='pending'`).get();
    assert.equal(source?.url, material.url);
    assert.equal(source?.passage, material.text);
    assert(source?.quote && material.text.includes(source.quote));
  } else {
    assert.deepEqual(receipts, [{ action: 'coach', status: 'completed' }, { action: 'questions', status: 'completed' }]);
  }
  const pending = db.query<{ content: string; model: string }, []>(`SELECT v.content_json AS content,
    json_extract(o.provenance_json, '$.model') AS model FROM assessment_versions v
    JOIN assessment_origins o ON v.id=o.version_id WHERE v.state='pending'`).all();
  assert.equal(pending.length, PDF_SERIES ? 2 : 1);
  for (const draft of pending) assert.equal(draft.model, 'gpt-6-luna');
  console.info('[smoke-luna] drafts awaiting review', pending.length);
}

function verifyEngineEntry(binary: string) {
  const dir = mkdtempSync(join(tmpdir(),'lexdistill-engine-smoke-'));
  const db = join(dir,'unexpected.db');
  try {
    const result = spawnSync(binary,['--acp-engine'],{
      input:'', encoding:'utf8', cwd:dir, timeout:STARTUP_TIMEOUT_MS,
      env:{ PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, HOME:dir, USERPROFILE:dir,
        LEXDISTILL_DB:db, STUDY_STUDIO_DB:db, GATEWAY_PORT:'0', ACP_DATA_DIR:dir },
    });
    assert(!result.error && result.status === 0, '内置引擎未随输入通道关闭');
    assert(!existsSync(db), '引擎子进程不应打开学习库');
    const ready = JSON.parse(result.stdout.trim());
    const manifest = JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
    assert.equal(ready.method,'ready');
    assert.equal(ready.params.version,manifest.dependencies['@yitom/acp-client']);
    console.info('[smoke-sidecar] embedded engine ready', ready.params.version);
  } finally { rmSync(dir,{recursive:true,force:true,maxRetries:3}); }
}

async function main(): Promise<void> {
  const binaryPath = resolveSidecarBinary();
  if (!existsSync(binaryPath)) {
    throw new Error(`sidecar 二进制不存在，请先执行 bun run build:sidecar：${binaryPath}`);
  }
  verifyEngineEntry(binaryPath);
  const pdfRuntimeDir = resolvePdfRuntimeDir();
  if (!existsSync(join(pdfRuntimeDir, 'manifest.json'))) {
    throw new Error(`随包 PDF 运行时目录不完整：${pdfRuntimeDir}`);
  }

  const workDir = mkdtempSync(join(tmpdir(), 'lexdistill-sidecar-smoke-'));
  const dbPath = join(workDir, 'smoke.db');
  const runtimeDir = join(workDir, 'runtime');
  const port = await pickFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  let exitCode: number | null = null;

  const child = spawn(binaryPath, [], {
    cwd: workDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: workDir,
      USERPROFILE: workDir,
      ...(LIVE_ASSESSMENT ? { CODEX_HOME: process.env['CODEX_HOME'] || join(homedir(), '.codex') } : {}),
      TMPDIR: workDir,
      TEMP: workDir,
      TMP: workDir,
      ACP_DATA_DIR: join(workDir, 'acp'),
      ...(LIVE_PDF && !CANCEL_PDF ? { LEXDISTILL_IMPORT_TIMING: '1' } : {}),
      LEXDISTILL_ACP_LEDGER_PATH: join(workDir, 'ledger.json'),
      NODE_ENV: 'production',
      BUN_ENV: 'production',
      GATEWAY_PORT: String(port),
      LEXDISTILL_DB: dbPath,
      STUDY_STUDIO_DB: dbPath,
      LEXDISTILL_RUNTIME_DIR: runtimeDir,
      STUDY_STUDIO_RUNTIME_DIR: runtimeDir,
      LEXDISTILL_PDF_RUNTIME_DIR: pdfRuntimeDir,
      STUDY_STUDIO_PDF_RUNTIME_DIR: pdfRuntimeDir,
    },
  });

  const exitPromise = new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      exitCode = code ?? (signal ? 1 : 0);
      resolve(exitCode);
    });
  });

  // Tests that fail with a model turn in progress must still give the gateway
  // the same stop-and-close window as the installed shell. Reap before cleanup.
  let stopping: Promise<number | 'timeout'> | undefined;
  const stop = () => {
    if (!stopping) {
      if (exitCode === null && child.stdin?.writable) child.stdin.end('shutdown\n');
      let timer: ReturnType<typeof setTimeout> | undefined;
      stopping = Promise.race([
        exitPromise,
        new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), SHUTDOWN_TIMEOUT_MS); }),
      ]).finally(() => clearTimeout(timer));
    }
    return stopping;
  };
  child.stdin?.on('error', () => console.error('[smoke-sidecar] shutdown input closed'));
  child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk.toString('utf8')));

  try {
    await waitForHealth(baseUrl, () => exitCode);

    const profileRes = await fetch(`${baseUrl}/api/profile/smoke_user_01`, { signal: AbortSignal.timeout(5000) });
    if (!profileRes.ok) {
      throw new Error(`/api/profile/smoke_user_01 返回 HTTP ${profileRes.status}`);
    }
    const profile = (await profileRes.json()) as Record<string, unknown>;
    if (!profile || typeof profile !== 'object') {
      throw new Error('/api/profile/smoke_user_01 返回空对象');
    }

    const toolsRes = await fetch(`${baseUrl}/api/agent/tools`, { signal: AbortSignal.timeout(5000) });
    if (!toolsRes.ok) {
      throw new Error(`/api/agent/tools 返回 HTTP ${toolsRes.status}`);
    }
    const toolsPayload = (await toolsRes.json()) as { tools?: unknown[] } | unknown[];
    const toolsList = Array.isArray(toolsPayload) ? toolsPayload : toolsPayload?.tools;
    if (!Array.isArray(toolsList) || toolsList.length === 0) {
      throw new Error('/api/agent/tools 未返回已注册工具列表');
    }

    await checkSpeechRoutes(baseUrl);
    await checkFlashcards(baseUrl);
    const paperId = await checkAssessment(baseUrl);
    if (LIVE_ASSESSMENT) await checkNativeAssessment(baseUrl, paperId, workDir);

    // 在网关仍持有 WAL 时调用桌面同一 Rust 库，再从恢复的新库检查业务数据。
    const target = join(workDir, '学习 backup.db');
    const backup = spawnSync('cargo', [
      'run', '--locked', '--quiet', '-p', 'lexdistill-storage', '--example', 'verify_snapshot', '--', dbPath, target,
    ], { cwd: Bun.fileURLToPath(new URL('../../../', import.meta.url)), timeout: 120_000, stdio: 'inherit' });
    if (backup.error) throw backup.error;
    if (backup.status !== 0 || !existsSync(target) || existsSync(target + '-wal') || existsSync(target + '-shm')) {
      throw new Error('独立备份失败或生成了伴生文件');
    }
    const snapshot = new Database(target, { readonly: true });
    try {
      const check = snapshot.query<{ integrity_check: string }, []>('PRAGMA integrity_check').get();
      if (check?.integrity_check !== 'ok' || !snapshot.query('SELECT 1 FROM schema_migrations LIMIT 1').get()) {
        throw new Error('备份文件校验失败');
      }
      assert.deepEqual(snapshot.query('PRAGMA foreign_key_check').all(), []);
      assert.deepEqual(snapshot.query("SELECT revision,body FROM reading_materials WHERE user_id='smoke_user_01'").all(),
        [{ revision: 1, body: material.text }]);
      const events = snapshot.query(`SELECT algorithm_id AS algorithm, algorithm_version AS version,
        json_extract(output_state_json, '$.state') AS state,
        json_extract(output_state_json, '$.learningSteps') AS step
        FROM review_schedule_events WHERE user_id='smoke_fsrs' AND card_id='smoke-card'
        ORDER BY evaluated_at`).all();
      assert.deepEqual(events, [
        { algorithm: 'fsrs', version: '6.0.1', state: 'LEARNING', step: 1 },
        { algorithm: 'fsrs', version: '6.0.1', state: 'REVIEW', step: 0 },
      ], '编译产物未能持久保存短期学习和长期复习事件');
      if (LIVE_ASSESSMENT) verifyNativeBackup(snapshot);
      const paper = snapshot.query(`SELECT count(*) AS items FROM assessment_papers p
        JOIN assessment_paper_items i ON p.id=i.paper_id WHERE p.id=? AND p.user_id='smoke_user_01'
        AND p.language='en' AND p.submitted_at IS NOT NULL`).get(paperId);
      assert.deepEqual(paper, { items: 3 }, '备份缺少已交卷试题');
      const activity = snapshot.query(`SELECT sum(quizzes_count) AS total FROM study_activity_logs
        WHERE user_id='smoke_user_01' AND language='en'`).get();
      assert.deepEqual(activity, { total: 3 }, '重复提交导致活动重复计数');
    } finally {
      snapshot.close();
    }

    // 与 apps/desktop/src-tauri/src/lib.rs 相同的 stdin 优雅关闭契约
    const shutdownResult = await stop();
    if (shutdownResult === 'timeout') {
      throw new Error(`sidecar 未在 ${SHUTDOWN_TIMEOUT_MS}ms 内响应 stdin shutdown 命令退出`);
    }
    if (shutdownResult !== 0) {
      throw new Error(`sidecar 优雅退出返回非零退出码：${shutdownResult}`);
    }

    if (LIVE_PDF && !CANCEL_PDF) {
      const timings = [...stdoutChunks.join('').matchAll(/^\[import-timing\] (options|open|prompt|release) (\d+)\r?$/gm)];
      const stages = ['options', 'open', 'prompt', 'release'];
      assert.deepEqual(timings.map(m => m[1]), PDF_SERIES ? [...stages, ...stages] : stages);
      for (let i = 0; i < timings.length; i += stages.length) {
        const sample = timings.slice(i, i + stages.length);
        console.info('[smoke-luna] PDF stages (ms)', JSON.stringify(Object.fromEntries(sample.map(m => [m[1], Number(m[2])]))));
      }
    }
    console.log(
      `[smoke-sidecar] OK (${binaryPath}, port=${port}, tools=${toolsList.length}, tts=verified, assessment=verified, fsrs=verified, backup=verified, graceful-exit=0)`,
    );
  } catch (error) {
    const stopped = await stop().catch(() => 'error' as const);
    if (stopped === 'timeout' && exitCode === null) {
      child.kill('SIGKILL');
      await Promise.race([exitPromise.catch(() => undefined), Bun.sleep(1_000)]);
    }
    console.error('[smoke-sidecar] exit after failure', stopped);
    if (LIVE_ASSESSMENT && exitCode !== null && existsSync(dbPath)) {
      // Keep diagnostics to counts and terminal states. Never dump model text or CLI logs on errors.
      const db = new Database(dbPath, { readonly: true });
      try {
        console.error('[smoke-luna] receipts', db.query('SELECT action,status FROM assessment_model_requests').all(),
          db.query("SELECT count(*) AS pending FROM assessment_versions WHERE state='pending'").get());
      } catch {
        console.error('[smoke-luna] receipts unavailable');
      } finally { db.close(); }
    }
    const stdout = stdoutChunks.join('').trim();
    const stderr = stderrChunks.join('').trim();
    if (stdout && !LIVE_ASSESSMENT) console.error('[smoke-sidecar] stdout:\n' + stdout);
    if (stderr && !LIVE_ASSESSMENT) console.error('[smoke-sidecar] stderr:\n' + stderr);
    throw error;
  } finally {
    if (exitCode !== null || !child.pid) rmSync(workDir, { recursive: true, force: true });
    else console.error('[smoke-sidecar] gateway exit unconfirmed, retained', workDir);
  }
}

await main();
