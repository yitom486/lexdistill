import { AcpAgentSession } from '@lexdistill/agent-runtime';
import { WsEventTypes, type WsEnvelope } from '@lexdistill/protocol';
import { BusinessError, generateId, ok } from '@lexdistill/shared';
import type { GatewayServer } from '../gateway-runtime.js';
import { SESSION_MCP_SERVER_NAME } from '../mcp/session-tool-bridge.js';
import { buildTurnExecutionSummary } from '../turn-summary-builder.js';

function invalid(message: string): never {
  throw new BusinessError('E_COACH_CONTROL', message, 'VALIDATION');
}

/** Called inside ActiveTurns, exclusively on a user-authored free-chat turn. */
export async function coachControl(server: GatewayServer, ws: string, thread: string | undefined, input: string) {
  const startedAt = Date.now();
  const session = server.sessionManager.getAgentSession(ws, 'coach');
  if (!thread || !(session instanceof AcpAgentSession) || session.threadId !== thread) {
    return invalid('请先在当前对话完成一轮交流，再操作该会话。');
  }
  const matchCommand = /^\/agent(?:\s+(\S+)(?:\s+([\s\S]+))?)?$/.exec(input);
  if (!matchCommand) return invalid('请输入 /agent 查看当前会话操作。');
  const [, action = 'help', tail = ''] = matchCommand;
  const complete = (finalOutput: string, threadId = thread, rewind = 0) => ok<WsEnvelope>({
    id: generateId('control'), type: WsEventTypes.AGENT_TURN_COMPLETED,
    version: '1.0', sessionId: ws, timestamp: Date.now(),
    payload: { finalOutput, ...(rewind ? { restoredItems: server.acpLedger.getTranscriptItems(thread) ?? [] } : {}),
      ...buildTurnExecutionSummary({status:'COMPLETED', startedAt, source:'local', outcome:'not_requested', lane:'coach', threadId}) },
  });
  const view = session.describeControls();
  const tools = (session.toolSpecs ?? []).map(t => t.businessName || t.name).filter(name =>
    server.toolRegistry.get(name)?.permission === 'READ' &&
    session.listMcpTokens().some(token => server.sessionToolBridge.canRequestTool(token, name)));
  const run = async (command: Parameters<typeof session.control>[0]) => {
    const result = await session.control(command, [{serverName:SESSION_MCP_SERVER_NAME, tools}]);
    if (!result.ok) throw result.error;
    return result.value;
  };
  if (action === 'help' && !tail) {
    return complete([
      '当前会话可用操作',
      view.steering === 'inject' ? '生成中可追加指令。' : '生成中请使用排队发送。',
      view.compact && (view.compact === 'instructions' ? '压缩上下文 `/agent compact [保留重点]`' : '压缩上下文 `/agent compact`'),
      view.fork && '从最新消息创建分支 `/agent fork`',
      view.rewind === 'conversation' && '回退最近 N 轮对话 `/agent rewind N confirm`。不会撤销学习记录和工具操作。',
      view.modes.length && '切换运行模式 `/agent mode ID`，可选 ' + view.modes.join('、'),
      '查询配额 `/agent quota`',
      tools.length && '信任当前会话的指定只读工具 `/agent trust 名称`，可选 ' + tools.join('、'),
      '清除本会话单独设置的工具信任 `/agent untrust`',
      view.commands.length && '运行时命令 ' + view.commands.map(name => '`/' + name + '`').join('、'),
    ].filter(Boolean).join('\n\n'));
  }
  if (action === 'compact') {
    await run({op:'compact', ...(tail ? {instructions:tail} : {})});
    return complete('运行时已接受上下文压缩请求。');
  }
  if (action === 'mode' && view.modes.includes(tail)) {
    await run({op:'setMode',modeId:tail});
    return complete('已切换当前会话模式。');
  }
  if (action === 'quota' && !tail) {
    const quota = await run({op:'quota'});
    return complete(quota ? '当前运行时配额\n\n' + JSON.stringify(quota).slice(0,2000) : '运行时未提供配额。');
  }
  if ((action === 'trust' && tools.includes(tail)) || (action === 'untrust' && !tail)) {
    await run({op:'setTrust', rules:tail ? [{serverName:SESSION_MCP_SERVER_NAME, tools:[tail]}] : []});
    return complete(tail ? '本次会话的只读工具信任列表已替换。' : '已清除单独设置的工具信任。审批方式保持不变。');
  }
  if (action === 'fork' && !tail && view.fork) {
    if (server.acpLedger.queueList(thread, 1).length) return invalid('请先处理原对话的待发队列，再创建分支。');
    const child = await session.forkAtTip();
    if (!child.ok) throw child.error;
    server.acpLedger.recordCoachFork(thread, child.value);
    return complete('已建立独立分支，后续消息将在分支中继续。', child.value);
  }
  if (action === 'rewind' && view.rewind === 'conversation') {
    const match = /^([1-9]\d?) confirm$/.exec(tail);
    const count = Number(match?.[1]);
    const turns = server.acpLedger.getTranscriptItems(thread) ?? [];
    if (!match || turns.filter(t => t.type === 'user_message').length < count) {
      return invalid('请核对可回退轮数。确认回退一轮请输入 /agent rewind 1 confirm。');
    }
    await run({op:'rewind',numTurns:count});
    server.acpLedger.recordCoachRewind(thread,count);
    return complete('已回退 ' + count + ' 轮对话。学习记录和工具操作未变更。',thread,count);
  }
  return invalid('当前会话不支持该操作或参数不正确。输入 /agent 查看可用操作。');
}
