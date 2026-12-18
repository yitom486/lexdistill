import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const manifest = JSON.parse(readFileSync(join(WEB_ROOT, 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>;
};
const fonts = Object.entries(manifest.dependencies).filter(([name]) => name.startsWith('@fontsource-variable/'));

describe('bundled font delivery', () => {
  it('pins font packages and delivers their complete copyright and license notices', () => {
    expect(fonts.map(([name]) => name.split('/')[1]).sort()).toEqual([
      'geist', 'geist-mono', 'newsreader', 'noto-sans-jp', 'noto-sans-kr',
    ]);
    for (const [name, version] of fonts) {
      expect(version, `${name} must use an exact version`).toMatch(/^\d+\.\d+\.\d+$/);
      const source = readFileSync(join(WEB_ROOT, 'node_modules', name, 'LICENSE'), 'utf8');
      const delivered = readFileSync(join(WEB_ROOT, 'public', 'licenses', 'fonts', `${name.split('/')[1]}-LICENSE.txt`), 'utf8');
      // 许可证是文本资产：Windows 检出（core.autocrlf）会把 LF 变 CRLF，比较正文而非行尾字节。
      const normalize = (text: string) => text.replace(/\r\n/g, '\n');
      expect(normalize(delivered), `${name} bundled notice must match its source`).toBe(normalize(source));
      expect(delivered).toContain('SIL OPEN FONT LICENSE Version 1.1');
    }
  });

  it('imports complete local unicode-range stylesheets without Google Fonts links', () => {
    const entry = readFileSync(join(WEB_ROOT, 'src', 'main.tsx'), 'utf8');
    const imports = [...entry.matchAll(/import\s+['"](@fontsource(?:-variable)?\/[^'"]+\.css)['"]/g)];
    const theme = readFileSync(join(WEB_ROOT, 'src', 'index.css'), 'utf8');
    expect(imports.map(m => m[1]).sort()).toEqual(fonts.map(([name]) => name + '/wght.css').sort());
    for (const match of imports) {
      const css = readFileSync(join(WEB_ROOT, 'node_modules', match[1]!), 'utf8');
      expect(css, `${match[1]} must preserve subset selection`).toContain('unicode-range:');
      const family = /font-family:\s*['"]([^'"]+)['"]/.exec(css)?.[1];
      expect(family).toBeDefined();
      expect(theme).toContain(`'${family}'`);
      for (const face of css.split('@font-face').slice(1)) {
        const weight = /font-weight:\s*(\d+)\s+(\d+)/.exec(face);
        expect(Number(weight?.[1])).toBeLessThanOrEqual(400);
        expect(Number(weight?.[2])).toBeGreaterThanOrEqual(700);
        expect(face).toContain('unicode-range:');
        expect(face).toContain('.woff2)');
        expect(face).not.toMatch(/\.(woff|ttf)\)/);
      }
      expect(css).not.toMatch(/url\(\s*['"]?https?:/);
    }
    const html = readFileSync(join(WEB_ROOT, 'index.html'), 'utf8');
    expect(html).not.toMatch(/<link[^>]+(?:fonts\.googleapis\.com|fonts\.gstatic\.com)/);
  });
});
