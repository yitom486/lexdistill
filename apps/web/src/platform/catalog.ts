import { z } from 'zod';
import { NewsTopicSchema } from '@lexdistill/protocol';
import { invokeLocal } from './local-review.js';

const counts = z.record(z.number().int().nonnegative());
const preset = z.object({
  id: z.string().min(1), version: z.string().min(1), promptVersion: z.string().min(1),
  name: z.string().min(1), description: z.string(), categoryCounts: counts,
  listeningModes: counts.optional(), allowedAnswerTypes: z.string().array().min(1), objective: z.string().min(1),
});

export async function localPresets() {
  return preset.array().min(1).parse(await invokeLocal('local_generation_presets', {}));
}

export async function localTopics() {
  return NewsTopicSchema.array().min(1).parse(await invokeLocal('local_news_topics', {}));
}
