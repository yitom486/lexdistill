import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { createTextbookQuizRoutes } from '../../../apps/gateway/src/modules/library/http/textbook-quiz-routes.ts';
import type { GatewayDeps } from '../../../apps/gateway/src/composition/gateway-deps.ts';
import { GeneratedQuestionSchema } from '../../../packages/protocol/src/schemas/quiz.ts';

const [dir] = process.argv.slice(2);
assert(dir);
const userId = 'student_web_01';
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
const app = createTextbookQuizRoutes({ repo } as GatewayDeps);
const insert = db.query(`INSERT INTO documents
  (id,user_id,title,source_kind,language,content,chapters_json,ast_json,created_at,updated_at)
  VALUES (?,?,?,?,?,'',?,?,'now','now')`);
const chapters = JSON.stringify([{id:'one',title:'At home',order:1,startPage:1,endPage:3,status:'ready'},
  {id:'empty',title:'Empty',order:2,startPage:4,endPage:null,status:'ready'}]);
const legacy = JSON.stringify({id:'original',title:'Shared',shortTitle:'S',language:'JA',lessons:[
  { id:'one',title:'第一課',lessonNumber:1,grammarPoints:[],dialogues:[],vocabularies:[
    {id:'a',kanji:'水',kana:'みず',chinese:'水'}, {id:'b',kanji:'火',kana:'ひ',chinese:'火'},
    {id:'c',kanji:'木',kana:'き',chinese:'木'}, {id:'d',kanji:'木材',kana:'',chinese:'木'},
  ], exercises:[{id:'a',type:'TRANSLATION',prompt:'お茶',answer:'茶'},
    {id:'b',type:'CHOICE',prompt:'Skip',answer:'missing',options:['a','b']}] }
]});
try {
  assert((await repo.updateLearnerProfile(userId,{targetLanguage:'en'})).ok);
  for (const language of ['en','ja','ko'] as const) {
    const documentId = 'book-' + language;
    insert.run(documentId,userId,'Lesson book','user_import',language,chapters,legacy);
    const scope = { userId, documentId, chapterId:'one' };
    for (const [kind, items] of [
      ['exercises', [
        {type:'CHOICE',prompt:'My pet',options:['cat','boat'],answer:'cat',difficultyTier:1,difficultyReason:'Words'},
        {type:'FILL_BLANK',prompt:'My ___',answer:'house',explanation:'home',difficultyTier:1,difficultyReason:'Words'},
        {type:'TRANSLATION',prompt:'Tea',answer:'茶',gradingNotes:'表达原意',difficultyTier:2,difficultyReason:'Meaning'},
      ]],
      ['vocabulary', ['窗','门','桌子','椅子','门'].map((meaning,i) => ({
        word:['window','door','table','chair','gate'][i],meaning,reading:'R'+i,partOfSpeech:'名词',level:'N5',
      }))],
      ['articles',[{text:'A: Hello\nB: Hello there\nA: Bye',translation:'甲：你好\n乙：您好\n再见'}]],
      ['sentences',[{speaker:'C',text:'Thanks.',translation:'谢谢。'},{text:'No translation.'}]],
    ] as const) {
      const result = await repo.writeTextbookContent(scope,kind,{ items });
      if (!result.ok) throw result.error;
    }
  }
  insert.run('shared','system','Shared','curriculum_textbook','ja',null,legacy);
  insert.run('private','someone','Private','user_import','ja',null,legacy);
  await Bun.write(dir+'/lesson.db',db.serialize());
  const cases = [];
  for (const [documentId, language, count] of [
    ['book-en','en',20],['book-ja','ja',5],['book-ko','ko',12],['shared','ja',20],
  ] as const) {
    const request = { documentId, lessonId:'one', count };
    const res = await app.request('/api/textbook-quiz/'+userId, {method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(request)});
    assert.equal(res.status,200,await res.clone().text());
    const response = await res.json() as { questions: unknown; bookTitle: string; lessonTitle: string };
    const questions = GeneratedQuestionSchema.array().parse(response.questions);
    assert(questions.length >= 4);
    cases.push({ request:{kind:'lessonQuiz',...request,language,requestId:crypto.randomUUID()},
      bookTitle:response.bookTitle, lessonTitle:response.lessonTitle, questions });
  }
  await Bun.write(dir+'/cases.json',JSON.stringify(cases));
} finally { db.close(); }
