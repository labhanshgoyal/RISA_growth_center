(function () {
  'use strict';
  const KEY = 'gc_overlay_v1';
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lakh = (n) => '₹' + (n / 100000).toFixed(2) + 'L';
  const inr = (n) => '₹' + Math.round(n).toLocaleString('en-IN');
  let BASE = null, overlay = load(), asOf = '2025-04-20', tab = 'overview', S = null, SER = null, chatHist = [], chatState = {}, pending = [], filters = { stage: '', owner: '', campaign: '' };

  function load() { try { return Object.assign({ oppHistory: [], qualification: [], opportunities: [], targets: [], campaignEdits: {}, tasks: [], settings: {} }, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { return { oppHistory: [], qualification: [], opportunities: [], targets: [], campaignEdits: {}, tasks: [], settings: {} }; } }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(overlay)); } catch (e) { toast('Could not save to this browser (storage blocked).'); } }
  function toast(m) { const t = $('#tip'); t.textContent = m; t.style.display = 'block'; t.style.left = '50%'; t.style.top = '70px'; t.style.transform = 'translateX(-50%)'; clearTimeout(toast.h); toast.h = setTimeout(() => { t.style.display = 'none'; t.style.transform = ''; }, 2600); }

  function recompute() {
    S = Engine.snapshot(BASE, overlay, asOf);
    S.tasks = overlay.tasks;
    SER = Engine.series(BASE, overlay, asOf);
    render();
  }
  const cutoffFor = (latest) => { const c = Engine.eod(asOf); if (!latest) return c; const t = new Date(Date.parse(latest.replace(' ', 'T') + 'Z') + 1000).toISOString().slice(0, 19).replace('T', ' '); return t > c ? t : c; };
  const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

  // ---------- data edits (append full-state versions, never overwrite) ----------
  function editOpp(id, patch) {
    const o = S.opportunities.find((x) => x.id === id); if (!o) return;
    const stage = patch.stage || o.stage;
    const proposed = patch.proposed != null ? patch.proposed : o.proposed;
    const confirmed = stage === 'partner_confirmed' ? (patch.confirmed != null ? patch.confirmed : o.confirmed || proposed) : 0;
    overlay.oppHistory.push({ history_id: uid('UH-'), opportunity_id: id, opportunity_name: o.name, brand_id: o.brand_id, brand_name: o.brand, stage, proposed_value_inr: proposed, confirmed_value_inr: confirmed, owner_name: patch.owner || o.owner, owner_id: o.ownerId, effective_at: cutoffFor(o.since) });
    save(); recompute(); toast('Saved. Analytics updated.');
  }
  function addOpp(f) {
    const b = S.brands.find((x) => x.id === f.brand_id); if (!b) return toast('Pick a brand');
    const id = uid('UO-'), at = Engine.eod(asOf);
    overlay.opportunities.push({ opportunity_id: id, opportunity_name: b.name + ' festival partnership', brand_id: b.id, brand_name: b.name, sponsor_campaign_id: f.campaign, support_type: f.support, created_at: at, primary_contact_name: '', originating_campaign_name: '' });
    overlay.oppHistory.push({ history_id: uid('UH-'), opportunity_id: id, opportunity_name: b.name + ' festival partnership', brand_id: b.id, brand_name: b.name, stage: f.stage, proposed_value_inr: f.value, confirmed_value_inr: f.stage === 'partner_confirmed' ? f.value : 0, owner_name: f.owner, owner_id: '', effective_at: at });
    save(); recompute(); toast('Opportunity added.');
  }
  function editQual(brandId, status) {
    const b = S.brands.find((x) => x.id === brandId); if (!b) return;
    overlay.qualification.push({ history_id: uid('UQ-'), brand_id: brandId, brand_name: b.name, qualification_status: status, reason: 'Set manually in Growth Center.', source_campaign_name: '', sponsor_campaign_id: b.qualCampaign, effective_at: cutoffFor(b.qualSince) });
    save(); recompute(); toast('Qualification saved.');
  }
  function editCampaign(id, patch) { overlay.campaignEdits[id] = Object.assign({}, overlay.campaignEdits[id], patch); save(); recompute(); }
  function addTask(t) { overlay.tasks.push(Object.assign({ id: uid('T-'), status: 'todo', priority: 'medium', created_at: asOf, source: 'manual' }, t)); save(); recompute(); }
  function patchTask(id, p) { const t = overlay.tasks.find((x) => x.id === id); if (t) Object.assign(t, p); save(); recompute(); }
  function delTask(id) { overlay.tasks = overlay.tasks.filter((x) => x.id !== id); save(); recompute(); }

  // ---------- helpers ----------
  const badge = (label, cls) => '<span class="badge b-' + cls + '">' + esc(label) + '</span>';
  const verdictCls = { fix: 'warn', scale: 'good', scale_carefully: 'info', maintain: 'gray', watch: 'warn', stop: 'bad', none: 'gray' };
  const stageLabel = (s) => s.replace(/_/g, ' ');
  const owners = () => Array.from(new Set([].concat(S.campaigns.map((c) => c.owner), S.opportunities.map((o) => o.owner)).filter(Boolean))).sort();
  const opts = (arr, sel, pick) => arr.map((a) => { const v = pick ? pick(a)[0] : a, l = pick ? pick(a)[1] : a; return '<option value="' + esc(v) + '"' + (v === sel ? ' selected' : '') + '>' + esc(l) + '</option>'; }).join('');

  function tip(el, html) {
    const t = $('#tip');
    el.addEventListener('mousemove', (e) => { t.innerHTML = html; t.style.display = 'block'; t.style.left = e.clientX + 12 + 'px'; t.style.top = e.clientY + 12 + 'px'; });
    el.addEventListener('mouseleave', () => (t.style.display = 'none'));
  }

  function lineChart(el, series, w, h) {
    const m = { l: 36, r: 24, t: 10, b: 26 };
    const n = SER.length; if (n < 2) { el.innerHTML = '<p class="note">Not enough history before this date.</p>'; return; }
    const max = Math.max(10, ...SER.map((p) => Math.max(...series.map((s) => p[s.key] || 0))));
    const x = (i) => m.l + (i / (n - 1)) * (w - m.l - m.r), y = (v) => h - m.b - (v / max) * (h - m.t - m.b);
    let g = '';
    for (let k = 0; k <= 4; k++) { const v = (max * k) / 4; g += '<line x1="' + m.l + '" x2="' + (w - m.r) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="#ece9f7"/><text x="' + (m.l - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end" font-size="11" fill="#5b5b6b">' + Math.round(v) + '</text>'; }
    SER.forEach((p, i) => { if ((i % Math.ceil(n / 6) === 0 && n - 1 - i > 1) || i === n - 1) g += '<text x="' + x(i) + '" y="' + (h - 8) + '" text-anchor="middle" font-size="11" fill="#5b5b6b">' + p.date.slice(5) + '</text>'; });
    let paths = '';
    series.forEach((s) => {
      const d = SER.map((p, i) => (p[s.key] == null ? '' : (i && SER[i - 1][s.key] != null ? 'L' : 'M') + x(i) + ' ' + y(p[s.key]))).join('');
      paths += '<path d="' + d + '" fill="none" stroke="' + s.color + '" stroke-width="2"' + (s.dash ? ' stroke-dasharray="5 4"' : '') + ' stroke-linecap="round"/>';
      const last = SER[n - 1]; if (last[s.key] != null) paths += '<circle cx="' + x(n - 1) + '" cy="' + y(last[s.key]) + '" r="4" fill="' + s.color + '" stroke="#fff" stroke-width="2"/>';
    });
    el.innerHTML = '<svg viewBox="0 0 ' + w + ' ' + h + '" width="100%" role="img" aria-label="Weekly trend chart">' + g + paths + '<line id="cx" y1="' + m.t + '" y2="' + (h - m.b) + '" stroke="#999" stroke-dasharray="3 3" style="display:none"/><rect x="0" y="0" width="' + w + '" height="' + h + '" fill="transparent" id="hit"/></svg>' +
      '<div class="note" style="margin-top:4px">' + series.map((s) => '<span style="display:inline-block;width:14px;height:3px;background:' + s.color + ';vertical-align:middle;margin-right:4px"></span>' + esc(s.label) + '&nbsp;&nbsp;').join('') + '</div>';
    const hit = $('#hit', el), cx = $('#cx', el), t = $('#tip');
    hit.addEventListener('mousemove', (e) => {
      const r = hit.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * w; const i = Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / (w - m.l - m.r)) * (n - 1))));
      cx.setAttribute('x1', x(i)); cx.setAttribute('x2', x(i)); cx.style.display = '';
      t.innerHTML = '<b>' + SER[i].date + '</b><br>' + series.map((s) => esc(s.label) + ': ' + (SER[i][s.key] == null ? 'n/a' : SER[i][s.key])).join('<br>'); t.style.display = 'block'; t.style.left = e.clientX + 12 + 'px'; t.style.top = e.clientY + 12 + 'px';
    });
    hit.addEventListener('mouseleave', () => { cx.style.display = 'none'; t.style.display = 'none'; });
  }

  // ---------- views ----------
  function vOverview() {
    const p = S.progress, T = S.totals, pr = S.projection;
    const kpi = (l, v, s, pctv) => '<div class="card kpi"><div class="l">' + l + '</div><div class="v">' + v + '</div><div class="s">' + s + '</div>' + (pctv != null ? '<div class="bar"><i style="width:' + Math.min(100, pctv) + '%"></i></div>' : '') + '</div>';
    let h = '<div class="grid g4">';
    h += p ? kpi('Qualified brands', p.qualified.actual + ' / ' + p.qualified.goal, p.qualified.gap > 0 ? p.qualified.gap + ' short of goal' : 'Goal met (' + S.target.version + ')', p.qualified.pct) : kpi('Qualified brands', T.qualified, 'No target active', null);
    h += p ? kpi('Confirmed partnerships', p.confirmed.actual + ' / ' + p.confirmed.goal, (p.confirmed.gap > 0 ? p.confirmed.gap + ' short' : 'Goal met') + (pr.eventPassed ? '' : ', projected ' + p.confirmed.projected), p.confirmed.pct) : kpi('Confirmed partnerships', T.confirmed, '', null);
    h += kpi('Confirmed value (reported)', lakh(T.confirmedValue), 'Cash-type ' + lakh(pr.cashConfirmedValue) + ', in-kind ' + lakh(pr.inKindValue) + '. Not cash received.', null);
    h += kpi('Projected cash-type value', lakh(pr.projectedCash), 'At ' + Math.round(pr.collectionRate * 100) + '% assumed collection' + (pr.eventPassed ? ' (event passed)' : ''), null);
    h += kpi('Open deals', T.openOpps + ' (' + lakh(T.openValue) + ')', T.staleOpen + ' stale over ' + S.settings.staleDays + ' days', T.openOpps ? (100 * (T.openOpps - T.staleOpen)) / T.openOpps : null);
    h += '</div><div class="grid g2"><div class="card"><h2>Funnel<span>brand-level at ' + S.asOf + '</span></h2>';
    const top = S.funnel[0].n || 1;
    S.funnel.forEach((f) => { h += '<div class="fun"><div>' + esc(f.stage) + '</div><div class="t"><i style="width:' + (100 * f.n / top) + '%"></i><span>' + f.n + '</span></div><small>' + (f.convFromPrev == null ? '' : f.convFromPrev + '% of prior') + '</small></div>'; });
    const w = S.bottleneck.weakestStep;
    h += '<p class="note">Stages overlap and are not a strict cohort. ' + (w ? 'Weakest step after contact: <b>' + esc(w.from) + ' to ' + esc(w.to) + '</b> at ' + w.conv + '%.' : '') + '</p></div>';
    h += '<div class="card"><h2>Targets vs actual over time<span>weekly</span></h2><div id="lc"></div></div></div>';
    h += '<div class="card"><h2>What the data says<span>rule-based, evidence in each line</span></h2>' + S.insights.map((i) => '<div class="ins"><div class="ic ' + i.level + '">' + ({ good: '✓', warn: '!', bad: '✕', info: 'i' }[i.level]) + '</div><div><b>' + esc(i.title) + '</b>' + esc(i.text) + ' <span class="note">[' + esc(i.evidence) + ']</span></div></div>').join('') + '</div>';
    h += '<div class="card"><h2>Projection<span>assumption-based</span></h2><p>' + esc(pr.note) + '</p>' + (pr.eventPassed ? '' : '<p>Confirmed now <b>' + pr.confirmedNow + '</b> + expected from open deals <b>' + pr.expectedAdditionalWins + '</b> = projected <b>' + pr.projectedConfirmed + '</b> confirmed. Stage win rates used: ' + Object.entries(S.settings.stageProb).filter(([k]) => k !== 'partner_confirmed').map(([k, v]) => stageLabel(k) + ' ' + Math.round(v * 100) + '%').join(', ') + '.</p>') + '</div>';
    return h;
  }
  function afterOverview() { lineChart($('#lc'), [{ key: 'confirmed', label: 'Confirmed partnerships', color: '#257de0' }, { key: 'target', label: 'Confirmed goal', color: '#f47230', dash: true }, { key: 'qualified', label: 'Qualified brands', color: '#6a4ce2' }], 520, 250); }

  function vCampaigns() {
    let h = '<div class="card"><h2>Campaign performance<span>' + esc(S.dataNotes.definitions.attribution) + '</span></h2><div class="tablewrap"><table><tr><th>Campaign</th><th>Status</th><th>Owner</th><th class="n">Attempts</th><th class="n">Brands</th><th class="n">Reply %</th><th class="n">Met</th><th class="n">Qualified</th><th class="n">Opps</th><th class="n">Proposals</th><th class="n">Confirmed</th><th class="n">Value</th><th class="n">Budget (assumed)</th><th class="n">Cost / confirmed</th></tr>';
    S.campaigns.forEach((c) => {
      h += '<tr><td><b>' + esc(c.name) + '</b><div class="note">' + esc(c.id) + ' &middot; ' + esc(c.channel) + ' &middot; ' + c.type + '</div></td>' +
        '<td><select data-cs="' + c.id + '">' + opts(['active', 'paused', 'stopped'], c.status) + '</select></td>' +
        '<td><select data-co="' + c.id + '">' + opts(owners(), c.owner) + '</select></td>' +
        '<td class="n">' + c.attempts + '</td><td class="n">' + c.brandsTouched + (c.lowVolume ? ' <span title="Below 15 brands: small sample">*</span>' : '') + '</td><td class="n">' + (c.rates.reply == null ? '-' : c.rates.reply) + '</td><td class="n">' + c.meetingBrands + '</td><td class="n">' + c.qualified + '</td><td class="n">' + c.opps + '</td><td class="n">' + c.proposals + '</td><td class="n"><b>' + c.confirmed + '</b></td><td class="n">' + lakh(c.confirmedValue) + '</td>' +
        '<td class="n"><input data-cb="' + c.id + '" type="number" min="0" step="1000" value="' + (c.budget || 0) + '" style="width:90px;text-align:right"></td><td class="n">' + (c.costPerConfirmed ? inr(c.costPerConfirmed) : '-') + '</td>' +
        '</tr><tr><td colspan="14" class="note" style="padding-top:0;border-bottom:1px solid var(--line)">' + badge(c.verdict.label, verdictCls[c.verdict.action] || 'gray') + ' ' + esc(c.verdict.reason) + '</td></tr>';
    });
    h += '</table></div><p class="note">* fewer than ' + S.settings.minVolume + ' brands touched, so rates are uncertain. Budgets are assumptions you can edit; the source has no spend data. Changing status, owner or budget updates verdicts and cost figures.</p></div>';
    h += '<div class="grid g2"><div class="card"><h2>Share of effort vs share of wins</h2><div id="eff"></div></div><div class="card"><h2>By industry<span>brands, contacted, replied, qualified, confirmed</span></h2><table><tr><th>Industry</th><th class="n">Brands</th><th class="n">Contacted</th><th class="n">Replied</th><th class="n">Qualified</th><th class="n">Confirmed</th></tr>' + S.industries.map((i) => '<tr><td>' + esc(i.industry) + '</td><td class="n">' + i.brands + '</td><td class="n">' + i.contacted + '</td><td class="n">' + i.replied + '</td><td class="n">' + i.qualified + '</td><td class="n">' + i.confirmed + '</td></tr>').join('') + '</table></div></div>';
    return h;
  }
  function afterCampaigns() {
    const totA = S.campaigns.reduce((s, c) => s + c.attempts, 0) || 1, totW = S.campaigns.reduce((s, c) => s + c.confirmed, 0) || 1;
    $('#eff').innerHTML = S.campaigns.map((c) => '<div style="margin:8px 0"><div class="note">' + esc(c.name) + '</div><div class="fun" style="grid-template-columns:70px 1fr 50px"><small style="text-align:left">Effort</small><div class="t"><i style="width:' + (100 * c.attempts / totA) + '%"></i></div><small>' + Math.round(100 * c.attempts / totA) + '%</small></div><div class="fun" style="grid-template-columns:70px 1fr 50px;margin-top:0"><small style="text-align:left">Wins</small><div class="t"><i style="width:' + (100 * c.confirmed / totW) + '%;background:#f47230"></i></div><small>' + Math.round(100 * c.confirmed / totW) + '%</small></div></div>').join('');
    document.querySelectorAll('[data-cs]').forEach((e) => (e.onchange = () => editCampaign(e.dataset.cs, { status: e.value })));
    document.querySelectorAll('[data-co]').forEach((e) => (e.onchange = () => editCampaign(e.dataset.co, { owner: e.value })));
    document.querySelectorAll('[data-cb]').forEach((e) => (e.onchange = () => editCampaign(e.dataset.cb, { budget: Math.max(0, Number(e.value) || 0) })));
  }

  function vPipeline() {
    const stages = Engine.STAGES.concat(['lost', 'withdrawn']);
    let h = '<div class="grid g4">' + stages.map((s) => { const os = S.opportunities.filter((o) => o.stage === s); return '<div class="card kpi"><div class="l">' + stageLabel(s) + '</div><div class="v">' + os.length + '</div><div class="s">' + lakh(os.reduce((a, o) => a + (s === 'partner_confirmed' ? o.confirmed : o.proposed), 0)) + '</div></div>'; }).join('') + '</div>';
    const list = S.opportunities.filter((o) => (!filters.stage || o.stage === filters.stage) && (!filters.owner || o.owner === filters.owner) && (!filters.campaign || o.campaign === filters.campaign)).sort((a, b) => (b.open - a.open) || b.proposed - a.proposed);
    h += '<div class="card"><h2>Opportunities<span>edit a stage or value: a new version is saved and every metric recalculates</span></h2><div class="row">' +
      '<label class="f">Stage<select id="fs"><option value="">All</option>' + opts(stages, filters.stage) + '</select></label><label class="f">Owner<select id="fo"><option value="">All</option>' + opts(owners(), filters.owner) + '</select></label><label class="f">Campaign<select id="fc"><option value="">All</option>' + opts(S.campaigns, filters.campaign, (c) => [c.id, c.name]) + '</select></label><div class="sp"></div><button class="p" id="addOpp">+ Add opportunity</button></div>' +
      '<div class="tablewrap"><table><tr><th>Opportunity</th><th>Campaign</th><th>Stage</th><th class="n">Value (INR)</th><th>Support</th><th>Owner</th><th class="n">Days in stage</th><th>Flag</th></tr>';
    list.forEach((o) => {
      h += '<tr><td>' + esc(o.name) + '<div class="note">' + esc(o.id) + '</div></td><td>' + esc(o.campaign) + '</td><td><select data-os="' + o.id + '">' + opts(stages, o.stage) + '</select></td><td class="n"><input data-ov="' + o.id + '" type="number" min="0" step="5000" value="' + (o.stage === 'partner_confirmed' ? o.confirmed : o.proposed) + '" style="width:100px;text-align:right"></td><td>' + esc(o.support) + '</td><td><select data-oo="' + o.id + '">' + opts(owners(), o.owner) + '</select></td><td class="n">' + o.ageDays + '</td><td>' + (o.stale ? badge('stale', 'warn') : o.open ? badge('open', 'info') : badge(stageLabel(o.stage), o.stage === 'partner_confirmed' ? 'good' : 'gray')) + '</td></tr>';
    });
    return h + '</table></div></div>';
  }
  function afterPipeline() {
    $('#fs').onchange = (e) => { filters.stage = e.target.value; render(); }; $('#fo').onchange = (e) => { filters.owner = e.target.value; render(); }; $('#fc').onchange = (e) => { filters.campaign = e.target.value; render(); };
    document.querySelectorAll('[data-os]').forEach((e) => (e.onchange = () => editOpp(e.dataset.os, { stage: e.value })));
    document.querySelectorAll('[data-oo]').forEach((e) => (e.onchange = () => editOpp(e.dataset.oo, { owner: e.value })));
    document.querySelectorAll('[data-ov]').forEach((e) => (e.onchange = () => { const o = S.opportunities.find((x) => x.id === e.dataset.ov); const v = Math.max(0, Number(e.value) || 0); editOpp(o.id, o.stage === 'partner_confirmed' ? { proposed: v, confirmed: v } : { proposed: v }); }));
    $('#addOpp').onclick = () => modal('Add opportunity', '<label>Brand</label><select id="m1">' + opts(S.brands.slice().sort((a, b) => a.name.localeCompare(b.name)), '', (b) => [b.id, b.name + ' (' + b.id + ')']) + '</select><label>Campaign</label><select id="m2">' + opts(S.campaigns, '', (c) => [c.id, c.name]) + '</select><label>Stage</label><select id="m3">' + opts(Engine.STAGES, 'prospecting') + '</select><label>Proposed value (INR)</label><input id="m4" type="number" value="100000"><label>Support type</label><select id="m5"><option>cash</option><option>in_kind</option></select><label>Owner</label><select id="m6">' + opts(owners(), '') + '</select>', () => addOpp({ brand_id: $('#m1').value, campaign: $('#m2').value, stage: $('#m3').value, value: Number($('#m4').value) || 0, support: $('#m5').value, owner: $('#m6').value }));
  }

  function vActions() {
    const today = asOf;
    const cols = ['todo', 'doing', 'done'];
    let h = '<div class="card"><div class="row"><h2 style="margin:0">Tasks and action items<span>Copilot-drafted tasks appear here only after you confirm them</span></h2><div class="sp"></div><button class="p" id="addTask">+ New task</button></div>';
    h += '<div class="grid g4" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">' + cols.map((c) => {
      const ts = overlay.tasks.filter((t) => t.status === c);
      return '<div><b>' + c.toUpperCase() + ' (' + ts.length + ')</b>' + (ts.map((t) => '<div class="card" style="margin:8px 0;padding:10px"><b>' + esc(t.title) + '</b><div class="note">' + esc(t.owner) + ' &middot; due ' + esc(t.due || '-') + (t.due && t.due < today && t.status !== 'done' ? ' ' + badge('overdue', 'bad') : '') + ' &middot; ' + esc(t.priority) + (t.campaign_id ? ' &middot; ' + esc(t.campaign_id) : '') + (t.source === 'copilot' ? ' &middot; from Copilot' : '') + '</div>' + (t.rationale ? '<div class="note">' + esc(t.rationale) + '</div>' : '') + '<div class="row" style="margin:6px 0 0"><select data-ts="' + t.id + '">' + opts(cols, t.status) + '</select><button class="sm danger" data-td="' + t.id + '">Delete</button></div></div>').join('') || '<p class="note">None</p>') + '</div>';
    }).join('') + '</div></div>';
    return h;
  }
  function afterActions() {
    document.querySelectorAll('[data-ts]').forEach((e) => (e.onchange = () => patchTask(e.dataset.ts, { status: e.value })));
    document.querySelectorAll('[data-td]').forEach((e) => (e.onclick = () => delTask(e.dataset.td)));
    $('#addTask').onclick = () => modal('New task', '<label>Title</label><input id="m1"><label>Owner</label><select id="m2">' + opts(owners(), '') + '</select><label>Due date</label><input id="m3" type="date" value="' + new Date(Date.parse(asOf) + 7 * 86400000).toISOString().slice(0, 10) + '"><label>Priority</label><select id="m4">' + opts(['high', 'medium', 'low'], 'medium') + '</select><label>Campaign (optional)</label><select id="m5"><option value="">None</option>' + opts(S.campaigns, '', (c) => [c.id, c.name]) + '</select>', () => { const t = $('#m1').value.trim(); if (!t) return toast('Title required'); addTask({ title: t, owner: $('#m2').value, due: $('#m3').value, priority: $('#m4').value, campaign_id: $('#m5').value || null }); });
  }

  function vData() {
    const st = S.settings, tg = S.target;
    let h = '<div class="grid g2"><div class="card"><h2>Targets<span>' + (tg ? esc(tg.version) + ' effective ' + tg.effectiveAt.slice(0, 10) : 'none') + '</span></h2><div class="row"><label class="f">Qualified brands goal<input id="tq" type="number" value="' + (tg ? tg.qualified : 55) + '"></label><label class="f">Confirmed partnerships goal<input id="tc" type="number" value="' + (tg ? tg.confirmed : 28) + '"></label><button id="saveT" class="p">Save new target version</button></div><p class="note">Adds a dated version effective at the as-of date; earlier dates still show the earlier plan.</p></div>';
    h += '<div class="card"><h2>Model assumptions<span>not source data</span></h2><div class="row"><label class="f">Collection rate (%)<input id="sc" type="number" min="0" max="100" value="' + Math.round(st.collectionRate * 100) + '"></label><label class="f">Stale after (days)<input id="sd" type="number" min="1" value="' + st.staleDays + '"></label></div><p class="note">Stage win rates (calibrated on the full 2025 history): ' + Object.entries(st.stageProb).filter(([k]) => k !== 'partner_confirmed').map(([k, v]) => stageLabel(k) + ' ' + Math.round(v * 100) + '%').join(', ') + '.</p></div></div>';
    h += '<div class="card"><h2>Brand qualification<span>search a brand and set its status</span></h2><div class="row"><label class="f">Brand<input id="bq" list="bl" placeholder="type a name"><datalist id="bl">' + S.brands.map((b) => '<option value="' + esc(b.name) + ' (' + b.id + ')">').join('') + '</datalist></label><label class="f">Status<select id="bs">' + opts(['unreviewed', 'engaged', 'qualified', 'unqualified', 'dormant'], 'qualified') + '</select></label><button id="saveQ" class="p">Save</button></div><p class="note">Status counts: ' + ['qualified', 'engaged', 'dormant', 'unqualified', 'unreviewed'].map((k) => k + ' ' + S.brands.filter((b) => b.qual === k).length).join(', ') + '.</p></div>';
    h += '<div class="card"><h2>Data rules applied<span>' + S.dataNotes.duplicateRowsRemoved + ' duplicate source rows removed; ' + S.dataNotes.rowsAfterAsOfExcluded.interactions + ' interactions after the as-of date excluded</span></h2><ul>' + Object.values(S.dataNotes.definitions).map((d) => '<li>' + esc(d) + '</li>').join('') + '</ul><p class="note">Sponsor activations (association only, not causal uplift): ' + (S.activations.map((a) => esc(a.brand) + ' to ' + esc(a.attendeeCampaign)).join('; ') || 'none at this date') + '.</p><p class="note">Your edits so far: ' + overlay.oppHistory.length + ' stage versions, ' + overlay.qualification.length + ' qualification versions, ' + overlay.opportunities.length + ' new opportunities, ' + overlay.tasks.length + ' tasks. The original data file is untouched; Reset restores it.</p></div>';
    return h;
  }
  function afterData() {
    $('#saveT').onclick = () => { overlay.targets.push({ effective_at: Engine.eod(asOf), qualified_brands_goal: Number($('#tq').value) || 0, confirmed_partnerships_goal: Number($('#tc').value) || 0, target_version: 'Revised in Growth Center' }); save(); recompute(); toast('Target saved.'); };
    $('#sc').onchange = (e) => { overlay.settings.collectionRate = Math.max(0, Math.min(100, Number(e.target.value) || 0)) / 100; save(); recompute(); };
    $('#sd').onchange = (e) => { overlay.settings.staleDays = Math.max(1, Number(e.target.value) || 14); save(); recompute(); };
    $('#saveQ').onclick = () => { const m = $('#bq').value.match(/\((A\d+)\)\s*$/); if (!m) return toast('Pick a brand from the list'); editQual(m[1], $('#bs').value); };
  }

  const TABS = [['overview', 'Overview', vOverview, afterOverview], ['campaigns', 'Campaigns', vCampaigns, afterCampaigns], ['pipeline', 'Pipeline', vPipeline, afterPipeline], ['actions', 'Tasks', vActions, afterActions], ['data', 'Targets & data', vData, afterData]];
  function render() {
    $('#tabs').innerHTML = TABS.map((t) => '<button data-tab="' + t[0] + '" class="' + (t[0] === tab ? 'on' : '') + '">' + t[1] + '</button>').join('');
    document.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { tab = b.dataset.tab; render(); }));
    const t = TABS.find((x) => x[0] === tab);
    $('#view').innerHTML = t[2](); t[3]();
  }
  function modal(title, body, onOk) {
    const r = $('#modalRoot'); r.innerHTML = '<div class="modal"><div><h2 style="margin-top:0">' + esc(title) + '</h2>' + body + '<div class="row" style="margin-top:14px;justify-content:flex-end"><button id="mc">Cancel</button><button id="mo" class="p">Save</button></div></div></div>';
    $('#mc').onclick = () => (r.innerHTML = ''); $('#mo').onclick = () => { onOk(); r.innerHTML = ''; };
  }

  // ---------- copilot ----------
  function addMsg(role, text, extra) { const d = document.createElement('div'); d.className = 'm ' + (role === 'user' ? 'u' : 'a'); d.textContent = text; if (extra) { const s = document.createElement('small'); s.textContent = extra; d.appendChild(s); } $('#msgs').appendChild(d); $('#msgs').scrollTop = 1e9; return d; }
  function addProposal(p) {
    const d = document.createElement('div'); d.className = 'prop';
    d.innerHTML = '<h4>Proposed task (not saved yet)</h4><div><b>' + esc(p.title) + '</b></div><div class="note">' + esc(p.owner) + ' &middot; due ' + esc(p.due) + ' &middot; ' + esc(p.priority) + (p.campaign_id ? ' &middot; ' + esc(p.campaign_id) : '') + '</div><div class="note">' + esc(p.rationale) + '</div><div class="r"><button class="p sm" data-ok>Confirm and add</button><button class="sm" data-no>Dismiss</button></div>';
    d.querySelector('[data-ok]').onclick = () => { addTask(Object.assign({}, p, { source: 'copilot' })); d.innerHTML = '<b>Task added to the Tasks board.</b>'; pending = []; chatState.pending = null; };
    d.querySelector('[data-no]').onclick = () => { d.remove(); pending = []; chatState.pending = null; };
    $('#msgs').appendChild(d); $('#msgs').scrollTop = 1e9;
  }
  let liveMode = null;
  async function ask(text) {
    addMsg('user', text); chatHist.push({ role: 'user', content: text });
    const wait = addMsg('assistant', '...');
    let out = null;
    try {
      const r = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: chatHist.slice(-12), overlay, asOf }) });
      const j = await r.json();
      if (j && j.reply) { out = j; liveMode = true; }
    } catch (e) { /* offline path below */ }
    if (!out) {
      liveMode = false;
      const r = Copilot.local(S, text, chatState, { base: BASE, overlay });
      chatState = r.state || chatState;
      out = { reply: r.reply, proposals: r.proposals || [], trace: (r.tools || []).map((t) => ({ tool: t })) };
    }
    $('#mode').textContent = liveMode ? 'AI analyst (live)' : 'Offline analyst (rule-based)';
    wait.remove();
    const used = Array.from(new Set((out.trace || []).map((t) => t.tool))).join(', ');
    addMsg('assistant', out.reply, (used ? 'Data used: ' + used + '. ' : '') + 'As of ' + asOf + '.');
    chatHist.push({ role: 'assistant', content: out.reply });
    (out.proposals || []).forEach((p) => { pending = [p]; chatState.pending = [p]; addProposal(p); });
  }
  const CHIPS = ['Summarise performance', 'Which campaign should we scale or stop?', 'Where is the funnel leaking?', 'Are we on track for the target?', 'What if all negotiating deals close?', 'How much cash was collected?'];
  $('#chips').innerHTML = CHIPS.map((c) => '<button type="button">' + esc(c) + '</button>').join('');
  $('#chips').onclick = (e) => { if (e.target.tagName === 'BUTTON') ask(e.target.textContent); };
  $('#chatForm').onsubmit = (e) => { e.preventDefault(); const v = $('#chatIn').value.trim(); if (!v) return; $('#chatIn').value = ''; ask(v); };

  // ---------- header controls ----------
  $('#asOf').onchange = (e) => { if (e.target.value) { asOf = e.target.value; recompute(); } };
  $('#preset').onchange = (e) => { if (e.target.value) { asOf = e.target.value; $('#asOf').value = asOf; e.target.value = ''; recompute(); } };
  $('#btnReset').onclick = () => { if (confirm('Discard all your edits and tasks and restore the original data?')) { overlay = { oppHistory: [], qualification: [], opportunities: [], targets: [], campaignEdits: {}, tasks: [], settings: {} }; save(); recompute(); toast('Original data restored.'); } };
  $('#btnExport').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(overlay, null, 2)], { type: 'application/json' })); a.download = 'growth-center-changes.json'; a.click(); };
  $('#btnImport').onclick = () => $('#fileImport').click();
  $('#fileImport').onchange = (e) => { const f = e.target.files[0]; if (!f) return; f.text().then((t) => { try { overlay = Object.assign({ oppHistory: [], qualification: [], opportunities: [], targets: [], campaignEdits: {}, tasks: [], settings: {} }, JSON.parse(t)); save(); recompute(); toast('Imported.'); } catch (err) { toast('Not a valid export file.'); } }); };

  fetch('data.json').then((r) => r.json()).then((d) => {
    BASE = d; recompute();
    addMsg('assistant', 'I answer from this app\'s data at the as-of date above, including any edits you make. Ask about campaigns, the funnel, targets or the pipeline, run what-ifs, or ask me to draft a task. I will say when the data cannot answer.');
    fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => r.json()).then((j) => ($('#mode').textContent = j.fallback ? 'Offline analyst (rule-based)' : 'AI analyst (live)')).catch(() => ($('#mode').textContent = 'Offline analyst (rule-based)'));
  });
  window.__gc = { get S() { return S; }, ask, editOpp, addTask, get overlay() { return overlay; } };
})();
