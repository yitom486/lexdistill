import { ReadingCheckSkill, AssessmentContentSchema, type AssessmentContent, type AssessmentProvenance } from '@lexdistill/protocol';
import { evidenceHash } from '../persistence/evidence-hash.js';

export const READING_SKILL = ReadingCheckSkill;

// Original short passages. Keep ids stable. Change the revision when editing a prompt, material or key.
const prompts: [string, string, string, 'A' | 'B' | 'C', string][] = [
  ['bike', 'Riders can borrow a city bike for up to two hours. The first thirty minutes are free. After that, each half hour costs one pound.',
    'There is no charge for a ninety-minute ride.', 'B', '只有前 30 分钟免费，90 分钟已超出免费时间。原文给出了相反的信息。'],
  ['orchard', 'A school planted an orchard in March. Parents donated tools, and students watered the trees throughout spring.',
    'All the trees were apple trees.', 'C', '原文交代了参与者和季节，没有说明果树种类。无法确定是否全是苹果树。'],
  ['ferry', 'On weekdays the island ferry leaves at 8 a.m. At weekends it leaves one hour later. The trip takes twenty minutes.',
    'The Saturday ferry departs at 9 a.m.', 'A', '周末比工作日晚一小时，8 点加一小时即 9 点。注意题目问的是出发时间。'],
  ['gallery', 'The gallery will remain open during the roof repairs. Visitors must use the east door until the work is complete.',
    'Visitors can still enter the gallery while the roof is being repaired.', 'A', 'remain open 说明照常开放。入口变化并不表示闭馆。'],
  ['market', 'The farmers’ market now runs every Friday instead of Saturday. Its location and opening time have stayed the same.',
    'The market has moved to a different location.', 'B', '原文明确说地点没有变，变化的是开市日期。'],
  ['choir', 'The community choir rehearses on Tuesdays. Its twenty members are preparing for a concert in June.',
    'The concert will take place outdoors.', 'C', '文中只有排练日、人数和演出月份，未交代室内还是室外。'],
  ['train', 'Train tickets can be purchased online or at the station. Both methods cost the same, but only the website accepts international cards.',
    'Buying a ticket online is cheaper than buying it at the station.', 'B', 'Both methods cost the same 直接否定了网上买更便宜。'],
  ['museum', 'A museum started offering audio guides in Spanish in April. It already had guides in English and French.',
    'French audio guides were available before April.', 'A', 'already had 表示西班牙语导览推出前已经有法语版本。'],
  ['cafe', 'A new café opened next to the station in May. It serves breakfast from seven until eleven and closes at three.',
    'Most of its customers travel by train.', 'C', '靠近车站不能证明顾客的出行方式，原文没有提供顾客比例。'],
  ['pool', 'The outdoor pool opens in June and closes at the end of August. The indoor pool is open all year.',
    'Swimming lessons are offered in the indoor pool.', 'C', '全年开放只说明开放时间，未说明是否开课。'],
  ['books', 'Every registered reader can borrow up to five printed books and two e-books at a time. Magazines must stay in the library.',
    'Registered readers can take magazines home.', 'B', 'must stay in the library 明确规定杂志不得外借。'],
  ['trail', 'The north trail is closed after a landslide. Walkers can reach the summit by following the longer south trail.',
    'There is still a route to the summit.', 'A', '南线仍可通往山顶，北线关闭不等于所有路线关闭。'],
  ['workshop', 'The pottery workshop has space for ten adults. Participants must book in advance. All materials are included in the fee.',
    'Participants have to pay separately for clay.', 'B', '费用已包含所有材料，黏土无需另付费。'],
  ['bus', 'A bus connects the two villages six times a day. The council added a late service last winter.',
    'The bus is more popular with tourists than with residents.', 'C', '班次和新增服务没有说明乘客构成或受欢迎程度。'],
  ['garden', 'Volunteers meet in the community garden on the first Sunday of each month. They share any vegetables they harvest.',
    'Volunteers divide the vegetables they pick among themselves.', 'A', 'share any vegetables they harvest 与题干的 divide ... among themselves 同义。'],
  ['bakery', 'The bakery delivers bread to three local schools. It has used an electric van for these deliveries since May.',
    'The bakery began supplying the schools in May.', 'C', '五月是开始用电动车的时间，供货开始日期没有给出。'],
  ['concert', 'The concert was originally scheduled for Thursday but was moved to Friday because of the storm. All tickets remain valid.',
    'People who bought tickets for Thursday can use them on Friday.', 'A', '日期改到周五，原票仍然有效。'],
  ['clinic', 'The clinic accepts walk-in patients in the morning only. Afternoon visits require an appointment.',
    'Patients can visit without an appointment at any time of day.', 'B', '只有上午可直接就诊，下午必须预约。any time 与这个限制矛盾。'],
];

export const readingChecks: { externalId: string; content: AssessmentContent }[] = prompts.map(
  ([externalId, passage, prompt, answer, explanation]) => ({
    externalId, content: AssessmentContentSchema.parse({
      type: 'choice', skillId: READING_SKILL, passage, prompt, level: null,
      options: ['True', 'False', 'Not Given'], answer, explanation,
    }),
  }),
);

export const checkProvenance: AssessmentProvenance = {
  kind: 'bundled', label: '英语阅读 · 辨别反驳与信息不足', url: null, rights: 'LexDistill 原创练习',
  parser: 'reading-v1', digest: evidenceHash(readingChecks),
};
