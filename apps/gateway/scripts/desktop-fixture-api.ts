import assert from 'node:assert/strict';

export const userId = 'student_web_01';

export function desktopFixture(base: string) {
  return async (
    path: string,
    body?: unknown,
    expected = 200,
    method = body === undefined ? 'GET' : 'POST'
  ): Promise<unknown> => {
    const response = await fetch(base + '/api/' + path, {
      method,
      ...(body !== undefined && {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      signal: AbortSignal.timeout(8000),
    });
    const result: unknown = await response.json();
    assert.equal(response.status, expected, path + ' ' + JSON.stringify(result).slice(0, 500));
    return result;
  };
}
