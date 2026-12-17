import type { BlindReceipt } from '@lexdistill/protocol';

// 2026-12-17, opt-in quality-panel. Only synthetic identifiers, content hashes and outcomes.
type Observation = Pick<BlindReceipt, 'modelId' | 'answer' | 'verdict'> & { id: string; digest: string };
export const pilot: readonly Observation[] = [
  {"id":"en-8","digest":"2d0d41d92770722eaf781a4a7b259bdecf4a444cd91d348ce657ee914c9dd92e","modelId":"gpt-6-luna","verdict":"disagree","answer":"A"},
  {"id":"en-9","digest":"e88a0f62b0a50a1347d19dd5806f5dd6b68c6277838c4091636cdefb3f1c38d7","modelId":"gpt-6-luna","verdict":"ambiguous","answer":null},
  {"id":"en-10","digest":"bcffbce02ede14fc808484a8de3be03de24800ecff7b02e1b4e4d8715856625b","modelId":"gpt-6-luna","verdict":"unsupported","answer":null},
  {"id":"ja-8","digest":"a5815e0b6e25af38c6b29addc161273ee2220ac91aa33605c6bd83d98cc82e88","modelId":"gpt-6-luna","verdict":"disagree","answer":"B"},
  {"id":"ja-9","digest":"60c02a88ad924eadf03cb1249bd5a105c408a10f3e6d7ae7d7228be1f4ad8cb8","modelId":"gpt-6-luna","verdict":"ambiguous","answer":null},
  {"id":"ja-10","digest":"d9e11df9139738f2be2f18a7aca388cdb57d41807b885ff64bbf9706fc5cad14","modelId":"gpt-6-luna","verdict":"unsupported","answer":null},
  {"id":"ko-8","digest":"59fd9af2ee7f45ce61b1f27569e7006dfde104ffc7805e41e1d9c3da7682fa24","modelId":"gpt-6-luna","verdict":"disagree","answer":"A"},
  {"id":"ko-9","digest":"5800a8a38c10b148647ccf88a2092e1a9473d7f25a922c3ef616fbc331904715","modelId":"gpt-6-luna","verdict":"ambiguous","answer":null},
  {"id":"ko-10","digest":"7debf4a7a6c69e2bba6ee2d4d0b966f362e2a74236903ca822f59d849e0996c1","modelId":"gpt-6-luna","verdict":"unsupported","answer":null},
  {"id":"en-11","digest":"d0a8aaca396fe3cc4f8d495abe8d725b1e701d0affdb7945d5a12bc829c45e4d","modelId":"gpt-6-luna","verdict":"agree","answer":"A"},
  {"id":"ja-11","digest":"9e1d900c2f7007b1237da734e9bdd763c8314992c8fd926d0b316cfb35093362","modelId":"gpt-6-luna","verdict":"agree","answer":"B"},
  {"id":"ko-11","digest":"cf6e70d7763ee24c230db809d500f85f56b7c2e8d49769c76ff8d2fab6f37980","modelId":"gpt-6-luna","verdict":"agree","answer":"A"},
];
