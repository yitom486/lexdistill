import { getMorphAnalyzer, coarsePosOfLabel } from '../../../packages/lexicon/src/index.ts';
import { morphology as rules } from '../../../apps/desktop/scripts/morphology-rules.ts';

const inputs = {
  en: [
    ...rules.english.map(([surface]) => surface),
    'AM', 'RUNS', "cat's", "cats'", 'cat’s', 'cities', 'foxes', 'watches', 'buses', 'potatoes', 'shoes',
    'wolves', 'class', 'status', 'analysis', 'serious', 'tried', 'stopped', 'agreed', 'liked', 'walked',
    'lying', 'tying', 'running', 'making', 'playing', 'happier', 'happiest', 'larger', 'largest',
    'bigger', 'biggest', 'quickly', 're-entered', 'a1s', 'went away', '猫', '',
  ],
  ja: [
    ...rules.japanese.map(rule => '語' + rule.suffix),
    'た', 'いった', '食べていました', '書けない', '読んでいる', '楽しくなかった', '走らせられた',
    'かかない', '来ませんでした', 'いっちゃう', '食べさせられました', 'ない', '🇯🇵た', 'none', '',
  ],
  ko: [
    ...rules.korean.map(rule => '먹' + rule.suffix),
    '추워요', '먹었어요', '고마워요', '예뻐요', '들어요', '지어요', '몰라요', '커요', '노래요',
    '갔어요', '들어갔다', '안 먹어요', '못들어요', '못 갑니다', '갑니까', '해요', '했어요', '일해요',
    '가', '다', '있습니다', '🔍갔다', '가고', '안 배', '하지 않아요', '漢字', '',
  ],
};
const cases = [];
for (const lang of ['ja', 'en', 'ko'] as const) {
  const analyzer = getMorphAnalyzer(lang)!;
  for (const surface of new Set(inputs[lang])) {
    cases.push([lang, surface, analyzer.supports(surface) ? analyzer.analyze(surface) : []]);
  }
}
const labels = ['', 'v', 'N', 'a', 's', 'r', '副词', '助動詞', '五段·カ行', 'サ変', '一段动词',
  '形容动词', '名詞', '数词', '名词', '连体', '判断动词', 'auxiliary verb', 'Godan verb', 'adverb',
  'noun (common)', ' i-adjective ', 'adjectival noun', 'Pronoun', 'verb_noun', '未知'];
console.log(JSON.stringify({ rules, cases, labels: labels.map(label => [label, coarsePosOfLabel(label)]) }));
