/* Netlify function: POST /.netlify/functions/gemini-insights
   Body: aggregated, anonymised dashboard numbers for ONE metric (no guest names / phones / emails — the client strips them).
   Returns { tips: [3 strings], source: 'gemini' | 'benchmark' }.
   Set GEMINI_API_KEY in the Netlify site settings. Without it (or if Gemini errors / times out) a data-driven benchmark
   answer is returned so the dashboard button always works. */
const MODEL = 'gemini-2.5-flash';
const json = (status, body) => ({ statusCode: status, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const money = n => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
const pct = n => (Math.round((Number(n) || 0) * 10) / 10) + '%';

/** Keep only numbers + short labels — defence in depth against PII reaching the model. */
function sanitize(p) {
  const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const txt = v => String(v == null ? '' : v).replace(/[^\w ₹%&+\-.,/()<>]/g, '').slice(0, 60);
  const k = p.kpis || {}, kk = {};
  for (const key of Object.keys(k)) kk[txt(key)] = num(k[key]);
  return {
    metric: txt(p.metric), label: txt(p.label), period: txt(p.period), days: num(p.days),
    value: p.value == null ? null : num(p.value), previous: p.previous == null ? null : num(p.previous), kpis: kk,
    branches: (Array.isArray(p.branches) ? p.branches : []).slice(0, 10).map(b => ({ name: txt(b.name), value: num(b.value), sessions: num(b.sessions), occupancy_pct: num(b.occupancy_pct) })),
    drivers: (Array.isArray(p.drivers) ? p.drivers : []).slice(0, 6).map(d => ({ name: txt(d.name), value: num(d.value) })),
    daily: { min: num(p.daily && p.daily.min), max: num(p.daily && p.daily.max), avg: num(p.daily && p.daily.avg) }
  };
}

function benchmarkTips(p) {
  const k = p.kpis || {}, top = p.drivers[0], br = p.branches.slice().sort((a, b) => b.value - a.value);
  const spread = br.length > 1 && br[0].value ? Math.round((br[0].value - br[br.length - 1].value) * 100 / br[0].value) : 0;
  const t = [];
  switch (p.metric) {
    case 'revenue':
      t.push(k.prev_period_net_revenue && k.net_revenue < k.prev_period_net_revenue ? 'Revenue is below the previous period — run a 2-week "bring a friend" offer on your slowest weekdays.' : 'Revenue is ahead of the previous period — lock it in by pre-booking the next session at checkout.');
      t.push(top ? `"${top.name}" drives the most revenue — feature it first and train therapists to upsell its add-ons.` : 'Promote your highest-margin service at the front desk.');
      t.push(spread > 25 ? `Branch revenue differs by ${spread}% — copy the top branch's roster and promotions to the weakest one.` : 'Branches are evenly matched — pilot one promotion at a single branch first.');
      break;
    case 'sessions':
      t.push(`Room occupancy is ${pct(k.room_occupancy_pct)}${k.room_occupancy_pct < 60 ? ' — below the 60–70% benchmark; fill gaps with off-peak pricing.' : ' — healthy; protect it with turnover buffers.'}`);
      t.push('Confirm every booking by WhatsApp the day before to cut no-shows.');
      t.push(top ? `"${top.name}" is your most-booked service — add a 90-minute variant to lift session value.` : 'Review the least-booked services and retire or bundle them.');
      break;
    case 'ticket':
      t.push(`Average ticket is ${money(k.avg_ticket)} — a ₹200–300 add-on offered at booking typically lifts it 8–12%.`);
      t.push(top ? `"${top.name}" is your best-selling add-on — suggest it by default at checkout.` : 'No add-ons sold yet — introduce 2–3 simple add-ons.');
      t.push('Offer an "upgrade to 90 minutes" prompt on every 60-minute booking.');
      break;
    case 'membership':
      t.push(`Membership sales are ${money(k.membership_sales_amt)} (${k.membership_sales_count || 0} sold) — offer a membership at the end of every first visit.`);
      t.push('Introduce a time-limited "buy 10, get 1 free" pack to pull renewals forward.');
      t.push('Remind members 15 days before expiry to book their remaining sessions.');
      break;
    case 'discounts':
      t.push(`Discounts are ${pct(k.discounts_pct)} of gross${k.discounts_pct > 8 ? ' — above the ~8% guideline; require manager approval above 10%.' : ' — within a healthy range.'}`);
      t.push(top ? `"${top.name}" is the top discount reason — replace ad-hoc discounts with a defined package.` : 'Always record a reason with every discount.');
      t.push('Prefer value-adds (a free add-on) over rupee discounts to protect margin.');
      break;
    case 'therapists':
      t.push('Rebalance bookings so no therapist sits under 50% utilization while others exceed 85%.');
      t.push('Reward high "client requested" rates — requested therapists drive retention.');
      t.push('Use quiet therapist hours for training and membership follow-up calls.');
      break;
    case 'peaks':
      t.push('Shift demand from your busiest day/hour with a 10–15% off-peak offer on the slowest slots.');
      t.push('Add staff or a turnover helper at the busiest hours so walk-ins are not turned away.');
      t.push('Send quiet-hour WhatsApp offers to regulars for the slowest weekday.');
      break;
    default:
      t.push('Call regulars overdue by 45+ days with a personal "we miss you" offer.');
      t.push('Confirm bookings the day before and keep a waitlist to recover no-show losses.');
      t.push('Remind members 15 days before their pack expires.');
  }
  return t.slice(0, 3);
}

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'POST only' });
  let p;
  try { p = sanitize(JSON.parse(event.body || '{}')); } catch { return json(400, { error: 'Bad JSON' }); }
  const key = process.env.GEMINI_API_KEY;
  if (!key) return json(200, { tips: benchmarkTips(p), source: 'benchmark' });
  try {
    const prompt = 'You are a business advisor for a spa / wellness chain. Below are AGGREGATED, anonymised numbers for one dashboard metric ' +
      '(currency INR). Reply with exactly 3 concise, actionable recommendations (max 30 words each) to improve this metric. ' +
      'Return ONLY a JSON array of 3 strings.\n' + JSON.stringify(p);
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 9000);
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.4 } })
    });
    clearTimeout(timer);
    if (!r.ok) throw new Error('gemini ' + r.status);
    const j = await r.json();
    const text = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts[0].text;
    const arr = JSON.parse(text);
    const tips = (Array.isArray(arr) ? arr : []).map(x => String(x).slice(0, 300)).filter(Boolean).slice(0, 3);
    if (tips.length < 1) throw new Error('empty');
    return json(200, { tips, source: 'gemini' });
  } catch {
    return json(200, { tips: benchmarkTips(p), source: 'benchmark' });
  }
};
