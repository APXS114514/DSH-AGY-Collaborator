// Zero-dependency Markdown, GFM Table, and LaTeX-to-MathML Core renderer.
// No external CDN dependencies, zero emoji (U+1F300-U+1FAFF), strict HTML escaping.

const PH_PREFIX = '\u0000M';
const PH_SUFFIX = '\u0000';

export function escHtml(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]!));
}

// ---------- LaTeX -> MathML Core ----------

const GREEK_LOWER: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ',
  rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
  phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
};

const GREEK_UPPER: Record<string, string> = {
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};

const NAMED_FUNCS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan',
  'sinh', 'cosh', 'tanh', 'coth', 'log', 'ln', 'lg', 'exp',
  'lim', 'limsup', 'liminf', 'max', 'min', 'sup', 'inf',
  'arg', 'det', 'dim', 'gcd', 'deg', 'Pr', 'ker', 'hom', 'mod', 'bmod', 'pmod',
]);

const BIG_OPS: Record<string, string> = {
  sum: '∑', prod: '∏', coprod: '∐',
  int: '∫', iint: '∬', iiint: '∭', oint: '∮',
  bigcup: '⋃', bigcap: '⋂', bigoplus: '⨁', bigotimes: '⨂',
};

const UNDEROVER_FUNCS = new Set(['lim', 'limsup', 'liminf', 'max', 'min', 'sup', 'inf']);

const SYMBOLS: Record<string, string> = {
  pm: '±', mp: '∓', times: '×', cdot: '·', div: '÷', ast: '∗', star: '⋆',
  circ: '∘', bullet: '•', oplus: '⊕', otimes: '⊗', odot: '⊙',
  cdotp: '·', cdots: '⋯', ldots: '…', dots: '…', vdots: '⋮', ddots: '⋱',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠',
  approx: '≈', equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝',
  ll: '≪', gg: '≫', prec: '≺', succ: '≻', preceq: '⪯', succeq: '⪰',
  perp: '⊥', parallel: '∥', mid: '∣', nmid: '∤',
  in: '∈', notin: '∉', ni: '∋', subset: '⊂', supset: '⊃',
  subseteq: '⊆', supseteq: '⊇', cup: '∪', cap: '∩', setminus: '∖',
  emptyset: '∅', varnothing: '∅',
  forall: '∀', exists: '∃', nexists: '∄', neg: '¬', lnot: '¬',
  land: '∧', wedge: '∧', lor: '∨', vee: '∨', top: '⊤', bot: '⊥',
  to: '→', rightarrow: '→', leftarrow: '←', gets: '←', leftrightarrow: '↔',
  Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', iff: '⇔',
  mapsto: '↦', longrightarrow: '⟶', longleftarrow: '⟵', longleftrightarrow: '⟷',
  uparrow: '↑', downarrow: '↓', Uparrow: '⇑', Downarrow: '⇓',
  infty: '∞', partial: '∂', nabla: '∇', hbar: 'ℏ', ell: 'ℓ',
  Re: 'ℜ', Im: 'ℑ', angle: '∠', triangle: '△', square: '□',
  degree: '°', prime: '′', checkmark: '✓', because: '∵', therefore: '∴',
  langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉',
  backslash: '\\', Vert: '∥',
};

const ESCAPED_CHAR_MAP: Record<string, string> = {
  '{': '{', '}': '}', '|': '∥', '%': '%', '$': '$', _: '_', '&': '&', '#': '#',
};

const SPACES: Record<string, string> = {
  quad: '1em', qquad: '2em', ',': '0.167em', ':': '0.222em', '>': '0.222em',
  ';': '0.278em', '!': '-0.167em', ' ': '0.25em',
};

const ACCENTS: Record<string, { sym: string; under?: boolean }> = {
  hat: { sym: '^' }, widehat: { sym: '^' },
  bar: { sym: '¯' }, overline: { sym: '¯' },
  tilde: { sym: '˜' }, widetilde: { sym: '˜' },
  vec: { sym: '→' }, dot: { sym: '˙' }, ddot: { sym: '¨' },
  acute: { sym: '´' }, grave: { sym: '`' }, check: { sym: 'ˇ' }, breve: { sym: '˘' },
  overbrace: { sym: '⏞' },
  underline: { sym: '_', under: true }, underbrace: { sym: '⏟', under: true },
};

const SIZE_DELIMS: Record<string, string> = {
  big: '1.2em', bigl: '1.2em', bigr: '1.2em', bigm: '1.2em',
  Big: '1.5em', Bigl: '1.5em', Bigr: '1.5em', Bigm: '1.5em',
  bigg: '1.9em', biggl: '1.9em', biggr: '1.9em', biggm: '1.9em',
  Bigg: '2.3em', Biggl: '2.3em', Biggr: '2.3em', Biggm: '2.3em',
};

const BLACKBOARD_MAP: Record<string, string> = {
  R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', E: '𝔼', P: 'ℙ', H: 'ℍ', F: '𝔽',
};

const TEXT_FONTS: Record<string, string> = {
  mathrm: 'ml-rm', operatorname: 'ml-rm', rm: 'ml-rm',
  mathbf: 'ml-bf', boldsymbol: 'ml-bf', bm: 'ml-bf', bf: 'ml-bf',
  mathit: 'ml-it', it: 'ml-it',
  mathcal: 'ml-cal', mathscr: 'ml-cal',
  mathsf: 'ml-sf', mathtt: 'ml-tt',
};

const NOOP_CMDS = new Set([
  'displaystyle', 'textstyle', 'scriptstyle', 'scriptscriptstyle', 'nonumber', 'notag',
]);

const ENV_DELIMS: Record<string, [string, string]> = {
  pmatrix: ['(', ')'],
  bmatrix: ['[', ']'],
  Bmatrix: ['{', '}'],
  vmatrix: ['|', '|'],
  Vmatrix: ['∥', '∥'],
  cases: ['{', ''],
};

interface ParsedNode {
  ml: string;
  isBigOp?: boolean;
  isRightDelim?: boolean;
}

export function renderLatexToMathMl(tex: string, displayMode = false): string {
  const src = String(tex ?? '').trim();
  if (!src) return '';
  let pos = 0;
  const len = src.length;
  let depth = 0;

  function skipWs(): void {
    while (pos < len && /\s/.test(src[pos]!)) pos++;
  }

  function readCommand(): string {
    // Assumes src[pos] === '\\'
    pos++;
    if (pos >= len) return '';
    const ch = src[pos]!;
    if (ch === '\\') {
      pos++;
      return '\\';
    }
    if (!/[A-Za-z]/.test(ch)) {
      pos++;
      return ch;
    }
    const start = pos;
    while (pos < len && /[A-Za-z]/.test(src[pos]!)) pos++;
    return src.slice(start, pos);
  }

  function peekCommand(): string | null {
    let i = pos;
    while (i < len && /\s/.test(src[i]!)) i++;
    if (i >= len || src[i] !== '\\') return null;
    i++;
    if (i >= len) return '';
    if (src[i] === '\\') return '\\';
    if (!/[A-Za-z]/.test(src[i]!)) return src[i]!;
    const start = i;
    while (i < len && /[A-Za-z]/.test(src[i]!)) i++;
    return src.slice(start, i);
  }

  function readRawBraceArg(): string {
    skipWs();
    if (pos >= len) return '';
    if (src[pos] !== '{') {
      const ch = src[pos]!;
      pos++;
      return ch;
    }
    pos++;
    const start = pos;
    let level = 1;
    while (pos < len && level > 0) {
      const c = src[pos]!;
      if (c === '\\' && pos + 1 < len) {
        pos += 2;
        continue;
      }
      if (c === '{') level++;
      else if (c === '}') {
        level--;
        if (level === 0) {
          const inner = src.slice(start, pos);
          pos++;
          return inner;
        }
      }
      pos++;
    }
    return src.slice(start, pos);
  }

  function readOptionalBracket(): string | null {
    skipWs();
    if (src[pos] !== '[') return null;
    pos++;
    const start = pos;
    let level = 1;
    while (pos < len && level > 0) {
      const c = src[pos]!;
      if (c === '\\' && pos + 1 < len) { pos += 2; continue; }
      if (c === '[') level++;
      else if (c === ']') {
        level--;
        if (level === 0) {
          const inner = src.slice(start, pos);
          pos++;
          return inner;
        }
      }
      pos++;
    }
    return src.slice(start, pos);
  }

  function readDelimiter(): string {
    skipWs();
    if (pos >= len) return '';
    const c = src[pos]!;
    if (c === '.') { pos++; return ''; }
    if (c === '\\') {
      const cmd = readCommand();
      if (cmd in ESCAPED_CHAR_MAP) return ESCAPED_CHAR_MAP[cmd]!;
      if (cmd in SYMBOLS) return SYMBOLS[cmd]!;
      return cmd;
    }
    pos++;
    return c;
  }

  function readGroup(): string {
    if (depth > 64) return '<mrow></mrow>';
    skipWs();
    if (pos >= len) return '<mrow></mrow>';
    if (src[pos] === '{') {
      pos++;
      depth++;
      const inner = parseSequence(() => src[pos] === '}');
      depth--;
      if (src[pos] === '}') pos++;
      return inner ? `<mrow>${inner}</mrow>` : '<mrow></mrow>';
    }
    const atom = parseAtom();
    return atom.ml || '<mrow></mrow>';
  }

  function parseEnvBody(envName: string): string {
    const endMarker = `\\end{${envName}}`;
    const start = pos;
    let nested = 1;
    while (pos < len && nested > 0) {
      if (src.startsWith(`\\begin{${envName}}`, pos)) {
        nested++;
        pos += `\\begin{${envName}}`.length;
        continue;
      }
      if (src.startsWith(endMarker, pos)) {
        nested--;
        if (nested === 0) {
          const body = src.slice(start, pos);
          pos += endMarker.length;
          return body;
        }
        pos += endMarker.length;
        continue;
      }
      pos++;
    }
    return src.slice(start, pos);
  }

  function splitEnvRows(rawBody: string): string[][] {
    const rows: string[][] = [];
    let currentRow: string[] = [];
    let cellStart = 0;
    let brace = 0;
    for (let i = 0; i < rawBody.length; i++) {
      const c = rawBody[i]!;
      if (c === '\\') {
        if (rawBody[i + 1] === '\\' && brace === 0) {
          currentRow.push(rawBody.slice(cellStart, i));
          rows.push(currentRow);
          currentRow = [];
          i++;
          cellStart = i + 1;
          continue;
        }
        if (i + 1 < rawBody.length) i++;
        continue;
      }
      if (c === '{') brace++;
      else if (c === '}') brace = Math.max(0, brace - 1);
      else if (c === '&' && brace === 0) {
        currentRow.push(rawBody.slice(cellStart, i));
        cellStart = i + 1;
      }
    }
    currentRow.push(rawBody.slice(cellStart));
    if (currentRow.some((c) => c.trim().length > 0) || rows.length === 0) {
      rows.push(currentRow);
    }
    return rows;
  }

  function parseAtom(): ParsedNode {
    skipWs();
    if (pos >= len) return { ml: '' };
    const ch = src[pos]!;

    if (ch === '{') {
      pos++;
      if (depth > 64) return { ml: '<mrow></mrow>' };
      depth++;
      const inner = parseSequence(() => src[pos] === '}');
      depth--;
      if (src[pos] === '}') pos++;
      return { ml: inner ? `<mrow>${inner}</mrow>` : '<mrow></mrow>' };
    }

    if (ch === '}') {
      // Unmatched brace guard: consume to guarantee progress
      pos++;
      return { ml: '' };
    }

    if (ch === '~') {
      pos++;
      return { ml: '<mspace width="0.25em"/>' };
    }

    if (/[0-9]/.test(ch)) {
      const m = src.slice(pos).match(/^\d+(?:\.\d+)?/);
      const num = m ? m[0]! : ch;
      pos += num.length;
      return { ml: `<mn>${escHtml(num)}</mn>` };
    }

    if (/[A-Za-z]/.test(ch)) {
      pos++;
      return { ml: `<mi>${escHtml(ch)}</mi>` };
    }

    if (ch === '\\') {
      const cmd = readCommand();
      if (!cmd) return { ml: '' };

      if (cmd === '\\') {
        // Explicit line break token handled at top-level or ignored inline
        return { ml: '<mspace linebreak="newline"/>' };
      }

      if (NOOP_CMDS.has(cmd)) return { ml: '' };

      if (cmd === 'right') {
        // Handled by caller \left; if stray, consume delimiter cleanly
        const d = readDelimiter();
        return { ml: d ? `<mo stretchy="true">${escHtml(d)}</mo>` : '', isRightDelim: true };
      }

      if (cmd === 'left') {
        const leftD = readDelimiter();
        if (depth > 64) return { ml: '<mrow></mrow>' };
        depth++;
        let rightD = '';
        const parts: string[] = [];
        while (pos < len) {
          skipWs();
          if (pos >= len) break;
          if (peekCommand() === 'right') {
            readCommand();
            rightD = readDelimiter();
            break;
          }
          const prev = pos;
          const item = parseScriptedAtom();
          if (item.ml) parts.push(item.ml);
          if (pos === prev) pos++;
        }
        depth--;
        const lTag = leftD ? `<mo stretchy="true">${escHtml(leftD)}</mo>` : '';
        const rTag = rightD ? `<mo stretchy="true">${escHtml(rightD)}</mo>` : '';
        return { ml: `<mrow>${lTag}${parts.join('')}${rTag}</mrow>` };
      }

      if (cmd in SIZE_DELIMS) {
        const sz = SIZE_DELIMS[cmd]!;
        const d = readDelimiter();
        return { ml: d ? `<mo stretchy="true" minsize="${sz}" maxsize="${sz}">${escHtml(d)}</mo>` : '' };
      }

      if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac' || cmd === 'cfrac') {
        const num = readGroup();
        const den = readGroup();
        return { ml: `<mfrac>${num}${den}</mfrac>` };
      }

      if (cmd === 'binom') {
        const n = readGroup();
        const k = readGroup();
        return { ml: `<mrow><mo>(</mo><mfrac linethickness="0">${n}${k}</mfrac><mo>)</mo></mrow>` };
      }

      if (cmd === 'sqrt') {
        const rootIdx = readOptionalBracket();
        const body = readGroup();
        if (rootIdx !== null) {
          return { ml: `<mroot>${body}${renderInnerMathMl(rootIdx)}</mroot>` };
        }
        return { ml: `<msqrt>${body}</msqrt>` };
      }

      if (cmd === 'text' || cmd === 'textrm' || cmd === 'mbox') {
        const raw = readRawBraceArg();
        return { ml: `<mtext>${escHtml(raw)}</mtext>` };
      }

      if (cmd === 'hspace' || cmd === 'vspace') {
        readRawBraceArg();
        return { ml: '<mspace width="0.5em"/>' };
      }

      if (cmd === 'phantom') {
        const inner = readGroup();
        return { ml: `<mphantom>${inner}</mphantom>` };
      }

      if (cmd === 'mathbb') {
        const raw = readRawBraceArg();
        if (raw.length === 1 && raw in BLACKBOARD_MAP) {
          return { ml: `<mi>${BLACKBOARD_MAP[raw]}</mi>` };
        }
        return { ml: `<mrow class="ml-bf">${renderInnerMathMl(raw)}</mrow>` };
      }

      if (cmd in TEXT_FONTS) {
        const cls = TEXT_FONTS[cmd]!;
        const body = readGroup();
        return { ml: `<mrow class="${cls}">${body}</mrow>` };
      }

      if (cmd in ACCENTS) {
        const spec = ACCENTS[cmd]!;
        const body = readGroup();
        return spec.under
          ? { ml: `<munder>${body}<mo>${escHtml(spec.sym)}</mo></munder>` }
          : { ml: `<mover accent="true">${body}<mo>${escHtml(spec.sym)}</mo></mover>` };
      }

      if (cmd === 'overset' || cmd === 'stackrel') {
        const top = readGroup();
        const base = readGroup();
        return { ml: `<mover>${base}${top}</mover>` };
      }

      if (cmd === 'underset') {
        const bot = readGroup();
        const base = readGroup();
        return { ml: `<munder>${base}${bot}</munder>` };
      }

      if (cmd === 'begin') {
        const envName = readRawBraceArg().trim();
        if (envName === 'array') readRawBraceArg();
        const rawBody = parseEnvBody(envName);
        const rows = splitEnvRows(rawBody);
        const alignAttr = envName === 'cases' ? ' columnalign="left"' : '';
        const trs = rows
          .map((cells) => `<mtr>${cells.map((c) => `<mtd>${renderInnerMathMl(c)}</mtd>`).join('')}</mtr>`)
          .join('');
        const table = `<mtable${alignAttr}>${trs}</mtable>`;
        const delims = ENV_DELIMS[envName];
        if (delims) {
          const [ld, rd] = delims;
          return {
            ml: `<mrow>${ld ? `<mo stretchy="true">${escHtml(ld)}</mo>` : ''}${table}${rd ? `<mo stretchy="true">${escHtml(rd)}</mo>` : ''}</mrow>`,
          };
        }
        return { ml: table };
      }

      if (cmd in SPACES) {
        return { ml: `<mspace width="${SPACES[cmd]}"/>` };
      }

      if (cmd in ESCAPED_CHAR_MAP) {
        return { ml: `<mo>${escHtml(ESCAPED_CHAR_MAP[cmd])}</mo>` };
      }

      if (cmd in BIG_OPS) {
        return { ml: `<mo>${BIG_OPS[cmd]}</mo>`, isBigOp: true };
      }

      if (NAMED_FUNCS.has(cmd)) {
        return { ml: `<mi class="ml-rm">${escHtml(cmd)}</mi>`, isBigOp: UNDEROVER_FUNCS.has(cmd) };
      }

      if (cmd in GREEK_LOWER) return { ml: `<mi>${GREEK_LOWER[cmd]}</mi>` };
      if (cmd in GREEK_UPPER) return { ml: `<mi>${GREEK_UPPER[cmd]}</mi>` };
      if (cmd in SYMBOLS) return { ml: `<mo>${escHtml(SYMBOLS[cmd])}</mo>` };

      return { ml: `<mtext>${escHtml('\\' + cmd)}</mtext>` };
    }

    if (ch === '-' || ch === '−') {
      pos++;
      return { ml: '<mo>−</mo>' };
    }

    if ('+=<>*()[]|,;:!?/.'.includes(ch) || ch === '%') {
      pos++;
      return { ml: `<mo>${escHtml(ch)}</mo>` };
    }

    if (ch === '_' || ch === '^') {
      // Leading sub/superscript with empty base
      return { ml: '<mrow></mrow>' };
    }

    pos++;
    if (/[\u0370-\u03FF]/.test(ch)) {
      return { ml: `<mi>${escHtml(ch)}</mi>` };
    }
    return { ml: `<mtext>${escHtml(ch)}</mtext>` };
  }

  function parseScriptedAtom(): ParsedNode {
    const base = parseAtom();
    let baseMl = base.ml;
    let subMl: string | null = null;
    let supMl: string | null = null;
    let forceLimits: boolean | null = null;
    let primeCount = 0;

    while (pos < len) {
      skipWs();
      if (pos >= len) break;
      const c = src[pos]!;
      if (c === "'") {
        while (pos < len && src[pos] === "'") {
          primeCount++;
          pos++;
        }
        continue;
      }
      if (c === '_' && subMl === null) {
        pos++;
        subMl = readGroup();
        continue;
      }
      if (c === '^' && supMl === null) {
        pos++;
        supMl = readGroup();
        continue;
      }
      const nextCmd = peekCommand();
      if (nextCmd === 'limits') {
        readCommand();
        forceLimits = true;
        continue;
      }
      if (nextCmd === 'nolimits') {
        readCommand();
        forceLimits = false;
        continue;
      }
      break;
    }

    if (primeCount > 0) {
      const primeTag = `<mo>${'′'.repeat(primeCount)}</mo>`;
      supMl = supMl ? `<mrow>${primeTag}${supMl}</mrow>` : primeTag;
    }

    if (!subMl && !supMl) return base;
    if (!baseMl) baseMl = '<mrow></mrow>';

    const useUnderOver = Boolean(base.isBigOp && (forceLimits === true || (forceLimits !== false && displayMode)));
    if (subMl && supMl) {
      return { ml: useUnderOver ? `<munderover>${baseMl}${subMl}${supMl}</munderover>` : `<msubsup>${baseMl}${subMl}${supMl}</msubsup>` };
    }
    if (subMl) {
      return { ml: useUnderOver ? `<munder>${baseMl}${subMl}</munder>` : `<msub>${baseMl}${subMl}</msub>` };
    }
    return { ml: useUnderOver ? `<mover>${baseMl}${supMl!}</mover>` : `<msup>${baseMl}${supMl!}</msup>` };
  }

  function parseSequence(stopCheck: () => boolean): string {
    const parts: string[] = [];
    while (pos < len) {
      skipWs();
      if (pos >= len || stopCheck()) break;
      const prev = pos;
      const item = parseScriptedAtom();
      if (item.ml) parts.push(item.ml);
      if (pos === prev) pos++;
    }
    return parts.join('');
  }

  function renderInnerMathMl(subTex: string): string {
    const savedSrc = subTex.trim();
    if (!savedSrc) return '<mrow></mrow>';
    // Parse sub-expression cleanly with a fresh cursor via renderLatexInner
    return `<mrow>${compileTexBody(savedSrc, false)}</mrow>`;
  }

  // Handle top-level \\ outside environments
  const topRows = splitTopLevelLineBreaks(src);
  let bodyMl: string;
  if (topRows.length > 1) {
    bodyMl = `<mtable>${topRows.map((r) => `<mtr><mtd>${compileTexBody(r, displayMode)}</mtd></mtr>`).join('')}</mtable>`;
  } else {
    bodyMl = parseSequence(() => false);
  }

  return `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${displayMode ? 'block' : 'inline'}">${bodyMl || '<mrow></mrow>'}</math>`;
}

function compileTexBody(tex: string, displayMode: boolean): string {
  const full = renderLatexToMathMl(tex, displayMode);
  const openEnd = full.indexOf('>');
  const closeStart = full.lastIndexOf('</math>');
  if (openEnd === -1 || closeStart <= openEnd) return '<mrow></mrow>';
  return full.slice(openEnd + 1, closeStart);
}

function splitTopLevelLineBreaks(src: string): string[] {
  const rows: string[] = [];
  let start = 0;
  let brace = 0;
  let envDepth = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '\\') {
      if (src.startsWith('\\begin{', i)) {
        envDepth++;
        i += 6;
        continue;
      }
      if (src.startsWith('\\end{', i)) {
        envDepth = Math.max(0, envDepth - 1);
        i += 4;
        continue;
      }
      if (src[i + 1] === '\\' && brace === 0 && envDepth === 0) {
        rows.push(src.slice(start, i));
        i++;
        start = i + 1;
        continue;
      }
      if (i + 1 < src.length) i++;
      continue;
    }
    if (c === '{') brace++;
    else if (c === '}') brace = Math.max(0, brace - 1);
  }
  if (rows.length === 0) return [src];
  rows.push(src.slice(start));
  return rows.filter((r, idx) => r.trim().length > 0 || idx < rows.length - 1);
}

// ---------- Inline Markdown + Math ----------

export type ClassifiedMdLink =
  | { kind: 'external'; href: string; title?: string }
  | { kind: 'file'; filePath: string; displayTarget: string };

function stripFileLineSuffix(p: string): string {
  const drivePrefix = /^[A-Za-z]:[/\\]/.test(p) ? p.slice(0, 2) : '';
  let rest = drivePrefix ? p.slice(2) : p;
  rest = rest.replace(/#(?:L?\d+(?:-L?\d+)?)$/i, '');
  rest = rest.replace(/:\d+(?::\d+)?(?:-\d+)?$/, '');
  return drivePrefix + rest;
}

/**
 * Classify a markdown link destination into a safe external URL, a local/workspace
 * file path (to open via Antigravity fileView), or null (reject unsafe/prose targets).
 */
export function classifyMdLink(rawUrl: string): ClassifiedMdLink | null {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed || /[\u0000-\u001f]/.test(trimmed)) return null;

  const angleMatch = /^<([^>]+)>$/.exec(trimmed);
  const wasAngle = Boolean(angleMatch);
  const inner = angleMatch ? angleMatch[1]!.trim() : trimmed;
  if (!inner || /[\u0000-\u001f]/.test(inner)) return null;

  const extMatch = /^((?:https?:\/\/|mailto:)[^\s]+)(?:\s+(?:"([^"\n]*)"|'([^'\n]*)'))?$/i.exec(inner);
  if (extMatch) {
    const href = extMatch[1]!;
    const title = extMatch[2] ?? extMatch[3];
    return title !== undefined
      ? { kind: 'external', href, title }
      : { kind: 'external', href };
  }

  if (/^file:\/\//i.test(inner)) {
    const noFrag = inner.split('#')[0]!.split('?')[0]!;
    let rawPath = noFrag.replace(/^file:\/\//i, '');
    try {
      rawPath = decodeURIComponent(rawPath);
    } catch {
      // keep raw path if percent-encoding is malformed
    }
    if (/^\/[A-Za-z]:[/\\]/.test(rawPath)) {
      rawPath = rawPath.slice(1);
    }
    rawPath = rawPath.trim();
    return rawPath ? { kind: 'file', filePath: rawPath, displayTarget: trimmed } : null;
  }

  if (/^[A-Za-z]:[/\\]/.test(inner)) {
    const filePath = stripFileLineSuffix(inner);
    return filePath ? { kind: 'file', filePath, displayTarget: trimmed } : null;
  }

  if (/^\\\\[^\\]+\\/.test(inner)) {
    const filePath = stripFileLineSuffix(inner);
    return filePath ? { kind: 'file', filePath, displayTarget: trimmed } : null;
  }

  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(inner)) return null;

  if (/^\/(?!\/)/.test(inner)) {
    if (!wasAngle && /\s/.test(inner)) return null;
    const filePath = stripFileLineSuffix(inner);
    return filePath ? { kind: 'file', filePath, displayTarget: trimmed } : null;
  }

  if (/^\.\.?[/\\]/.test(inner)) {
    if (!wasAngle && /\s/.test(inner)) return null;
    const filePath = stripFileLineSuffix(inner);
    return filePath ? { kind: 'file', filePath, displayTarget: trimmed } : null;
  }

  if (!wasAngle && /\s/.test(inner)) return null;
  const stripped = stripFileLineSuffix(inner);
  if (!stripped || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(stripped)) return null;
  if (stripped.includes('/') || /^[\w.-]+\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(stripped)) {
    return { kind: 'file', filePath: stripped, displayTarget: trimmed };
  }

  return null;
}

function scanInlineDollarMath(
  input: string,
  stash: (html: string) => string,
): string {
  let out = '';
  let i = 0;
  const n = input.length;
  while (i < n) {
    const c = input[i]!;
    if (c !== '$') {
      out += c;
      i++;
      continue;
    }
    // Skip escaped \$ or $$
    const prev = i > 0 ? input[i - 1]! : '';
    const next = i + 1 < n ? input[i + 1]! : '';
    if (prev === '\\' || next === '$' || !next || /\s/.test(next)) {
      out += c;
      i++;
      continue;
    }
    // Search for closing $ on the same line
    let j = i + 1;
    let found = -1;
    while (j < n) {
      const ch = input[j]!;
      if (ch === '\n' || ch === '\r') break;
      if (ch === '\\' && j + 1 < n) {
        j += 2;
        continue;
      }
      if (ch === '$') {
        const beforeClose = input[j - 1]!;
        const afterClose = j + 1 < n ? input[j + 1]! : '';
        // Reject closing preceded by whitespace or followed by digit (currency guard: "$50 and $100")
        if (!/\s/.test(beforeClose) && !/[0-9]/.test(afterClose) && afterClose !== '$') {
          found = j;
          break;
        }
      }
      j++;
    }
    if (found !== -1) {
      const tex = input.slice(i + 1, found);
      // Extra currency guard: "$100$" has no letters/operators, still unlikely, allow math unless pure number starting with digit followed by nothing? Actually if someone writes $5$ vs $50 and $100: "$50 and $100" fails beforeClose check or afterClose digit check! What about "costs $50 or $100"? Wait: in "costs $50 or $100", opening `$` at "$50" sees `5` (non-space), then hits `$` at "$100" preceded by space `' '`, which is rejected by `!/\s/.test(beforeClose)`! So `$50 or $100` does NOT match!
      out += stash(`<span class="md-math-inline">${renderLatexToMathMl(tex, false)}</span>`);
      i = found + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function applyEmphasis(escaped: string): string {
  return escaped
    .replace(/\*\*\*(?!\s)([^\n]+?)(?<!\s)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(?!\s)([^\n]+?)(?<!\s)\*\*/g, '<strong>$1</strong>')
    .replace(/~~(?!\s)([^\n]+?)(?<!\s)~~/g, '<del>$1</del>')
    .replace(/(^|[^\*])\*(?!\s|\*)([^\*\n]+?)(?<!\s)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^\p{L}\p{N}_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\p{L}\p{N}_])/gu, '$1<em>$2</em>');
}

function renderInline(raw: string): string {
  if (!raw) return '';
  const cleaned = raw.replace(/\u0000/g, '');
  const tokens: string[] = [];
  const stash = (html: string): string => {
    const idx = tokens.length;
    tokens.push(html);
    return `${PH_PREFIX}${idx}${PH_SUFFIX}`;
  };

  // 1. Inline code spans (``...`` then `...`)
  let s = cleaned.replace(/``([\s\S]+?)``|`([^`\n]+?)`/g, (_m, dbl: string | undefined, sgl: string | undefined) =>
    stash(`<code>${escHtml((dbl ?? sgl ?? '').trim())}</code>`),
  );

  // 2. Display math embedded inside a paragraph or list item ($$...$$ or \[...\])
  s = s.replace(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g, (_m, a: string | undefined, b: string | undefined) =>
    stash(`<span class="md-math-block">${renderLatexToMathMl(a ?? b ?? '', true)}</span>`),
  );

  // 3. Inline math \(...\)
  s = s.replace(/\\\(([\s\S]+?)\\\)/g, (_m, tex: string) =>
    stash(`<span class="md-math-inline">${renderLatexToMathMl(tex, false)}</span>`),
  );

  // 4. Inline math $...$ with currency-safe scanner
  s = scanInlineDollarMath(s, stash);

  // 5. Safe markdown links [label](url) & local file links BEFORE escaping URL
  s = s.replace(
    /\[((?:[^\[\]\n]|\[[^\[\]\n]*\])+)\]\((?:<([^>\n]+)>|([^)\n]+(?:\([^)\n]*\)[^)\n]*)*))\)/g,
    (full, label: string, angleUrl: string | undefined, parenUrl: string | undefined) => {
      const targetUrl = angleUrl !== undefined ? `<${angleUrl}>` : (parenUrl ?? '');
      const link = classifyMdLink(targetUrl);
      if (!link) return full;
      const renderedLabel = applyEmphasis(escHtml(label)).replace(/\\\$/g, '$');
      if (link.kind === 'external') {
        const titleAttr = link.title ? ` title="${escHtml(link.title)}"` : '';
        return stash(
          `<a href="${escHtml(link.href)}"${titleAttr} target="_blank" rel="noopener noreferrer">${renderedLabel}</a>`,
        );
      }
      return stash(
        `<a href="#" class="md-file-link" data-action="open-file" data-file="${escHtml(link.filePath)}" data-open-file="${escHtml(link.filePath)}" title="${escHtml(link.displayTarget)}">${renderedLabel}</a>`,
      );
    },
  );

  // 6. Escape remaining plain text HTML
  s = escHtml(s);

  // 7. Unescape escaped dollar sign \$ -> $
  s = s.replace(/\\\$/g, '$');

  // 8. Bold / Italic / Strikethrough
  s = applyEmphasis(s);

  // 9. Hard/soft single line breaks within a paragraph
  s = s.replace(/\n/g, '<br>');

  // 10. Restore stashed placeholders (multi-pass for nested code/math inside link labels)
  for (let pass = 0; pass < 4 && s.includes(PH_PREFIX); pass++) {
    s = s.replace(/\u0000M(\d+)\u0000/g, (_m, idx: string) => tokens[Number(idx)] ?? '');
  }
  return s;
}

// ---------- Block Markdown Parser ----------

function isBlankLine(line: string): boolean {
  return line.trim().length === 0;
}

function isHorizontalRule(line: string): boolean {
  return /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line);
}

function matchHeading(line: string): { level: number; content: string } | null {
  const m = line.match(/^\s{0,3}(#{1,6})(?:\s+(.*))?$/);
  if (!m) return null;
  const content = (m[2] ?? '').replace(/\s+#+\s*$/, '').trim();
  if (!content && !m[2]) return null;
  return { level: m[1]!.length, content };
}

function matchFenceOpen(line: string): { marker: string; char: string; minLen: number; lang: string } | null {
  const m = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  const marker = m[1]!;
  const char = marker[0]!;
  const lang = (m[2] ?? '').trim().split(/\s+/)[0] ?? '';
  if (char === '`' && (m[2] ?? '').includes('`')) return null;
  return { marker, char, minLen: marker.length, lang };
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !(s.length >= 2 && s[s.length - 2] === '\\')) {
    s = s.slice(0, -1);
  }
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\' && i + 1 < s.length && s[i + 1] === '|' && !inCode) {
      cur += '|';
      i++;
      continue;
    }
    if (c === '`') {
      inCode = !inCode;
      cur += c;
      continue;
    }
    if (c === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlignments(sepLine: string): ('' | 'left' | 'center' | 'right')[] | null {
  if (!sepLine.includes('|')) return null;
  const cells = splitTableRow(sepLine);
  if (cells.length === 0) return null;
  const aligns: ('' | 'left' | 'center' | 'right')[] = [];
  for (const c of cells) {
    if (!/^:?-+:?$/.test(c)) return null;
    if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
    else if (c.endsWith(':')) aligns.push('right');
    else if (c.startsWith(':')) aligns.push('left');
    else aligns.push('');
  }
  return aligns;
}

function isTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const header = lines[idx]!;
  const sep = lines[idx + 1]!;
  if (!header.includes('|')) return false;
  const aligns = parseTableAlignments(sep);
  return aligns !== null && aligns.length > 0;
}

function findDisplayMathClose(lines: string[], startIdx: number, kind: 'dollar' | 'bracket'): number {
  const line0 = lines[startIdx]!.trim();
  if (kind === 'dollar') {
    if (line0.length >= 4 && line0.startsWith('$$') && line0.endsWith('$$')) return startIdx;
    for (let j = startIdx + 1; j < lines.length; j++) {
      if (lines[j]!.trim().endsWith('$$')) return j;
    }
    return -1;
  }
  if (line0.startsWith('\\[') && line0.endsWith('\\]') && line0.length >= 4) return startIdx;
  for (let j = startIdx + 1; j < lines.length; j++) {
    if (lines[j]!.trim().endsWith('\\]')) return j;
  }
  return -1;
}

interface ListItemMatch {
  indent: number;
  ordered: boolean;
  startNum: number;
  text: string;
}

function matchListItem(line: string): ListItemMatch | null {
  const ul = line.match(/^(\s*)([-*+])\s+(.*)$/);
  if (ul) {
    return { indent: ul[1]!.length, ordered: false, startNum: 1, text: ul[3]! };
  }
  const ol = line.match(/^(\s*)(\d{1,9})[.)]\s+(.*)$/);
  if (ol) {
    return { indent: ol[1]!.length, ordered: true, startNum: Number(ol[2]!), text: ol[3]! };
  }
  return null;
}

function renderLines(lines: string[]): string {
  const out: string[] = [];
  let i = 0;

  const isBlockStarter = (idx: number): boolean => {
    const ln = lines[idx]!;
    if (isBlankLine(ln)) return true;
    if (matchFenceOpen(ln)) return true;
    const t = ln.trim();
    if (t.startsWith('$$') && findDisplayMathClose(lines, idx, 'dollar') !== -1) return true;
    if (t.startsWith('\\[') && findDisplayMathClose(lines, idx, 'bracket') !== -1) return true;
    if (matchHeading(ln)) return true;
    if (isHorizontalRule(ln)) return true;
    if (/^\s{0,3}>\s?/.test(ln)) return true;
    if (matchListItem(ln)) return true;
    if (isTableStart(lines, idx)) return true;
    return false;
  };

  while (i < lines.length) {
    const line = lines[i]!;

    // 1. Blank lines
    if (isBlankLine(line)) {
      i++;
      continue;
    }

    // 2. Fenced code block
    const fence = matchFenceOpen(line);
    if (fence) {
      const codeLines: string[] = [];
      i++;
      const closeRe = new RegExp(`^\\s{0,3}${fence.char}{${fence.minLen},}\\s*$`);
      while (i < lines.length) {
        if (closeRe.test(lines[i]!)) {
          i++;
          break;
        }
        codeLines.push(lines[i]!);
        i++;
      }
      const cls = fence.lang ? ` class="lang-${escHtml(fence.lang)}"` : '';
      out.push(`<pre><code${cls}>${escHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // 3. Display math block ($$...$$ or \[...\])
    const trimmed = line.trim();
    if (trimmed.startsWith('$$')) {
      const endIdx = findDisplayMathClose(lines, i, 'dollar');
      if (endIdx !== -1) {
        let tex: string;
        if (endIdx === i) {
          tex = trimmed.slice(2, -2);
        } else {
          const first = trimmed.slice(2);
          const mid = lines.slice(i + 1, endIdx);
          const last = lines[endIdx]!.trim().slice(0, -2);
          tex = [first, ...mid, last].join('\n');
        }
        out.push(`<div class="md-math-block">${renderLatexToMathMl(tex, true)}</div>`);
        i = endIdx + 1;
        continue;
      }
    }
    if (trimmed.startsWith('\\[')) {
      const endIdx = findDisplayMathClose(lines, i, 'bracket');
      if (endIdx !== -1) {
        let tex: string;
        if (endIdx === i) {
          tex = trimmed.slice(2, -2);
        } else {
          const first = trimmed.slice(2);
          const mid = lines.slice(i + 1, endIdx);
          const last = lines[endIdx]!.trim().slice(0, -2);
          tex = [first, ...mid, last].join('\n');
        }
        out.push(`<div class="md-math-block">${renderLatexToMathMl(tex, true)}</div>`);
        i = endIdx + 1;
        continue;
      }
    }

    // 4. ATX Heading (works cleanly even without trailing blank line)
    const heading = matchHeading(line);
    if (heading) {
      out.push(`<h${heading.level}>${renderInline(heading.content)}</h${heading.level}>`);
      i++;
      continue;
    }

    // 5. Horizontal rule
    if (isHorizontalRule(line)) {
      out.push('<hr>');
      i++;
      continue;
    }

    // 6. GFM Table
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]!);
      const aligns = parseTableAlignments(lines[i + 1]!)!;
      const colCount = headers.length;
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i]!;
        if (isBlankLine(rowLine)) break;
        if (
          matchFenceOpen(rowLine) ||
          matchHeading(rowLine) ||
          isHorizontalRule(rowLine) ||
          /^\s{0,3}>\s?/.test(rowLine)
        ) {
          break;
        }
        if (!rowLine.includes('|')) break;
        bodyRows.push(splitTableRow(rowLine));
        i++;
      }
      const thHtml = headers
        .map((cell, cIdx) => {
          const al = aligns[cIdx] ?? '';
          const style = al ? ` style="text-align:${al}"` : '';
          return `<th${style}>${renderInline(cell)}</th>`;
        })
        .join('');
      const trsHtml = bodyRows
        .map((row) => {
          const tds: string[] = [];
          for (let c = 0; c < colCount; c++) {
            const al = aligns[c] ?? '';
            const style = al ? ` style="text-align:${al}"` : '';
            tds.push(`<td${style}>${renderInline(row[c] ?? '')}</td>`);
          }
          return `<tr>${tds.join('')}</tr>`;
        })
        .join('');
      out.push(
        `<div class="md-table-wrap"><table class="md-table"><thead><tr>${thHtml}</tr></thead>${
          bodyRows.length > 0 ? `<tbody>${trsHtml}</tbody>` : ''
        }</table></div>`,
      );
      continue;
    }

    // 7. Blockquote
    if (/^\s{0,3}>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const q = lines[i]!;
        if (/^\s{0,3}>\s?/.test(q)) {
          quoteLines.push(q.replace(/^\s{0,3}>\s?/, ''));
          i++;
          continue;
        }
        if (!isBlankLine(q) && !isBlockStarter(i) && quoteLines.length > 0 && !isBlankLine(quoteLines[quoteLines.length - 1]!)) {
          quoteLines.push(q);
          i++;
          continue;
        }
        break;
      }
      out.push(`<blockquote>${renderLines(quoteLines)}</blockquote>`);
      continue;
    }

    // 8. Ordered / Unordered List (supports nesting & task checkboxes)
    const firstList = matchListItem(line);
    if (firstList) {
      const parseListAt = (baseIndent: number, ordered: boolean): string => {
        const tag = ordered ? 'ol' : 'ul';
        const itemsHtml: string[] = [];
        let startAttr = '';
        let first = true;

        while (i < lines.length) {
          const cur = lines[i]!;
          if (isBlankLine(cur)) {
            // Peek ahead: stay in list only if next non-blank line continues this list at >= baseIndent
            let peek = i + 1;
            while (peek < lines.length && isBlankLine(lines[peek]!)) peek++;
            if (peek >= lines.length) break;
            const nextM = matchListItem(lines[peek]!);
            if (!nextM || nextM.indent < baseIndent || (nextM.indent === baseIndent && nextM.ordered !== ordered)) {
              break;
            }
            i = peek;
            continue;
          }

          const m = matchListItem(cur);
          if (!m) break;
          if (m.indent < baseIndent) break;
          if (m.indent === baseIndent && m.ordered !== ordered) break;

          if (first) {
            first = false;
            if (ordered && m.startNum !== 1) startAttr = ` start="${m.startNum}"`;
          }

          // Task list checkbox (- [x] / - [ ])
          let itemText = m.text;
          let taskPrefix = '';
          if (!ordered) {
            const tm = itemText.match(/^\[(x|X| )\]\s+(.*)$/);
            if (tm) {
              const checked = tm[1]!.toLowerCase() === 'x';
              taskPrefix = `<input type="checkbox" class="md-task-check" disabled${checked ? ' checked' : ''} aria-label="${checked ? 'completed task' : 'incomplete task'}">`;
              itemText = tm[2]!;
            }
          }

          const contLines: string[] = [itemText];
          i++;
          let subHtml = '';
          while (i < lines.length) {
            const nextLn = lines[i]!;
            if (isBlankLine(nextLn)) break;
            const subM = matchListItem(nextLn);
            if (subM) {
              if (subM.indent > m.indent) {
                subHtml += parseListAt(subM.indent, subM.ordered);
                continue;
              }
              break;
            }
            if (matchHeading(nextLn) || isHorizontalRule(nextLn) || matchFenceOpen(nextLn) || isTableStart(lines, i)) {
              break;
            }
            if (/^\s{2,}/.test(nextLn)) {
              contLines.push(nextLn.trim());
              i++;
              continue;
            }
            break;
          }
          itemsHtml.push(`<li>${taskPrefix}${renderInline(contLines.join('\n'))}${subHtml}</li>`);
        }
        return `<${tag}${startAttr}>${itemsHtml.join('')}</${tag}>`;
      };

      out.push(parseListAt(firstList.indent, firstList.ordered));
      continue;
    }

    // 9. Paragraph (stops before any heading, hr, fence, math block, table, blockquote, or list)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStarter(i)) {
      paraLines.push(lines[i]!);
      i++;
    }
    out.push(`<p>${renderInline(paraLines.join('\n'))}</p>`);
  }

  return out.join('');
}

export function renderMarkdownProse(rawText: string): string {
  const normalized = String(rawText ?? '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';
  return renderLines(normalized.split('\n'));
}
