import type { AcpPermissionPayload } from './acp-adapter.js';

function keyFor(payload: AcpPermissionPayload): string | undefined {
  // Native elicitation only provides the tool name. Only these verified, read-only
  // session tools can use a name-only grant. Never remember generic Code Mode.
  if (payload.mcpToolName) {
    return payload.rememberReadOnlyTool ? JSON.stringify(['read', payload.mcpToolName]) : undefined;
  }
  if (payload.nativeScope) return JSON.stringify(['native', payload.nativeScope]);
  const params = payload.params;
  const call = params?.['toolCall'];
  if (!call || typeof call !== 'object' || Array.isArray(call)) return;
  const { toolCallId: _, ...tool } = call as Record<string, unknown>;
  if (typeof tool['name'] !== 'string' || !tool['name'].trim() || tool['rawInput'] == null) return;
  try {
    const key = JSON.stringify({ ...params, toolCall: tool });
    return key.length <= 4096 ? key : undefined;
  } catch { return; }
}

/** Grants are local to one ACP session and never copied to a restored thread. */
export class ApprovalPolicy {
  private readonly allowed = new Set<string>();
  constructor(private readonly mode: string | undefined) {}

  evaluate(payload: AcpPermissionPayload, trustedRead = false) {
    const ordinary = (!payload.kind || payload.kind === 'permission')
      && !payload.nonAutoApprovable && !payload.securityWarning;
    const key = ordinary ? keyFor(payload) : undefined;
    return {
      automatic: ordinary && (trustedRead || !this.mode || this.mode === 'never' || (!!key && this.allowed.has(key))),
      confirmed: (decision: string) => {
        if (!key || payload.signal?.aborted || this.allowed.size >= 128) return;
        if (decision === 'acceptForSession' || (decision === 'accept' && this.mode === 'session')) {
          this.allowed.add(key);
        }
      },
    };
  }
}
