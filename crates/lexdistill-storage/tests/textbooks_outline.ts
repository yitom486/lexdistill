import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DrizzleLearnerRepository } from '../../../apps/gateway/src/infrastructure/drizzle-learner-repository.ts';
import { SqliteTelemetryStore } from '../../../apps/gateway/src/infrastructure/telemetry/telemetry-store.ts';
import { saveTextbookOutline } from '../../../apps/gateway/src/modules/library/application/textbook-outline.ts';
import { SaveTextbookOutlineRequestSchema, SaveTextbookOutlineResultSchema } from '../../../packages/document-model/src/toc.ts';

const dir = process.argv[2];
assert(dir);
const path = join(dir, 'learn.db');
assert(!await Bun.file(path).exists());
const user = 'student_web_01';
const db = new DrizzleLearnerRepository(path);
assert((await db.updateLearnerProfile(user,{ targetLanguage:'en', studyGoal:'IELTS', examTargetScore:7 })).ok);
db.getRawDb().close();
const repo = new DrizzleLearnerRepository(join(dir, 'gateway.db'));
const log = new SqliteTelemetryStore(join(dir, 'gateway-timeline.db'));
new SqliteTelemetryStore(join(dir, 'timeline.db')).close();
const cases = [];
const groups = [
  [
    { id:'unit', title:'Unit', level:'unit', startPage:1 },
    { id:'ch', title:'Chapter', level:'chapter', parentId:'unit', startPage:1 },
    { id:'l1', title:' First ', level:'lesson', parentId:'ch', startPage:2, endPage:20 },
    { id:'s', title:'Inside', level:'section', parentId:'l1', startPage:3 },
    { id:'s2', title:'More', level:'section', parentId:'l1', startPage:4 },
    { id:'session', title:'Second', level:'session', parentId:'ch', startPage:5, endPage:7 },
    { id:'review', title:'Summary', level:'section', parentId:'unit', startPage:8, endPage:10 },
  ],
  [
    { id:'a', title:'Standalone', level:'unit', startPage:1 },
    { id:'b', title:'Poetry', level:'chapter', startPage:1, endPage:14 },
    { id:'t', title:'Verse', level:'section', parentId:'b', startPage:6 },
  ],
  [
    { id:'a', title:'Grammar', level:'chapter', startPage:1 },
    { id:'b', title:'Examples', level:'section', parentId:'a', startPage:2 },
    { id:'c', title:'Day', level:'lesson', parentId:'a', startPage:4 },
    { id:'d', title:'Review', level:'session', parentId:'a', startPage:9, endPage:12 },
    { id:'e', title:'Talk', level:'section', parentId:'d', startPage:10 },
  ],
];
for (const [i, entries] of groups.entries()) {
  const filePath = join(dir, 'book'+i+'.pdf');
  const bytes = new TextEncoder().encode('%PDF-1.7\n% outline '+i+'\n%%EOF\n');
  assert(!await Bun.file(filePath).exists());
  await Bun.write(filePath,bytes);
  const hash = createHash('sha256').update(bytes).digest('hex');
  const traceId = 'outline-'+i;
  const request = SaveTextbookOutlineRequestSchema.parse({
    title:' Walking '+i+' ', filePath, traceId, language:['en','ja','ko'][i], tocEntries:entries,
  });
  const saved = await saveTextbookOutline(repo,user,request,log);
  if (!saved.ok) throw saved.error;
  const id = saved.value.documentId;
  const manifest = repo.getRawDb().query<{raw:string},[string]>('SELECT chapters_json AS raw FROM documents WHERE id=?').get(id);
  assert(manifest);
  const retry = { ...request, documentId:id, tocEntries:request.tocEntries.map(e => ({
    ...e, id:'again-'+e.id, ...(e.parentId ? { parentId:'again-'+e.parentId } : {}),
  })) };
  const repeated = await saveTextbookOutline(repo,user,retry);
  if (!repeated.ok) throw repeated.error;
  assert.deepEqual(repeated.value,saved.value);
  const timeline = await log.listTimelineEvents({userId:user,traceId,after:0,limit:5});
  assert(timeline.ok && timeline.value.length===1);
  const detail = await log.getTimelineEvent(user,traceId,timeline.value[0]!.sequence);
  assert(detail.ok && detail.value);
  cases.push({hash,request,retry,receipt:SaveTextbookOutlineResultSchema.parse(saved.value),
    manifest:JSON.parse(manifest.raw),detail:detail.value.detail});
}
await Bun.write(join(dir,'expected.json'),JSON.stringify(cases));
log.close();
repo.getRawDb().close();
