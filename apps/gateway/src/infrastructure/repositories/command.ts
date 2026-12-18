import { ok, err, type Result, BusinessError, translateToBusinessError } from '@lexdistill/shared';

export async function runCommand<T>(
  command: () => T,
  fallbackMessage = '作答记录保存或读取失败，请重试'
): Promise<Result<T, BusinessError>> {
  try {
    return ok(command());
  } catch (cause) {
    return err(
      cause instanceof BusinessError
        ? cause
        : translateToBusinessError(cause, { category: 'DATABASE', fallbackMessage })
    );
  }
}
