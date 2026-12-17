import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { generateId } from '@lexdistill/shared';
import {
  GeneratedQuestionReceiptSchema, MaxExamPages, MaxExamPdfBytes, PdfExamPreviewSchema,
  type AssessmentModel, type PdfExamRequest, type PdfExamSource,
} from '@lexdistill/protocol';
import { assessmentRequest, scoped, type AssessmentScope } from '../../queries/assessment.js';
import { useAssessmentTask } from '../../queries/assessment-task.js';

interface Form {
  file: File | null;
  label: string;
  start: string;
  end: string;
  rights: PdfExamSource['rights'] | null;
}

async function readSource(form: Form) {
  const { file, label, rights } = form;
  if (!file || !rights || !label.trim()) throw new Error('请选择试卷，填写来源并确认使用权限。');
  if (file.size > MaxExamPdfBytes) throw new Error('试卷超过 16 MiB，请先拆分。');
  const start = Number(form.start), end = Number(form.end);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || start > end || end - start >= MaxExamPages) {
    throw new Error('请填写有效的起止页码，每次最多选 3 页。');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 24576) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i+24576))));
  }
  return { start, end, rights, label: label.trim(), pdf: chunks.join('') } satisfies PdfExamSource;
}

export function usePdfExam(scope: AssessmentScope) {
  const [form, setForm] = useState<Form>({ file:null, label:'', start:'1', end:'1', rights:null });
  const fileRef = useRef<HTMLInputElement>(null);
  const preview = useMutation({
    retry:false, networkMode:'always', gcTime:0, meta:{ reportsErrorInline:true },
    mutationFn: async (values: Form) => {
      const source = await readSource(values);
      const response = await assessmentRequest(scope, 'pdf-preview', source);
      const result = scoped(scope, PdfExamPreviewSchema.parse(response));
      const { label, rights, pages } = result.packet;
      if (label !== source.label || rights !== source.rights || pages.length !== source.end - source.start + 1 ||
          pages.some((p,i) => p.page !== source.start + i)) throw new Error('预览与所选页面不一致，请重试。');
      return result;
    },
  });
  const { task, status, start, check } = useAssessmentTask(scope, 'pdf-exam',
    (data: unknown, _input: PdfExamRequest) => GeneratedQuestionReceiptSchema.parse(data));
  const busy = task.isPending || status.isPending || preview.isPending;
  const edit = (patch: Partial<Form>) => {
    if (busy) return;
    task.reset();
    status.reset();
    preview.reset();
    setForm(current => ({ ...current, ...patch }));
  };
  const select = () => {
    const file = fileRef.current?.files?.[0];
    if (file) edit({ file, label:file.name.slice(0,110), start:'1', end:'1', rights:null });
  };
  const progress = preview.data?.progress;
  const canSend = progress?.blocked === null || progress?.blocked === 'unconfirmed';
  const previewNext = () => {
    if (busy || !progress?.nextPage || (!task.isSuccess && progress.blocked !== 'completed')) return;
    const page = String(progress.nextPage);
    const next = { ...form, start:page, end:page };
    edit(next);
    preview.mutate(next);
  };
  const confirm = (model: AssessmentModel | null) => {
    if (!model || !preview.isSuccess || !canSend || busy || !task.isIdle) return;
    const { token, packet } = preview.data;
    const { retryRevision, blocked } = preview.data.progress;
    if (blocked === 'unconfirmed' && !retryRevision) return;
    start({ token, packet, requestId:generateId('exam'), model, consent:true,
      ...(retryRevision ? { retryRevision } : {}) });
  };
  return { busy, form, edit, select, fileRef, preview, progress, previewNext, canSend, confirm, task, status, check };
}
