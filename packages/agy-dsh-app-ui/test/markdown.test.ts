import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { classifyMdLink, renderLatexToMathMl, renderMarkdownProse } from '../src/markdown';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sidecarAppJsPath = path.resolve(
  __dirname,
  '../../agy-plugin/sidecars/dsh_board/app.js',
);

describe('markdown, GFM table, and LaTeX-to-MathML rendering', () => {
  it('escapes HTML/XSS and sanitizes unsafe link schemes', () => {
    const html = renderMarkdownProse(
      'Check <script>alert(1)</script> <img src=x onerror=alert(1)> [bad](javascript:alert(1)) [ok](https://example.com)',
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img ');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('>ok</a>');
  });

  it('renders headings without blank lines, horizontal rules, and adjacent lists', () => {
    const input = [
      '### 3.1 物理根源：高Q晶振的“带通阀门”',
      '晶体等效串联 RLC 的 Q≈10⁵，其带宽只有几百 ppm 量级，i_M 和 ω_inj 不应变成斜体。',
      '---',
      '### 3.3 本文要同时满足的三个硬约束',
      '1. Δφ 提取要快：只有 ~6.9 μs',
      '2. 相位修调要“即时”：任何锁频环路都不可接受',
      '- 子项一 `code|pipe`',
      '  - 嵌套子项',
    ].join('\n');

    const html = renderMarkdownProse(input);
    expect(html).toContain('<h3>3.1 物理根源：高Q晶振的“带通阀门”</h3><p>');
    expect(html).toContain('i_M 和 ω_inj');
    expect(html).not.toContain('<em>M');
    expect(html).toContain('<hr><h3>3.3 本文要同时满足的三个硬约束</h3><ol>');
    expect(html).toContain('<li>Δφ 提取要快：只有 ~6.9 μs</li>');
    expect(html).toContain('<ul><li>子项一 <code>code|pipe</code><ul><li>嵌套子项</li></ul></li></ul>');
  });

  it('renders GFM tables with column alignment, escaped pipes, bold text, and inline math', () => {
    const input = [
      '3.2 三条技术路线（用 refs 提炼痛点）',
      '| 路线 | 代表 | 机制 | 代价/痛点 |',
      '|:---|:---:|:---:|---:|',
      '| ① **扩频注入** | [10] | 扫频，效率低，例如 $a\\|b$ 或 `x|y` | 周期耗时 $O(N)$ |',
      '| ② **频率校准** | [18] | $\\Delta F$ 需 20 ppm | **校准开销吃掉时间** |',
    ].join('\n');

    const html = renderMarkdownProse(input);
    expect(html).toContain('<div class="md-table-wrap"><table class="md-table">');
    expect(html).toContain('<th style="text-align:left">路线</th>');
    expect(html).toContain('<th style="text-align:center">代表</th>');
    expect(html).toContain('<th style="text-align:right">代价/痛点</th>');
    expect(html).toContain('<strong>扩频注入</strong>');
    expect(html).toContain('<code>x|y</code>');
    expect(html).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML" display="inline">');
    expect(html).toContain('<strong>校准开销吃掉时间</strong>');
  });

  it('renders the screenshot oscillator display formula into native MathML without raw command leaks', () => {
    const formula =
      'i_{M,env,max}=R\\Big(1+e^{-\\frac{\\alpha}{\\pi}{\\Delta\\omega}}+2e^{-\\frac{\\alpha}{\\pi}{\\Delta\\omega}}\\Big),\\quad R=\\frac{4V_{INJ}\\omega_{INJ}/\\pi}{\\sqrt{R_M^2\\omega_{INJ}^2+L_M^2(\\omega_M^2-\\omega_{INJ}^2)^2}}';

    for (const block of [`$$${formula}$$`, `$$\n${formula}\n$$`, `\\[\n${formula}\n\\]`]) {
      const html = renderMarkdownProse(block);
      expect(html).toContain('<div class="md-math-block">');
      expect(html).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">');
      expect(html).toContain('<mfrac>');
      expect(html).toContain('<msqrt>');
      expect(html).toContain('<msubsup>');
      expect(html).toContain('α');
      expect(html).toContain('π');
      expect(html).toContain('Δ');
      expect(html).toContain('ω');
      expect(html).not.toContain('\\frac');
      expect(html).not.toContain('\\sqrt');
      expect(html).not.toContain('\\Big');
    }
  });

  it('renders environments (aligned, cases, pmatrix), accents, fractions, and \\text safely', () => {
    const ml = renderLatexToMathMl(
      '\\begin{cases} x^2 + \\hat{y} & \\text{if } x \\ge 0 \\\\ \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix} & \\text{otherwise} \\end{cases}',
      true,
    );
    expect(ml).toContain('<mtable');
    expect(ml).toContain('<mtr>');
    expect(ml).toContain('<mtd>');
    expect(ml).toContain('<mover accent="true">');
    expect(ml).toContain('<mtext>if </mtext>');
    expect(ml).toContain('≥');
  });

  it('renders inline LaTeX math while leaving currency dollar amounts untouched', () => {
    const html = renderMarkdownProse(
      '相位误差 $\\Delta\\phi > 90^\\circ$ 且频率 $f_{INJ}$；价格是 $50 and $100 或 $19.99。\\(x_1 + y_2\\)',
    );
    expect(html).toContain('<span class="md-math-inline"><math');
    expect(html).toContain('Δ');
    expect(html).toContain('ϕ');
    expect(html).toContain('$50 and $100');
    expect(html).toContain('$19.99');
  });

  it('handles malformed or unclosed LaTeX cleanly without hanging or throwing', () => {
    const cases = ['$$\\frac{1}{$$', '$$\\left( x$$', '$$a^{{{$$', '$$\\unknowncmd <script>$$'];
    for (const c of cases) {
      const html = renderMarkdownProse(c);
      expect(html).toContain('<math');
      expect(html).not.toContain('<script>');
    }
  });

  it('keeps Sidecar app.js in sync with Markdown/MathML classes', () => {
    const appJs = fs.readFileSync(sidecarAppJsPath, 'utf8');
    expect(appJs).toContain('function renderLatexToMathMl(');
    expect(appJs).toContain('function renderMarkdownProse(');
    expect(appJs).toContain('function classifyMdLink(');
    expect(appJs).toContain('md-table-wrap');
    expect(appJs).toContain('md-math-block');
    expect(appJs).toContain('md-file-link');
    expect(appJs).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
  });

  it('classifies and renders local file links, nested code/bold inside links, and rejects unsafe schemes', () => {
    expect(
      classifyMdLink('D:/Work/测试项目/demo-app/packages/shared/src/schema.ts'),
    ).toEqual({
      kind: 'file',
      filePath: 'D:/Work/测试项目/demo-app/packages/shared/src/schema.ts',
      displayTarget: 'D:/Work/测试项目/demo-app/packages/shared/src/schema.ts',
    });
    expect(classifyMdLink('N:\\repo\\src\\a.ts:42')).toEqual({
      kind: 'file',
      filePath: 'N:\\repo\\src\\a.ts',
      displayTarget: 'N:\\repo\\src\\a.ts:42',
    });
    expect(classifyMdLink('file:///N:/repo/%E8%BD%AF%E4%BB%B6/a.ts#L10-L20')).toEqual({
      kind: 'file',
      filePath: 'N:/repo/软件/a.ts',
      displayTarget: 'file:///N:/repo/%E8%BD%AF%E4%BB%B6/a.ts#L10-L20',
    });
    expect(classifyMdLink('/Users/dev/app.ts')).toEqual({
      kind: 'file',
      filePath: '/Users/dev/app.ts',
      displayTarget: '/Users/dev/app.ts',
    });
    expect(classifyMdLink('./src/a.ts')).toEqual({
      kind: 'file',
      filePath: './src/a.ts',
      displayTarget: './src/a.ts',
    });
    expect(classifyMdLink('packages/shared/src/store.ts:42')).toEqual({
      kind: 'file',
      filePath: 'packages/shared/src/store.ts',
      displayTarget: 'packages/shared/src/store.ts:42',
    });
    expect(classifyMdLink('<C:/Program Files/App/readme.md>')).toEqual({
      kind: 'file',
      filePath: 'C:/Program Files/App/readme.md',
      displayTarget: '<C:/Program Files/App/readme.md>',
    });
    expect(classifyMdLink('javascript:alert(1)')).toBeNull();
    expect(classifyMdLink('data:text/html,hi')).toBeNull();
    expect(classifyMdLink('see section 2')).toBeNull();

    const screenshotList = [
      '- [schema.ts](D:/Work/测试项目/demo-app/packages/shared/src/schema.ts): added field',
      '- [`patch-parser.ts`](D:/Work/测试项目/demo-app/packages/shared/src/patch-parser.ts): new parser',
      '- [**`index.ts`**](https://example.com/docs "Docs"): external link',
      '- [doc](<C:/Program Files/App/readme.md>)',
      '- [bad](javascript:alert(1)) [bad2](data:text/html,hi) [note](see section 2)',
    ].join('\n');
    const html = renderMarkdownProse(screenshotList);
    expect(html).toContain('class="md-file-link"');
    expect(html).toContain('data-action="open-file"');
    expect(html).toContain('data-file="D:/Work/测试项目/demo-app/packages/shared/src/schema.ts"');
    expect(html).toContain('>schema.ts</a>');
    expect(html).toContain('<code>patch-parser.ts</code></a>');
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain('title="Docs"');
    expect(html).toContain('<strong><code>index.ts</code></strong></a>');
    expect(html).toContain('data-file="C:/Program Files/App/readme.md"');
    expect(html).not.toContain('\u0000');
    expect(html).not.toContain('M0');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="data:');
    expect(html).toContain('[bad](javascript:alert(1))');
    expect(html).toContain('[bad2](data:text/html,hi)');
    expect(html).toContain('[note](see section 2)');
  });
});
