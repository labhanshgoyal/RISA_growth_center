/* Copilot: tool schemas, tool execution against the live snapshot, and an offline rule-based analyst. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.Copilot = factory(root.Engine);
})(typeof self !== 'undefined' ? self : this, function (E) {
  const inr = (n) => 'INR ' + Math.round(n).toLocaleString('en-IN');
  const lakh = (n) => 'INR ' + (n / 100000).toFixed(2) + 'L';
  const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

  const TOOLS = [
    { name: 'get_overview', description: 'Current headline metrics at the as-of date: totals, funnel with step conversions, targets versus actual, projection, bottleneck, owner load, and rule-based insights. Start here for general questions.', input_schema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'get_campaigns', description: 'Per-campaign KPIs (attempts, brands touched, replies, meetings, qualified, opportunities, proposals, confirmed, values, rates, assumed budget and cost per outcome) and a rule-based verdict (scale, maintain, watch, stop or rework). Pass campaign_id for one campaign.', input_schema: { type: 'object', properties: { campaign_id: { type: 'string', description: 'SC01 to SC06, optional' } }, additionalProperties: false } },
    { name: 'query_data', description: 'Filter, group and aggregate the resolved tables (latest versions, duplicates removed, as-of applied). Tables: brands, opportunities, campaigns, tasks. Use for any question the other tools do not answer directly. Returns an error with valid column names if a field is wrong.', input_schema: { type: 'object', properties: { table: { type: 'string', enum: ['brands', 'opportunities', 'campaigns', 'tasks'] }, filters: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, op: { type: 'string', enum: ['=', '!=', '>', '>=', '<', '<=', 'contains', 'in'] }, value: {} }, required: ['field', 'value'] } }, group_by: { type: 'array', items: { type: 'string' } }, metrics: { type: 'array', items: { type: 'object', properties: { agg: { type: 'string', enum: ['count', 'count_distinct', 'sum', 'avg', 'min', 'max'] }, field: { type: 'string' } }, required: ['agg'] } }, sort_by: { type: 'string' }, sort_dir: { type: 'string', enum: ['asc', 'desc'] }, limit: { type: 'integer' } }, required: ['table'], additionalProperties: false } },
    { name: 'calculate', description: 'Evaluate an arithmetic expression exactly (+ - * / parentheses, % and ^). Use for every calculation, never compute in your head.', input_schema: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'], additionalProperties: false } },
    { name: 'simulate_confirm', description: 'What-if: mark a set of open opportunities as partner_confirmed (all open deals in a stage, or specific opportunity ids) at their proposed value, and return the changed totals versus goal. Does not change saved data.', input_schema: { type: 'object', properties: { stage: { type: 'string', enum: ['prospecting', 'contacted', 'proposal_sent', 'negotiating'] }, opportunity_ids: { type: 'array', items: { type: 'string' } }, share: { type: 'number', description: 'Fraction of the selected deals assumed to close, 0 to 1. Default 1.' } }, additionalProperties: false } },
    { name: 'data_availability', description: 'What the dataset can and cannot answer. Call this before answering anything about cash received, actual spend, attendee impact, reasons for loss, benchmarks or dates outside the data.', input_schema: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'propose_task', description: 'Draft a trackable task for the team. This does NOT save it: the user sees a card and must confirm. Use only when the user wants an action created or has agreed to one.', input_schema: { type: 'object', properties: { title: { type: 'string' }, owner: { type: 'string', description: 'A team member name from the data, e.g. Riya Kapoor' }, due: { type: 'string', description: 'YYYY-MM-DD. Default one week after the as-of date.' }, priority: { type: 'string', enum: ['high', 'medium', 'low'] }, campaign_id: { type: 'string' }, opportunity_id: { type: 'string' }, rationale: { type: 'string', description: 'One sentence of evidence from the data.' } }, required: ['title', 'owner'], additionalProperties: false } },
  ];

  function owners(S) {
    return uniq([].concat(S.campaigns.map((c) => c.owner), S.opportunities.map((o) => o.owner), S.brands.map((b) => b.owner)).filter(Boolean));
  }
  function uniq(a) { return Array.from(new Set(a)); }

  function trimOverview(S) {
    return { as_of: S.asOf, event: S.event, target: S.target, progress: S.progress, totals: S.totals, funnel: S.funnel, weakest_step: S.bottleneck.weakestStep, biggest_drop: S.bottleneck.biggestDrop, projection: S.projection, owners: S.owners, industries: S.industries, insights: S.insights, data_notes: { duplicate_rows_removed: S.dataNotes.duplicateRowsRemoved, definitions: S.dataNotes.definitions }, activations: S.activations, stage_probabilities_assumed: S.settings.stageProb };
  }
  function trimCampaign(c) {
    return { id: c.id, name: c.name, channel: c.channel, type: c.type, owner: c.owner, status: c.status, budget_inr: c.budget, budget_source: c.budgetSource, attempts: c.attempts, brands_touched: c.brandsTouched, replied_brands: c.repliedBrands, positive_reply_brands: c.positiveBrands, meeting_brands: c.meetingBrands, qualified_brands: c.qualified, opportunities: c.opps, open_opportunities: c.openOpps, proposals_reached: c.proposals, confirmed: c.confirmed, lost_or_withdrawn: c.lost, confirmed_value_inr: c.confirmedValue, open_value_inr: c.openValue, stale_open: c.staleOpen, rates_pct: c.rates, cost_per_qualified_inr: c.costPerQualified, cost_per_confirmed_inr: c.costPerConfirmed, low_volume: c.lowVolume, verdict: c.verdict };
  }

  function simulate(base, overlay, S, input) {
    let sel = S.opportunities.filter((o) => o.open);
    if (input.opportunity_ids && input.opportunity_ids.length) sel = sel.filter((o) => input.opportunity_ids.includes(o.id));
    else if (input.stage) sel = sel.filter((o) => o.stage === input.stage);
    else return { error: 'Give a stage or opportunity_ids.' };
    if (!sel.length) return { error: 'No open opportunities match.' };
    const share = input.share == null ? 1 : Math.max(0, Math.min(1, input.share));
    const n = Math.round(sel.length * share);
    const pick = sel.slice().sort((a, b) => b.proposed - a.proposed).slice(0, n);
    const rows = pick.map((o, i) => ({ history_id: 'SIM' + i, opportunity_id: o.id, brand_id: o.brand_id, stage: 'partner_confirmed', proposed_value_inr: o.proposed, confirmed_value_inr: o.proposed, owner_name: o.owner, owner_id: o.ownerId, effective_at: S.cutoff, _seq: 9999 + i }));
    const ov = Object.assign({}, overlay, { oppHistory: (overlay.oppHistory || []).concat(rows) });
    const S2 = E.snapshot(base, ov, S.asOf);
    return { assumption: n + ' of ' + sel.length + ' selected open deals confirm at proposed value (largest first). Not saved.', before: { confirmed: S.totals.confirmed, confirmed_value_inr: S.totals.confirmedValue, goal: S.target && S.target.confirmed }, after: { confirmed: S2.totals.confirmed, confirmed_value_inr: S2.totals.confirmedValue, gap_to_goal: S2.progress ? S2.progress.confirmed.gap : null }, deals: pick.map((o) => ({ id: o.id, brand: o.brand, stage: o.stage, value_inr: o.proposed })) };
  }

  function execTool(name, input, ctx) {
    const { S, base, overlay } = ctx;
    input = input || {};
    switch (name) {
      case 'get_overview': return trimOverview(S);
      case 'get_campaigns': {
        if (input.campaign_id) { const c = S.campaigns.find((x) => x.id === String(input.campaign_id).toUpperCase()); return c ? trimCampaign(c) : { error: 'Unknown campaign. Valid: ' + S.campaigns.map((x) => x.id + ' ' + x.name).join('; ') }; }
        return { as_of: S.asOf, note: 'Budgets are assumptions unless budget_source says user-entered. Attribution is observational.', campaigns: S.campaigns.map(trimCampaign) };
      }
      case 'query_data': return E.query(S, input);
      case 'calculate': return E.calc(input.expression);
      case 'simulate_confirm': return simulate(base, overlay || {}, S, input);
      case 'data_availability': return E.dataAvailability();
      case 'propose_task': {
        if (!input.title) return { error: 'title required' };
        const known = owners(S);
        const owner = known.find((o) => o.toLowerCase() === String(input.owner || '').toLowerCase());
        if (!owner) return { error: 'Unknown owner "' + input.owner + '". Valid owners: ' + known.join(', ') };
        if (input.campaign_id && !S.campaigns.find((c) => c.id === input.campaign_id)) return { error: 'Unknown campaign_id' };
        if (input.opportunity_id && !S.opportunities.find((o) => o.id === input.opportunity_id)) return { error: 'Unknown opportunity_id' };
        const due = /^\d{4}-\d{2}-\d{2}$/.test(input.due || '') ? input.due : addDays(S.asOf, 7);
        const proposal = { title: String(input.title).slice(0, 140), owner, due, priority: input.priority || 'medium', campaign_id: input.campaign_id || null, opportunity_id: input.opportunity_id || null, rationale: input.rationale || '' };
        ctx.proposals = ctx.proposals || [];
        ctx.proposals.push(proposal);
        return { status: 'awaiting_user_confirmation', note: 'Shown to the user as a card. It is saved only if they click Confirm.', proposal };
      }
      default: return { error: 'Unknown tool ' + name };
    }
  }

  const SYSTEM = `You are the Growth Analyst inside the sponsorship Growth Center for CampusFest 2025 (a fictional college festival). You help the team measure, diagnose and decide, using ONLY this app's data through your tools.

Rules:
1. Every number must come from a tool result. Do all arithmetic with the calculate tool. Never use outside knowledge about brands, markets or benchmarks as if it were data.
2. Separate evidence from assumption. Evidence = what the tools return. Assumptions = budgets, stage win probabilities, collection rate, and anything you infer. Label them.
3. Respect the data model: dedupe is already done; the as-of date is applied; a reply is not qualification; confirmed value is a reported amount, not cash received; campaign attribution is observational; sponsor activations show association, not causal uplift.
4. If the data cannot answer (cash actually received, real spend, attendee impact, reasons for losing a deal, anything outside 15 Jan to 20 Apr 2025, other events), call data_availability if unsure, then say plainly it cannot be answered, say what is missing, and offer the closest answerable question. Never guess.
5. Flag small samples (a campaign with fewer than 15 brands) and avoid strong claims from them.
6. Recommend actions as scale, fix or stop with the numbers behind each. When the user wants an action tracked, call propose_task. It only drafts a card; tell the user to confirm it. Never say a task is saved.
7. Answer follow-ups using the conversation. Keep replies short: lead with the answer, then 2 to 5 supporting lines. Use INR with lakh formatting for money (1 lakh = 100,000). No emojis.`;

  // ---------------- offline analyst ----------------
  const UNSUPPORTED = [
    [/(cash|money|payment|paid|received|collected|invoice|bank|receipt)/i, 'cash actually received', 'The data has reported confirmed values only (a stated amount, not bank receipt) and no payment dates, so cash collected cannot be answered. I can give confirmed value and a projection that applies your collection-rate assumption.'],
    [/(attendee|footfall|visitor|turnout|ticket)/i, 'attendee impact', 'This dataset covers sponsor acquisition only. It has 3 sponsor-to-attendee-campaign links and the source says they show association, not incremental visitors.'],
    [/(actual|real)\s*(spend|cost)|spent|\bspend\b|\broi\b|return on/i, 'actual spend', 'There is no spend data in the source. The budgets in this app are editable assumptions, so true ROI cannot be computed. I can show cost per outcome using those assumed budgets.'],
    [/(why|reason).*(lost|declin|reject|withdr|not interested)|(lost|declin).*(why|reason)/i, 'loss reasons', 'Lost and withdrawn deals carry no reason codes, so the cause cannot be established from this data.'],
    [/(competitor|market share|industry average|benchmark|2026|next year|next festival)/i, 'outside data', 'That needs data outside this dataset (competitors, benchmarks or later periods), so I cannot answer it from evidence.'],
  ];
  const CAMP_ALIASES = { SC01: ['sc01', 'discovery', 'email', 'cold email'], SC02: ['sc02', 'warm partner', 'warm intro', 'introductions'], SC03: ['sc03', 'linkedin'], SC04: ['sc04', 'interest form', 'inbound', 'web form'], SC05: ['sc05', 'creator', 'referral'], SC06: ['sc06', 'revival', 'past conversation'] };
  const findCamp = (t) => { const l = t.toLowerCase(); for (const [id, al] of Object.entries(CAMP_ALIASES)) if (al.some((a) => l.includes(a))) return id; return null; };
  const camp = (S, id) => S.campaigns.find((c) => c.id === id);
  const line = (c) => c.name + ' (' + c.id + '): ' + c.brandsTouched + ' brands, ' + c.repliedBrands + ' replied, ' + c.meetingBrands + ' met, ' + c.qualified + ' qualified, ' + c.opps + ' opps, ' + c.proposals + ' proposals, ' + c.confirmed + ' confirmed (' + lakh(c.confirmedValue) + ')';

  function local(S, text, state, ctxExtra) {
    state = state || {};
    const t = text.trim(), l = t.toLowerCase();
    const R = (reply, extra) => Object.assign({ reply, state, tools: [] }, extra || {});
    const ctx = Object.assign({ S }, ctxExtra || {});
    const use = (n, i) => { const out = execTool(n, i, ctx); (R.tools = R.tools || []).push(n); return out; };

    // math
    const m = l.match(/(?:calculate|compute|what is|what's|how much is)?\s*([\d.,]+\s*%?\s*(?:of|x|\*|\+|-|\/|times|plus|minus|divided by)\s*[\d.,%()+\-*/\s]+)/);
    if (m && /\d/.test(m[1]) && /(calculate|compute|what is|what's|how much|%|\bof\b)/.test(l) && !/\bbrands?\b|campaign/.test(l)) {
      let e = m[1].replace(/\btimes\b|\bx\b/g, '*').replace(/\bplus\b/g, '+').replace(/\bminus\b/g, '-').replace(/divided by/g, '/').replace(/(\d[\d.,]*%?)\s*of\s*/g, '$1 * ');
      const r = E.calc(e);
      if (!r.error) return { reply: e.trim() + ' = ' + r.result.toLocaleString('en-IN'), state, tools: ['calculate'] };
    }
    // pending confirmation
    if (state.pending && /^(yes|confirm|ok|okay|do it|create it|go ahead|sure)\b/.test(l)) return { reply: 'Confirm the task card below to save it.', state, tools: [], proposals: state.pending };
    // follow-up campaign context
    let cid = findCamp(t);
    const followUp = /^(and|what about|how about|why|how come)\b|\bit\b|\bthat one\b|\bthis one\b/.test(l) && !cid;
    if (!cid && followUp && state.campaign) cid = state.campaign;

    // create task
    if (/(create|add|make|log|draft|raise).{0,25}(task|action|todo|to-do|follow.?up)/.test(l) || /\bremind\b/.test(l)) {
      const c = cid ? camp(S, cid) : null;
      const pipeLike = !c && /(negotiat|stale|open deal|proposal|pipeline)/.test(l);
      const target = c || (pipeLike ? null : S.campaigns.find((x) => x.verdict.action === 'stop'));
      const ownerNm = (owners(S).find((o) => l.includes(o.toLowerCase().split(' ')[0])) || (target && target.owner) || owners(S)[0]);
      const titleMatch = t.match(/(?:to|for|:)\s+(.{8,120})$/i);
      const title = titleMatch && !/task|action/i.test(titleMatch[1].slice(0, 6)) ? titleMatch[1].replace(/[.]$/, '').replace(/^[A-Z][a-z]+ to /, '').replace(/^./, (ch) => ch.toUpperCase()) : target ? 'Review ' + target.name + ' and decide to rework or stop' : 'Review pipeline';
      const out = use('propose_task', { title, owner: ownerNm, campaign_id: target ? target.id : undefined, priority: 'high', rationale: target ? target.verdict.reason : pipeLike ? S.totals.openOpps + ' open deals worth ' + lakh(S.totals.openValue) + ', ' + S.totals.staleOpen + ' stale over ' + S.settings.staleDays + ' days.' : 'Requested by user.' });
      if (out.error) return R(out.error);
      state.pending = ctx.proposals;
      return R('I drafted this task but have not saved it. Review the card and click Confirm.', { proposals: ctx.proposals, state });
    }

    // unsupported
    for (const [re, topic, msg] of UNSUPPORTED) if (re.test(t)) {
      use('data_availability', {});
      if (topic === 'actual spend' && /cost per|assumed|budget/.test(l)) break;
      return R('The data cannot answer this (' + topic + '). ' + msg);
    }

    // simulate
    if (/(what if|if (all|the)|suppose|scenario|assume)/.test(l) && /(negotiat|proposal|open|close|win)/.test(l)) {
      const stage = /negotiat/.test(l) ? 'negotiating' : /proposal/.test(l) ? 'proposal_sent' : 'negotiating';
      const sh = l.match(/(\d+)\s*%/);
      const out = use('simulate_confirm', { stage, share: sh ? Number(sh[1]) / 100 : 1 });
      if (out.error) return R(out.error);
      return R('What-if (not saved): ' + out.assumption + '\nConfirmed partnerships go from ' + out.before.confirmed + ' to ' + out.after.confirmed + ' (goal ' + out.before.goal + (out.after.gap_to_goal > 0 ? ', gap ' + out.after.gap_to_goal : ', goal exceeded by ' + Math.abs(out.after.gap_to_goal)) + '). Confirmed value goes from ' + lakh(out.before.confirmed_value_inr) + ' to ' + lakh(out.after.confirmed_value_inr) + '.\nAssumption: these deals close at their proposed value. The historical win rate for negotiating deals is ' + Math.round(S.settings.stageProb.negotiating * 100) + '%, so full closure is optimistic.');
    }

    // single campaign
    if (cid) {
      const c = camp(S, cid); state.campaign = cid;
      use('get_campaigns', { campaign_id: cid });
      if (/budget|cost/.test(l)) return R(c.name + ': assumed budget ' + inr(c.budget) + ' (assumption, not spend data). Cost per qualified brand ' + (c.costPerQualified ? inr(c.costPerQualified) : 'n/a') + ', cost per confirmed partnership ' + (c.costPerConfirmed ? inr(c.costPerConfirmed) : 'n/a (none confirmed)') + '.', { state });
      if (/why|reason|explain|diagnos|wrong|problem/.test(l)) {
        const rt = c.rates;
        return R(c.name + ' verdict: ' + c.verdict.label + '. ' + c.verdict.reason + '\nFunnel: ' + c.brandsTouched + ' brands, reply ' + rt.reply + '%, meeting ' + rt.meeting + '%, qualified ' + rt.qualified + '%, opportunities ' + c.opps + ', proposals ' + c.proposals + ', win rate on opportunities ' + (rt.win == null ? 'n/a' : rt.win + '%') + '.\nEvidence: the data shows where it stalls (' + (c.proposals && !c.confirmed ? 'proposals did not convert' : c.opps ? 'opportunities did not progress' : 'few opportunities') + ') but not why buyers declined; no loss reasons are recorded, so the cause is an assumption to test.', { state });
      }
      return R(line(c) + '.\nVerdict: ' + c.verdict.label + '. ' + c.verdict.reason, { state });
    }

    if (/compare|versus|\bvs\b|each campaign|all campaigns|per campaign|by campaign|campaign performance|channel/.test(l)) {
      use('get_campaigns', {});
      const rows = S.campaigns.slice().sort((a, b) => b.confirmed - a.confirmed).map((c) => '- ' + line(c) + ' -> ' + c.verdict.label);
      return R('Campaigns ranked by confirmed partnerships (as of ' + S.asOf + '):\n' + rows.join('\n') + '\nAttribution is observational.');
    }
    if (/(stop|cut|kill|pause|underperform|worst|weak)/.test(l) && /(campaign|channel|what|which|should)/.test(l)) {
      const bad = S.campaigns.filter((c) => c.verdict.action === 'stop' || c.verdict.action === 'fix');
      use('get_campaigns', {});
      return R(bad.length ? 'Stop, rework or fix:\n' + bad.map((c) => '- ' + c.name + ': ' + c.verdict.reason).join('\n') + '\nCaveat: attribution is observational and loss reasons are not recorded, so this says where effort did not convert, not why.' : 'No campaign meets the stop rule (0 confirmed after 40+ attempts) at this date.');
    }
    if (/(scale|double down|best|top|invest|prioriti|focus|recommend|what should)/.test(l)) {
      const good = S.campaigns.filter((c) => /scale/.test(c.verdict.action)), bad = S.campaigns.filter((c) => c.verdict.action === 'stop');
      use('get_overview', {});
      return R('Recommendation from the data:\n' + (good.length ? 'Scale: ' + good.map((c) => c.name + ' (' + c.confirmed + ' confirmed from ' + c.brandsTouched + ' brands' + (c.lowVolume ? ', small sample' : '') + ')').join('; ') + '.\n' : '') + (bad.length ? 'Fix or stop: ' + bad.map((c) => c.name + ' (' + c.attempts + ' attempts, 0 confirmed)').join('; ') + '.\n' : '') + 'Also: ' + S.totals.staleOpen + ' of ' + S.totals.openOpps + ' open deals are stale (over ' + S.settings.staleDays + ' days in stage). Say "create a task" and I will draft one for confirmation.');
    }
    if (/(bottleneck|funnel|drop.?off|conversion|leak)/.test(l)) {
      use('get_overview', {});
      const f = S.funnel.map((x) => x.stage + ' ' + x.n + (x.convFromPrev != null ? ' (' + x.convFromPrev + '%)' : '')).join(' -> ');
      const w = S.bottleneck.weakestStep, d = S.bottleneck.biggestDrop;
      return R('Funnel: ' + f + '.\nWeakest step after contact: ' + w.from + ' to ' + w.to + ' at ' + w.conv + '%. Biggest absolute drop: ' + d.from + ' to ' + d.to + ' (' + d.lost + ' brands).\nStages are overlapping brand-level counts, not a strict cohort.');
    }
    if (/(target|goal|on track|gap|behind|ahead|pace)/.test(l)) {
      use('get_overview', {});
      const p = S.progress;
      return R(p ? S.target.version + ' (effective ' + S.target.effectiveAt.slice(0, 10) + '): qualified brands ' + p.qualified.actual + ' of ' + p.qualified.goal + ' (' + p.qualified.pct + '%), confirmed partnerships ' + p.confirmed.actual + ' of ' + p.confirmed.goal + ' (' + p.confirmed.pct + '%, gap ' + p.confirmed.gap + '). ' + (S.projection.eventPassed ? 'The event has passed at this as-of date.' : 'Projected confirmed by the event: ' + p.confirmed.projected + ' (uses assumed stage win rates).') : 'No target version is effective at this date.');
    }
    if (/(forecast|project|expect|cash|revenue|value|worth|money)/.test(l)) {
      use('get_overview', {});
      const p = S.projection;
      return R('Confirmed value ' + lakh(p.confirmedValue) + ' (' + lakh(p.cashConfirmedValue) + ' cash-type, ' + lakh(p.inKindValue) + ' in-kind). With the ' + Math.round(p.collectionRate * 100) + '% collection-rate assumption, cash-type deals imply about ' + lakh(p.cashIfCollected) + '. ' + p.note + ' Actual cash received is not in the data.');
    }
    if (/(owner|workload|who|team|person)/.test(l)) {
      use('get_overview', {});
      return R('Owner load (open deals, stale, confirmed):\n' + S.owners.map((o) => '- ' + o.owner + ': ' + o.openOpps + ' open (' + lakh(o.openValue) + '), ' + o.stale + ' stale, ' + o.confirmed + ' confirmed').join('\n'));
    }
    if (/(stale|stuck|at risk|aging|overdue|pipeline|open (deal|opp))/.test(l)) {
      const q = E.query(S, { table: 'opportunities', filters: [{ field: 'open', value: true }], sort_by: 'proposed_value_inr', limit: 5 }); use('query_data', {});
      return R(S.totals.openOpps + ' open opportunities worth ' + lakh(S.totals.openValue) + '; ' + S.totals.staleOpen + ' stale (over ' + S.settings.staleDays + ' days in stage). Largest open:\n' + q.rows.map((r) => '- ' + r.opportunity + ' [' + r.stage + '], ' + lakh(r.proposed_value_inr) + ', ' + r.days_in_stage + ' days, owner ' + r.owner).join('\n'));
    }
    if (/(industry|category|sector|vertical)/.test(l)) {
      use('get_overview', {});
      return R('By industry (brands, contacted, replied, qualified, confirmed):\n' + S.industries.map((i) => '- ' + i.industry + ': ' + i.brands + ', ' + i.contacted + ', ' + i.replied + ', ' + i.qualified + ', ' + i.confirmed).join('\n'));
    }
    if (/(how many|count|total|summary|overview|status|where are we|performance|brands)/.test(l) || l.length < 4) {
      use('get_overview', {});
      const T = S.totals;
      return R('As of ' + S.asOf + ': ' + T.brandsContacted + ' brands contacted via ' + T.outreachAttempts + ' attempts; ' + T.repliedBrands + ' replied (replies are not qualification); ' + T.qualified + ' qualified; ' + T.opportunities + ' opportunities (' + T.openOpps + ' open); ' + T.confirmed + ' confirmed partnerships worth ' + lakh(T.confirmedValue) + ' reported value (not cash received). ' + (S.progress ? 'Goal ' + S.progress.confirmed.goal + ' confirmed, gap ' + S.progress.confirmed.gap + '.' : ''));
    }
    return R('I could not map that to the data. Try: "which campaign should we scale", "where is the funnel leaking", "are we on track for the target", "what if all negotiating deals close", "compare campaigns", or ask for a task to be created. For anything outside this dataset I will say so.');
  }

  return { TOOLS, SYSTEM, execTool, local, trimOverview };
});
