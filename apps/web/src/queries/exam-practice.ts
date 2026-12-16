import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExamBoardSchema, ExamCommandSchema, ExamReceiptSchema,
  type ExamBoard, type ExamCommand, type ExamGoal, type ExamReceipt } from '@lexdistill/protocol';
import { QUERY_KEYS } from './query-keys.js';
import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import { readGatewayUserMessage } from '../lib/gateway-error.js';

const url = (user: string, goal: ExamGoal) =>
  GATEWAY_BASE_URL + '/api/learning/exam/' + encodeURIComponent(user) + '/' + goal;

async function request(path: string, signal: AbortSignal, body?: ExamCommand): Promise<unknown> {
  const response = await fetch(path, {
    signal, ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(readGatewayUserMessage(data, '专项练习请求失败，请重试。'));
  return data;
}

function receipt(data: unknown, goal: ExamGoal, id: string, round: number) {
  const parsed = ExamReceiptSchema.safeParse(data);
  if (!parsed.success || parsed.data.item.goal !== goal || parsed.data.item.id !== id || parsed.data.round !== round) {
    throw new Error('专项回执与题目不符，请重新读取。');
  }
  return parsed.data;
}

export function useExamPractice(user: string, goal: ExamGoal) {
  const client = useQueryClient();
  const queryKey = [...QUERY_KEYS.EXAM_PRACTICE, user, goal] as const;
  const board = useQuery({
    queryKey, retry: false,
    queryFn: async ({ signal }) => {
      const parsed = ExamBoardSchema.safeParse(await request(url(user, goal), signal));
      if (!parsed.success || parsed.data.goal !== goal) throw new Error('专项练习与当前目标不匹配。');
      return parsed.data;
    },
  });
  const submit = useMutation({
    retry: false,
    mutationFn: async (input: ExamCommand) => {
      const body = ExamCommandSchema.parse(input);
      const shown = board.data?.items.find(item => item.id === body.itemId);
      if (!shown) throw new Error('题面已变化，请重新读取。');
      const data = await request(url(user, goal), AbortSignal.timeout(15_000), body);
      const result = receipt(data, goal, body.itemId, body.round);
      if (JSON.stringify(result.item) !== JSON.stringify(shown)) throw new Error('专项回执的题面不一致，请重新读取。');
      if (JSON.stringify(result.response) !== JSON.stringify(body.response)) throw new Error('专项回执的作答不一致，请重新读取。');
      return result;
    },
    onSuccess: async result => {
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData<ExamBoard>(queryKey, current => {
        if (!current || current.latest.some(r => r.item.id === result.item.id && r.round >= result.round)) return current;
        return { ...current, latest: [...current.latest.filter(r => r.item.id !== result.item.id), result] };
      });
    },
  });
  return { board, submit };
}

export function useExamReview(user: string, latest: ExamReceipt, round: number) {
  const { id, goal } = latest.item;
  return useQuery({
    queryKey: [...QUERY_KEYS.EXAM_PRACTICE, user, goal, id, round], retry: false, staleTime: Infinity,
    initialData: latest.round === round ? latest : undefined,
    queryFn: async ({ signal }) => receipt(await request(url(user, goal) + '/' + id + '/' + round, signal), goal, id, round),
  });
}
