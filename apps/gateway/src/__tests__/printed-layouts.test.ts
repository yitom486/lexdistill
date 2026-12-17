import { expect, it } from 'bun:test';
import { identifyExercise, checkGroup } from '../modules/learning-progress/application/printed-answer.js';

const locate = (chapterTitle:string, prompt:string, titles:string[] = []) => identifyExercise({
  chapterTitle,
  exercise:{ id:'ex',type:'FILL_BLANK',source:'TEXTBOOK',difficultyTier:1,difficultyReason:'test',
    answer:['first','second'],prompt,printedKey:null },
  chapters:titles.map((title,i) => ({ id:String(i),title,order:i+1,kind:'lesson',status:'ready',startPage:i+1,endPage:i+1 })),
});
const slots = [{number:1,answers:['x']},{number:2,answers:['y']}];

for (const [chapter,prompt,lesson,group] of [
  ['Unit 4A • Travel','Exercise 2.1: Complete.\n1. One ___\n2. Two ___','Unit 4A','Exercise 2.1'],
  ['Lesson 3 Review','Exercise B\n1) ___ 2) ___','Lesson 3','Exercise B'],
  ['Chapter 12: Food','[Word Patterns]\n1. __ 2. __','Chapter 12','Word Patterns'],
  ['제 3 과 일상','연습 문제 2\n① ___ ② ___','제3과','연습문제 2'],
  ['4과 시장','활동 2-1\n1) 가 ___\n2) 나 ___','4과','활동 2-1'],
  ['第２課 生活','問題 ３　（１）あ＿（２）い＿','第2課','問題3'],
  ['第1课 问候','练习Ⅱ－1：(1) ___ (2) ___','第１課','練習 II-1'],
] as const) {
  it('matches the complete printed identifiers for '+chapter,() => {
    const target = locate(chapter,prompt);
    expect(checkGroup(target,{ lesson,group,slots }).slots).toEqual(slots);
    expect(() => checkGroup(target,{ lesson:lesson+'1',group,slots })).toThrow();
    expect(() => checkGroup(target,{ lesson,group:group+'1',slots })).toThrow();
  });
}

it('does not truncate compound numbers or reuse an answer section from another unit',() => {
  const target = locate('Lesson 2.1: Places','Exercise 2.1 (1) ___ (2) ___',
    ['Lesson 2.2 Answer Key','Exercise 2.10 Answer Key','Exercise 2.1 Answer Key']);
  expect(target.hintPage).toBe(3);
  for (const [lesson,group] of [['Lesson 2','Exercise 2.1'],['Lesson 2.1','Exercise 2'],['Lesson 2.1','Exercise 2.10']]) {
    expect(() => checkGroup(target,{ lesson,group,slots })).toThrow();
  }
  expect(locate('Unit 1','Exercise 1 (1) ___ (2) ___',['Unit 10 Answer Key']).hintPage).toBeNull();
});

it('refuses ambiguous numbering and unsupported labels instead of matching the first digits',() => {
  for (const prompt of ['Exercise 2 (1) ___ 2. ___ (2) ___','Exercise 2 1.50 ___ 2.50 ___',
    'Exercise 2 (1) ___ (3) ___','Exercise 2 ① ___ ① ___','Exercise 2 ___ ___',
    'Exercise 2/3 (1) ___ (2) ___','Exercise 2 (1) ___\nExercise 3 (2) ___']) {
    expect(() => locate('Lesson 2',prompt)).toThrow();
  }
  expect(() => locate('Lesson 2/3','Exercise 2 (1) ___ (2) ___')).toThrow();
});

it('preserves the first printed number when a chart precedes the fill-in section',() => {
  const target = locate('Chapter 6','[Word Skills]\nFill in.\n2. A ___ [talk]\n3. B ___ [look]');
  expect(target.first).toBe(2);
  const labels = {lesson:'Chapter 6',group:'Word Skills'};
  expect(() => checkGroup(target,{...labels,slots})).toThrow();
  expect(checkGroup(target,{...labels,slots:slots.map(s => ({...s,number:s.number+1}))}).slots[0]?.number).toBe(2);
});

it('accepts a user-supplied title only if the original has no group and the printed heading agrees',() => {
  const target = locate('Chapter 6','Complete the blanks.\n2. ___ [talk]\n3. ___ [look]');
  expect(target.group).toBeNull();
  const response = {lesson:'Chapter 6',group:'Word Skills',slots:slots.map(s=>({...s,number:s.number+1}))};
  expect(() => checkGroup(target,response)).toThrow();
  expect(() => checkGroup(target,response,'Writing')).toThrow();
  expect(checkGroup(target,response,'Word Skills').group).toBe('Word Skills');
  const numbered = locate('Chapter 6','Exercise 3\n2. ___\n3. ___');
  expect(() => checkGroup(numbered,response,'Word Skills')).toThrow();
});
