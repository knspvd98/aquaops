// Hairline isometric municipal valve junction figure for empty operational states.
// Built on Hairline geometry principles: 2:1 isometric projection, rounded prism hulls,
// single-stroke highlight hierarchy (sil / lo / hi), static rest-pose hit testing,
// damped spring physics, and automatic sleep when settled or offscreen.

const SVG_NS = 'http://www.w3.org/2000/svg';

function mk(tag, attrs, parent) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
  if (parent) parent.appendChild(el);
  return el;
}

function rrect(x0, y0, x1, y1, r, n = 5) {
  const rx = Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2);
  const corners = [
    [x1 - rx, y1 - rx, 0, Math.PI / 2],
    [x0 + rx, y1 - rx, Math.PI / 2, Math.PI],
    [x0 + rx, y0 + rx, Math.PI, Math.PI * 1.5],
    [x1 - rx, y0 + rx, Math.PI * 1.5, Math.PI * 2]
  ];
  const pts = [];
  for (const [cx, cy, a0, a1] of corners) {
    for (let i = 0; i <= n; i++) {
      const a = a0 + ((a1 - a0) * i) / n;
      pts.push({ u: cx + rx * Math.cos(a), v: cy + rx * Math.sin(a), nu: Math.cos(a), nv: Math.sin(a) });
    }
  }
  return pts;
}

function hull(pts) {
  const s = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const p of s) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
    lo.push(p);
  }
  const hi = [];
  for (let i = s.length - 1; i >= 0; i--) {
    const p = s[i];
    while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop();
    hi.push(p);
  }
  lo.pop();
  hi.pop();
  return lo.concat(hi);
}

const r2 = (n) => Math.round(n * 100) / 100;
const poly = (pts) => `M${pts.map(([x, y]) => `${r2(x)},${r2(y)}`).join('L')}Z`;
const openPath = (pts) => (pts.length ? `M${pts.map(([x, y]) => `${r2(x)},${r2(y)}`).join('L')}` : '');

function makeProjector(scale = 1.65, cx = 200, cy = 158) {
  const cos = Math.SQRT1_2;
  const k = 0.5;
  return (x, y, z) => [cx + (x - y) * cos * scale, cy + ((x + y) * cos * k - z) * scale];
}

function prismPaths(P, ring, inner, z0, z1) {
  const bot = ring.map((q) => P(q.u, q.v, z0));
  const top = ring.map((q) => P(q.u, q.v, z1));
  const sil = poly(hull(bot.concat(top)));
  const frontPts = inner.filter((q) => q.nu + q.nv > 0.05).map((q) => P(q.u, q.v, z1));
  const crease = openPath(frontPts);
  return { sil, crease };
}

/**
 * Mounts an interactive isometric water-junction Hairline figure into `container`.
 * Returns a disposer function.
 */
export function mountHairlineEmpty(container, captionText = '') {
  if (!container) return () => {};
  const wrapper = document.createElement('div');
  wrapper.className = 'hairline-empty';

  const stage = document.createElement('div');
  stage.className = 'hairline-stage';
  stage.setAttribute('aria-hidden', 'true');

  const svg = mk('svg', { viewBox: '0 0 400 300', width: '220', height: '165' }, stage);
  const readout = document.createElement('div');
  readout.className = 'hairline-readout';
  readout.textContent = 'standby · 3 lines';

  wrapper.append(stage, readout);
  if (captionText) {
    const copy = document.createElement('p');
    copy.className = 'hairline-empty__copy';
    copy.textContent = captionText;
    wrapper.append(copy);
  }
  container.replaceChildren(wrapper);

  const P = makeProjector(1.75, 200, 162);
  const g = mk('g', {}, svg);

  // Static plinth (base manifold plate)
  const baseOuter = rrect(-66, -54, 66, 54, 14, 5);
  const baseInner = rrect(-62, -50, 62, 50, 11, 5);
  const basePaths = prismPaths(P, baseOuter, baseInner, -10, 0);
  mk('path', { d: basePaths.sil, class: 'sil' }, g);
  mk('path', { d: basePaths.crease, class: 'lo' }, g);

  // Subtle dashed guide lines across the manifold deck
  const g1 = [P(-52, 0, 0.5), P(52, 0, 0.5)];
  const g2 = [P(0, -40, 0.5), P(0, 40, 0.5)];
  mk('path', { d: `${openPath(g1)} ${openPath(g2)}`, class: 'dash' }, g);

  // Three isometric valve blocks ordered back-to-front by ascending x + y
  const specs = [
    { id: 'north main', x0: -48, y0: -38, x1: -12, y1: -2, h: 24, restZ: 4 },
    { id: 'center node', x0: -18, y0: -18, x1: 18, y1: 18, h: 36, restZ: 10 },
    { id: 'south feed', x0: 12, y0: 2, x1: 48, y1: 38, h: 20, restZ: 2 }
  ];

  const blocks = specs.map((s) => {
    const outer = rrect(s.x0, s.y0, s.x1, s.y1, 7, 5);
    const inner = rrect(s.x0 + 2.5, s.y0 + 2.5, s.x1 - 2.5, s.y1 - 2.5, 5, 5);
    const grp = mk('g', {}, g);
    const sil = mk('path', { class: 'sil' }, grp);
    const cr = mk('path', { class: 'lo' }, grp);
    const dot = mk('circle', { r: '2.2', class: 'dot m' }, grp);
    const center = P((s.x0 + s.x1) / 2, (s.y0 + s.y1) / 2, s.h);
    return {
      ...s,
      outer,
      inner,
      sil,
      cr,
      dot,
      restCenter: center,
      z: s.restZ,
      v: 0,
      target: s.restZ
    };
  });

  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  let active = -1;
  let rafId = 0;
  let lastTs = 0;

  function render() {
    blocks.forEach((b, idx) => {
      const p = prismPaths(P, b.outer, b.inner, b.z, b.z + b.h);
      b.sil.setAttribute('d', p.sil);
      b.cr.setAttribute('d', p.crease);
      const isHi = active === idx || (active === -1 && idx === 1);
      b.sil.classList.toggle('hi', isHi);
      b.dot.setAttribute('class', isHi ? 'dot' : 'dot off');
      const [dx, dy] = P((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, b.z + b.h);
      b.dot.setAttribute('cx', String(r2(dx)));
      b.dot.setAttribute('cy', String(r2(dy)));
    });
  }

  function step(ts) {
    rafId = 0;
    const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
    lastTs = ts;
    let moving = false;
    for (const b of blocks) {
      if (reduced) {
        b.z = b.target;
        b.v = 0;
      } else {
        const a = 100 * (b.target - b.z) - 18 * b.v;
        b.v += a * dt;
        b.z += b.v * dt;
        if (Math.abs(b.target - b.z) > 0.08 || Math.abs(b.v) > 0.08) moving = true;
        else {
          b.z = b.target;
          b.v = 0;
        }
      }
    }
    render();
    if (moving) rafId = requestAnimationFrame(step);
    else lastTs = 0;
  }

  function wake() {
    if (!rafId) rafId = requestAnimationFrame(step);
  }

  function setHover(idx) {
    if (idx === active) return;
    active = idx;
    blocks.forEach((b, i) => {
      b.target = i === idx ? b.restZ + 14 : b.restZ;
    });
    readout.textContent = idx < 0 ? 'standby · 3 lines' : `${blocks[idx].id} · ready`;
    wake();
  }

  function onPointerMove(e) {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const vx = ((e.clientX - rect.left) / rect.width) * 400;
    const vy = ((e.clientY - rect.top) / rect.height) * 300;
    let best = -1;
    let bestDist = 58;
    blocks.forEach((b, i) => {
      const dist = Math.hypot(vx - b.restCenter[0], vy - b.restCenter[1]);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    });
    setHover(best);
  }

  function onPointerLeave() {
    setHover(-1);
  }

  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerleave', onPointerLeave);
  render();

  return () => {
    if (rafId) cancelAnimationFrame(rafId);
    stage.removeEventListener('pointermove', onPointerMove);
    stage.removeEventListener('pointerleave', onPointerLeave);
  };
}
