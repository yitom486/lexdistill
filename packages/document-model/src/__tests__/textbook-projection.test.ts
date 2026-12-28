import { expect, it } from 'bun:test';
import { planTextbookTasks } from '../textbook-tasks.js';
import { projectTextbook } from '../textbook-view.js';

// Count key reads rather than timing the test on a particular machine.
it('平铺课次不为每一课重扫整份目录', () => {
  let reads = 0;
  const nodes = Array.from({ length: 100 }, (_, i) => ({
    get id() { reads++; return String(i); }, level: 'lesson',
  }));
  const plan = planTextbookTasks(nodes);
  expect(plan.ok && plan.value.length).toBe(nodes.length);
  expect(reads).toBeLessThan(nodes.length * 20);
});

it('整书投影按章保留原文顺序，空课不借用相邻文章，正文和听力共用分组', () => {
  const chapters = Array.from({ length: 64 }, (_, i) => ({
    id: String(i), title: 'Lesson ' + i, order: i + 1, kind: 'lesson' as const,
    startPage: null, endPage: null, status: 'ready' as const,
  }));
  let reads = 0;
  const articles = ['3', '2', '3', '63'].map((id, index) => ({
    get chapterId() { reads++; return id; }, id: String(index), source: 'TEXTBOOK',
    title: null, text: 'Article ' + index, translation: null,
  }));
  const { lessons } = projectTextbook({
    id: 'book', language: 'en', title: 'Reader', sourceFingerprint: null,
    chapters, articles, vocabulary: [], grammar: [], exercises: [], sentences: [], materials: [],
  });
  expect(lessons[0]!.dialogues).toEqual([]);
  expect(lessons[2]!.passageMd).toBe('Article 1');
  expect(lessons[3]!.dialogues.map(line => line.japanese)).toEqual(['Article 0', 'Article 2']);
  expect(lessons[3]!.learningContent?.articles.map(item => item.id)).toEqual(['0', '2']);
  expect(lessons[63]!.passageMd).toBe('Article 3');
  expect(reads).toBeLessThan(articles.length * 5);
});
