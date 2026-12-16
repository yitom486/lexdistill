export function describeMicError(cause: unknown): string {
  const name = cause instanceof Error ? cause.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return '麦克风权限被拒绝，请检查系统或应用的麦克风权限。';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return '未找到可用麦克风，请检查设备连接。';
  if (name === 'NotReadableError') return '无法读取麦克风，设备可能被占用，请检查后重试。';
  if (name === 'AbortError') return '麦克风启动已中断，请重试。';
  return cause instanceof Error ? cause.message : '录音启动失败，请重试。';
}
