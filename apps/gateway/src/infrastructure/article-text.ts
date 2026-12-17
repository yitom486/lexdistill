import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';

/** No script execution, resource loading or network access. Consumers own length and quality rules. */
export function articleText(html: string): string | null {
  let dom: JSDOM | undefined;
  try {
    dom = new JSDOM(html, { url: 'https://localhost/' });
    return new Readability(dom.window.document).parse()?.textContent ?? null;
  } catch {
    return null;
  } finally {
    dom?.window.close();
  }
}
