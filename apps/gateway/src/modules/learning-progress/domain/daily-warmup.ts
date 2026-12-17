import { z } from 'zod';
import {
  DailyWarmupSchema, WarmupItemSchema, TargetLanguageSchema, isExamGoal,
  type DailyWarmup, type LearnerProfile, type WarmupCommand,
} from '@lexdistill/protocol';
import { BusinessError, nowIso } from '@lexdistill/shared';
import { warmupItems } from './warmup-items.js';

const question = WarmupItemSchema.extend({ answer: z.union([z.literal(0), z.literal(1)]), feedback: z.string().min(1) });
const snapshot = DailyWarmupSchema.omit({ current: true }).extend({
  language: TargetLanguageSchema,
  queue: z.array(question).min(1),
});
type Snapshot = z.infer<typeof snapshot>;

function build(profile: LearnerProfile, date: string, revision = 0): Snapshot {
  const language = profile.targetLanguage;
  const goal = profile.studyGoal;
  const conversation = goal === 'DAILY_CONVERSATION' || !!profile.conversationGoal;
  const kinds = conversation && isExamGoal(goal) ? ['conversation', 'reading'] as const
    : conversation ? ['conversation'] as const : ['reading'] as const;
  const day = Math.abs(Math.floor(Date.parse(date + 'T00:00:00Z') / 86_400_000));
  const queue: Snapshot['queue'] = [];
  for (let round = 0; round < 4; round++) {
    for (const kind of kinds) {
      const items = warmupItems[language][kind];
      const index = (day + round) % items.length;
      const [prompt, right, wrong, feedback] = items[index]!;
      const answer = (day + queue.length) % 2 === 0 ? 0 : 1;
      queue.push({ id: `${language}-${kind}-${index}`, kind, prompt, feedback,
        choices: answer === 0 ? [right, wrong] : [wrong, right], answer });
    }
  }
  return { language, goal, conversation, minutes: 4, paused: false, revision, queue, history: [] };
}

export function readWarmup(raw: string, language: string): Snapshot {
  const state = snapshot.parse(JSON.parse(raw));
  if (state.language !== language || state.history.length * 2 > state.minutes) {
    throw new BusinessError('E_PLAN_INVALID', '今日练习记录不一致，已保留原记录。', 'DATABASE');
  }
  return state;
}

export function prepareWarmup(raw: string | null, profile: LearnerProfile, date: string): Snapshot {
  if (raw === null) return build(profile, date);
  const state = readWarmup(raw, profile.targetLanguage);
  // Once work starts, keep the activity snapshot even when preferences change.
  if (state.history.length === 0 && !state.paused && !state.resumed && (state.goal !== profile.studyGoal ||
      state.conversation !== (profile.studyGoal === 'DAILY_CONVERSATION' || !!profile.conversationGoal))) {
    return { ...build(profile, date, state.revision + 1), minutes: state.minutes };
  }
  return state;
}

export function viewWarmup(state: Snapshot): DailyWarmup {
  const current = state.history.length * 2 === state.minutes ? null : state.queue[0];
  // Only the gateway receives the grading key and the remaining draw.
  return DailyWarmupSchema.parse({ ...state, current });
}

export function applyWarmup(state: Snapshot, command: WarmupCommand): Snapshot {
  const invalid = () => new BusinessError('E_PLAN_STALE', '今日练习已变化，请刷新后再操作。', 'VALIDATION');
  if (command.revision !== state.revision) throw invalid();
  const { action } = command;
  const current = viewWarmup(state).current;
  if (state.paused && action.type !== 'resume') throw invalid();
  switch (action.type) {
    case 'duration':
      if (action.minutes < state.history.length * 2) throw invalid();
      state.minutes = action.minutes;
      break;
    case 'pause':
      if (!current) throw invalid();
      state.paused = true;
      break;
    case 'resume':
      if (!state.paused) throw invalid();
      state.paused = false;
      state.resumed = true;
      break;
    case 'replace': {
      if (!current) throw invalid();
      const other = state.queue.findIndex(item => item.kind === current.kind && item.id !== current.id);
      if (other < 0) throw invalid();
      [state.queue[0], state.queue[other]] = [state.queue[other]!, state.queue[0]!];
      break;
    }
    case 'answer': {
      if (!current || current.id !== action.itemId) throw invalid();
      const { answer, feedback } = state.queue.shift()!;
      state.history.push({ ...current, choice: action.choice, correct: action.choice === answer,
        feedback, answeredAt: nowIso() });
      break;
    }
  }
  state.revision++;
  return state;
}
