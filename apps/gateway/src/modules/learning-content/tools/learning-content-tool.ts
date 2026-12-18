import {
  type ToolDefinition,
  type ToolExecutionContext,
  ToolPermissions,
  ToolLocations,
} from '@lexdistill/tool-core';
import type { LearnerRepository } from '@lexdistill/learner-core';
import { err, type Result, BusinessError } from '@lexdistill/shared';
import { LearningContentInputSchema, type LearningContentInput, type LearningContentOutput } from '../contracts.js';
import { executeLearningContent } from '../application/execute-learning-content.js';
import { MSG } from '../application/actions/shared.js';
import type { LearningContentCommandRepository } from '../ports.js';


function supportsContentCommand(repo: LearnerRepository): repo is LearnerRepository & LearningContentCommandRepository {
  return 'listContentTemplates' in repo &&
    typeof repo.listContentTemplates === 'function' &&
    'getCurriculumKana' in repo &&
    typeof repo.getCurriculumKana === 'function' &&
    'getCurriculumHangul' in repo &&
    typeof repo.getCurriculumHangul === 'function' &&
    'sampleLocalDictionaryEntries' in repo &&
    typeof repo.sampleLocalDictionaryEntries === 'function';
}
/** Agent Tool adapter; the same domain command can be invoked from other entry points. */
export class LearningContentTool
  implements ToolDefinition<LearningContentInput, LearningContentOutput>
{
  public readonly name = 'learning.content';
  public readonly description = MSG.description;
  public readonly location = ToolLocations.SERVER;
  public readonly permission = ToolPermissions.READ;
  // Only the internal collection workflow may persist questions. Every registered tool call is a preview.
  public readonly schema = LearningContentInputSchema.omit({ collect: true, collectionTitle: true }).strict();

  constructor(private readonly learnerRepo: LearnerRepository) {}

  public async execute(
    input: LearningContentInput,
    context: ToolExecutionContext
  ): Promise<Result<LearningContentOutput, BusinessError>> {
    if (input.collect && context.referenceOnly) {
      return err(new BusinessError('E_TOOL_SCOPE', '当前只允许预览练习，不能直接入库。', 'VALIDATION'));
    }
    if (!supportsContentCommand(this.learnerRepo)) {
      return err(new BusinessError(
        'E_TOOL_UNSUPPORTED',
        MSG.repoUnsupported,
        'TOOL_EXECUTION'
      ));
    }
    return executeLearningContent(this.learnerRepo, input, context);
  }
}
