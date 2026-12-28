import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useExcerptSelection } from './useExcerptSelection.js';
import { useMaterialAnalysis } from './useMaterialAnalysis.js';
import { useMaterialArchive } from './useMaterialArchive.js';
import { ArchiveMaterialSchema, AssessmentSourceSchema, ReadingMaterialSchema, SourceTextSchema, type AssessmentSource, type ReadingMaterial, MaxQuestionFileBytes, QuestionFileSchema, type QuestionFile, type TargetLanguageCode } from '@lexdistill/protocol';
import { assessmentRequest, useQuestionImport, type AssessmentScope } from '../../queries/assessment.js';

const examples = {
  en: ['The library opens on Friday.', 'When does the library open?', 'Friday', 'Sunday', 'on Friday 明确表示星期五。'],
  ja: ['図書館は金曜日に開きます。', '図書館はいつ開きますか。', '金曜日', '日曜日', '金曜日表示星期五。'],
  ko: ['도서관은 금요일에 문을 엽니다.', '도서관은 언제 문을 여나요?', '금요일', '일요일', '금요일 表示星期五。'],
};
function example(language: TargetLanguageCode, format: QuestionFile['format']) {
  const [passage, prompt, a, b, explanation] = examples[language];
  const skillId = (language === 'ja' ? 'jp' : language) + '.reading.detail';
  const fields = { id: 'q1', language, type: 'choice', skillId, passage, prompt, answer: 'A', explanation };
  if (format === 'json') return JSON.stringify([{ ...fields, options: [a, b] }], null, 2);
  return [...Object.keys(fields), 'A', 'B'].join(',') + '\n' + [...Object.values(fields), a, b].join(',');
}

type Inputs = Omit<QuestionFile, 'rights' | 'format'> & {
  rights: QuestionFile['rights'] | null;
  format: AssessmentSource['format'];
  type: ReadingMaterial['type'];
  category: string;
};
const blank: Inputs = { category: '未分类', text: '', label: '', url: null, rights: null, format: 'csv', type: 'choice' };

async function readFile(file: File) {
  if (file.size > MaxQuestionFileBytes) throw new Error('文件超过 1 MiB，请分批导入。');
  if (!/\.(csv|json|txt|md)$/i.test(file.name)) throw new Error('请选择 CSV、JSON、TXT 或 Markdown 文件。');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
  if (!text.trim()) throw new Error('文件是空的。');
  const format: Inputs['format'] = /\.json$/i.test(file.name) ? 'json' : /\.csv$/i.test(file.name) ? 'csv' : 'text';
  return { text, format, label: file.name.replace(/\.[^.]+$/, ''), url: null, filename: file.name };
}

function useSourceReader(scope: AssessmentScope, loaded: (form: Inputs) => void) {
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const read = useMutation({
    retry: false, networkMode: 'always', gcTime: 0,
    mutationFn: async (source: File | AssessmentSource) => {
      if (!('format' in source)) return readFile(source);
      const run = new AbortController();
      controller.current = run;
      try {
        const result = SourceTextSchema.parse(await assessmentRequest(scope, 'import/source', source, run.signal));
        if (run.signal.aborted || result.format !== source.format) throw new Error('读取已取消或格式不符。');
        const url = new URL(result.url);
        const filename = url.pathname.split('/').pop() || url.hostname;
        return { ...result, label: filename.slice(0, 180), filename: result.url };
      } catch (error) {
        if (run.signal.aborted) throw new Error('已取消读取。');
        throw error;
      } finally { controller.current = null; }
    },
    onSuccess: ({ text, format, label, url }) => loaded({ ...blank, format, text, label, url }),
  });
  return { read, cancelRead: () => controller.current?.abort() };
}

export function useImportForm(scope: AssessmentScope, offline = false) {
  const [form, setForm] = useState<Inputs>(blank);
  const fileRef = useRef<HTMLInputElement>(null);
  const { preview, commit } = useQuestionImport(scope);
  const analysis = useMaterialAnalysis(scope);
  const archive = useMaterialArchive(scope, form.format === 'text');
  const { read, cancelRead } = useSourceReader(scope, setForm);
  const busy = archive.busy || read.isPending || preview.isPending || commit.isPending || analysis.busy;
  const excerpts = useExcerptSelection(analysis.reset, busy || read.isError);
  const reset = () => { preview.reset(); commit.reset(); analysis.reset(); archive.reset(); excerpts.reset(); read.reset(); };
  const edit = (patch: Partial<Inputs>) => {
    if (busy) return;
    preview.reset();
    commit.reset();
    analysis.reset();
    archive.reset();
    if (patch.text !== undefined || patch.format) excerpts.reset();
    if (read.isError && (patch.text !== undefined || patch.url !== undefined || patch.format)) read.reset();
    setForm(current => ({ ...current, ...patch }));
  };
  const remote = AssessmentSourceSchema.safeParse({ format: form.format, url: form.url });
  const fetchSource = () => {
    if (offline || !remote.success || busy || form.text) return;
    reset();
    read.mutate(remote.data);
  };
  const clear = () => {
    if (busy) return;
    reset();
    setForm({ ...blank, format: form.format });
  };
  const selectFile = () => {
    const file = fileRef.current?.files?.[0];
    if (!file || busy) return;
    reset();
    read.mutate(file);
  };
  const loadExample = () => {
    if (form.format !== 'text') edit({ ...blank, label: '图书馆开放日示例', format: form.format, text: example(scope.language, form.format) });
  };
  const { format, type, category, ...fields } = form;
  const original = ArchiveMaterialSchema.safeParse({ ...fields, category });
  const canSave = original.success && !read.isError && format === 'text';
  const saveVersion = () => {
    if (original.success && canSave && !busy) archive.save.mutate(original.data);
  };
  const loadVersion = (id: string) => {
    if (busy || form.text || format !== 'text') return;
    reset();
    archive.load.mutate(id, { onSuccess: data => setForm({ ...data.material, format, type }) });
  };
  const [first, ...rest] = excerpts.items;
  const excerpt = ReadingMaterialSchema.safeParse({ ...fields, type, text: excerpts.candidate?.text });
  const previewSelection = () => {
    if (!offline && !busy && !read.isError && format === 'text' && !first && excerpt.success) {
      analysis.reset();
      analysis.preview.mutate(excerpt.data);
    }
  };
  const parsed = QuestionFileSchema.safeParse({ ...fields, format });
  const material = ReadingMaterialSchema.safeParse({
    ...fields, type, text: first ? first.text : fields.text,
    ...(rest.length ? { additional: rest.map(x => x.text) } : {}),
  });
  const valid = format === 'text' ? material.success : parsed.success;
  const validate = () => {
    if (busy || read.isError) return;
    if (format === 'text') {
      if (!offline && material.success && !analysis.preview.isSuccess) analysis.preview.mutate(material.data);
    } else if (parsed.success) {
      commit.reset();
      preview.mutate(parsed.data);
    }
  };
  const confirm = () => {
    if (!busy && preview.isSuccess && preview.data.changes && !preview.data.invalid && !commit.isSuccess) {
      commit.mutate({ input: preview.variables, token: preview.data.token, digest: preview.data.digest, rows: preview.data.lines.length, changes: preview.data.changes });
    }
  };
  return { form, fileRef, read, busy, edit, selectFile, loadExample, validate, confirm, preview, commit,
    archive, canSave, saveVersion, loadVersion, excerpts, previewSelection, canSelect: !first && excerpt.success,
    valid, analysis, fetchSource, canFetch: remote.success && !form.text, cancelRead, clear };
}
