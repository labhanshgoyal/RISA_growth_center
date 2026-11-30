/* Growth Center engine: pure functions over the raw sponsor tables plus user overlay. Runs in browser and Node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Engine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const STAGES = ['prospecting', 'contacted', 'proposal_sent', 'negotiating', 'partner_confirmed'];
  const RANK = { prospecting: 1, contacted: 2, proposal_sent: 3, negotiating: 4, partner_confirmed: 5 };
  const TERMINAL = ['partner_confirmed', 'lost', 'withdrawn'];
  const DEFAULTS = { collectionRate: 0.9, staleDays: 14, minVolume: 15, budgets: { SC01: 40000, SC02: 30000, SC03: 60000, SC04: 20000, SC05: 25000, SC06: 15000 } };

  const eod = (d) => (d.length > 10 ? d : d + ' 23:59:59');
  const ms = (s) => Date.parse(s.replace(' ', 'T') + 'Z');
  const days = (a, b) => Math.floor((ms(b) - ms(a)) / 86400000);
  const r1 = (x) => Math.round(x * 10) / 10;
  const r2 = (x) => Math.round(x * 100) / 100;
  const pct = (a, b) => (b ? r1((100 * a) / b) : null);
  const uniq = (a) => Array.from(new Set(a));

  function dedupe(rows, idKey) {
    const seen = new Set(), out = [];
    let dup = 0;
    for (const r of rows) {
      const k = r[idKey];
      if (seen.has(k)) { dup++; continue; }
      seen.add(k); out.push(r);
    }
    return { rows: out, dup };
  }
  function cmp(a, b, idKey) {
    if (a.effective_at !== b.effective_at) return a.effective_at > b.effective_at ? 1 : -1;
    const sa = a._seq || 0, sb = b._seq || 0;
    if (sa !== sb) return sa - sb;
    return a[idKey] > b[idKey] ? 1 : a[idKey] < b[idKey] ? -1 : 0;
  }
  function groupSorted(rows, key, cutoff, idKey) {
    const m = new Map();
    for (const r of rows) {
      if (r.effective_at > cutoff) continue;
      if (!m.has(r[key])) m.set(r[key], []);
      m.get(r[key]).push(r);
    }
    for (const v of m.values()) v.sort((a, b) => cmp(a, b, idKey));
    return m;
  }

  function mergeData(base, overlay) {
    overlay = overlay || {};
    const tag = (rows, p) => (rows || []).map((r, i) => Object.assign({ _u: true, _seq: i + 1 }, r));
    return {
      event: base.event[0],
      targets: base.targets.concat(tag(overlay.targets)),
      brands: base.brands,
      campaigns: base.campaigns,
      interactions: base.interactions,
      qualification: base.qualification.concat(tag(overlay.qualification)),
      opportunities: base.opportunities.concat(overlay.opportunities || []),
      oppHistory: base.oppHistory.concat(tag(overlay.oppHistory)),
      activations: base.activations,
      contacts: base.contacts,
    };
  }

  // Probability an open opportunity at a given stage ends confirmed, calibrated on the full history.
  function calibrate(base) {
    const hist = groupSorted(dedupe(base.oppHistory, 'history_id').rows, 'opportunity_id', '9999', 'history_id');
    const reached = {}, won = {};
    STAGES.forEach((s) => { reached[s] = 0; won[s] = 0; });
    for (const v of hist.values()) {
      const final = v[v.length - 1].stage;
      const mx = Math.max(...v.map((x) => RANK[x.stage] || 0));
      for (const s of STAGES) if (RANK[s] <= mx) { reached[s]++; if (final === 'partner_confirmed') won[s]++; }
    }
    const p = {};
    STAGES.forEach((s) => (p[s] = reached[s] ? r2(won[s] / reached[s]) : 0));
    return p;
  }

  function settingsOf(overlay, base) {
    const s = Object.assign({}, DEFAULTS, (overlay && overlay.settings) || {});
    s.budgets = Object.assign({}, DEFAULTS.budgets, (overlay && overlay.settings && overlay.settings.budgets) || {});
    if (!s.stageProb) s.stageProb = calibrate(base);
    return s;
  }

  function snapshot(base, overlay, asOf) {
    overlay = overlay || {};
    const D = mergeData(base, overlay);
    const st = settingsOf(overlay, base);
    const cutoff = eod(asOf);
    const ev = D.event;
    const notes = [];

    // ---- dedupe + as-of filter
    const I0 = dedupe(D.interactions, 'interaction_id');
    const Q0 = dedupe(D.qualification, 'history_id');
    const H0 = dedupe(D.oppHistory, 'history_id');
    const dups = I0.dup + Q0.dup + H0.dup;
    const I = I0.rows.filter((r) => r.occurred_at <= cutoff);
    const qual = groupSorted(Q0.rows, 'brand_id', cutoff, 'history_id');
    const oh = groupSorted(H0.rows, 'opportunity_id', cutoff, 'history_id');

    const target = D.targets.filter((t) => t.effective_at <= cutoff).sort((a, b) => cmp(a, b, 'effective_at')).pop() || null;

    // ---- campaigns master
    const ce = overlay.campaignEdits || {};
    const camps = D.campaigns.map((c) => {
      const e = ce[c.sponsor_campaign_id] || {};
      return { id: c.sponsor_campaign_id, name: c.campaign_name, channel: c.channel, type: ['introduction', 'web_inbound'].includes(c.channel) ? 'warm' : 'cold', owner: e.owner || c.owner_name, status: e.status || 'active', budget: e.budget != null ? e.budget : st.budgets[c.sponsor_campaign_id], budgetSource: e.budget != null ? 'user-entered' : 'assumption', objective: c.objective, audience: c.audience };
    });
    const campById = Object.fromEntries(camps.map((c) => [c.id, c]));

    // ---- brands
    const brandRows = D.brands.filter((b) => b.created_at <= cutoff);
    const B = {};
    for (const b of brandRows) {
      const hv = qual.get(b.brand_id);
      const q = hv ? hv[hv.length - 1] : null;
      B[b.brand_id] = { id: b.brand_id, name: b.brand_name, industry: b.industry, owner: b.owner_name, contacted: false, attempts: 0, inbound: 0, channels: new Set(), replied: false, positive: false, meetingBooked: false, meetingHeld: false, optOut: false, qual: q ? q.qualification_status : 'unreviewed', qualReason: q ? q.reason : null, qualCampaign: q ? q.sponsor_campaign_id : null, qualSince: q ? q.effective_at : null, firstTouch: null, lastActivity: null, opps: [] };
    }
    const C = {};
    camps.forEach((c) => (C[c.id] = { attempts: 0, outbound: 0, brands: new Set(), delivered: 0, replied: new Set(), positive: new Set(), meet: new Set(), booked: new Set(), optOut: new Set() }));
    for (const r of I) {
      const b = B[r.brand_id], c = C[r.sponsor_campaign_id];
      if (!b || !c) continue;
      b.lastActivity = !b.lastActivity || r.occurred_at > b.lastActivity ? r.occurred_at : b.lastActivity;
      const isRoot = !r.origin_interaction_id;
      if (isRoot) {
        b.contacted = true; b.channels.add(r.channel);
        if (!b.firstTouch || r.occurred_at < b.firstTouch) b.firstTouch = r.occurred_at;
        c.attempts++; c.brands.add(r.brand_id);
        if (r.event_type === 'outreach_sent') { b.attempts++; c.outbound++; } else b.inbound++;
      }
      if (r.event_type === 'delivered') c.delivered++;
      if (r.event_type === 'replied') { b.replied = true; c.replied.add(r.brand_id); if (r.outcome === 'positive') { b.positive = true; c.positive.add(r.brand_id); } }
      if (r.event_type === 'meeting_booked') { b.meetingBooked = true; c.booked.add(r.brand_id); }
      if (r.event_type === 'meeting_held') { b.meetingHeld = true; c.meet.add(r.brand_id); }
      if (r.event_type === 'opt_out') { b.optOut = true; c.optOut.add(r.brand_id); }
    }

    // ---- opportunities
    const O = [];
    for (const o of D.opportunities) {
      const v = oh.get(o.opportunity_id);
      if (!v || !B[o.brand_id]) continue;
      const cur = v[v.length - 1];
      let k = v.length - 1;
      while (k > 0 && v[k - 1].stage === cur.stage) k--;
      const since = v[k].effective_at;
      const mx = Math.max(...v.map((x) => RANK[x.stage] || 0));
      const open = !TERMINAL.includes(cur.stage);
      const age = days(since, cutoff);
      O.push({ id: o.opportunity_id, name: o.opportunity_name, brand_id: o.brand_id, brand: B[o.brand_id].name, campaign: o.sponsor_campaign_id, campaignName: (campById[o.sponsor_campaign_id] || {}).name, support: o.support_type, stage: cur.stage, proposed: cur.proposed_value_inr || 0, confirmed: cur.confirmed_value_inr || 0, owner: cur.owner_name, ownerId: cur.owner_id, since, ageDays: age, maxRank: mx, open, stale: open && age > st.staleDays, p: open ? st.stageProb[cur.stage] || 0 : cur.stage === 'partner_confirmed' ? 1 : 0, createdAt: o.created_at, versions: v.length });
      B[o.brand_id].opps.push(o.opportunity_id);
    }
    const oppBy = Object.fromEntries(O.map((o) => [o.id, o]));

    // ---- campaign KPIs
    const camp = camps.map((c) => {
      const x = C[c.id], os = O.filter((o) => o.campaign === c.id);
      const qd = Object.values(B).filter((b) => b.qual === 'qualified' && b.qualCampaign === c.id).length;
      const confirmed = os.filter((o) => o.stage === 'partner_confirmed');
      const touched = x.brands.size;
      const k = { id: c.id, name: c.name, channel: c.channel, type: c.type, owner: c.owner, status: c.status, budget: c.budget, budgetSource: c.budgetSource, attempts: x.attempts, outbound: x.outbound, brandsTouched: touched, delivered: x.delivered, repliedBrands: x.replied.size, positiveBrands: x.positive.size, meetingBrands: x.meet.size, optOuts: x.optOut.size, qualified: qd, opps: os.length, openOpps: os.filter((o) => o.open).length, proposals: os.filter((o) => o.maxRank >= 3).length, confirmed: confirmed.length, lost: os.filter((o) => o.stage === 'lost' || o.stage === 'withdrawn').length, confirmedValue: confirmed.reduce((s, o) => s + o.confirmed, 0), openValue: os.filter((o) => o.open).reduce((s, o) => s + o.proposed, 0), staleOpen: os.filter((o) => o.stale).length };
      k.rates = { reply: pct(k.repliedBrands, touched), positive: pct(k.positiveBrands, touched), meeting: pct(k.meetingBrands, touched), qualified: pct(k.qualified, touched), oppPerBrand: pct(k.opps, touched), proposal: pct(k.proposals, touched), win: pct(k.confirmed, k.opps), confirmedPerBrand: pct(k.confirmed, touched) };
      k.costPerQualified = k.qualified && c.budget ? Math.round(c.budget / k.qualified) : null;
      k.costPerConfirmed = k.confirmed && c.budget ? Math.round(c.budget / k.confirmed) : null;
      k.lowVolume = touched < st.minVolume;
      return k;
    });
    const totTouched = uniq(Object.values(B).filter((b) => b.contacted).map((b) => b.id)).length;
    const totConfirmed = O.filter((o) => o.stage === 'partner_confirmed').length;
    const portfolioRate = totTouched ? totConfirmed / totTouched : 0;
    const totAttempts = camp.reduce((s, c) => s + c.attempts, 0);
    camp.forEach((k) => (k.verdict = verdict(k, portfolioRate, totAttempts, st)));

    // ---- funnel (brand level)
    const bl = Object.values(B);
    const confBrands = new Set(O.filter((o) => o.stage === 'partner_confirmed').map((o) => o.brand_id));
    const oppBrands = new Set(O.map((o) => o.brand_id));
    const propBrands = new Set(O.filter((o) => o.maxRank >= 3).map((o) => o.brand_id));
    const f = [
      ['Brands in research', bl.length],
      ['Contacted', bl.filter((b) => b.contacted).length],
      ['Replied', bl.filter((b) => b.replied).length],
      ['Meeting held', bl.filter((b) => b.meetingHeld).length],
      ['Qualified', bl.filter((b) => b.qual === 'qualified').length],
      ['Opportunity created', oppBrands.size],
      ['Proposal reached', propBrands.size],
      ['Partnership confirmed', confBrands.size],
    ];
    const funnel = f.map(([stage, n], i) => ({ stage, n, convFromPrev: i ? pct(n, f[i - 1][1]) : null, convFromTop: pct(n, f[0][1]) }));
    const bottleneck = findBottleneck(funnel);

    // ---- targets, pace, projection
    const confirmedValue = O.filter((o) => o.stage === 'partner_confirmed').reduce((s, o) => s + o.confirmed, 0);
    const cashConfirmedValue = O.filter((o) => o.stage === 'partner_confirmed' && o.support === 'cash').reduce((s, o) => s + o.confirmed, 0);
    const inKindValue = confirmedValue - cashConfirmedValue;
    const qualifiedN = f[4][1];
    const open = O.filter((o) => o.open);
    const expWins = open.reduce((s, o) => s + o.p, 0);
    const expCash = open.filter((o) => o.support === 'cash').reduce((s, o) => s + o.p * o.proposed, 0);
    const eventPassed = cutoff >= ev.event_starts_at;
    const dToEvent = eventPassed ? 0 : days(cutoff, ev.event_starts_at);
    const tg = target ? { version: target.target_version, effectiveAt: target.effective_at, qualified: target.qualified_brands_goal, confirmed: target.confirmed_partnerships_goal } : null;
    const tasks = overlay.tasks || [];
    const projection = {
      eventPassed, daysToEvent: dToEvent,
      confirmedNow: totConfirmed, expectedAdditionalWins: r1(expWins), projectedConfirmed: r1(totConfirmed + (eventPassed ? 0 : expWins)),
      confirmedValue, cashConfirmedValue, inKindValue,
      projectedConfirmedValue: Math.round(confirmedValue + (eventPassed ? 0 : open.reduce((s, o) => s + o.p * o.proposed, 0))),
      collectionRate: st.collectionRate,
      cashIfCollected: Math.round(cashConfirmedValue * st.collectionRate),
      projectedCash: Math.round((cashConfirmedValue + (eventPassed ? 0 : expCash)) * st.collectionRate),
      note: eventPassed ? 'Event date has passed at this as-of date, so open deals are not projected to close for this event.' : 'Projection = confirmed + sum over open deals of (stage win probability x proposed value). Stage probabilities are calibrated on the full 2025 history and are assumptions, not forecasts of fact.',
    };
    const progress = tg ? { qualified: { goal: tg.qualified, actual: qualifiedN, gap: tg.qualified - qualifiedN, pct: pct(qualifiedN, tg.qualified) }, confirmed: { goal: tg.confirmed, actual: totConfirmed, gap: tg.confirmed - totConfirmed, pct: pct(totConfirmed, tg.confirmed), projected: projection.projectedConfirmed } } : null;

    // ---- owners and industries
    const owners = {};
    const ow = (n) => (owners[n] = owners[n] || { owner: n, openOpps: 0, openValue: 0, stale: 0, confirmed: 0, confirmedValue: 0, tasksOpen: 0, tasksOverdue: 0 });
    O.forEach((o) => { const x = ow(o.owner); if (o.open) { x.openOpps++; x.openValue += o.proposed; if (o.stale) x.stale++; } if (o.stage === 'partner_confirmed') { x.confirmed++; x.confirmedValue += o.confirmed; } });
    tasks.forEach((t) => { if (t.owner && t.status !== 'done') { const x = ow(t.owner); x.tasksOpen++; if (t.due && t.due < asOf.slice(0, 10)) x.tasksOverdue++; } });
    const inds = {};
    bl.forEach((b) => { const x = (inds[b.industry] = inds[b.industry] || { industry: b.industry, brands: 0, contacted: 0, replied: 0, qualified: 0, confirmed: 0 }); x.brands++; if (b.contacted) x.contacted++; if (b.replied) x.replied++; if (b.qual === 'qualified') x.qualified++; if (confBrands.has(b.id)) x.confirmed++; });

    // ---- activations
    const act = D.activations.filter((a) => a.linked_at <= cutoff).map((a) => ({ brand: (B[a.brand_id] || {}).name || a.brand_name, opportunity: a.opportunity_name, attendeeCampaign: a.attendee_campaign_name, linkedAt: a.linked_at }));

    const S = {
      asOf: asOf.slice(0, 10), cutoff, event: { name: ev.event_name, starts: ev.event_starts_at, ends: ev.event_ends_at, currency: ev.currency }, target: tg, progress, funnel, bottleneck, campaigns: camp, opportunities: O, brands: bl.map((b) => Object.assign({}, b, { channels: Array.from(b.channels) })), owners: Object.values(owners), industries: Object.values(inds), projection, activations: act, settings: st,
      totals: { brandsInResearch: bl.length, brandsContacted: f[1][1], outreachAttempts: totAttempts, outboundAttempts: camp.reduce((s, c) => s + c.outbound, 0), repliedBrands: f[2][1], positiveBrands: bl.filter((b) => b.positive).length, meetingBrands: f[3][1], qualified: qualifiedN, opportunities: O.length, openOpps: open.length, openValue: open.reduce((s, o) => s + o.proposed, 0), confirmed: totConfirmed, confirmedValue, lost: O.filter((o) => o.stage === 'lost' || o.stage === 'withdrawn').length, staleOpen: open.filter((o) => o.stale).length },
      dataNotes: { duplicateRowsRemoved: dups, rowsAfterAsOfExcluded: { interactions: I0.rows.length - I.length }, definitions: DEFS },
      tasks,
    };
    S.insights = insights(S);
    return S;
  }

  const DEFS = {
    attempt: 'An outreach attempt is a root interaction (outreach_sent, introduction_received or web_inbound). Deliveries, replies and meetings follow a root. Repeat outreach to a brand is a new attempt but not a new brand.',
    brandsContacted: 'Distinct brands with at least one attempt.',
    replied: 'Distinct brands with a reply event of any classification. A reply is not qualification.',
    qualified: 'Brands whose latest qualification version at the as-of date is "qualified". Versions are not summed.',
    confirmed: 'Opportunities whose latest stage at the as-of date is partner_confirmed. Confirmed value is a reported amount, not cash received.',
    attribution: 'Campaign attribution is observational: opportunities use their recorded originating campaign, qualification uses the campaign on the latest qualification version.',
    funnel: 'Funnel stages are brand-level counts of overlapping populations at the as-of date, not a strict nested cohort.',
  };

  function verdict(k, portfolioRate, totAttempts, st) {
    const effort = totAttempts ? k.attempts / totAttempts : 0;
    let label, action, reason;
    if (k.status === 'paused' || k.status === 'stopped') {
      return { label: k.status === 'paused' ? 'Paused' : 'Stopped', action: 'none', reason: 'Set to ' + k.status + ' by the team.' };
    }
    if (k.confirmed === 0 && k.attempts >= 40) {
      label = 'Stop or rework'; action = 'stop';
      reason = k.brandsTouched + ' brands and ' + k.attempts + ' attempts (' + r1(effort * 100) + '% of all effort) produced ' + k.opps + ' opportunities and 0 confirmed partnerships' + (k.proposals ? ' (' + k.proposals + ' reached proposal)' : '') + '.';
    } else if (k.confirmed === 0) {
      label = 'Watch'; action = 'watch';
      reason = k.lowVolume ? 'Only ' + k.brandsTouched + ' brands touched, below the ' + st.minVolume + ' needed for a confident read; 0 confirmed so far.' : k.brandsTouched + ' brands touched, 0 confirmed.';
    } else if (k.rates.confirmedPerBrand >= 1.5 * 100 * portfolioRate && !k.lowVolume) {
      label = 'Scale'; action = 'scale';
      reason = k.confirmed + ' confirmed from ' + k.brandsTouched + ' brands (' + k.rates.confirmedPerBrand + '% vs portfolio ' + r1(portfolioRate * 100) + '%).';
    } else if (k.rates.confirmedPerBrand >= 1.5 * 100 * portfolioRate) {
      label = 'Promising, small sample'; action = 'scale_carefully';
      reason = k.confirmed + ' confirmed from only ' + k.brandsTouched + ' brands (' + k.rates.confirmedPerBrand + '% vs portfolio ' + r1(portfolioRate * 100) + '%). Volume is below ' + st.minVolume + ', so the rate is uncertain.';
    } else if (k.rates.confirmedPerBrand < 0.5 * 100 * portfolioRate) {
      label = 'Underperforming'; action = 'fix';
      reason = k.confirmed + ' confirmed from ' + k.brandsTouched + ' brands (' + k.rates.confirmedPerBrand + '%), well below the portfolio rate of ' + r1(portfolioRate * 100) + '% on ' + r1(effort * 100) + '% of effort.';
    } else {
      label = 'Maintain'; action = 'maintain';
      reason = k.confirmed + ' confirmed from ' + k.brandsTouched + ' brands (' + k.rates.confirmedPerBrand + '%), near the portfolio rate of ' + r1(portfolioRate * 100) + '%.';
    }
    return { label, action, reason };
  }

  function findBottleneck(funnel) {
    let worstRate = null, biggestDrop = null;
    for (let i = 1; i < funnel.length; i++) {
      const prev = funnel[i - 1], cur = funnel[i];
      const row = { from: prev.stage, to: cur.stage, fromN: prev.n, toN: cur.n, conv: cur.convFromPrev, lost: prev.n - cur.n };
      if (i >= 2 && (!worstRate || row.conv < worstRate.conv)) worstRate = row;
      if (!biggestDrop || row.lost > biggestDrop.lost) biggestDrop = row;
    }
    return { weakestStep: worstRate, biggestDrop };
  }

  function insights(S) {
    const out = [];
    const T = S.totals;
    const cold = S.campaigns.filter((c) => c.type === 'cold'), warm = S.campaigns.filter((c) => c.type === 'warm');
    const sum = (a, k) => a.reduce((s, x) => s + x[k], 0);
    const coldAtt = sum(cold, 'attempts'), warmAtt = sum(warm, 'attempts');
    if (coldAtt + warmAtt) {
      out.push({ id: 'warm_vs_cold', level: warm.length && sum(warm, 'confirmed') > sum(cold, 'confirmed') ? 'warn' : 'info', title: 'Warm vs cold channels', text: 'Warm (intros, referrals, inbound) took ' + warmAtt + ' attempts (' + pct(warmAtt, coldAtt + warmAtt) + '% of effort) and produced ' + sum(warm, 'confirmed') + ' confirmed partnerships. Cold (email, LinkedIn) took ' + coldAtt + ' attempts and produced ' + sum(cold, 'confirmed') + '.', evidence: 'campaigns.attempts, campaigns.confirmed' });
    }
    const stop = S.campaigns.filter((c) => c.verdict.action === 'stop');
    stop.forEach((c) => out.push({ id: 'stop_' + c.id, level: 'bad', title: c.name + ': ' + c.verdict.label, text: c.verdict.reason, evidence: 'campaigns[' + c.id + ']' }));
    const sc = S.campaigns.filter((c) => c.verdict.action === 'scale' || c.verdict.action === 'scale_carefully');
    sc.forEach((c) => out.push({ id: 'scale_' + c.id, level: 'good', title: c.name + ': ' + c.verdict.label, text: c.verdict.reason, evidence: 'campaigns[' + c.id + ']' }));
    if (S.progress) {
      const p = S.progress;
      out.push({ id: 'targets', level: p.confirmed.gap > 0 ? 'warn' : 'good', title: 'Targets (' + S.target.version + ')', text: 'Qualified brands ' + p.qualified.actual + ' vs goal ' + p.qualified.goal + '; confirmed partnerships ' + p.confirmed.actual + ' vs goal ' + p.confirmed.goal + (p.confirmed.gap > 0 ? ' (gap ' + p.confirmed.gap + ', projected ' + p.confirmed.projected + ').' : ' (goal met).'), evidence: 'targets, funnel' });
    }
    if (T.staleOpen) {
      const v = S.opportunities.filter((o) => o.stale).reduce((s, o) => s + o.proposed, 0);
      const post = S.projection.eventPassed ? ' The event has already happened, so these did not close for it.' : '';
      out.push({ id: 'stale', level: 'warn', title: 'Stale open deals', text: T.staleOpen + ' of ' + T.openOpps + ' open opportunities have sat in the same stage for more than ' + S.settings.staleDays + ' days, holding INR ' + v.toLocaleString('en-IN') + ' proposed value.' + post, evidence: 'opportunities.ageDays' });
    }
    const b = S.bottleneck.weakestStep;
    if (b) out.push({ id: 'bottleneck', level: 'warn', title: 'Weakest funnel step', text: b.from + ' to ' + b.to + ' converts at ' + b.conv + '% (' + b.toN + ' of ' + b.fromN + ').', evidence: 'funnel' });
    out.push({ id: 'caveat', level: 'info', title: 'Evidence limits', text: 'Confirmed value is reported, not cash received. Campaign attribution is observational. Spend figures are assumptions, not source data.', evidence: 'dataNotes' });
    return out;
  }

  // ---- lightweight weekly series for charts
  function series(base, overlay, asOf) {
    const out = [];
    const start = '2025-01-19';
    const end = asOf.slice(0, 10);
    const d0 = new Date(start + 'T00:00:00Z');
    const pts = [];
    for (let d = new Date(d0); ; d = new Date(d.getTime() + 7 * 86400000)) {
      const s = d.toISOString().slice(0, 10);
      if (s >= end) break;
      pts.push(s);
    }
    pts.push(end);
    for (const date of pts) {
      const S = snapshot(base, Object.assign({}, overlay, { tasks: [] }), date);
      out.push({ date, attempts: S.totals.outreachAttempts, replied: S.totals.repliedBrands, qualified: S.totals.qualified, confirmed: S.totals.confirmed, confirmedValue: S.totals.confirmedValue, target: S.target ? S.target.confirmed : null, qualifiedTarget: S.target ? S.target.qualified : null });
    }
    return out;
  }

  // ---- generic query over resolved tables (used by the copilot)
  function tables(S) {
    return {
      brands: S.brands.map((b) => ({ brand_id: b.id, brand: b.name, industry: b.industry, owner: b.owner, qualification: b.qual, contacted: b.contacted, outreach_attempts: b.attempts, replied: b.replied, positive_reply: b.positive, meeting_held: b.meetingHeld, opted_out: b.optOut, qualifying_campaign: b.qualCampaign, opportunities: b.opps.length })),
      opportunities: S.opportunities.map((o) => ({ opportunity_id: o.id, opportunity: o.name, brand: o.brand, brand_id: o.brand_id, campaign_id: o.campaign, campaign: o.campaignName, support_type: o.support, stage: o.stage, proposed_value_inr: o.proposed, confirmed_value_inr: o.confirmed, owner: o.owner, days_in_stage: o.ageDays, open: o.open, stale: o.stale, win_probability: o.p })),
      campaigns: S.campaigns.map((c) => ({ campaign_id: c.id, campaign: c.name, channel: c.channel, type: c.type, owner: c.owner, status: c.status, budget_inr_assumed: c.budget, attempts: c.attempts, brands_touched: c.brandsTouched, replied_brands: c.repliedBrands, positive_brands: c.positiveBrands, meeting_brands: c.meetingBrands, qualified_brands: c.qualified, opportunities: c.opps, proposals: c.proposals, confirmed: c.confirmed, confirmed_value_inr: c.confirmedValue, open_value_inr: c.openValue, verdict: c.verdict.label })),
      tasks: (S.tasks || []).map((t) => ({ task_id: t.id, title: t.title, owner: t.owner, due: t.due, status: t.status, priority: t.priority, campaign_id: t.campaign_id, source: t.source })),
    };
  }
  function query(S, spec) {
    const T = tables(S);
    const rows0 = T[spec.table];
    if (!rows0) return { error: 'Unknown table "' + spec.table + '". Tables: ' + Object.keys(T).join(', ') };
    const cols = rows0.length ? Object.keys(rows0[0]) : [];
    const bad = [];
    const ops = { '=': (a, b) => a == b, '!=': (a, b) => a != b, '>': (a, b) => a > b, '>=': (a, b) => a >= b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, contains: (a, b) => String(a).toLowerCase().includes(String(b).toLowerCase()), in: (a, b) => (Array.isArray(b) ? b : [b]).map(String).includes(String(a)) };
    let rows = rows0;
    for (const f of spec.filters || []) {
      if (!cols.includes(f.field)) bad.push(f.field);
      const fn = ops[f.op || '='];
      if (!fn) return { error: 'Unknown operator ' + f.op };
      rows = rows.filter((r) => fn(r[f.field], f.value));
    }
    for (const g of spec.group_by || []) if (!cols.includes(g)) bad.push(g);
    for (const m of spec.metrics || []) if (m.field && !cols.includes(m.field)) bad.push(m.field);
    if (bad.length) return { error: 'Unknown column(s): ' + uniq(bad).join(', ') + '. Columns of ' + spec.table + ': ' + cols.join(', ') };
    const metrics = spec.metrics && spec.metrics.length ? spec.metrics : [{ agg: 'count' }];
    const agg = (rs, m) => {
      const vals = m.field ? rs.map((r) => r[m.field]) : rs;
      switch (m.agg) {
        case 'count': return rs.length;
        case 'count_distinct': return uniq(vals).length;
        case 'sum': return vals.reduce((s, v) => s + (Number(v) || 0), 0);
        case 'avg': return vals.length ? r2(vals.reduce((s, v) => s + (Number(v) || 0), 0) / vals.length) : null;
        case 'min': return vals.length ? Math.min(...vals.map(Number)) : null;
        case 'max': return vals.length ? Math.max(...vals.map(Number)) : null;
        default: return null;
      }
    };
    const label = (m) => m.agg + (m.field ? '_' + m.field : '');
    let out;
    if (spec.group_by && spec.group_by.length) {
      const g = new Map();
      rows.forEach((r) => { const k = spec.group_by.map((c) => r[c]).join(' | '); if (!g.has(k)) g.set(k, []); g.get(k).push(r); });
      out = Array.from(g.entries()).map(([k, rs]) => { const o = {}; spec.group_by.forEach((c) => (o[c] = rs[0][c])); metrics.forEach((m) => (o[label(m)] = agg(rs, m))); return o; });
    } else if (spec.metrics && spec.metrics.length) {
      const o = {}; metrics.forEach((m) => (o[label(m)] = agg(rows, m))); out = [o];
    } else out = rows;
    if (spec.sort_by) { const d = spec.sort_dir === 'asc' ? 1 : -1; out = out.slice().sort((a, b) => (a[spec.sort_by] > b[spec.sort_by] ? d : a[spec.sort_by] < b[spec.sort_by] ? -d : 0)); }
    const total = out.length;
    out = out.slice(0, Math.min(spec.limit || 25, 100));
    return { as_of: S.asOf, table: spec.table, matched_rows: rows.length, returned: out.length, truncated: total > out.length, rows: out };
  }

  function calc(expr) {
    const e = String(expr).replace(/,/g, '').replace(/\^/g, '**').replace(/(\d+(?:\.\d+)?)\s*%/g, '($1/100)');
    if (!/^[0-9+\-*/().\s*eE]+$/.test(e)) return { error: 'Only numbers and + - * / ( ) % ^ are allowed.' };
    try {
      const v = Function('"use strict";return (' + e + ')')();
      if (typeof v !== 'number' || !isFinite(v)) return { error: 'Not a finite number (check for division by zero).' };
      return { expression: expr, result: Math.round(v * 1e6) / 1e6 };
    } catch (err) { return { error: 'Could not evaluate expression.' }; }
  }

  function dataAvailability() {
    return {
      has: ['Brands, contacts, six sponsor acquisition campaigns', 'Outreach, delivery, replies, meetings and opt-outs (15 Jan to 13 Apr 2025)', 'Brand qualification history and opportunity stage history with proposed and confirmed values', 'Two dated target versions (launch plan, revised plan)', 'Three sponsor-to-attendee-campaign activation links (association only)', 'Management data entered in this app: tasks, campaign status and budgets, stage edits'],
      missing: ['Cash actually received or invoice and payment dates (confirmed value is a reported amount, not bank receipt)', 'Actual marketing or sales spend (budgets in the app are assumptions)', 'Attendee counts or any proof that a sponsor caused incremental visitors', 'Why a brand declined (no reason codes on lost deals)', 'Competitor, market-size or sponsor-budget benchmarks', 'Anything after 20 Apr 2025 or for another festival edition'],
    };
  }

  return { STAGES, RANK, TERMINAL, DEFAULTS, snapshot, series, query, calc, tables, calibrate, dataAvailability, eod, days };
});
