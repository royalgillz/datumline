// Token contrast: WCAG 2.2 relative luminance and contrast ratio, a reader
// for the light and dark declarations of tokens.css, and the check that the
// token contrast test and the design-system gallery run over TOKEN_PAIRS.

const THRESHOLDS = { text: 4.5, 'non-text': 3, exempt: null };

function toRgb(hex) {
  const value = String(hex).trim().replace(/^#/, '');
  const full = /^[0-9a-fA-F]{3}$/.test(value) ? value.replace(/./g, (c) => c + c) : value;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) throw new Error(`Not an opaque hex colour: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

function isOpaqueHex(value) {
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(String(value ?? '').trim());
}

function linearChannel(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

// @spec UI-DS-TOKEN-034
export function relativeLuminance(hex) {
  const [r, g, b] = toRgb(hex).map(linearChannel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// @spec UI-DS-TOKEN-034
export function contrastRatio(hexA, hexB) {
  const a = relativeLuminance(hexA);
  const b = relativeLuminance(hexB);
  const [hi, lo] = a >= b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

// The body of every rule whose selector matches `selectorRe` (a regex whose
// match ends at the opening brace), in source order.
function ruleBodies(css, selectorRe) {
  const bodies = [];
  const re = new RegExp(selectorRe.source, 'g');
  let m;
  while ((m = re.exec(css)) !== null) {
    let depth = 1;
    let i = re.lastIndex;
    for (; i < css.length && depth > 0; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
    }
    bodies.push(css.slice(re.lastIndex, i - 1));
    re.lastIndex = i;
  }
  return bodies;
}

function declarations(bodies) {
  const out = {};
  for (const body of bodies) {
    const re = /(--[\w-]+)\s*:\s*([^;]+);/g;
    let m;
    while ((m = re.exec(body)) !== null) out[m[1]] = m[2].trim();
  }
  return out;
}

// Resolves var(--x) and var(--x, fallback) references within one theme.
function resolveAll(raw) {
  const resolved = {};
  const resolve = (name, seen) => {
    if (name in resolved) return resolved[name];
    if (!(name in raw)) return undefined;
    if (seen.has(name)) return undefined;
    seen.add(name);
    const value = raw[name].replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)/g, (whole, ref, fallback) => {
      const v = resolve(ref, seen);
      if (v !== undefined) return v;
      return fallback !== undefined ? fallback.trim() : whole;
    });
    seen.delete(name);
    resolved[name] = value;
    return value;
  };
  for (const name of Object.keys(raw)) resolve(name, new Set());
  return resolved;
}

// Reads tokens.css as the cascade paints it: `light` holds the :root
// declarations; `dark` holds the light declarations overridden by the
// :root[data-theme="dark"] ones. var() references resolve within each theme.
// @spec UI-DS-TOKEN-040
export function parseTokens(cssText) {
  const css = String(cssText).replace(/\/\*[\s\S]*?\*\//g, '');
  const lightRaw = declarations(ruleBodies(css, /(?:^|[\s,}])(?::root)(?![\w[-])\s*\{/));
  const darkRaw = declarations(ruleBodies(css, /:root\[data-theme=(?:"dark"|'dark'|dark)\]\s*\{/));
  return { light: resolveAll(lightRaw), dark: resolveAll({ ...lightRaw, ...darkRaw }) };
}

// One result per pair, in order: the pair's fields plus `ratio`, `threshold`
// (4.5 text, 3 non-text, null exempt) and `result` ('pass', 'fail' or
// 'exempt'). Thresholds apply to the unrounded ratio. A pair naming a token
// its theme does not declare, or one that is not an opaque colour, fails.
// @spec UI-DS-TOKEN-034, UI-DS-TOKEN-035, UI-DS-TOKEN-036, UI-DS-TOKEN-037, UI-DS-VIZ-005
export function checkTokenPairs(tokens, pairs) {
  return pairs.map((pair) => {
    const threshold = pair.kind in THRESHOLDS ? THRESHOLDS[pair.kind] : 4.5;
    const theme = tokens?.[pair.theme] ?? {};
    const fg = theme[pair.fg];
    const bg = theme[pair.bg];
    if (!isOpaqueHex(fg) || !isOpaqueHex(bg)) {
      const missing = [pair.fg, pair.bg].filter((n) => !isOpaqueHex(theme[n]));
      return { ...pair, ratio: null, threshold, result: 'fail', reason: `Not an opaque colour in the ${pair.theme} theme: ${missing.join(', ')}` };
    }
    const ratio = contrastRatio(fg, bg);
    if (pair.kind === 'exempt') return { ...pair, ratio, threshold: null, result: 'exempt' };
    return { ...pair, ratio, threshold, result: ratio >= threshold ? 'pass' : 'fail' };
  });
}
