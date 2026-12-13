/*
 * Brand-crafted SVG breathing beacons for AI annotation tasks.
 * Each agent/provider constructs its own recognizable icon silhouette and
 * tailored organic breathing animation (Claude terracotta starburst, Antigravity
 * levitating orbital star, Gemini twin sparkle, OpenAI emerald rosette,
 * DeepSeek ocean whale crest, plus a clean neutral fallback).
 *
 * Security: pure createElementNS DOM construction — zero innerHTML.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

export const AGENT_BRANDS = {
  claude: { id: 'claude', name: 'Claude', color: '#d97757' },
  antigravity: { id: 'antigravity', name: 'Antigravity', color: '#6366f1' },
  gemini: { id: 'gemini', name: 'Gemini', color: '#4285f4' },
  openai: { id: 'openai', name: 'ChatGPT', color: '#10a37f' },
  deepseek: { id: 'deepseek', name: 'DeepSeek', color: '#4d6bfe' },
  generic: { id: 'generic', name: 'AI', color: '' },
};

function matchBrandToken(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  if (s.includes('claude') || s.includes('anthropic')) return 'claude';
  if (s.includes('antigravity') || s === 'agy') return 'antigravity';
  if (s.includes('gemini') || s.includes('google') || s.includes('generativelanguage')) return 'gemini';
  if (s.includes('deepseek') || s === 'dsh' || s.includes('cordis')) return 'deepseek';
  if (
    s.includes('openai')
    || s.includes('chatgpt')
    || s.includes('codex')
    || /(?:^|[\W_])(?:gpt|o1|o3|o4)(?:$|[\W_0-9])/.test(s)
  ) return 'openai';
  return null;
}

export function resolveAgentBrand(task = null, aiConfig = null) {
  const mode = task?.execution_mode || '';
  const candidates = mode === 'direct'
    ? [
      task?.provider,
      task?.model,
      task?.recipient,
      aiConfig?.provider,
      aiConfig?.model,
      aiConfig?.recipient,
      aiConfig?.hostAgent,
    ]
    : [
      task?.agent,
      task?.provider,
      task?.model,
      aiConfig?.hostAgent,
      aiConfig?.provider,
      aiConfig?.model,
    ];
  for (const token of candidates) {
    const id = matchBrandToken(token);
    if (id && AGENT_BRANDS[id]) return AGENT_BRANDS[id];
  }
  return AGENT_BRANDS.generic;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  return node;
}

function buildBrandSvg(brandId, size) {
  const svg = svgEl('svg', {
    class: `ab-svg ab-svg-${brandId}`,
    viewBox: '0 0 24 24',
    width: size,
    height: size,
    'aria-hidden': 'true',
  });

  if (brandId === 'claude') {
    // Claude's iconic warm terracotta 8-ray sunburst asterisk
    const gA = svgEl('g', { class: 'ab-rays-a' });
    gA.append(
      svgEl('path', { d: 'M12 3.2V8.6M12 15.4V20.8M3.2 12H8.6M15.4 12H20.8' }),
    );
    const gB = svgEl('g', { class: 'ab-rays-b' });
    gB.append(
      svgEl('path', { d: 'M5.8 5.8L9.5 9.5M14.5 14.5L18.2 18.2M18.2 5.8L14.5 9.5M9.5 14.5L5.8 18.2' }),
    );
    const core = svgEl('circle', { class: 'ab-core-dot', cx: '12', cy: '12', r: '2.1' });
    svg.append(gA, gB, core);
    return svg;
  }

  if (brandId === 'antigravity') {
    // Antigravity levitating 4-point star prism + tilted orbital halo & satellite
    svg.append(
      svgEl('ellipse', {
        class: 'ab-orbit',
        cx: '12',
        cy: '13.4',
        rx: '8.8',
        ry: '3.2',
        transform: 'rotate(-19 12 13.4)',
      }),
      svgEl('path', {
        class: 'ab-core',
        d: 'M12 3.2Q13.1 10.8 19.4 12Q13.1 13.2 12 20.6Q10.9 13.2 4.6 12Q10.9 10.8 12 3.2Z',
      }),
      svgEl('circle', { class: 'ab-sat', cx: '19.1', cy: '7.4', r: '1.45' }),
    );
    return svg;
  }

  if (brandId === 'gemini') {
    // Gemini concave 4-point diamond sparkle + phase-shifted twin micro-spark
    svg.append(
      svgEl('path', {
        class: 'ab-core',
        d: 'M10.4 2.6Q11.7 10.2 19.3 11.5Q11.7 12.8 10.4 20.4Q9.1 12.8 1.5 11.5Q9.1 10.2 10.4 2.6Z',
      }),
      svgEl('path', {
        class: 'ab-sat',
        d: 'M18.5 3.2Q19 5.5 21.3 6Q19 6.5 18.5 8.8Q18 6.5 15.7 6Q18 5.5 18.5 3.2Z',
      }),
    );
    return svg;
  }

  if (brandId === 'openai') {
    // OpenAI 6-petal interwoven geometric rosette
    const knot = svgEl('g', { class: 'ab-knot' });
    for (let deg = 0; deg < 360; deg += 60) {
      knot.append(svgEl('path', {
        d: 'M12 4.4A3.6 3.6 0 0 1 15.6 8V12.2L12.6 10.4',
        transform: `rotate(${deg} 12 12)`,
      }));
    }
    svg.append(knot);
    return svg;
  }

  if (brandId === 'deepseek') {
    // DeepSeek streamlined ocean whale silhouette + rising water spark
    const whale = svgEl('g', { class: 'ab-whale-group' });
    whale.append(
      svgEl('path', {
        class: 'ab-whale',
        d: 'M4 14.7C4 10.4 7.5 7.9 11.9 8.1C14.8 8.2 17 9.9 18 12.2C19.1 11.4 20.2 10.2 21 8.8C21.5 10.9 20.8 13.1 19.3 14.4C19.6 15.6 19 17 17.5 17.6C14.5 18.6 8.5 18.7 5.5 17C4.5 16.4 4 15.6 4 14.7Z',
      }),
      svgEl('circle', { class: 'ab-whale-eye', cx: '8.7', cy: '13.2', r: '1.05' }),
    );
    svg.append(whale, svgEl('circle', { class: 'ab-sat', cx: '10.6', cy: '5.1', r: '1.25' }));
    return svg;
  }

  // Generic crisp 4-point luminous spark
  svg.append(
    svgEl('path', {
      class: 'ab-core',
      d: 'M12 3.2Q13.2 10.8 20.8 12Q13.2 13.2 12 20.8Q10.8 13.2 3.2 12Q10.8 10.8 12 3.2Z',
    }),
  );
  return svg;
}

export function createAgentBeacon(brand, { breathing = true, error = false, size = 16 } = {}) {
  const b = typeof brand === 'string' ? (AGENT_BRANDS[brand] || AGENT_BRANDS.generic) : (brand || AGENT_BRANDS.generic);
  const host = document.createElement('span');
  host.className = `agent-beacon${breathing && !error ? ' breathing' : ''}${error ? ' is-error' : ''}`;
  host.dataset.agent = b.id;
  host.setAttribute('aria-hidden', 'true');
  host.append(buildBrandSvg(b.id, size));
  return host;
}

export function mountAgentBeacon(container, brand, { breathing = true, error = false, size = 15 } = {}) {
  if (!container) return;
  const b = typeof brand === 'string' ? (AGENT_BRANDS[brand] || AGENT_BRANDS.generic) : (brand || AGENT_BRANDS.generic);
  const key = `${b.id}:${size}`;
  container.classList.add('agent-beacon');
  container.classList.toggle('breathing', Boolean(breathing && !error));
  container.classList.toggle('is-error', Boolean(error));
  container.dataset.agent = b.id;
  if (container.dataset.beaconKey !== key) {
    container.dataset.beaconKey = key;
    container.replaceChildren(buildBrandSvg(b.id, size));
  }
}
