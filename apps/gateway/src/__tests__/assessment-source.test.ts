import { expect, it } from 'bun:test';
import { readAssessmentSource } from '../modules/learning-progress/assessment/source.js';
import { modelFixture } from './assessment-model-fixture.js';

const url = 'https://study.example/bank.json';
const source = { url, format: 'json' } as const;
const signal = new AbortController().signal;
const resolve = async () => ['93.184.216.34'];
const json = () => Response.json([{ id: 'first' }]);

it('reads a pinned public address with the original TLS hostname and returns editable text only', async () => {
  const result = await readAssessmentSource(source, signal, { resolve, fetch: async (target, init) => {
    expect(target).toBe('https://93.184.216.34/bank.json');
    expect(init).toMatchObject({ headers: { Host: 'study.example' }, redirect: 'manual', tls: { serverName: 'study.example' } });
    return json();
  } });
  expect(result).toEqual({ ...source, text: '[{"id":"first"}]' });
});

it('rejects private addresses, embedded credentials and unexpected ports before reading', async () => {
  const { request, db, sent, service } = modelFixture();
  try {
    for (const bad of ['not a url','https://','http://site.com', 'https://127.1', 'https://[::1]', 'https://user@site.com',
      'https://site.com:8999', 'https://site.com/?token=yes', 'https://localhost', 'file:///etc/hosts']) {
      expect((await request('import/source', { ...source, url: bad })).status).toBe(400);
    }
    expect(sent).toHaveLength(0);
    expect(service.library().items).toHaveLength(0);
  } finally { db.close(); }
});

it('checks every address and every redirect, blocks mixed DNS and stops before a private hop', async () => {
  let calls = 0;
  for (const ip of ['100.64.1.1','127.0.0.1','10.0.0.1','192.168.1.1','169.254.1.2','::1','0.0.0.0','224.0.0.1']) {
    await expect(readAssessmentSource(source, signal, {
      resolve: async () => ['93.184.216.34', ip], fetch: async () => { calls++; return json(); },
    })).rejects.toThrow();
  }
  expect(calls).toBe(0);
  await expect(readAssessmentSource(source, signal, {
    resolve: async host => host === 'study.example' ? resolve() : ['172.20.1.1'],
    fetch: async () => { calls++; return Response.redirect('https://intranet.example/'); },
  })).rejects.toThrow();
  expect(calls).toBe(1);
});

it('rejects partial, oversized, wrong-type, broken UTF-8, empty and cancelled downloads', async () => {
  for (const response of [new Response('[]', { status: 206 }), new Response('a'.repeat(1048577)),
    new Response('<form>Login</form>', { headers: { 'Content-Type': 'text/html' } }),
    new Response(new Uint8Array([255]), { headers: { 'Content-Type': 'application/json' } }), new Response('  ')]) {
    await expect(readAssessmentSource(source, signal, { resolve, fetch: async () => response })).rejects.toThrow();
  }
  await expect(readAssessmentSource(source, AbortSignal.abort(), { resolve, fetch: async () => json() })).rejects.toThrow();
});

it('abandons a DNS lookup on cancellation without sending a late request', async () => {
  const controller = new AbortController();
  const late = Promise.withResolvers<string[]>();
  let fetched = false;
  const pending = readAssessmentSource(source, controller.signal, {
    resolve: () => late.promise, fetch: async () => { fetched = true; return json(); },
  });
  controller.abort();
  await expect(pending).rejects.toThrow('已取消');
  late.resolve(['93.184.216.34']);
  await Promise.resolve();
  expect(fetched).toBe(false);
});

it('uses the final public URL and extracts readable HTML without script text', async () => {
  const paragraph = 'Our library lends books to all residents. The room opens at six and closes at noon. '.repeat(5);
  const page = '<article><script>privateMarker()</script><p>' + paragraph + '</p><p>' + paragraph + '</p></article>';
  const result = await readAssessmentSource({ url, format: 'text' }, signal, {
    resolve, fetch: async target => target.endsWith('json') ? Response.redirect('https://reading.example/story') :
      new Response(page, { headers: { 'Content-Type': 'text/html' } }),
  });
  expect(result.url).toBe('https://reading.example/story');
  expect(result.text).toContain('Our library');
  expect(result.text).not.toMatch(/privateMarker|<p>/);
});
