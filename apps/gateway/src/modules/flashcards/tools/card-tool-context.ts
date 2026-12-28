import { BusinessError, err } from '@lexdistill/shared';
import type { ToolExecutionContext } from '@lexdistill/tool-core';

export function cardToolError(userId: string, context: ToolExecutionContext) {
  if (userId !== context.userId) {
    return err(new BusinessError('E_TOOL_INPUT', '工具参数与当前学习账号不符。', 'VALIDATION', false));
  }
  if (context.signal?.aborted) {
    return err(new BusinessError('E_TOOL_REVOKED', '当前学习回合已结束。', 'VALIDATION', false));
  }
  return undefined;
}
