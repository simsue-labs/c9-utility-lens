/* C9 Utility Lens — static dashboard over GRID VALORANT ability-cast aggregates. */

const PHASES = ['freeze', 'early', 'mid', 'late', 'post-plant'];
const PHASE_LABEL = {
  freeze: 'Freeze / buy',
  early: 'Early (0–25 s)',
  mid: 'Mid (25–50 s)',
  late: 'Late (50 s+)',
  'post-plant': 'Post-plant',
};
const SHORT_PHASE = { freeze: 'Freeze', early: 'Early', mid: 'Mid', late: 'Late', 'post-plant': 'Post-plant' };
const BAND_LABEL = {
  americas: 'VCT Americas',
  masters: 'Masters',
  'game-changers': 'Game Changers',
};
const ORDER_LABEL = { all: 'All utility', agent: 'Agent', ability: 'Ability', team: 'Team', player: 'Player', band: 'Event band' };

const DATA_VERSION = '20261210b'; // bump whenever dashboard/data is regenerated

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const META = { data: null };
const mapCache = new Map();
const cellCache = new Map();

const state = {
  tab: 'atlas',
  map: null,
  layer: 'all',
  layerValue: '',
  side: 'both',
  phases: new Set(PHASES),
  rays: true,
  sites: true,
  grid: true,
  scoutTeam: 'Cloud9',
  compareTeam: 'G2 Esports',
  scoutMap: 'lotus',
  bandView: 'americas',
  insightMap: 'haven',
  insightSide: 'both',
};

/* --------------------------------------------------------------- helpers */
const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
const pct = (v, digits = 1) => (v * 100).toFixed(digits) + '%';

function decode(str) {
  if (!str) return [];
  let arr = cellCache.get(str);
  if (arr) return arr;
  arr = str.split(',').map((p) => {
    const i = p.indexOf(':');
    return [+p.slice(0, i), +p.slice(i + 1)];
  });
  cellCache.set(str, arr);
  return arr;
}

function region(nx, ny) {
  const ns = ny > 0.66 ? 'north' : ny < 0.34 ? 'south' : '';
  const ew = nx > 0.66 ? 'east' : nx < 0.34 ? 'west' : '';
  if (ns && ew) return `${ns}-${ew}`;
  if (ns) return `${ns} half`;
  if (ew) return `${ew} half`;
  return 'map centre';
}

function metres(cm) {
  return Math.round(cm / 100);
}

(async function init() {
  try {
  const res = await fetch(`data/meta.json?v=${DATA_VERSION}`);
  META.data = await res.json();
  const meta = META.data;

  $('#coverage').innerHTML =
    `<b>${fmt(meta.coverage.casts)}</b> casts · <b>${meta.coverage.games.toLocaleString()}</b> maps · ` +
    `<b>${meta.coverage.series}</b> series · ${meta.coverage.agents} agents · ${meta.coverage.teams} teams`;

  const maps = Object.keys(meta.maps).filter((m) => meta.maps[m].casts >= 500).sort();
  state.map = maps.includes('lotus') ? 'lotus' : maps[0];
  state.insightMap = maps.includes('haven') ? 'haven' : maps[0];

  $('#map').innerHTML = maps.map((m) => `<option>${m}</option>`).join('');
  $('#map').value = state.map;
  $('#insightMap').innerHTML = maps.map((m) => `<option>${m}</option>`).join('');
  $('#insightMap').value = state.insightMap;
  $('#scoutMap').innerHTML = maps.map((m) => `<option>${m}</option>`).join('');
  $('#scoutMap').value = state.scoutMap;

  const teams = meta.teams.slice().sort((a, b) => {
    const c9 = (t) => (t.name.startsWith('Cloud9') ? 1 : 0);
    return c9(b) - c9(a) || b.casts - a.casts;
  });
  $('#scoutTeam').innerHTML = teams.map((t) => `<option>${t.name}</option>`).join('');
  $('#compareTeam').innerHTML = teams.map((t) => `<option>${t.name}</option>`).join('');
  $('#compareTeam').value = state.compareTeam;

  $('#phases').innerHTML = PHASES.map(
    (p) => `<button class="chip on" data-phase="${p}">${SHORT_PHASE[p]}</button>`
  ).join('');

  bindEvents();
  renderMethod();
  await renderAtlas();
  renderScout();
  renderInsights();
  } catch (err) {
    window.__errs.push(String(err && err.stack ? err.stack.split('\n')[0] : err));
    const c = $('#coverage');
    if (c) c.innerHTML = `<span style="color:#ff8fa3">error: ${String(err).slice(0, 160)}</span>`;
  }
})();

function bindEvents() {
  $$('.tab').forEach((b) =>
    b.addEventListener('click', () => {
      state.tab = b.dataset.tab;
      $$('.tab').forEach((x) => x.classList.toggle('active', x === b));
      $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${state.tab}`));
      if (state.tab === 'scout') renderScout();
      if (state.tab === 'insights') renderInsights();
    })
  );

  $('#map').addEventListener('change', async (e) => {
    state.map = e.target.value;
    await renderAtlas();
  });
  $('#layer').addEventListener('change', async (e) => {
    state.layer = e.target.value;
    fillLayerValues();
    await renderAtlas();
  });
  $('#layerValue').addEventListener('change', async (e) => {
    state.layerValue = e.target.value;
    await renderAtlas();
  });
  $$('#side button').forEach((b) =>
    b.addEventListener('click', async () => {
      state.side = b.dataset.side;
      $$('#side button').forEach((x) => x.classList.toggle('on', x === b));
      await renderAtlas();
    })
  );
  $('#phases').addEventListener('click', async (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    const p = b.dataset.phase;
    if (state.phases.has(p)) state.phases.delete(p);
    else state.phases.add(p);
    if (state.phases.size === 0) state.phases.add(p);
    b.classList.toggle('on', state.phases.has(p));
    await renderAtlas();
  });
  $('#rays').addEventListener('change', (e) => ((state.rays = e.target.checked), drawMap()));
  $('#sites').addEventListener('change', (e) => ((state.sites = e.target.checked), drawMap()));
  $('#grid').addEventListener('change', (e) => ((state.grid = e.target.checked), drawMap()));
  $('#reset').addEventListener('click', async () => {
    state.layer = 'all';
    state.layerValue = '';
    state.side = 'both';
    state.phases = new Set(PHASES);
    $('#layer').value = 'all';
    $$('#side button').forEach((x) => x.classList.toggle('on', x.dataset.side === 'both'));
    $$('#phases .chip').forEach((x) => x.classList.add('on'));
    fillLayerValues();
    await renderAtlas();
  });

  $('#scoutTeam').addEventListener('change', (e) => {
    state.scoutTeam = e.target.value;
    renderScout();
  });
  $('#compareTeam').addEventListener('change', (e) => {
    state.compareTeam = e.target.value;
    renderScout();
  });
  $('#scoutMap').addEventListener('change', (e) => {
    state.scoutMap = e.target.value;
    renderScout();
  });
  $('#bandView').addEventListener('change', (e) => {
    state.bandView = e.target.value;
    renderInsights();
  });
  $('#insightMap').addEventListener('change', (e) => {
    state.insightMap = e.target.value;
    renderInsights();
  });
  $$('#insightSide button').forEach((b) =>
    b.addEventListener('click', () => {
      state.insightSide = b.dataset.side;
      $$('#insightSide button').forEach((x) => x.classList.toggle('on', x === b));
      renderInsights();
    })
  );

  $('#heat').addEventListener('mousemove', onHover);
  $('#heat').addEventListener('mouseleave', () => ($('#tooltip').hidden = true));
}

/* ------------------------------------------------------------------ atlas */
async function loadMap(name) {
  if (mapCache.has(name)) return mapCache.get(name);
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(`data/map_${name}.json?v=${DATA_VERSION}`, { cache: 'force-cache' });
      if (!r.ok) throw new Error(`HTTP ${r.status} for map_${name}.json`);
      const j = await r.json();
      mapCache.set(name, j);
      return j;
    } catch (err) {
      lastErr = err;
      await new Promise((res) => setTimeout(res, 400));
    }
  }
  throw lastErr;
}

function fillLayerValues() {
  const meta = META.data;
  const map = state.map;
  const md = mapCache.get(map);
  const sel = $('#layerValue');
  let opts = [];
  if (state.layer === 'all') {
    sel.innerHTML = '';
    sel.disabled = true;
    state.layerValue = '';
    return;
  }
  sel.disabled = false;
  if (state.layer === 'agent') opts = meta.agents.map((a) => [a.name, `${a.name} · ${fmt(a.casts)}`]);
  if (state.layer === 'ability')
    opts = meta.agents.flatMap((a) => a.abilities.map((b) => [b.name, `${b.name} (${a.name})`]));
  if (state.layer === 'team') opts = meta.teams.map((t) => [t.name, t.name]);
  if (state.layer === 'player')
    opts = meta.teams.flatMap((t) => t.players.map((p) => [p.name, `${p.name} · ${t.name}`]));
  if (state.layer === 'band') opts = Object.keys(BAND_LABEL).map((b) => [b, BAND_LABEL[b]]);

  // de-duplicate ability options (ability names are unique per agent)
  const seen = new Set();
  opts = opts.filter(([v]) => (seen.has(v) ? false : seen.add(v)));

  const prev = state.layerValue;
  sel.innerHTML = opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  if (opts.some(([v]) => v === prev)) sel.value = prev;
  else state.layerValue = opts.length ? opts[0][0] : '';
  sel.value = state.layerValue;
}

function currentLayer() {
  if (state.layer === 'all') return ['all', ''];
  return [state.layer, state.layerValue];
}

function viewOf(mapData, { allPhases = false } = {}) {
  const [layer, key] = currentLayer();
  const keyObj = (mapData.layers[layer] || {})[key] || {};
  const sides = state.side === 'both' ? ['attacker', 'defender'] : [state.side];
  const phases = allPhases ? PHASES : [...state.phases];
  const counts = new Map();
  const perPhase = {};
  const perSide = {};
  let n = 0;
  for (const side of sides) {
    for (const ph of phases) {
      const s = keyObj[`${side}|${ph}`];
      if (!s) continue;
      let sub = 0;
      for (const [i, c] of decode(s)) {
        counts.set(i, (counts.get(i) || 0) + c);
        sub += c;
      }
      n += sub;
      perPhase[ph] = (perPhase[ph] || 0) + sub;
      perSide[side] = (perSide[side] || 0) + sub;
    }
  }
  return { counts, n, perPhase, perSide, layer, key, keyObj, sides };
}

function raysOf(mapData) {
  const [layer, key] = currentLayer();
  const obj = (mapData.rays[layer] || {})[key] || {};
  const total = new Array(mapData.grid ? 16 : 16).fill(0);
  for (const ph of state.phases) {
    const arr = obj[ph];
    if (!arr) continue;
    arr.forEach((v, i) => (total[i] += v));
  }
  return total;
}

async function renderAtlas() {
  const md = await loadMap(state.map);
  $('#mapTitle').textContent = md.name.charAt(0).toUpperCase() + md.name.slice(1);
  $('#mapSub').textContent =
    `${md.casts.toLocaleString()} casts · ${md.games} maps · ${md.series} series`;
  $('#gridSize').textContent = md.grid;
  $('#gridSize2').textContent = md.grid;

  const view = viewOf(md);
  const phaseAll = viewOf(md, { allPhases: true });

  // sample badge + rail
  const badge = $('#sampleBadge');
  badge.querySelector('.n').textContent = view.n.toLocaleString();
  badge.classList.toggle('low', view.n < 200);
  $('#railN').textContent = view.n.toLocaleString();
  $('#railLayer').textContent = describeView();
  const share = md.casts ? view.n / md.casts : 0;
  $('#sampleMeter').style.width = `${Math.min(100, share * 100).toFixed(1)}%`;
  $('#sampleNote').textContent = view.n
    ? `${pct(share)} of this map's ${md.casts.toLocaleString()} casts. ` +
      (view.n < 200 ? 'Low sample — treat single hot cells as anecdote.' : 'Solid sample.')
    : 'No casts match the current filter.';
  const layerMissing =
    state.layer !== 'all' && !((md.layers[state.layer] || {})[state.layerValue]);
  $('#empty').hidden = view.n > 0;
  if (view.n === 0) {
    $('#empty').textContent = layerMissing
      ? `This map has no aggregated heatmap for “${state.layerValue}” (below the sample threshold). Pick another value, or widen the filters.`
      : 'No casts for this filter combination — widen the side or phase filter.';
  }

  // phase split (all phases, highlighting selection)
  const totalAll = phaseAll.n || 1;
  $('#phaseBars').innerHTML = PHASES.map((p) => {
    const v = (phaseAll.perPhase[p] || 0) / totalAll;
    const on = state.phases.has(p);
    return `<div class="bar-row" style="opacity:${on ? 1 : 0.35}">
      <span class="lab">${SHORT_PHASE[p]}</span>
      <span class="track"><span class="fill" style="width:${(v * 100).toFixed(1)}%"></span></span>
      <span class="val">${pct(v, 1)}</span></div>`;
  }).join('');

  // site proximity computed on shown cells
  const siteBars = siteShares(md, view);
  $('#siteBars').innerHTML = siteBars
    .map(
      (s) => `<div class="bar-row">
      <span class="lab">${s.label === 'elsewhere' ? 'elsewhere' : s.label + ' site'}</span>
      <span class="track"><span class="fill" style="width:${(s.share * 100).toFixed(1)}%"></span></span>
      <span class="val">${pct(s.share, 0)}</span></div>`
    )
    .join('');

  // top origins
  const origins = topCells(md, view, 5);
  $('#origins').innerHTML = origins.length
    ? origins
        .map(
          (o) =>
            `<li>${o.region} <span>· ${o.site} site ${o.dist} m · ${o.n.toLocaleString()} casts (${pct(o.share, 1)})</span></li>`
        )
        .join('')
    : '<li class="muted">no data</li>';

  $('#mapAgents').innerHTML = md.top.agents
    .slice(0, 6)
    .map((a) => `<li>${a.name} <span>${fmt(a.casts)}</span></li>`)
    .join('');
  $('#mapAbilities').innerHTML = md.top.abilities
    .slice(0, 6)
    .map((a) => `<li>${a.ability} <span>${fmt(a.casts)}</span></li>`)
    .join('');

  drawMap();
}

function describeView() {
  const sides = state.side === 'both' ? 'both sides' : state.side === 'attacker' ? 'attack' : 'defense';
  const ph = state.phases.size === PHASES.length ? 'all phases' : [...state.phases].map((p) => SHORT_PHASE[p]).join(' + ');
  let who = 'all utility';
  if (state.layer === 'agent') who = `${state.layerValue} utility`;
  if (state.layer === 'ability') who = `${state.layerValue} casts`;
  if (state.layer === 'team') who = `${state.layerValue} utility`;
  if (state.layer === 'player') who = `${state.layerValue} casts`;
  if (state.layer === 'band') who = `${BAND_LABEL[state.layerValue] || state.layerValue} utility`;
  return `${who} · ${sides} · ${ph}`;
}

function siteShares(md, view) {
  const { bounds, grid } = md;
  const w = bounds.max.x - bounds.min.x;
  const h = bounds.max.y - bounds.min.y;
  const totals = md.sites.map(() => 0);
  let elsewhere = 0;
  const radius = 900;
  for (const [cell, c] of view.counts) {
    const x = bounds.min.x + ((cell % grid) + 0.5) * (w / grid);
    const y = bounds.min.y + (Math.floor(cell / grid) + 0.5) * (h / grid);
    let hit = -1;
    md.sites.forEach((s, idx) => {
      if (hit < 0 && Math.hypot(x - s.x, y - s.y) <= radius) hit = idx;
    });
    if (hit >= 0) totals[hit] += c;
    else elsewhere += c;
  }
  const n = view.n || 1;
  return [
    ...md.sites.map((s, i) => ({ label: s.label, share: totals[i] / n })),
    { label: 'elsewhere', share: elsewhere / n },
  ];
}

function topCells(md, view, k = 5) {
  const { bounds, grid } = md;
  const w = bounds.max.x - bounds.min.x;
  const h = bounds.max.y - bounds.min.y;
  const arr = [...view.counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, k);
  const n = view.n || 1;
  return arr.map(([cell, count]) => {
    const nx = ((cell % grid) + 0.5) / grid;
    const ny = 1 - (Math.floor(cell / grid) + 0.5) / grid;
    const x = bounds.min.x + nx * w;
    const y = bounds.min.y + (1 - ny) * h;
    let best = md.sites[0];
    let bd = Infinity;
    md.sites.forEach((s) => {
      const d = Math.hypot(x - s.x, y - s.y);
      if (d < bd) (bd = d), (best = s);
    });
    return { cell, n: count, share: count / n, region: region(nx, ny), site: best ? best.label : '—', dist: metres(bd) };
  });
}

function drawMap() {
  const md = mapCache.get(state.map);
  if (!md) return;
  const canvas = $('#heat');
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const view = viewOf(md);

  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#070a10';
  ctx.fillRect(0, 0, W, H);

  const { bounds, grid } = md;
  const w = bounds.max.x - bounds.min.x;
  const h = bounds.max.y - bounds.min.y;
  const scale = Math.min(W / w, H / h) * 0.94;
  const ox = (W - w * scale) / 2;
  const oy = (H - h * scale) / 2;
  const px = (x) => ox + (x - bounds.min.x) * scale;
  const py = (y) => H - oy - (y - bounds.min.y) * scale;

  // map area
  ctx.fillStyle = '#0a1018';
  ctx.fillRect(px(bounds.min.x), py(bounds.max.y), w * scale, h * scale);
  ctx.strokeStyle = '#1b2942';
  ctx.lineWidth = 2;
  ctx.strokeRect(px(bounds.min.x), py(bounds.max.y), w * scale, h * scale);

  if (state.grid) {
    ctx.strokeStyle = 'rgba(38, 58, 88, 0.5)';
    ctx.lineWidth = 1;
    for (let i = 1; i < grid; i++) {
      const x = px(bounds.min.x + (w * i) / grid);
      const y = py(bounds.min.y + (h * i) / grid);
      ctx.beginPath();
      ctx.moveTo(x, py(bounds.max.y));
      ctx.lineTo(x, py(bounds.min.y));
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px(bounds.min.x), y);
      ctx.lineTo(px(bounds.max.x), y);
      ctx.stroke();
    }
  }

  // heat: paint cells additively on an offscreen layer, blur it, then composite
  const vals = [...view.counts.values()];
  const max = vals.length ? Math.max(...vals) : 1;
  const cellW = (w / grid) * scale;
  const cellH = (h / grid) * scale;
  const off = document.createElement('canvas');
  off.width = W;
  off.height = H;
  const octx = off.getContext('2d');
  for (const [cell, count] of view.counts) {
    const cx = px(bounds.min.x + ((cell % grid) + 0.5) * (w / grid));
    const cy = py(bounds.min.y + (Math.floor(cell / grid) + 0.5) * (h / grid));
    const t = Math.pow(Math.log1p(count) / Math.log1p(max), 1.9);
    const col = heatColor(t);
    octx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${0.04 + 0.92 * t})`;
    const rw = cellW * (0.6 + 0.8 * t);
    const rh = cellH * (0.6 + 0.8 * t);
    octx.fillRect(cx - rw / 2, cy - rh / 2, rw, rh);
  }
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.filter = 'blur(5px)';
  ctx.globalAlpha = 0.95;
  ctx.drawImage(off, 0, 0);
  ctx.filter = 'none';
  ctx.restore();

  // aim rays: per-origin dominant cast direction for the selected slices
  if (state.rays && view.n > 0) {
    if (!drawAimRays(ctx, md, view, px, py, scale, w, h)) {
      drawAimRose(ctx, md, view, px, py, scale, w, h);
    }
  }

  // site clusters
  if (state.sites) {
    md.sites.forEach((s) => {
      const x = px(s.x);
      const y = py(s.y);
      ctx.strokeStyle = 'rgba(255, 180, 84, 0.75)';
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, 900 * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(255, 180, 84, 0.9)';
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '600 13px Inter, Arial';
      ctx.fillStyle = 'rgba(255, 205, 140, 0.95)';
      ctx.fillText(`${s.label}`, x + 9, y - 7);
      ctx.fillStyle = 'rgba(255, 205, 140, 0.55)';
      ctx.font = '11px Inter, Arial';
      ctx.fillText(`${pct(s.share, 0)} of plants`, x + 9, y + 8);
    });
  }

  canvas._geom = { bounds, grid, w, h, scale, ox, oy };
}

function heatColor(t) {
  const stops = [
    [16, 32, 58],
    [31, 111, 235],
    [77, 180, 255],
    [125, 240, 212],
    [255, 180, 84],
    [255, 92, 122],
  ];
  const x = Math.min(0.999, Math.max(0, t)) * (stops.length - 1);
  const i = Math.floor(x);
  const f = x - i;
  const a = stops[i];
  const b = stops[i + 1];
  return [0, 1, 2].map((k) => Math.round(a[k] + (b[k] - a[k]) * f));
}

function cellRayMap(md) {
  if (!md.cellRays) return null;
  const cacheKey = `rays:${md.name}:${state.side}:${[...state.phases].sort().join(',')}`;
  if (cellCache.has(cacheKey)) return cellCache.get(cacheKey);
  const slices = [];
  for (const side of state.side === 'both' ? ['attacker', 'defender'] : [state.side]) {
    for (const ph of state.phases) slices.push(`${side}|${ph}`);
  }
  const acc = new Map(); // cell -> {sector: count}
  for (const sl of slices) {
    const raw = md.cellRays[sl];
    if (!raw) continue;
    for (const part of raw.split(',')) {
      const [cell, sector, n] = part.split(':').map(Number);
      let entry = acc.get(cell);
      if (!entry) acc.set(cell, (entry = new Map()));
      entry.set(sector, (entry.get(sector) || 0) + n);
    }
  }
  const out = new Map();
  for (const [cell, entry] of acc) {
    let best = null;
    for (const [sector, n] of entry) if (!best || n > best[1]) best = [sector, n];
    out.set(cell, best[0]);
  }
  cellCache.set(cacheKey, out);
  return out;
}

function drawAimRays(ctx, md, view, px, py, scale, w, h) {
  const rayMap = cellRayMap(md);
  if (!rayMap || !rayMap.size) return false;
  const { bounds, grid } = md;
  const maxCount = Math.max(...view.counts.values());
  const base = Math.min(w, h) * scale * 0.075;
  const top = [...view.counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 45);
  let drawn = 0;
  ctx.save();
  for (const [cell, count] of top) {
    const sector = rayMap.get(cell);
    if (sector === undefined) continue;
    const cx = px(bounds.min.x + ((cell % grid) + 0.5) * (w / grid));
    const cy = py(bounds.min.y + (Math.floor(cell / grid) + 0.5) * (h / grid));
    const angle = -((sector + 0.5) / 16) * Math.PI * 2; // screen y is inverted
    const len = base * (0.35 + 0.9 * Math.sqrt(count / maxCount));
    const x2 = cx + Math.cos(angle) * len;
    const y2 = cy + Math.sin(angle) * len;
    const alpha = 0.35 + 0.55 * Math.min(1, count / maxCount);
    ctx.strokeStyle = `rgba(125, 240, 212, ${alpha})`;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    const head = len * 0.22;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - Math.cos(angle - 0.45) * head, y2 - Math.sin(angle - 0.45) * head);
    ctx.lineTo(x2 - Math.cos(angle + 0.45) * head, y2 - Math.sin(angle + 0.45) * head);
    ctx.closePath();
    ctx.fillStyle = `rgba(160, 250, 235, ${alpha})`;
    ctx.fill();
    drawn++;
  }
  ctx.restore();
  return drawn > 0;
}

function drawAimRose(ctx, md, view, px, py, scale, w, h) {
  const rays = raysOf(md);
  const total = rays.reduce((a, b) => a + b, 0);
  if (!total) return;
  const base = Math.min(w, h) * scale * 0.09;
  const cx = 26 + base * 1.5;
  const cy = 26 + base * 1.5;
  const max = Math.max(...rays);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.arc(0, 0, base * 1.45, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(7, 12, 20, 0.78)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(125, 240, 212, 0.25)';
  ctx.stroke();
  for (let i = 0; i < rays.length; i++) {
    if (!rays[i]) continue;
    // sector 0 starts at +x (east on screen) and turns counter-clockwise in world coords
    const a0 = (i / rays.length) * Math.PI * 2;
    const a1 = ((i + 1) / rays.length) * Math.PI * 2;
    const len = base * (0.35 + 0.9 * (rays[i] / max));
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, len, -a0, -a1, true);
    ctx.closePath();
      ctx.fillStyle = `rgba(125, 240, 212, ${0.10 + 0.45 * (rays[i] / max)})`;
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(125, 240, 212, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, base * 1.05, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 3, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(200, 255, 245, 0.9)';
  ctx.fill();
  ctx.font = '600 10px Inter, Arial';
  ctx.fillStyle = 'rgba(180, 245, 235, 0.85)';
  ctx.textAlign = 'center';
  ctx.fillText('aim rose', 0, base * 1.2);
  ctx.textAlign = 'start';
  ctx.restore();
}

function onHover(e) {
  const md = mapCache.get(state.map);
  const canvas = $('#heat');
  if (!md || !canvas._geom) return;
  const rect = canvas.getBoundingClientRect();
  const vx = ((e.clientX - rect.left) / rect.width) * canvas.width;
  const vy = ((e.clientY - rect.top) / rect.height) * canvas.height;
  const { bounds, grid, w, h, scale, ox, oy } = canvas._geom;
  const gx = Math.floor((vx - ox) / (w * scale) * grid);
  const gy = Math.floor((h * scale - (vy - oy)) / (h * scale) * grid);
  if (gx < 0 || gy < 0 || gx >= grid || gy >= grid) {
    $('#tooltip').hidden = true;
    return;
  }
  const cell = gy * grid + gx;
  const view = viewOf(md);
  const count = view.counts.get(cell) || 0;
  const tip = $('#tooltip');
  tip.hidden = false;
  tip.style.left = `${(vx / canvas.width) * 100}%`;
  tip.style.top = `${(vy / canvas.height) * 100}%`;
  const nx = (gx + 0.5) / grid;
  const ny = 1 - (gy + 0.5) / grid;
  tip.textContent = `${region(nx, ny)} · ${count.toLocaleString()} casts (${pct(count / (view.n || 1), 1)})`;
}

/* ------------------------------------------------------------------ scout */
function teamByName(name) {
  return META.data.teams.find((t) => t.name === name);
}

function scoutMapRow(team, map) {
  return META.data.teamMaps.find((r) => r.team === team && r.map === map);
}

function renderScout() {
  const team = teamByName(state.scoutTeam) || META.data.teams[0];
  const cmp = teamByName(state.compareTeam);
  if ($('#scoutTeam').value !== team.name) $('#scoutTeam').value = team.name;

  const rows = META.data.teamMaps.filter((r) => r.team === team.name).sort((a, b) => b.casts - a.casts);

  $('#scoutKpis').innerHTML = [
    ['Utility casts', team.casts.toLocaleString()],
    ['Series', team.series],
    ['Maps played', team.maps],
    ['Casts per series', Math.round(team.casts / team.series).toLocaleString()],
  ]
    .map(([l, v]) => `<div class="kpi"><div class="v">${v}</div><div class="l">${l}</div></div>`)
    .join('');

  $('#scoutAgentsTitle').textContent = `${team.name} — agent utility pool`;
  const agentMax = Math.max(...team.agents.map((a) => a.casts), 1);
  $('#scoutAgents').innerHTML = team.agents
    .map(
      (a) => `<div class="bar-row">
      <span class="lab">${a.name}</span>
      <span class="track"><span class="fill" style="width:${(a.casts / agentMax) * 100}%"></span></span>
      <span class="val">${fmt(a.casts)}</span></div>`
    )
    .join('');

  $('#scoutPhases').innerHTML = PHASES.map(
    (p) => `<div class="bar-row">
      <span class="lab">${SHORT_PHASE[p]}</span>
      <span class="track"><span class="fill" style="width:${(team.phases[p] * 100).toFixed(1)}%"></span></span>
      <span class="val">${pct(team.phases[p], 0)}</span></div>`
  ).join('');

  $('#scoutSides').innerHTML = ['attacker', 'defender']
    .map(
      (s) => `<div class="bar-row">
      <span class="lab">${s === 'attacker' ? 'Attack' : 'Defense'}</span>
      <span class="track"><span class="fill" style="width:${(team.sides[s] * 100).toFixed(1)}%"></span></span>
      <span class="val">${pct(team.sides[s], 0)}</span></div>`
    )
    .join('');

  $('#scoutMaps').innerHTML = `
    <thead><tr><th>Map</th><th class="num">Casts</th><th>Top agents</th><th class="num">Post-plant</th><th class="num">Near site</th></tr></thead>
    <tbody>${rows
      .map((r) => {
        const near = r.sites ? 1 - (r.sites.elsewhere || 0) : 0;
        return `<tr class="click" data-map="${r.map}">
        <td>${r.map}</td>
        <td class="num">${r.casts.toLocaleString()}</td>
        <td class="mini">${r.agents.map((a) => a.name).join(', ')}</td>
        <td class="num">${pct(r.phases['post-plant'] || 0, 0)}</td>
        <td class="num">${pct(near, 0)}</td></tr>`;
      })
      .join('')}</tbody>`;

  $$('#scoutMaps tr.click').forEach((tr) =>
    tr.addEventListener('click', async () => {
      state.map = tr.dataset.map;
      state.layer = 'team';
      state.layerValue = team.name;
      $('#map').value = state.map;
      $('#layer').value = 'team';
      fillLayerValues();
      $('#layerValue').value = team.name;
      state.layerValue = team.name;
      switchTab('atlas');
      await renderAtlas();
    })
  );

  // head to head
  $('#compareTitle').textContent = `${team.name} vs ${cmp ? cmp.name : '—'} on ${state.scoutMap}`;
  const a = scoutMapRow(team.name, state.scoutMap);
  const b = cmp ? scoutMapRow(cmp.name, state.scoutMap) : null;
  if (!a) {
    $('#compareBox').innerHTML = `<p class="muted">${team.name} has no recorded utility casts on ${state.scoutMap}.</p>`;
  } else {
    $('#compareBox').innerHTML =
      `<div><div class="compare-name">${team.name} · ${a.casts.toLocaleString()} casts</div>${profileBars(a)}</div>` +
      (b
        ? `<div><div class="compare-name">${cmp.name} · ${b.casts.toLocaleString()} casts</div>${profileBars(b)}</div>`
        : '<div class="muted">No data for the comparison team on this map.</div>');
  }

  $('#scoutReads').innerHTML = scoutReads(team, rows, a, b, cmp);
}

function profileBars(row) {
  const phaseRows = PHASES.map(
    (p) => `<div class="bar-row">
      <span class="lab">${SHORT_PHASE[p]}</span>
      <span class="track"><span class="fill" style="width:${((row.phases[p] || 0) * 100).toFixed(1)}%"></span></span>
      <span class="val">${pct(row.phases[p] || 0, 0)}</span></div>`
  ).join('');
  const siteRows = row.sites
    ? Object.entries(row.sites)
        .map(
          ([k, v]) => `<div class="bar-row">
        <span class="lab">${k}</span>
        <span class="track"><span class="fill" style="width:${(v * 100).toFixed(1)}%"></span></span>
        <span class="val">${pct(v, 0)}</span></div>`
        )
        .join('')
    : '';
  return `<div class="bars">${phaseRows}</div><div class="bars" style="margin-top:10px">${siteRows}</div>`;
}

function scoutReads(team, rows, a, b, cmp) {
  const out = [];
  const top = [...rows].sort((x, y) => y.casts - x.casts)[0];
  if (top) {
    out.push(
      `<b>${top.map}</b> carries the heaviest utility load (${top.casts.toLocaleString()} casts across ` +
        `${top.agents.map((x) => x.name).join(', ')}).`
    );
  }
  const agentTop = team.agents[0];
  if (agentTop) {
    const share = agentTop.casts / team.casts;
    out.push(`<b>${agentTop.name}</b> is the most-cast agent (${pct(share, 1)} of ${team.name} utility).`);
  }
  const phaseTop = Object.entries(team.phases).sort((x, y) => y[1] - x[1])[0];
  out.push(
    `Utility concentrates in the <b>${SHORT_PHASE[phaseTop[0]]}</b> phase (${pct(phaseTop[1], 1)}), ` +
      `${phaseTop[0] === 'post-plant' ? 'so retakes should expect denial utility.' : 'so the first contact decides most rounds.'}`
  );
  if (a) {
    const near = 1 - (a.sites.elsewhere || 0);
    out.push(
      `On <b>${a.map}</b>, ${pct(near, 0)} of their casts start within 9 m of a site cluster — ` +
        `${near > 0.5 ? 'they set up inside site space rather than from spawn-side defaults.' : 'they work from default positions away from site space.'}`
    );
    if (b) {
      const d = (a.phases['post-plant'] || 0) - (b.phases['post-plant'] || 0);
      out.push(
        `Against <b>${cmp.name}</b> on ${a.map}, post-plant share differs by ${(d * 100).toFixed(1)} pp ` +
          `(${pct(a.phases['post-plant'] || 0, 0)} vs ${pct(b.phases['post-plant'] || 0, 0)}).`
      );
    }
  }
  return out.map((t) => `<li>${t}</li>`).join('');
}

/* --------------------------------------------------------------- insights */
function switchTab(name) {
  state.tab = name;
  $$('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
}

async function renderInsights() {
  let md;
  try {
    md = await loadMap(state.insightMap);
  } catch (err) {
    $('#insightBody').innerHTML =
      `<p class="muted">Could not load ${state.insightMap} (${String(err).slice(0, 80)}). Reload the page to retry.</p>`;
    return;
  }
  const band = state.bandView;
  const bandData = md.bands[band];
  const body = $('#insightBody');
  if (!bandData || !bandData.casts) {
    body.innerHTML = `<p class="muted">No ${BAND_LABEL[band]} casts recorded on ${md.name}.</p>`;
    return;
  }
  const sides = state.insightSide === 'both' ? ['attacker', 'defender'] : [state.insightSide];

  // aggregate band hotspots over chosen sides
  const hot = [];
  for (const side of sides) {
    for (const ph of PHASES) {
      const list = (md.bandHotspots[band] || {})[`${side}|${ph}`] || [];
      list.slice(0, 2).forEach((h) => hot.push({ ...h, phase: ph, side }));
    }
  }
  hot.sort((x, y) => y.share - x.share);

  const cards = [];

  // 1. phase concentration
  const peak = Object.entries(bandData.phaseShare).sort((x, y) => y[1] - x[1])[0];
  cards.push({
    tag: 'Phase profile',
    title: `${BAND_LABEL[band]} utility peaks in ${SHORT_PHASE[peak[0]]}`,
    stat: pct(peak[1], 1),
    body: counterNote(peak[0]),
    meta: [`${bandData.casts.toLocaleString()} casts on ${md.name}`, `${md.bands[band].phaseShare.freeze ? pct(md.bands[band].phaseShare.freeze, 0) : '—'} freeze share`],
    action: { phase: peak[0] },
  });

  // 2. site concentration in the strongest phase
  const sites = bandData.siteShare || {};
  const sitePeak = Object.entries(sites)
    .filter(([k]) => k !== 'elsewhere')
    .sort((x, y) => y[1] - x[1])[0];
  if (sitePeak) {
    cards.push({
      tag: 'Placement',
      title: `${sitePeak[0][0].toUpperCase()}${sitePeak[0].slice(1)} site absorbs the most utility`,
      stat: pct(sitePeak[1], 1),
      body: `Within 9 m of the ${sitePeak[0]} plant cluster. ${
        sitePeak[1] > 0.4
          ? 'Utility is site-anchored: expect setups built around taking or denying that space early.'
          : 'Utility is spread across the map, so mid control rather than site space is the first battle.'
      }`,
      meta: [`sample ${bandData.casts.toLocaleString()}`, `elsewhere ${pct(sites.elsewhere || 0, 0)}`],
    });
  }

  // 3. hottest origin
  if (hot.length) {
    const h = hot[0];
    cards.push({
      tag: 'Origin hot spot',
      title: `Top ${SHORT_PHASE[h.phase]} origin is ${regionOf(md, h).replace('-', ' ')}`,
      stat: pct(h.share, 1),
      body: `${h.n.toLocaleString()} casts start in this cell (${h.site} site, ${metres(
        Math.hypot(h.x - nearestSite(md, h).x, h.y - nearestSite(md, h).y)
      )} m away). ${
        h.side === 'attacker' ? 'Attack-side pre-setup lives here.' : 'Defensive util is thrown from here.'
      } Contesting this space first removes the setup.`,
      meta: [`${h.side} side`, `n=${h.n.toLocaleString()}`],
      action: { phase: h.phase, side: h.side },
    });
  }

  // 4. aim direction
  const rays = bandRays(md, band);
  const totalRays = rays.reduce((a, b) => a + b, 0);
  if (totalRays) {
    const top = rays.map((v, i) => [i, v]).sort((a, b) => b[1] - a[1])[0];
    const dir = compass(top[0], md.grid);
    cards.push({
      tag: 'Aim direction',
      title: `Utility is aimed ${dir.name}`,
      stat: pct(top[1] / totalRays, 1),
      body: `The dominant aim sector in this band points ${dir.name} (${dir.deg}°). Crosshair placement and
        util direction agree, so pre-aiming the ${dir.name} approach catches casts mid-flight.`,
      meta: [`${totalRays.toLocaleString()} casts`, '16 sectors'],
    });
  }

  // 5. band delta vs the map baseline
  const base = md.phaseShare;
  const deltas = PHASES.map((p) => [p, (bandData.phaseShare[p] || 0) - (base[p] || 0)]);
  const biggest = deltas.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
  cards.push({
    tag: 'Band delta',
    title: `${BAND_LABEL[band]} leans ${biggest[1] > 0 ? 'heavier' : 'lighter'} on ${SHORT_PHASE[biggest[0]]}`,
    stat: `${biggest[1] > 0 ? '+' : ''}${(biggest[1] * 100).toFixed(1)} pp`,
    body: `Against every event in the corpus on ${md.name}. ${
      biggest[1] > 0
        ? 'Preparation for this band should weight that round state more than the map average suggests.'
        : 'This round state matters less here than the map average suggests.'
    }`,
    meta: [`baseline ${pct(base[biggest[0]] || 0, 1)}`, `band ${pct(bandData.phaseShare[biggest[0]] || 0, 1)}`],
    action: { phase: biggest[0] },
  });

  // 6. side asymmetry
  const atk = (md.bandHotspots[band] || {})['attacker|early'] || [];
  const def = (md.bandHotspots[band] || {})['defender|early'] || [];
  if (atk.length && def.length) {
    cards.push({
      tag: 'Side split',
      title: 'Early util looks different from each side',
      stat: `${regionOf(md, atk[0]).replace('-', ' ')} vs ${regionOf(md, def[0]).replace('-', ' ')}`,
      body: `Attackers start their early utility from the ${regionOf(md, atk[0]).replace('-', ' ')}
        (${pct(atk[0].share, 1)} of their early casts), defenders from the ${regionOf(md, def[0]).replace('-', ' ')}
        (${pct(def[0].share, 1)}). Flank pressure into the attackers' setup lane is the cheapest counter.`,
      meta: ['early phase', 'both sides'],
      action: { phase: 'early', side: 'attacker' },
    });
  }

  body.innerHTML = cards
    .map(
      (c, i) => `<article class="insight">
      <div class="tag">${c.tag}</div>
      <h4>${c.title}</h4>
      <div class="stat">${c.stat}</div>
      <p>${c.body}</p>
      <div class="meta">${c.meta.map((m) => `<span>${m}</span>`).join('')}</div>
      ${c.action ? `<button data-i="${i}">Open in Atlas</button>` : ''}
    </article>`
    )
    .join('');

  $$('#insightBody button').forEach((b) =>
    b.addEventListener('click', async () => {
      const act = cards[+b.dataset.i].action;
      state.map = state.insightMap;
      state.layer = 'band';
      state.layerValue = state.bandView;
      state.side = act.side || state.insightSide;
      if (act.phase) state.phases = new Set([act.phase]);
      $('#map').value = state.map;
      $('#layer').value = 'band';
      fillLayerValues();
      $('#layerValue').value = state.bandView;
      $$('#side button').forEach((x) => x.classList.toggle('on', x.dataset.side === state.side));
      $$('#phases .chip').forEach((x) => x.classList.toggle('on', state.phases.has(x.dataset.phase)));
      switchTab('atlas');
      await renderAtlas();
    })
  );
}

function regionOf(md, h) {
  const nx = (h.x - md.bounds.min.x) / (md.bounds.max.x - md.bounds.min.x);
  const ny = (h.y - md.bounds.min.y) / (md.bounds.max.y - md.bounds.min.y);
  return region(nx, ny);
}

function nearestSite(md, h) {
  let best = md.sites[0];
  let bd = Infinity;
  md.sites.forEach((s) => {
    const d = Math.hypot(h.x - s.x, h.y - s.y);
    if (d < bd) (bd = d), (best = s);
  });
  return best;
}

function bandRays(md, band) {
  const obj = (md.rays.band || {})[band] || {};
  const total = new Array(16).fill(0);
  for (const p of PHASES) {
    const arr = obj[p];
    if (arr) arr.forEach((v, i) => (total[i] += v));
  }
  return total;
}

function compass(i, grid) {
  // sectors run counter-clockwise from +x; screen y is flipped, so describe world directions
  const deg = Math.round((i / 16) * 360);
  const names = ['east', 'north-east', 'north', 'north-west', 'west', 'south-west', 'south', 'south-east'];
  const name = names[Math.round(i / 2) % 8];
  return { deg, name };
}

function counterNote(phase) {
  return {
    freeze: 'Setup utility is spent before the clock starts — early aggression or a pre-round flank info play forces it out early and wastes it.',
    early: 'Most utility lands in the first 25 seconds — expect a fast, util-supported hit. Holding default angles and trading the first duel punishes it.',
    mid: 'Utility spreads through mid-round map control — expect slow defaults and info utility. Denying the first mid pixel slows the whole round.',
    late: 'Utility is saved for the final 25 seconds — expect a late hit or a last-second retake. Keep retake utility and a sentinel anchor available.',
    'post-plant': 'Utility is held for post-plant — expect denial util on the retake. Winning the first plant fight or forcing an early defuse window is the counter.',
  }[phase];
}

/* ----------------------------------------------------------------- method */
function renderMethod() {
  const c = META.data.coverage;
  $('#methodCoverage').textContent =
    `${c.casts.toLocaleString()} ability casts from ${c.series} GRID series and ${c.games.toLocaleString()} maps ` +
    `(${c.dateMin} – ${c.dateMax}), covering ${c.events.length} events across ${c.maps} maps, ` +
    `${c.agents} agents, ${c.abilities} abilities and ${c.teams} teams. Supplement quality: ` +
    Object.entries(c.quality).map(([k, v]) => `${k} ${v.toLocaleString()}`).join(', ') + '.';
}
