import { expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { initSchema } from '../ddl.js';
import { seedInitialData } from '../seed-bootstrap.js';

it('英文输出模板方向为中译英，升级旧内置标签时保留改写内容', () => {
  const db = new Database(':memory:');
  try {
    initSchema(db);
    seedInitialData(db);
    const read = (id: string) => (db.query('SELECT payload FROM learning_content_templates WHERE id=?').get(id) as { payload: string }).payload;
    const update = db.query('UPDATE learning_content_templates SET payload=? WHERE id=?');
    const first = 'tpl_en_write_subjunctive';
    const second = 'tpl_en_write_inversion';
    expect(read(first)).toContain('中译英 · 虚拟语气');
    expect(read(second)).toContain('中译英 · 部分倒装');
    update.run(read(first).replace('中译英', '英译中'), first);
    const custom = read(second).replace('中译英', '英译中').replace('他通过了考试', '学员自定义的题目');
    update.run(custom, second);
    seedInitialData(db);
    expect(read(first)).toContain('中译英 · 虚拟语气');
    expect(read(second)).toBe(custom);
  } finally {
    db.close();
  }
});
