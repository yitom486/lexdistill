# LexDistill - 学习者领域模型规格说明书 (Learner Model Specification)

> 学习资产保存在本机学习库。第六节描述已实现的 Beta 证据与复测，第一至五节的类型片段保留为早期概念示例。实际接口以 [learner-core](../packages/learner-core/src/index.ts)、[protocol](../packages/protocol/src/index.ts) 和[学习库迁移](../packages/storage-sqlite/src/migrations/index.ts)为准。

---

## 一、用户与语言能力档案 (User & LanguageProfile)

```typescript
export interface UserProfile {
  id: string;                      // 用户全局唯一 ID
  displayName: string;
  activeLanguage: 'ja' | 'en';     // 当前主修外语
  languageProfiles: Record<'ja' | 'en', LanguageProfile>;
  createdAt: string;
}

export interface LanguageProfile {
  targetLanguage: 'ja' | 'en';
  overallLevel: string;            // 日语: 'N5' | 'N4' | 'N3' | 'N2' | 'N1'; 英语: 'A1' | 'A2' | 'B1' | 'B2' | 'C1'
  studyStreakDays: number;         // 连续学习天数
  totalExercisesCompleted: number; // 总做题数
  totalCardsReviewed: number;      // 总复习卡片数
  dailyGoalMinutes: number;        // 每日目标时长
}
```

---

## 二、多维能力画像与优势/缺陷量化 (Skill Profile)

```typescript
export type SkillDimension = 
  | 'VOCABULARY'          // 词汇广度、释义精准度与辨析
  | 'GRAMMAR'             // 语法规则、句式变形与接续
  | 'LISTENING'           // 听辨音准、语速适应与连音识别
  | 'NUANCE_PRAGMATIC'    // 语境恰当度、敬语体与地道表达
  | 'READING';            // 长难句解析与快速阅读

export interface SkillMetric {
  id: string;                      // 知识点标识 (如 'jp.particle.ni_vs_de')
  dimension: SkillDimension;
  name: string;                    // 如 '助词「に」与「で」的场所功能区分'
  proficiency: number;             // 熟练度得分 (0.00 ~ 1.00)
  totalAttempts: number;           // 针对此技能点的历史作答总数
  correctAttempts: number;         // 正确作答次数
  consecutiveErrors: number;       // 最近连续出错次数
  status: 'STRENGTH' | 'NORMAL' | 'WEAKNESS'; // 动态归类
  lastPracticedAt?: string;
}
```

### 2.1 常规练习提醒

[practiceStatus](../packages/learner-core/src/profile.ts) 对不足两次的记录保留 NORMAL。连续错误至少两次时标记 WEAKNESS。其余记录从五次起按熟练度提示，低于 0.60 时提醒复习，达到 0.85 且近期没有连续错误时标记 STRENGTH。旧汇总缺少题目身份，无法判断练习是否独立。这些标签只作练习提醒，不用于阅读小测的能力估计，也不自动发送给出题模型。

---

## 三、学习卡片与 FSRS 记忆衰减调度

卡片不仅用于背单词，还支持语法和混淆句型复习：

```typescript
export interface FlashcardItem {
  id: string;
  userId: string;
  type: 'VOCABULARY' | 'GRAMMAR' | 'CONFUSION_PAIR';
  front: string;                   // 正面提示 (词汇、句型骨架)
  back: string;                    // 背面解析 (释义、接续公式、例句)
  phonetic?: string;               // 假名注音或音标
  audioUrl?: string;               // 示范发音
  tags: string[];                  // 技能与考点标签
  
  // FSRS (Free Spaced Repetition Scheduler) 记忆状态
  fsrs: {
    stability: number;             // 记忆稳定度 (S)
    difficulty: number;            // 难度因子 (D, 1~10)
    reps: number;                  // 总复习次数
    lapses: number;                // 遗忘重学次数
    lastReviewedAt?: string;       // 上次复习时间戳
    dueAt: string;                 // 下次应复习时间戳
    state: 'NEW' | 'LEARNING' | 'REVIEW' | 'RELEARNING';
  };
}
```

---

## 四、做题记录与全功能错题本 (Mistake Notebook)

```typescript
export interface QuizAttemptRecord {
  id: string;
  userId: string;
  questionId: string;
  questionContent: string;
  userAnswer: string;
  correctAnswer: string;
  isCorrect: boolean;
  score: number;
  timeSpentMs: number;
  testedSkillId: string;
  createdAt: string;
}

export interface MistakeRecord {
  id: string;
  userId: string;
  questionId: string;
  questionSnapshot: {
    prompt: string;
    content: string;
    options?: string[];
    correctAnswer: string;
    explanation: string;
  };
  userLastAnswer: string;
  
  // 错因归因分类
  errorCategory: 
    | 'PARTICLE'           // 助词/介词混淆
    | 'TENSE'              // 时态错位
    | 'WORD_CHOICE'        // 近义词搭配不当
    | 'SYNTAX'             // 句法倒装或接续错误
    | 'COLLOCATION'        // 固定短语误用
    | 'PRONUNCIATION'      // 听音辨析失误
    | 'OTHER';

  aiDiagnosis: string;             // AI 给出的深度错因剖析
  motherTongueInterference?: string;// 母语负迁移原因提示
  
  // 巩固与攻克状态
  retryCount: number;              // 错题重做次数
  consecutiveCorrect: number;      // 重做连续答对次数
  isResolved: boolean;             // 是否彻底攻克 (consecutiveCorrect >= 2 时置为 true)
  recordedAt: string;
  lastRetriedAt?: string;
}
```

---

## 五、持久化数据仓库接口 (`LearnerRepository`)

桌面交付由 Gateway 访问 SQLite 学习库。以下保留早期仓库接口示意。

```typescript
export interface LearnerRepository {
  // 画像与指标
  getUserProfile(userId: string): Promise<UserProfile | null>;
  saveUserProfile(profile: UserProfile): Promise<void>;
  getSkillMetrics(userId: string): Promise<SkillMetric[]>;
  updateSkillMetric(userId: string, metric: Partial<SkillMetric> & { id: string }): Promise<void>;

  // 卡片
  getDueCards(userId: string, limit: number): Promise<FlashcardItem[]>;
  saveCard(card: FlashcardItem): Promise<void>;

  // 做题与错题
  recordQuizAttempt(attempt: QuizAttemptRecord): Promise<void>;
  saveMistake(mistake: MistakeRecord): Promise<void>;
  getMistakes(userId: string, filter?: { resolved?: boolean; dimension?: SkillDimension }): Promise<MistakeEntry[]>;
  updateMistakeResolution(mistakeId: string, isResolved: boolean, consecutiveCorrect: number): Promise<void>;
}
```

---

## 六、Beta 作答证据与复测

### 全部作答依据

[历史读取](../apps/gateway/src/modules/learning-progress/persistence/practice-history.ts) 依据学员、语种和题目归属读取阅读与复习、考试专项、普通练习、旧生成题库、写作翻译及新版测验。关联到普通练习的生成题提交只计一次。每条记录带稳定引用及日期，整段阅读可能包含多道题。对账失败时报告不可用，不能以空结果代替。

[practice-history 1.6.0](../packages/learning-algorithms/src/practice-observations-v1.ts) 分开显示客观首条记录、重做、来源或条件不明、自评、模型判分、未批改及失败。新版测验还按内置、文件、审核过的 AI 题、考点、题型、标注级别分组。在每组中，自报独立且首次开卷的材料、独立作答且材料已开过、用了帮助、条件未确认互斥。第一次开卷不证明从未见过题目。导入和审核都可能提前见到答案。不同来源的难度标签没有等值关系。

写作回执与本次语种、考点、评分时间、模型及量规核验一致后，才保留一条模型批改观察。写作分数表示该模型对当次作答的评价，首见与帮助情况未知，客观答对数为空。旧回执无法还原这些字段，不通过当前偏好或最近活动推断。写作记录不改变阅读小测估计，也不会随小测助教摘要发送。

### 分项进度

语种档案的 learnerLevel 表示当前学习档位。自评设置和通过定级测试都可改变这个值，现有档案未保留独立的首次自评字段。分项统计只读取作答证据，不能用当前档位推断历史自评或考试成绩。

[分项规则](../packages/learning-algorithms/src/practice-stage.ts)对每个题库分组单独计算，读的是完整作答历史。只使用已交卷、仍有效、按答案判分、自报独立、首次开卷且材料未开过的题目。自评起点、目标分数、模型分、旧材料和重做不参与。开卷和交卷时刻纳入输入指纹。

按交卷时间从近到远取至少三道符合条件的题，边界处同一时刻交卷的全部保留。取这组最早开卷时间减去 24 小时，从此前已交卷的记录按同样方法取早前一组。这样不能靠提前开卷隔天提交来满足间隔。两组均至少三题、各自答对至少三分之二才显示「跨天复现」。最近组不足三题时仅积累样本。最近组未达门槛时建议巩固，达到但缺少早前达标组时建议复测。优先链接最近一组的错题。

[错题复测](../packages/learning-algorithms/src/mistake-follow-up.ts)单独跟踪上述独立新材料首答中答错的题目。相同用户和语种下按题目版本匹配，取同来源类别中最近一次合格的独立重做。按开卷顺序处理，上次有效交卷到本次开卷需至少 24 小时。过早、使用帮助或条件未知的提交均推迟下次窗口，不覆盖上一次合格结果。并行试卷取已处理记录中最晚的交卷时间。每道首答错题只计一次，分为未满条件、最近合格重做答对或仍错。纠正后再次独立复测仍可能答错。重做不改变新材料分母、阶段或自评。

[换材料验证](../packages/learning-algorithms/src/practice-stage.ts)使用和分项相同的考点、题源类别、题型及标注难度。起点来自自报独立新材料首答后，同题同版本间隔至少 24 小时再次开卷且独立答对的提交。首答正确和首答错误的题均可产生起点。同一题连续合格重做答对时保留这段连续答对中的第一次，合格重做又错则取消该题的起点。分项取各题中时间最晚的有效起点，界面可回查原卷。缺少起点时只展示已有分项证据。

从起点交卷至少 24 小时后才开卷的新材料中，取最近至少三道自报独立首答，保留交卷时间相同的整组。交卷前或同一时刻已在本机原文库保存的同文不进入此子集，之后保存不追溯改变成绩。普通题库首次开卷分母维持原口径。少于三题时仅收集样本，否则按三分之二的练习门槛提示达标或巩固。换材料成绩是首答分组的子集，不能与首答相加。能识别本机规范化同文，不能排除改写、节选、导入审核或外部阅读造成的熟悉效应。该观察不证明掌握整个技能或重做引起了进步。

[下一组练习](../apps/gateway/src/modules/learning-progress/assessment/next-practice.ts)只推荐有练习记录的文件题或 AI 题分项，通常跳过已跨天复现的分项。若已有独立重做成功记录且换材料样本不足或表现未达标，仍可推荐同组新材料，排除原文库已保存同文。若有错题最近一次合格重做仍错，且其交卷时间不早于本分项最后一次独立新材料交卷，则优先推荐同组新材料。下一次独立新材料交卷后按新证据排序。筛选同考点、来源类型、题型和标注等级的已批准版本，未标级别单独匹配。排除已开卷的材料，包括未交卷的试卷。优先可立即凑齐三篇的分项，再按跨日仍错、换材料后需巩固、其他需巩固、待换材料验证、到期复测、积累样本、暂无独立记录排序，同档取近期答对比例较低者。同时存在新材料复测和重做后换材料等待时间时，采用较晚的开卷下限。预览不计开卷，确认时重新核对推荐。未开卷无法保证学员没有在审核时见过材料。

这套门槛用于练习排序和反馈，尚无真实学员校准。两组的原始题数和正确数应与结论一起阅读。不同来源、题型和标注等级分别观察，不合成为语言总分，也不据此自动调整课程难度。

[今日加练](../apps/gateway/src/modules/learning-progress/assessment/today-practice.ts)沿用下一组练习的选材和开卷限制，额外要求该组有自报独立新材料首答。仅作为当日的可选项，保留固定计划的任务、排序和进度口径。交卷按题量一次写入当日活动，可达成既有做题目标。草稿、重放回执和复盘不增加题量。首页使用带日期的推荐凭据，过 UTC 日或换语种后需重新核对。从分项或首页打开的推荐卷共享状态，优先续答最近未交的推荐卷，其次显示今天最近一次推荐卷交卷的有效题数、答对数和帮助条件。普通自由组卷不改变这一状态，仍可能影响题源余量。

**首答正确后的复测。** 采用与错题相同的版本、来源和间隔规则。`retention.total` 为有合格复测的首答正确题数，`retention.correct` 为最近合格复测仍对的题数。两者之差为转错数，用首答正确题数减去复测题数得到未复测数。例子里若首对 5 道，隔天只重做 2 道并答对 1 道，则仍对 1 道、转错 1 道、未复测 3 道。不能由此推断遗忘原因、记忆半衰期或未来考试成绩。

### 英语阅读小测

[reading-evidence 1.1.0](../packages/learning-algorithms/src/reading-evidence-v1.ts) 只使用内置英语判断题。按开卷时间识别接触顺序，记录题目、材料、作答条件和判分依据。每轮三篇，18 篇材料用完后允许复盘与重做。暂停有问题的版本后重新计算，历史原答和当时的活动保留。恢复需由原试卷发起。开卷前已导入题库或保存到原文库的相同材料会退出新题池。开卷期间导入相同原文，独立作答记为熟悉材料。交卷后的导入不会回溯改变原判断。同文识别使用规范化文本指纹，未进行近义改写识别。

| 观察 | 解释范围 |
|---|---|
| 自报独立首答 | 自报未借助帮助的首次新题、新材料，按原文支持、反驳、未提及分别列出分母及正确数，记录反驳与未提及互相误判的次数。无分母时该类保持未知 |
| 重做和熟悉材料 | 以前开过同一题归为重做。首次遇到的问题若使用旧材料则另列。用了帮助或条件未知时单独统计 |
| 跨日同题与跨日新材料 | 同题按上次有效作答到本次开卷计算，新材料按上一轮有效小测交卷到新开卷计算。均要求至少 24 小时，属于前面分组的子集 |
| 同类题估计 | 只对至少 3 个自报独立首答、不同新材料的结果使用 Beta(1,1) 先验。答对 k 题、总计 n 题时，后验为 Beta(k+1,n−k+1)，均值为 (k+1)/(n+2)，区间取 5% 和 95% 分位。假定同类题可比，题目未经校准，区间不涵盖选题偏差和自报误差 |
| 最近建议前后 | 只按最近一次授权复盘的生成时间，分别列出生成之前交卷及生成至少 24 小时后开卷的独立新材料和同题结果。不能推断是否阅读建议或学习的因果效果 |

[阅读画像](../apps/gateway/src/modules/learning-progress/assessment/reading-profile.ts)同时给出建议对照的开卷下限和下次换材料时刻。后者使用最近有效小测提交后 24 小时与最近建议生成后 24 小时中的较晚值。界面将分钟向上取整，判定仍用真实开卷时间。独立首答有反向混淆时，可在本机对照例句。例句不写入证据，不随预览发送。

[离线比较](../packages/learning-algorithms/src/reading-comparison-v1.ts) 以整卷留出，训练只用开卷前至少 24 小时的独立新材料，排除重复材料。比较频率、Beta 平滑和固定参数 BKT 的 Brier 误差、预测均值偏差、覆盖样本。没有可用留出集时指标为空。BKT 参数尚未校准。卡片记忆仍由 FSRS 处理，题目答对率、记忆排程与考试水平分别解释。

### 给助教的内容

[定向练习](../apps/gateway/src/modules/learning-progress/assessment/focus.ts)只读取选定考点、来源类别、题型和级别的一组。使用有效独立首答总计、最近和早前组、错题纠正、首对复测、换材料结果与本地阶段。所有比值保留分子与分母，分组可重叠。未形成早前组或换材料起点时对应字段为 null，已建立观察但没有合格样本时总数为 0。两者均不得用作肯定或否定判断。考点与级别沿用题目标注，未经跨来源校准。模型须指出一项有记录的依据，不能据此判定讲解必然正确。

[教学重点](../packages/learning-algorithms/src/practice-stage.ts)按以下顺序选择一个有依据的分项。若最近一次有效重做仍错的时间不早于最近独立新题，且重做至少三题、纠正不足三分之二，优先看重做。其余情况依次看换材料表现、最近独立新题、首答正确后的复测、首答错误后的重做。至少三题且答对不足三分之二时才选作巩固重点。没有达到这一条件的分项时参考最近一组，样本不足只建议继续观察。所选字段随摘要显示，模型必须引用该项。该选择只针对当次讲解，不代表长期能力或遗忘原因。

新题始终属于 AI 题，审核收录后进入相应的 AI 题组。导入题或内置题发起的定向练习不会补足原组的换材料样本。建议仅供当次参考，不写入学习计划、分数或学习档位。

普通对话与批改保持隔离。英语小测交卷后可先查看本次的汇总字段，确认后发起独立复盘。题目来源、原答、学员标识和私人笔记不进入这条提示。模型输出只给练习建议，不写回分数。授权边界和异常处理见[运行时](agent-runtime.md#五上游学习者画像注入状态与多视角路线图)。试用步骤见[题库与测验](user-guide/assessment.md)。
