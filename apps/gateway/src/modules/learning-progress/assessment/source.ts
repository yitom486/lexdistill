import { lookup } from 'node:dns/promises';
import { isIPv4 } from 'node:net';
import { AssessmentSourceSchema, MaxQuestionFileBytes, SourceTextSchema, type AssessmentSource } from '@lexdistill/protocol';
import { BusinessError } from '@lexdistill/shared';
import { articleText } from '../../../infrastructure/article-text.js';
import { invalid } from './item-versions.js';

interface Transport {
  resolve(host: string): Promise<string[]>;
  fetch(url: string, init: BunFetchRequestInit): Promise<Response>;
}

const transport: Transport = {
  resolve: async host => (await lookup(host, { all: true, family: 4 })).map(record => record.address),
  fetch: (url, init) => fetch(url, init),
};

async function resolveHost(io: Transport, host: string, signal: AbortSignal) {
  // System DNS has no AbortSignal. Abandon a late answer without ever starting a connection.
  let abort: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([io.resolve(host), stopped]); }
  finally { signal.removeEventListener('abort', abort!); }
}

// IPv4 only. Connect to a checked numeric address, retaining the hostname for TLS and HTTP.
function publicAddress(ip: string) {
  if (!isIPv4(ip)) return false;
  const [a,b,c] = ip.split('.').map(Number) as [number,number,number,number];
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113);
}

const allowed = {
  text: ['text/plain','text/markdown','text/html'],
  json: ['application/json','text/plain'],
  csv: ['text/csv','application/csv','text/plain'],
};

async function readText(response: Response, format: AssessmentSource['format']) {
  if (response.status !== 200 || !response.body) invalid('未能完整读取来源，请检查链接。');
  const type = response.headers.get('content-type')?.toLowerCase() ?? '';
  const mime = type.split(';')[0]!.trim();
  if (!allowed[format].includes(mime)) invalid('链接内容与选择的格式不符，请检查格式和登录要求。');
  if (/charset\s*=/i.test(type) && !/charset\s*=\s*"?utf-?8"?\s*(;|$)/i.test(type)) invalid('仅支持 UTF-8 网页或文件。');
  if (Number(response.headers.get('content-length')) > MaxQuestionFileBytes) invalid('网络内容超过 1 MiB。');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MaxQuestionFileBytes) invalid('网络内容超过 1 MiB。');
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } catch (error) {
    if (error instanceof TypeError && !/abort/i.test(error.message)) invalid('无法解码网络内容，请检查 UTF-8 编码和网络连接。');
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (!text.trim() || text.includes('\0')) invalid('来源为空或不是文本。');
  if (mime !== 'text/html') return text;
  const article = articleText(text)?.trim();
  if (!article || article.length < 10) invalid('提取不到足够的网页正文，请手动粘贴所需段落。');
  return article;
}

export async function readAssessmentSource(input: AssessmentSource, parent: AbortSignal, io = transport) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(15_000)]);
  const { format } = input;
  let current = input.url;
  try {
    for (let hop = 0; hop <= 3; hop++) {
      signal.throwIfAborted();
      if (!AssessmentSourceSchema.safeParse({ format, url: current }).success) invalid('请使用不含账号、参数或片段的公开 HTTPS 网址。');
      const url = new URL(current);
      const host = url.hostname;
      const addresses = await resolveHost(io, host, signal);
      signal.throwIfAborted();
      if (!addresses.length || !addresses.every(publicAddress)) invalid('域名未解析到公网 IPv4 地址，请检查代理和 DNS，或改用文件、粘贴。');
      url.hostname = addresses[0]!;
      const response = await io.fetch(url.href, {
        headers: { Host: host, Accept: allowed[format].join(', ') },
        tls: { serverName: host, rejectUnauthorized: true }, signal, redirect: 'manual', keepalive: false,
      });
      try {
        const next = response.headers.get('location');
        if (next && [301,302,303,307,308].includes(response.status)) {
          current = new URL(next, current).href;
          continue;
        }
        const text = await readText(response, format);
        signal.throwIfAborted();
        return SourceTextSchema.parse({ format, url: current, text });
      } finally {
        await response.body?.cancel().catch(() => undefined);
      }
    }
    invalid('来源重定向次数过多。');
  } catch (error) {
    if (signal.aborted) invalid(parent.aborted ? '读取已取消。' : '读取超时，请稍后再试。');
    if (error instanceof BusinessError) throw error;
    throw new BusinessError('E_SOURCE_READ', '网络读取失败，请检查网址、证书或网络连接。', 'NETWORK', true);
  }
}
