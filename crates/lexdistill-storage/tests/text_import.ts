import assert from 'node:assert/strict';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { createDocumentImportRoutes } from '../../../apps/gateway/src/modules/library/http/document-import-routes.ts';
import type { GatewayDeps } from '../../../apps/gateway/src/composition/gateway-deps.ts';

const [dir] = process.argv.slice(2);
assert(dir);
const userId = 'student_web_01';
const repo = new DrizzleLearnerRepository(':memory:');
const db = repo.getRawDb();
const app = createDocumentImportRoutes({ repo } as GatewayDeps);
try {
  assert((await repo.updateLearnerProfile(userId, {targetLanguage:'en'})).ok);
  await Bun.write(dir + '/initial.db', db.serialize());
  const cases = [];
  for (const [filename, text] of [
    ['会話.md','\ufeff目次\n# 第1課 会話\nA：こんにちは（你好）\nB：はい。A：元気？\n## 第二課\n「お茶（绿茶）」\n# 第一課\n1・今日もいい天気です。\n# 復習 A\n会社員（かいしゃいん）'],
    ['Reading.TXT', '   # Lesson 1\r\n  Hello 😀\r\n \t\r\n - **Read this.**\r\n\r\n<!-- Page 5 -->\nhttps://example.com\n3:45\n| --- |\n“Enjoy it!”'],
    ['한국어.markdown','# 제 소개\n학생：안녕하세요（你好）\n\n가나다\n\n'+'배우는 내용 '.repeat(400)+'\n마지막 문장입니다.'],
    ['Units.txt','# Unit 1\nOne.\n# Unit 2\nTwo.\n# Unit 3 More\nThree.'],
    ['讀本.txt','第2課\n1. Hi! “Hello!”\n\n'+'x'.repeat(1975)+'\n\nEnd of the chapter.'],
  ] as const) {
    const response=await app.request('/api/library/import',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({userId,filename,text})});
    assert.equal(response.status,200,await response.clone().text());
    const {documentId, lessons}=await response.json() as {documentId:string;lessons:number};
    const doc = db.query('select title,language,content,ast_json,source_publisher from documents where id=?').get(documentId) as {ast_json:string};
    const segments=db.query("select ord,kind,text,start_offset,end_offset from content_segments where document_id=? order by ord").all(documentId);
    const task=db.query("select source_kind,filename,status,lessons from document_imports where document_id=?").get(documentId);
    assert(segments.length && task && lessons);
    const {ast_json,...summary}=doc;
    cases.push({input:{filename,text,requestId:crypto.randomUUID()},lessons,summary,ast:JSON.parse(ast_json),segments,task});
  }
  await Bun.write(dir+'/cases.json',JSON.stringify(cases));
} finally { db.close(); }
