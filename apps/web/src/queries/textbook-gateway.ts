import { GATEWAY_BASE_URL } from '../lib/api-client.js';
import {
  isGatewayNoResponseError,
  mapGatewayTransportFailure,
} from '../lib/gateway-error.js';

/**
 * CMD-10：PDF 三专线（import/map/append）的 fetch 统一包一层——连接级失败
 * 先检查网关健康状态，再抛安全中文错误；不推测失败原因。
 *禁止把 Failed to fetch 顶到 toast。HTTP 信封错误仍走各调用方的 readGatewayUserMessage。
 */
export async function fetchPdfGateway(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (e) {
    if (isGatewayNoResponseError(e)) {
      throw await mapGatewayTransportFailure(GATEWAY_BASE_URL, e);
    }
    throw e instanceof Error ? e : new Error('网络请求失败，请稍后重试');
  }
}
