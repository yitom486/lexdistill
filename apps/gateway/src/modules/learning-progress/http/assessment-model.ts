import type { AssessmentModel } from '@lexdistill/protocol';
import { BusinessError } from '@lexdistill/shared';
import type { GatewayDeps } from '../../../composition/gateway-deps.js';
import type { AssessmentModelHost } from '../assessment/model-requests.js';

export function modelHost(server: GatewayDeps['server'], signal: AbortSignal,
  importAdapter?: GatewayDeps['pdfImportAdapter']): AssessmentModelHost {
  return {
    signal,
    async select({ runtimeId, modelId, effort }: AssessmentModel,setup=signal) {
      const options = await server.getRuntimeOptions(runtimeId, modelId,setup);
      if (options.error || !options.models.some(m => m.value === modelId)) {
        throw new BusinessError('E_ASSESSMENT_MODEL', '无法确认所选模型可用，请检查运行时与模型。', 'VALIDATION');
      }
      if (effort && !options.efforts.includes(effort)) {
        throw new BusinessError('E_ASSESSMENT_EFFORT', '当前模型未提供所选思考深度，请重新选择。', 'VALIDATION');
      }
      if (importAdapter?.id === runtimeId) return importAdapter;
      return server.resolveAgentAdapter(runtimeId);
    },
  };
}
