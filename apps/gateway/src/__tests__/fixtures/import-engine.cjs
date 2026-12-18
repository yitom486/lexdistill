// A disposable ACP engine. Only fixtures write wire data, never the production adapter.
const { appendFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
const [mode, log] = process.argv.slice(2);
const emit = data => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
const answer = (id, stopReason) => emit({ id, result: { result: { stopReason } } });
let turn;
createInterface({ input: process.stdin }).on('line', raw => {
  const { id, method, params } = JSON.parse(raw);
  appendFileSync(log, JSON.stringify({ method, params, cwd: process.cwd() }) + '\n');
  if (method === 'client/connect')
    return emit({
      id,
      result: {
        success: true,
        initResponse: {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { close: {}, delete: {} } },
        },
      },
    });
  if (method === 'session/open') return emit({ id, result: { sessionId: 'mock' } });
  if (method === 'session/set_config')
    return emit({
      id,
      result: {
        configOptions: [{ id: params.configId, currentValue: mode === 'mismatch' ? 'other' : params.value }],
      },
    });
  if (method === 'session/prompt') {
    turn = id;
    if (mode === 'crash') process.exit(19);
    if (mode === 'wait' || mode === 'late') return;
    const update =
      mode === 'tool' || mode === 'tool-fast'
        ? { sessionUpdate: mode === 'tool-fast' ? 'tool_call_update' : 'tool_call', toolCallId: 'blocked', title: 'read', status: 'in_progress' }
        : { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fixture' } };
    emit({ method: 'session/update', params: { sessionId: 'mock', update } });
    if (mode === 'tool-fast') {
      const chunk = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'must not be accepted' } };
      emit({ method: 'session/update', params: { sessionId: 'mock', update: chunk } });
    }
    if (mode !== 'tool') answer(id, mode === 'limit' ? 'max_tokens' : 'end_turn');
    return;
  }
  if (method === 'session/cancel') answer(turn, mode === 'late' ? 'end_turn' : 'cancelled');
  if ((method === 'session/delete' || method === 'session/close') && mode === 'release')
    return emit({ id, error: { code: -32000, message: 'refused' } });
  emit({ id, result: { success: true } });
});
