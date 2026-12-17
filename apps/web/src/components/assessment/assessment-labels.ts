import { ReadingCheckSkill, type AssessmentProvenance } from '@lexdistill/protocol';

const topics = new Map([
  ['en.grammar.article', '冠词'], ['en.grammar.connector', '连接词'], ['en.grammar.inversion', '倒装句'],
  ['en.grammar.subjunctive', '虚拟语气'], ['en.vocab.collocation', '词语搭配'],
  ['jp.grammar.causative_active', '使役表达'], ['jp.grammar.conditional_tara', '条件表达「たら」'],
  ['jp.grammar.reason_kara', '表示原因的「から」'], ['jp.keigo.self_introduction', '敬语自我介绍'],
  ['jp.particle.destination_ni', '表示目的地的「に」'], ['jp.particle.ka', '助词「か」'],
  ['jp.particle.ni_vs_de', '区分「に」和「で」'], ['jp.particle.no', '助词「の」'],
  ['ko.grammar.particle_ege', '助词 에게'], ['ko.grammar.particle_eseo', '助词 에서'],
  ['ko.grammar.particle_iga', '主格助词 이/가'],
  [ReadingCheckSkill, '区分原文反驳与未提及'],
  ['en.reading.detail', '阅读细节'], ['jp.reading.detail', '阅读细节'], ['ko.reading.detail', '阅读细节'],
  ['en.reading.comprehension', '阅读理解'], ['jp.reading.comprehension', '阅读理解'], ['ko.reading.comprehension', '阅读理解'],
]);

export function skillLabel(id: string) {
  const label = topics.get(id);
  return label ? label + '（' + id + '）' : id;
}

export function questionLabel(kind: AssessmentProvenance['kind'], id: string, externalId: string) {
  return kind === 'ai' ? 'AI 题 ' + id.slice(0, 8) : externalId;
}

export const questionKind = { choice: '单选', fill: '填空' };
export const assessmentLanguage = { en: '英语', ja: '日语', ko: '韩语' };
