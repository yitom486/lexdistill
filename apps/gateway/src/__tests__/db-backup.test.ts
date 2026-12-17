import { describe, expect, it, afterEach } from 'bun:test';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOk } from '@lexdistill/shared';
import { DrizzleLearnerRepository } from '../infrastructure/drizzle-learner-repository.js';

/**
 * P5-1 门面接线：repo.exportDatabaseSnapshot 直通 storage 实现。
 * （桌面 save-dialog 集成点见 docs/db-backup-recovery.md；取消即不调用。）
 */
describe('repo.exportDatabaseSnapshot wiring (P5-1)', () => {
  const dirs: string[] = [];
  const repos: DrizzleLearnerRepository[] = [];
  afterEach(async () => {
    for (const r of repos.splice(0)) {
      try {
        r.getRawDb().close();
      } catch {
        /* ignore */
      }
    }
    // Windows 文件锁滞后：退避重试。
    for (const d of dirs.splice(0)) {
      let last: unknown = null;
      for (let i = 0; i < 10; i++) {
        try {
          await rm(d, { recursive: true, force: true });
          last = null;
          break;
        } catch (e) {
          last = e;
          await new Promise((r) => setTimeout(r, 50));
        }
      }
      if (last) throw last;
    }
  });

  it('文件库导出成功并携带表计数', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-backup-gw-'));
    dirs.push(dir);
    const repo = new DrizzleLearnerRepository(join(dir, 'gw.db'));
    repos.push(repo);
    const res = await repo.exportDatabaseSnapshot(join(dir, 'gw-backup.db'));
    expect(isOk(res)).toBe(true);
    if (!isOk(res)) return;
    expect(res.value.bytes).toBeGreaterThan(0);
    expect(res.value.tables).toBeGreaterThan(0);
  });

  it('独立备份入口不会创建源库、启动服务器或迁移原库，生成的单文件可独立恢复', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-backup-gw-'));
    dirs.push(dir);
    const src = join(dir, 'live.db');
    const dest = join(dir, '学习 备份.db');
    const run = (target: string) => Bun.spawnSync({
      cmd: [process.execPath, join(import.meta.dir, '..', 'sidecar.ts'), '--backup-database', src, target],
      cwd: dir, timeout: 7000, env: { ...process.env, LEXDISTILL_DB: join(dir, 'unexpected.db') },
    }).exitCode;
    expect(run(dest)).toBe(1);
    expect(await Bun.file(src).exists()).toBe(false);
    const { Database } = await import('bun:sqlite');
    const source = new Database(src);
    try {
      source.exec('PRAGMA journal_mode=WAL; CREATE TABLE schema_migrations (version INTEGER); INSERT INTO schema_migrations VALUES (42)');
      expect(run(src)).toBe(2);
      expect(run(dest)).toBe(0);
      expect(await Bun.file(join(dir, 'unexpected.db')).exists()).toBe(false);
      expect(await Bun.file(dest + '-wal').exists()).toBe(false);
      const copy = new Database(dest, { readonly: true });
      try {
        expect(copy.query('SELECT version FROM schema_migrations').all()).toEqual([{ version: 42 }]);
        expect(copy.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      } finally {
        copy.close();
      }
    } finally {
      source.close();
    }
  });

  it('单文件快照保留媒体索引，独立媒体目录恢复后才能读到原件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-backup-gw-'));
    dirs.push(dir);
    const repo = new DrizzleLearnerRepository(join(dir, 'origin.db'));
    repos.push(repo);
    const media = join(dir, 'media');
    const bytes = Uint8Array.of(0x49, 0x44, 0x33, 0x00, 0x01);
    const stored = await repo.storeMediaFile('apkg:sample', 'word.mp3', bytes, media);
    if (!stored.ok) throw stored.error;
    const db = join(dir, 'copied.db');
    const backup = await repo.exportDatabaseSnapshot(db);
    if (!backup.ok) throw backup.error;

    const copy = new DrizzleLearnerRepository(db);
    repos.push(copy);
    const restoredMedia = join(dir, 'restored', 'media');
    const { fileHash } = stored.value;
    const index = copy.getRawDb().query('SELECT path FROM dictionary_media WHERE file_hash = ?').get(fileHash);
    expect(index).toEqual({ path: stored.value.path });
    expect((await copy.readMediaFile(fileHash, restoredMedia)).ok).toBe(false);
    await cp(media, restoredMedia, { recursive: true, force: false, errorOnExist: true });
    const result = await copy.readMediaFile(fileHash, restoredMedia);
    if (!result.ok) throw result.error;
    expect(result.value).toEqual({ bytes, mediaType: 'audio/mpeg' });
  });

  it(':memory: 库拒绝（无文件可拷）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-backup-gw-'));
    dirs.push(dir);
    const repo = new DrizzleLearnerRepository(':memory:');
    repos.push(repo);
    const res = await repo.exportDatabaseSnapshot(join(dir, 'out.db'));
    expect(isOk(res)).toBe(false);
  });
});
