import React from 'react';
import { expect, it } from 'bun:test';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, setupDom } from '../../components/toc/__tests__/dom-setup.js';
import { progressFixture } from './progress-fixture.js';

it('离线测评核对学员、原卷、待审冲突和切换语种，不请求网关', async () => {
  if (process.env['LEX_ASSESSMENT_CHILD'] !== '1') {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      env: { ...process.env, LEX_ASSESSMENT_CHILD: '1' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ exit, output: exit ? stdout + stderr : '' }).toEqual({ exit: 0, output: '' });
    return;
  }
  const dom = await setupDom(true);
  const doc = dom.dom.window.document;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  const online = onlineManager.isOnline();
  const userId = 'student_web_01';
  const http: string[] = [];
  const { DrizzleLearnerRepository } = await import('../../../../gateway/src/infrastructure/drizzle-learner-repository.js');
  const { seedReviewChoice } = await import('../../../../gateway/src/__tests__/assessment-review-fixture.js');
  const repo = new DrizzleLearnerRepository(':memory:');
  await repo.updateLearnerProfile(userId, {targetLanguage:'en', studyGoal:'IELTS', examTargetScore:7});
  const en = repo.assessment(userId,'en');
  const file = { label:'Sample workbook', rights:'authorized' as const, url:null, format:'json' as const,
    text:JSON.stringify([{language:'en',id:'1',type:'fill',skillId:'en.grammar.present',prompt:'She ___ well.',answers:['sings'],explanation:'Third person.'}]) };
  en.commit(file,en.preview(file).token);
  const origins=[en.library().items[0]!.origins[0]!.id];
  const graded=en.open({mode:'exam',requestId:'graded',origins});
  await en.answer(graded.id,{answers:['sings'],revision:0,assistance:'declared-solo'},'submit');
  const draft=en.open({mode:'exam',requestId:'draft',origins});
  await en.answer(draft.id,{answers:['sing'],revision:0,assistance:'unknown'},'draft');
  seedReviewChoice(repo,userId,'category');
  const status = { requestId:'old', action:'coach', status:'unconfirmed', startedAt:'2000-01-01T00:00:00.000Z', finishedAt:null } as const;
  const originalText = {label:'Old walk', category:'Travel', url:null, rights:'original' as const, text:'We walked to the river.'};
  en.archive(originalText);
  en.archive({...originalText,text:'We walked to the station.'});
  const { ReviewQuestionSchema, EvidenceChangeSchema, AnswerAssessmentSchema, OpenAssessmentSchema, ArchiveMaterialSchema, AssessmentSyllabusSchema, CommitFileSchema, QuestionFileSchema, ReadingMaterialSchema } = await import('@lexdistill/protocol');
  let wrongOpen = true;
  let wrongSyllabus = true;
  let wrongRecommendation = true;
  let wrongSave = true;
  let wrongSubmit = true;
  let opened = '';
  let wrongCommit = true;
  let wrongArchive = true;
  let wrongDigest = true;
  let wrongVersion = true;
  let first = true;
  let mismatch = true;
  const invoke = async (name: string, args: Record<string, unknown> = {}) => {
    const language = args['language'] === 'en' ? 'en' : 'ja';
    const reply = (data: unknown) => ({userId, language, data});
    if (name === 'gateway_connection') return null;
    if (name === 'local_review_page') return { cards: [], total: 0, dueCount: 0, nextDueAtMs: null };
    if (name === 'local_learning_progress') {
      const result = progressFixture(args['language'] ? language : 'en');
      if (result.profile.targetLanguage === 'en') {
        const progress = await repo.getDailyTaskProgress(userId, undefined, 'en');
        if (!progress.ok) throw progress.error;
        result.dailyTask.quizzesCount = progress.value.quizzesCount;
        result.profile.totalQuizzesAnswered = progress.value.quizzesCount;
      }
      return result;
    }
    if (name === 'local_assessment_write') {
      const api=repo.assessment(userId, language);
      const request=args['request'];
      if (!request || typeof request !== 'object' || !('kind' in request)) throw new Error('invalid write');
      if (request.kind === 'evidence' && 'input' in request && 'id' in request && typeof request.id === 'string') {
        return reply(api.change(request.id, EvidenceChangeSchema.parse(request.input)));
      }
      if (request.kind === 'review' && 'input' in request) {
        return reply(api.review(ReviewQuestionSchema.parse(request.input)));
      }
      if (request.kind === 'open' && 'input' in request) {
        const input = OpenAssessmentSchema.parse(request.input);
        const paper = api.open(input);
        opened = paper.id;
        if (wrongOpen) {
          wrongOpen = false;
          return reply({request: {...input, requestId:'other'}, paper});
        }
        if (wrongSyllabus && paper.syllabus) {
          wrongSyllabus = false;
          return reply({request:input, paper:{...paper,syllabus:{...paper.syllabus,version:'other'}}});
        }
        if (wrongRecommendation && 'practiceToken' in input && !input.practiceDay) {
          wrongRecommendation = false;
          return reply({request:{...input,practiceToken:'0'.repeat(64)},paper});
        }
        return reply({request:input, paper});
      }
      if (request.kind === 'submit' && 'id' in request && typeof request.id === 'string' && 'input' in request) {
        const paper = await api.answer(request.id, AnswerAssessmentSchema.parse(request.input), 'submit');
        if (wrongSubmit) { wrongSubmit=false; return reply({...paper,revision:99}); }
        return reply(paper);
      }
      if (request.kind === 'draft' && 'id' in request && typeof request.id === 'string' && 'input' in request) {
        const paper = await api.answer(request.id, AnswerAssessmentSchema.parse(request.input), 'draft');
        if (wrongSave) { wrongSave=false; return reply({...paper, answers:['B']}); }
        return reply(paper);
      }
      if (request.kind === 'import' && 'file' in request && 'token' in request) {
        const {token, ...input}=CommitFileSchema.parse({...QuestionFileSchema.parse(request.file),token:request.token});
        const result=api.commit(input,token);
        if (wrongCommit) { wrongCommit=false; return {...reply(result), userId:'other'}; }
        return reply(result);
      }
      if (request.kind === 'archive' && 'material' in request) {
        const heading=api.archive(ArchiveMaterialSchema.parse(request.material));
        if (wrongArchive) { wrongArchive=false; return reply({...heading,id:'0'.repeat(64)}); }
        return reply(heading);
      }
      throw new Error('unknown write');
    }
    if (name === 'local_assessment') {
      const api=repo.assessment(userId,language);
      const request=args['request'];
      if (!request || typeof request !== 'object' || !('kind' in request)) throw new Error('invalid read');
      const id='id' in request && typeof request.id==='string' ? request.id : '';
      switch (request.kind) {
        case 'library':
          if (first) { first=false; return {...reply(api.library()), userId:'other'}; }
          return reply(api.library());
        case 'importPreview': {
          const input = QuestionFileSchema.parse('file' in request && request.file);
          const result = api.preview(input);
          if (wrongDigest) { wrongDigest=false; return reply({...result,digest:'0'.repeat(64)}); }
          return reply(result);
        }
        case 'profile': return reply(api.profile());
        case 'next': return reply(api.nextPractice());
        case 'today': return reply(api.todayPractice());
        case 'status': return reply(status);
        case 'materials': return reply(api.archivedCatalog());
        case 'material': {
          const result=api.archivedMaterial(id);
          if (wrongVersion) {wrongVersion=false;return reply({...result,revision:99});}
          return reply(result);
        }
        case 'preview': return reply(api.previewMaterial(ReadingMaterialSchema.parse('material' in request && request.material)));
        case 'coverage': return reply(api.coverage(AssessmentSyllabusSchema.parse('syllabus' in request && request.syllabus)));
        case 'papers': return reply(api.list());
        case 'paper':
          if (mismatch) { mismatch=false;return reply(api.read(graded.id)); }
          return reply(api.read(id));
        case 'pending': return reply(api.pending());
      }
    }
    throw new Error(name);
  };
  const wait = async (test: () => boolean) => {
    for (let i = 0; i < 140 && !test(); i++) await act(async () => { await Bun.sleep(12); });
    expect(test(), doc.body.textContent ?? '').toBe(true);
  };
  const see = (text: string) => wait(() => !!doc.body.textContent?.includes(text));
  const click = async (text: string) => {
    const b = [...doc.querySelectorAll('button')].find(el => el.textContent?.trim().startsWith(text));
    expect(b, text).toBeDefined();
    await act(async () => b!.click());
  };
  try {
    onlineManager.setOnline(false);
    globalThis.fetch = Object.assign(async (url: Parameters<typeof fetch>[0]) => {
      http.push(String(url));
      throw new Error('离线测评不应访问 Gateway');
    }, { preconnect: original.preconnect });
    Object.defineProperty(dom.dom.window, '__TAURI__', { value: { core: { invoke } }, configurable: true });
    const { GatewayStartup } = await import('../../components/GatewayStartup.js');
    const render = (ui: React.ReactNode) => act(async () => dom.root.render(
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>));
    await render(<GatewayStartup><p>完整应用</p></GatewayStartup>);
    await see('这个语种还没有卡片');
    await click('英语');
    await see('CET');
    await click('测评题库');
    await see('档案或语种');
    expect(doc.body.textContent).not.toContain(file.label);
    await click('重新读取');
    await see(file.label);
    expect(doc.body.textContent).not.toContain('She ___');
    await click('大纲覆盖');
    await see('检查大纲覆盖');
    await click('检查大纲覆盖');
    await see('已覆盖 0 / 1 题');
    await click('导入与保存');
    await click('载入示例');
    await click('本人原创');
    await click('预览文件');
    await see('预览回执与文件不符');
    await click('预览文件');
    await see('可写入 1');
    const actions = [...doc.querySelectorAll('button')].map(b => b.textContent?.trim());
    expect(actions).toContain('确认导入');
    expect(actions).not.toContain('读取网址');
    expect(actions).not.toContain('PDF 试卷');
    const size = en.library().items.length;
    await click('确认导入');
    await see('档案或语种');
    expect(doc.body.textContent).not.toContain('已写入 1');
    await click('确认导入');
    await see('已写入 0 题，跳过 1 题');
    expect(en.library().items).toHaveLength(size+1);
    await click('清空本次输入');
    expect(doc.body.textContent).not.toContain('可写入 1');
    await click('JSON');
    await click('载入示例');
    await click('获授权');
    await click('预览文件');
    await see('已在题库中');
    await click('清空本次输入');
    await click('阅读原文');
    const picker=doc.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(picker,'files',{value:[new File(['My local article.'],'Local.txt')],configurable:true});
    await act(async () => { picker.dispatchEvent(new dom.dom.window.Event('change',{bubbles:true})); });
    await see('已载入 Local.txt');
    await click('本人原创');
    expect(doc.body.textContent).not.toContain('预览发送内容');
    await click('保存到原文库');
    await see('原文回执与输入不符');
    await click('保存到原文库');
    await see('已保存第 1 版');
    expect(en.archivedCatalog().items).toHaveLength(3);
    await click('试卷记录');
    await see('未交卷');
    await click('未交卷');
    await see('试卷回执不符');
    expect(doc.body.textContent).not.toContain('Third person.');
    await click('重新读取');
    await see('草稿已保存到学习库');
    expect(doc.querySelector<HTMLInputElement>('input[aria-label="我的答案"]')?.value).toBe('sing');
    expect(doc.body.textContent).not.toContain('参考答案');
    await click('返回试卷');
    await click('已交卷');
    await see('Third person.');
    await see('得分 1 / 1');
    await click('大纲覆盖');
    await see('检查大纲覆盖');
    await click('检查大纲覆盖');
    await see('已覆盖 1 / 1 题');
    await see('图书馆开放日示例 · q1');
    expect(doc.body.textContent).not.toContain('准备 AI 补题');
    await click('题库目录');
    await see('图书馆开放日示例');
    const select = doc.querySelector<HTMLButtonElement>('button[aria-label="选择 q1"]');
    expect(select).not.toBeNull();
    await act(async () => select!.click());
    const count = en.list().length;
    await click('开始练习');
    await see('开卷回执不符');
    await click('开始练习');
    await see('When does the library open?');
    expect(en.list()).toHaveLength(count + 1);
    const finish = () => [...doc.querySelectorAll('button')].find(b => b.textContent?.includes('交卷并查看解析'));
    expect(finish()?.disabled).toBe(true);
    expect(doc.body.textContent).not.toContain('on Friday 明确');
    await click('AFriday');
    await click('用了帮助');
    await click('保存草稿');
    await see('作答回执不符');
    await click('保存草稿');
    await see('草稿已保存到学习库');
    expect(en.read(opened)).toMatchObject({answers:['A'],assistance:'assisted',revision:1});
    await click('BSunday');
    await en.answer(opened, {revision:1,answers:[''],assistance:'assisted'}, 'draft');
    await click('保存草稿');
    await see('保存未确认');
    await click('核对回执');
    await see('本机暂存和学习库有差异');
    expect(en.read(opened).answers).toEqual(['']);
    await click('保留本机作答');
    await click('保存草稿');
    await see('草稿已保存到学习库');
    expect(en.read(opened)).toMatchObject({answers:['B'],assistance:'assisted',revision:3});
    await click('返回题库目录');
    client.removeQueries({ type: 'inactive' });
    await click('试卷记录');
    await see('题库练习 · 1 题');
    const resume = [...doc.querySelectorAll('li')].find(row => row.textContent?.includes('题库练习 · 1 题'))?.querySelector('button');
    expect(resume).toBeDefined();
    await act(async () => resume!.click());
    await see('When does the library open?');
    await see('已答 1 / 1 题');
    wrongSave = true;
    await click('AFriday');
    await click('保存草稿');
    await see('作答回执不符');
    await click('核对回执');
    await see('草稿已保存到学习库');
    expect(doc.body.textContent).not.toContain('保存未确认');
    expect(en.read(opened)).toMatchObject({answers:['A'],assistance:'assisted',revision:4});
    await see('今日答题 1 / 5');
    await click('BSunday');
    await click('交卷并查看解析');
    await see('作答回执不符');
    expect(doc.body.textContent).not.toContain('参考答案');
    await click('交卷并查看解析');
    await see('得分 0 / 1');
    await see('参考答案 A');
    await see('今日答题 2 / 5');
    expect(finish()).toBeUndefined();
    expect(en.read(opened)).toMatchObject({answers:['B'],assistance:'assisted',revision:5,status:'submitted'});
    expect(doc.body.textContent).not.toContain('追问本题');
    expect(dom.dom.window.localStorage.getItem('lexdistill-assessment:' + JSON.stringify([userId,'en',opened]))).toBeNull();
    await click('返回试卷');
    await click('未交卷');
    await see('She ___ well.');
    wrongSubmit = true;
    await click('交卷并查看解析');
    await see('作答回执不符');
    await click('核对回执');
    await see('Third person.');
    await see('今日答题 3 / 5');
    expect(en.read(draft.id)).toMatchObject({revision:2,status:'submitted'});
    await click('待审题目');
    await see('题干问时间');
    const approve = () => [...doc.querySelectorAll('button')].find(b => b.textContent?.trim() === '确认可用');
    expect(approve()?.disabled).toBe(true);
    expect(doc.body.textContent).not.toContain('独立盲答');
    await click('弃用此题');
    await see('当前没有待审题目');
    expect(en.pending().items).toHaveLength(0);
    await click('大纲覆盖');
    await see('检查大纲覆盖');
    await click('检查大纲覆盖');
    await see('已覆盖 0 / 1 题');
    await see('缺 1 题');
    expect(doc.body.textContent).not.toContain('按大纲开卷');
    await click('允许复用旧材料');
    await click('检查大纲覆盖');
    await see('已覆盖 1 / 1 题');
    const beforeExam = en.list().length;
    await click('按大纲开卷');
    await see('开卷回执不符');
    await click('按大纲开卷');
    await see('When does the library open?');
    expect(en.list()).toHaveLength(beforeExam + 1);
    expect(en.read(opened).syllabus?.materials).toBe('any');
    await click('返回大纲覆盖');
    expect(doc.body.textContent).not.toContain('按大纲开卷');
    await click('原文库');
    await see('Old walk · 第 2 版');
    expect(doc.body.textContent).not.toContain('We walked');
    const viewWalk = async () => {
      const button=doc.querySelector<HTMLButtonElement>('button[aria-label="查看原文 Old walk 第 2 版"]');
      expect(button).not.toBeNull();
      await act(async () => button!.click());
    };
    await viewWalk();
    await see('原文版本不符');
    expect(doc.body.textContent).not.toContain('We walked');
    await viewWalk();
    await see('We walked to the station.');
    const beforeCheck = en.profile().remaining;
    await click('练习建议');
    await see('区分原文反驳与未提及');
    await click('开始阅读小测');
    await see('已答 0 / 3 题');
    const check = en.read(opened);
    expect(check.mode).toBe('check');
    expect(en.profile().remaining).toBe(beforeCheck - 3);
    expect(doc.body.textContent).not.toContain('参考答案');
    await click('返回练习建议');
    // A cached recommendation is shown while the active paper is being rechecked.
    await wait(() => [...doc.querySelectorAll('button')].some(b =>
      b.textContent?.trim() === '继续阅读小测' && !b.disabled));
    await click('继续阅读小测');
    await see(check.items[0]!.prompt);
    await click('独立作答');
    await click('ATrue');
    await click('下一题');
    await click('BFalse');
    await click('下一题');
    await click('CNot Given');
    await click('交卷并查看解析');
    await see('参考答案');
    const originalPaper = en.read(check.id);
    const originalProfile = en.profile();
    await click('暂停本题统计');
    await see('恢复本题统计');
    expect(en.profile().first.total).toBe(originalProfile.first.total - 1);
    expect(en.read(check.id).answers).toEqual(originalPaper.answers);
    expect(doc.body.textContent).not.toContain('重做本卷');
    await click('恢复本题统计');
    await see('重做本卷');
    expect(en.profile().first).toEqual(originalProfile.first);
    expect(en.read(check.id)).toEqual(originalPaper);
    await click('返回练习建议');
    await see('今日加练');
    await see('区分原文反驳与未提及');
    await click('推荐下一组');
    await see('刷新推荐');
    await see('补充独立样本');
    expect(doc.body.textContent).not.toContain('确认练习');
    await see('提前练习新题');
    await click('查看小测依据');
    await click('20');
    await see('参考答案');
    await click('重做本卷');
    await see('已答 0 / 3 题');
    expect(opened).not.toBe(check.id);
    expect(en.read(opened).items).toEqual(check.items);
    expect(en.profile().remaining).toBe(beforeCheck - 3);
    expect(doc.body.textContent).not.toContain('参考答案');
    const extra = {...file, label:'Practice', text:JSON.stringify(Array.from({length:7}, (_,i) => ({
      language:'en', id:'extra'+i, type:'fill', skillId:'en.grammar.present',
      prompt:'She ___ well '+i, answers:['sings'], explanation:'Third person.',
    })))};
    en.commit(extra,en.preview(extra).token);
    await click('返回练习建议');
    await see('查看加练题源');
    await click('查看加练题源');
    await click('确认练习 3 题');
    await see('已答 0 / 3 题');
    const daily = opened;
    expect(en.todayPractice().result).toEqual({state:'resume',paperId:daily});
    await click('返回练习建议');
    await see('继续加练');
    await click('继续加练');
    await see('已答 0 / 3 题');
    await click('返回练习建议');
    await click('推荐下一组');
    await see('确认练习 3 题');
    const beforePractice = en.list().length;
    await click('确认练习 3 题');
    await see('开卷回执不符');
    await click('确认练习 3 题');
    await see('已答 0 / 3 题');
    expect(en.list()).toHaveLength(beforePractice + 1);
    expect(opened).not.toBe(daily);
    expect(en.read(opened).mode).toBe('practice');
    const valid = seedReviewChoice(repo,userId);
    await click('待审题目');
    await see('Where do tours start?');
    expect(approve()?.disabled).toBe(false);
    expect(doc.body.textContent).not.toContain('独立盲答');
    await click('确认可用');
    await see('当前没有待审题目');
    expect(en.library().items.find(q => q.versionId === valid)?.state).toBe('approved');
    await click('日语');
    await see('JLPT');
    await click('测评题库');
    await see('暂无测评题目');
    expect(doc.body.textContent).not.toContain('lighthouse');
    await click('原文库');
    await see('暂无归档原文');
    expect(doc.body.textContent).not.toContain('We walked');
    await click('练习建议');
    await see('仅为主语种提供今日加练');
    expect(doc.body.textContent).not.toContain('区分原文反驳与未提及');
    expect(doc.body.textContent).not.toContain('继续阅读小测');
    await click('推荐下一组');
    await see('暂无需要推荐的分项');
    const { useMaterialAnalysis } = await import('../../components/assessment/useMaterialAnalysis.js');
    const excerpt=ReadingMaterialSchema.parse({label:originalText.label,url:null,rights:originalText.rights,type:'fill',text:originalText.text});
    function Preview() {
      const { preview }=useMaterialAnalysis({userId,language:'en'});
      return <button onClick={()=>preview.mutate(excerpt)}>{preview.data?.material.text ?? '本地预览'}</button>;
    }
    await render(<Preview />);
    await click('本地预览');
    await see(originalText.text);
    const { useAssessmentTask } = await import('../../queries/assessment-task.js');
    let recheck!: ReturnType<typeof useAssessmentTask>['status']['mutateAsync'];
    function StatusCheck() {
      const task = useAssessmentTask({ userId, language:'en' }, 'coach', () => { throw new Error('unexpected model task'); });
      recheck = task.status.mutateAsync;
      return <p>{task.status.error?.message ?? task.status.data?.status}</p>;
    }
    await render(<StatusCheck />);
    await act(async () => {
      expect(await recheck({id:'old',cancel:false})).toEqual(status);
    });
    await see('unconfirmed');
    await act(async () => {
      await expect(recheck({id:'other',cancel:false})).rejects.toThrow('请求身份不符');
    });
    await see('请求身份不符');
    expect(http).toEqual([]);
  } finally {
    await act(async () => dom.root.render(null));
    globalThis.fetch = original;
    onlineManager.setOnline(online);
    dom.teardown();
    client.clear();
    repo.getRawDb().close();
  }
}, 20000);
