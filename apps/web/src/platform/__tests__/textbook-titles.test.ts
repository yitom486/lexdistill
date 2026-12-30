import { expect, it } from 'bun:test';
import { readShelfDirectory, readShelfTitles, type ShelfTitle } from '../textbook-shelf.js';

const title = { documentId: 'public', title: 'Reader', owned: false, language: 'EN', kind: 'stored', revision: '1' } satisfies ShelfTitle;
const directory = {
  ...title, id: 'public', level: '', publisher: null, shortTitle: 'R', matches: [],
  nodes: [{ id: 'first', title: 'Lesson 1', kind: 'lesson', parentId: null }],
};

it('本地书架只接受当前语种的精简条目，拒绝重复文档或夹带目录', () => {
  expect(readShelfTitles([title], 'en')).toEqual([title]);
  expect(() => readShelfTitles([title], 'ja')).toThrow();
  expect(() => readShelfTitles([title, title], 'en')).toThrow();
  expect(() => readShelfTitles([directory], 'en')).toThrow();
});

it('选书后核对目录的文档、语种、来源、归属和修订版本', () => {
  const [selected] = readShelfTitles([title], 'en');
  if (!selected) throw new Error('缺少教材');
  expect(readShelfDirectory(directory, selected).chapters.map(item => item.id)).toEqual(['first']);
  for (const patch of [
    { id: 'other', documentId: 'other' }, { language: 'JA' }, { kind: 'legacy' },
    { owned: true }, { revision: '2' },
  ]) {
    expect(() => readShelfDirectory({ ...directory, ...patch }, selected)).toThrow();
  }
});
