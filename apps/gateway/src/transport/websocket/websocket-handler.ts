import type { ServerWebSocket } from 'bun';
import { isOk, generateId } from '@lexdistill/shared';
import { WsEventTypes, type WsEnvelope } from '@lexdistill/protocol';
import type { GatewayServer } from '../../runtime/gateway-runtime.js';

export interface GatewayWsData {
  sessionId?: string | undefined;
  initializing?: boolean;
  closed?: boolean;
  unsubscribeQueue?: () => void;
}

/**
 * WS 协议收发（G2：由 index.ts 内联 handler 迁移而来，行为不变）。
 * 只做信封解析与事件转发，业务经 GatewayServer.handleClientMessage 调度。
 */
export function createWebsocketHandlers(server: GatewayServer) {
  return {
    open(_ws: ServerWebSocket<GatewayWsData>) {
      console.log(`[Gateway WS] Client connected`);
    },
    async message(ws: ServerWebSocket<GatewayWsData>, message: string | Buffer) {
      try {
        const raw = typeof message === 'string' ? message : message.toString();
        const envelope = JSON.parse(raw) as WsEnvelope;
        const init = envelope.type === WsEventTypes.CLIENT_SESSION_INIT;
        const isStreamingTurn =
          envelope.type === WsEventTypes.CLIENT_TURN_SEND ||
          envelope.type === WsEventTypes.CLIENT_QUEUE_START;
        const owner = ws.data.sessionId && server.sessionManager.getSession(ws.data.sessionId);
        const payload = envelope.payload as { userId?: string };
        if (
          init
            ? ws.data.sessionId ||
              ws.data.initializing ||
              typeof payload?.userId !== 'string' ||
              !payload.userId.trim()
            : !owner ||
              !owner.ok ||
              ws.data.sessionId !== envelope.sessionId ||
              (payload?.userId !== undefined && owner.value.userId !== payload.userId)
        ) {
          ws.send(
            JSON.stringify({
              version: '1.0',
              id: generateId('err'),
              sessionId: ws.data.sessionId ?? 'unbound',
              turnId: envelope.id,
              type: WsEventTypes.AGENT_ERROR,
              timestamp: Date.now(),
              payload: { error: { code: 'E_SESSION_OWNER', userMessage: '连接与会话不匹配，请重新连接。' } },
            })
          );
          return;
        }
        if (isStreamingTurn && owner && owner.ok)
          envelope.payload = { ...payload, userId: owner.value.userId };
        if (init) ws.data.initializing = true;
        const res = await server.handleClientMessage(envelope, (outEnv) => {
          if (!ws.data.closed) ws.send(JSON.stringify(outEnv));
        });
        if (isOk(res)) {
          if (init) {
            ws.data.sessionId = res.value.sessionId;
            if (ws.data.closed) return server.activeTurns.disconnect(res.value.sessionId);
            const sessionId = res.value.sessionId;
            ws.data.unsubscribeQueue = server.acpLedger.onQueueChanged((threadId, userId) => {
              if (ws.data.closed || !server.sessionManager.belongsTo(sessionId, userId)) return;
              ws.send(
                JSON.stringify({
                  version: '1.0',
                  id: generateId('queue'),
                  sessionId,
                  type: WsEventTypes.AGENT_QUEUE_CHANGED,
                  timestamp: Date.now(),
                  payload: { sessionId: threadId },
                })
              );
            });
          }
          if (!isStreamingTurn) {
            ws.send(JSON.stringify(res.value));
          }
        } else {
          const errorEnvelope: WsEnvelope = {
            version: '1.0',
            id: generateId('err'),
            sessionId: envelope.sessionId,
            turnId: envelope.id,
            type: WsEventTypes.AGENT_ERROR,
            payload: {
              error: {
                code: res.error.code,
                userMessage: res.error.userMessage,
                category: res.error.category,
                retryable: res.error.retryable,
              },
            },
            timestamp: Date.now(),
          };
          if (!ws.data.closed) {
            ws.send(JSON.stringify(errorEnvelope));
            // No session is bound. A reconnect will retry with a fresh host snapshot.
            if (init) ws.close(1011, 'Session initialization failed');
          }
        }
      } catch {
        console.error('[Gateway WS] Failed to process message');
        const errorEnvelope: WsEnvelope = {
          version: '1.0',
          id: generateId('err'),
          sessionId: 'ws_err',
          type: WsEventTypes.AGENT_ERROR,
          payload: {
            error: {
              code: 'E_WS_INTERNAL',
              userMessage: '系统通信遇到了微小波动，正在自动恢复…',
              category: 'NETWORK',
              retryable: true,
            },
          },
          timestamp: Date.now(),
        };
        ws.send(JSON.stringify(errorEnvelope));
      }
    },
    async close(ws: ServerWebSocket<GatewayWsData>) {
      ws.data.closed = true;
      ws.data.unsubscribeQueue?.();
      delete ws.data.unsubscribeQueue;
      if (ws.data.sessionId) await server.activeTurns.disconnect(ws.data.sessionId);
      console.log(`[Gateway WS] Client disconnected`);
    },
  };
}
