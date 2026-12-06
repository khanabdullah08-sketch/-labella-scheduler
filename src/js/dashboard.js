/* ============================================================
   src/js/dashboard.js — Owner & Manager Dashboard (v2 tenants, owner / manager only)
   Data: rpc get_dashboard_summary (server enforces role + the Pro flag). Drill-down drawer + Gemini suggestions
   (netlify/functions/gemini-insights.mjs, with a local benchmark fallback so the button always works).
   Concatenated at build time by scripts/build.mjs (no ES modules).
   ============================================================ */
const DB = { period: 'today', branch: 'all', data: null, loading: false, error: null, drawer: null, seq: 0 };
const DB_PERIODS = [['today', 'Today'], ['week', 'This Week'], ['month', 'This Month'], ['last30', 'Last 30 Days']];
const DB_DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function dbReset() { DB.data = null; DB.error = null; DB.drawer = null; DB.branch = 'all'; DB.period = 'today'; const v = document.getElementById('dbView'); if (v) v.innerHTML = ''; dbDrawerClose(); }

/** [start, end] (YYYY-MM-DD) for a period key, relative to `now`. */
function dbRange(period, now) {
    const t = new Date((now || new Date()).getTime()); t.setHours(12, 0, 0, 0);
    const end = new Date(t.getTime()); let start = new Date(t.getTime());
    if (period === 'week') start.setDate(t.getDate() - ((t.getDay() + 6) % 7));     // Monday
    else if (period === 'month') start.setDate(1);
    else if (period === 'last30') start.setDate(t.getDate() - 29);
    return [ymdLocal(start), ymdLocal(end)];
}

async function dbLoad() {
    const view = document.getElementById('dbView'); if (!view) return;
    const seq = ++DB.seq;
    DB.loading = true; DB.error = null; dbRender();
    const [s, e] = dbRange(DB.period);
    try {
        const bid = DB.branch === 'all' ? null : await expResolveBranchUuid(DB.branch);
        const { data, error } = await sb.rpc('get_dashboard_summary', { p_start_date: s, p_end_date: e, p_branch_id: bid });
        if (seq !== DB.seq) return;                                   // a newer request superseded this one
        if (error) throw error;
        DB.data = data;
    } catch (err) {
        if (seq !== DB.seq) return;
        DB.data = null; DB.error = (err && err.message) || 'Could not load the dashboard.';
    }
    DB.loading = false; dbRender();
}
function dbSetPeriod(p) { DB.period = p; dbLoad(); }
function dbSetBranch(b) { DB.branch = b; dbLoad(); }

/* ---- small formatters ---- */
const dbMoney = n => money(Math.round(Number(n) || 0));
const dbNum = n => (Number(n) || 0).toLocaleString(CFG.locale.numberLocale);
const dbPct = n => (Math.round((Number(n) || 0) * 10) / 10) + '%';
const dbHour = h => { const x = Number(h) % 24; return (x % 12 || 12) + (x >= 12 ? 'pm' : 'am'); };
function dbDelta(cur, prev) {
    if (!prev) return cur ? '<span class="db-up">new</span> vs prev. period' : '— vs prev. period';
    const d = Math.round((cur - prev) * 1000 / prev) / 10;
    return '<span class="' + (d >= 0 ? 'db-up' : 'db-down') + '">' + (d >= 0 ? '▲ ' : '▼ ') + Math.abs(d) + '%</span> vs prev. period';
}
const dbBar = (pct, gold) => '<div class="db-track"><div class="db-fill' + (gold ? ' db-fill-gold' : '') + '" style="width:' + Math.max(0, Math.min(100, Number(pct) || 0)) + '%"></div></div>';
const dbLine = (a, b) => '<div class="db-line"><span>' + a + '</span><strong>' + b + '</strong></div>';

function dbRender() {
    const view = document.getElementById('dbView'); if (!view) return;
    const d = DB.data, k = d && d.kpis;
    const branchOpts = '<option value="all">All branches</option>' + LOCATIONS.map(l =>
        '<option value="' + esc(l.id) + '"' + (DB.branch === l.id ? ' selected' : '') + '>' + esc(l.name || l.shortName || l.id) + '</option>').join('');
    let h = '<div class="db-wrap"><div class="db-bar">'
        + '<select id="dbBranch" class="px-2 py-1.5 border border-sand-200 rounded-lg text-xs font-semibold" onchange="dbSetBranch(this.value)">' + branchOpts + '</select>'
        + '<span class="flex gap-1" id="dbPeriods">' + DB_PERIODS.map(p => '<button class="db-btn' + (DB.period === p[0] ? ' db-btn-on' : '') + '" onclick="dbSetPeriod(\'' + p[0] + '\')">' + p[1] + '</button>').join('') + '</span>'
        + '<button id="dbExport" class="db-btn ml-auto" onclick="dbExportCsv()">Export CSV</button></div>';
    if (DB.loading && !d) h += '<div class="db-card db-sub" id="dbLoading">Loading dashboard…</div>';
    else if (DB.error) h += '<div class="db-card" id="dbError" style="border-color:#B4533F;color:#B4533F;font-weight:700">' + esc(DB.error) + '</div>';
    else if (d) h += dbBody(d, k);
    view.innerHTML = h + '</div>';
}

function dbBody(d, k) {
    const kpi = (key, label, val, sub1, sub2) => '<div class="db-card db-click" id="dbKpi_' + key + '" onclick="dbDrill(\'' + key + '\')" role="button" tabindex="0">'
        + '<div class="db-lbl">' + label + '</div><div class="db-val">' + val + '</div><div class="db-sub">' + sub1 + '</div><div class="db-sub">' + sub2 + '</div></div>';
    let h = '<div class="db-kpis">'
        + kpi('revenue', 'Net Revenue', dbMoney(k.net_revenue), dbDelta(k.net_revenue, k.prev_period_net_revenue), 'incl. membership sales')
        + kpi('sessions', 'Completed', dbNum(k.completed_sessions) + ' <span style="font-size:13px;font-weight:700">sessions</span>', dbNum(k.membership_redemptions) + ' Mem. Redeemed', '&nbsp;')
        + kpi('ticket', 'Avg Ticket', dbMoney(k.avg_ticket), 'Room Occ ' + dbPct(k.room_occupancy_pct), '&nbsp;')
        + kpi('membership', 'Membership Sales', dbMoney(k.membership_sales_amt), dbNum(k.membership_sales_count) + ' sold', dbMoney(k.gst_collected) + ' GST collected')
        + kpi('discounts', 'Discounts', dbMoney(k.discounts_amt), dbPct(k.discounts_pct) + ' of gross', '&nbsp;')
        + '</div>';
    /* Row 2 — Payment & Branch split · Top services & add-ons + booking source */
    const ps = d.payment_split || {}, psTot = (ps.cash || 0) + (ps.upi || 0) + (ps.card || 0);
    const modeRow = (n, v) => '<div style="margin-bottom:6px">' + dbLine(n, dbMoney(v) + ' <span class="db-sub">' + (psTot ? Math.round(v * 100 / psTot) : 0) + '%</span>') + dbBar(psTot ? v * 100 / psTot : 0) + '</div>';
    h += '<div class="db-row2"><div class="db-card" id="dbPayCard"><div class="db-h">Payment &amp; Branch Split</div>'
        + modeRow('Cash', ps.cash || 0) + modeRow('UPI', ps.upi || 0) + modeRow('Card', ps.card || 0)
        + '<div style="border-top:1px solid #E2DDD5;margin-top:8px;padding-top:6px"><div class="db-lbl" style="margin-bottom:4px">By branch</div>'
        + (d.branches || []).map(b => '<div style="margin-bottom:5px">' + dbLine(esc(b.branch_name), dbMoney(b.revenue) + ' <span class="db-sub">' + dbPct(b.share_pct) + ' · ' + dbNum(b.sessions) + ' sess · avg ' + dbMoney(b.avg_ticket) + '</span>') + dbBar(b.share_pct) + '</div>').join('')
        + '</div></div>';
    const list = (arr, empty) => (arr && arr.length ? arr.map(x => dbLine(esc(x.name), dbMoney(x.revenue) + ' <span class="db-sub">×' + dbNum(x.sessions) + '</span>')).join('') : '<div class="db-sub">' + empty + '</div>');
    const src = d.booking_sources || {}, srcTot = (src.phone || 0) + (src.walkin || 0) + (src.web || 0);
    const srcRow = (n, v) => dbLine(n, dbNum(v) + ' <span class="db-sub">' + (srcTot ? Math.round(v * 100 / srcTot) : 0) + '%</span>');
    h += '<div class="db-card" id="dbTopCard"><div class="db-h">Top Services &amp; Add-ons</div>'
        + '<div class="db-lbl">Services</div>' + list(d.top_services, 'No sessions in this period')
        + '<div class="db-lbl" style="margin-top:6px">Add-ons</div>' + list(d.top_addons, 'No add-ons sold')
        + '<div class="db-lbl" style="margin-top:6px">Booking source</div>' + srcRow('Phone', src.phone || 0) + srcRow('Walk-in', src.walkin || 0) + srcRow('Web', src.web || 0)
        + '</div></div>';
    /* Row 3 — Pro suite (server-gated: arrays are null while the flag is off) */
    const pro = d.pro_unlocked === true;
    const LOCK = '<div class="db-lock">🔒 Pro Add-On — Contact Platform Admin to Unlock</div>';
    const proCard = (key, title, bodyHtml, ghostHtml) => '<div class="db-card db-pro-card' + (pro ? ' db-click' : '') + '" id="dbPro_' + key + '"' + (pro ? ' onclick="dbDrill(\'' + key + '\')"' : '') + '>'
        + '<div class="db-h">' + title + ' <span class="db-pro">PRO</span></div>'
        + (pro ? bodyHtml : '<div class="db-ghost">' + ghostHtml + '</div>' + LOCK) + '</div>';
    const ghost = dbLine('Therapist A', '82%') + dbBar(82, true) + dbLine('Therapist B', '67%') + dbBar(67, true) + dbLine('Therapist C', '54%') + dbBar(54, true);
    const ts = d.therapist_scorecard || [];
    const pb = d.peak_bottlenecks || {}, byDay = pb.by_day || [], byHour = pb.by_hour || [];
    const ra = d.retention_alerts || {}, lost = ra.lost_revenue || {};
    const ext = (arr, f) => arr.length ? arr.reduce((a, x) => (a === null || f(x) > f(a)) ? x : a, null) : null;
    const lowest = (arr, f) => arr.length ? arr.reduce((a, x) => (a === null || f(x) < f(a)) ? x : a, null) : null;
    const bd = ext(byDay, x => x.occupancy_pct), sd = lowest(byDay, x => x.occupancy_pct), bh = ext(byHour, x => x.occupancy_pct), sh = lowest(byHour, x => x.occupancy_pct);
    h += '<div class="db-row3">'
        + proCard('therapists', 'Therapist Scorecard', ts.length ? ts.slice(0, 5).map(t => '<div style="margin-bottom:5px">' + dbLine(esc(t.therapist), dbPct(t.utilization_pct) + ' util <span class="db-sub">· ' + dbNum(t.sessions) + ' sess · req ' + dbPct(t.requested_pct) + ' · comm ' + dbMoney(t.est_commission) + '</span>') + dbBar(t.utilization_pct, true) + '</div>').join('') : '<div class="db-sub">No therapist sessions in this period</div>', ghost)
        + proCard('peaks', 'Peak-Hour Bottlenecks', (bd ? dbLine('Busiest day', DB_DOW[bd.dow] + ' · ' + dbPct(bd.occupancy_pct)) + dbLine('Slowest day', DB_DOW[sd.dow] + ' · ' + dbPct(sd.occupancy_pct)) : '') + (bh ? dbLine('Busiest hour', dbHour(bh.hour) + ' · ' + dbPct(bh.occupancy_pct)) + dbLine('Slowest hour', dbHour(sh.hour) + ' · ' + dbPct(sh.occupancy_pct)) : '<div class="db-sub">No data</div>'), dbLine('Busiest day', 'Sat · 91%') + dbLine('Slowest day', 'Tue · 38%') + dbLine('Busiest hour', '6pm · 88%') + dbLine('Slowest hour', '11am · 24%'))
        + proCard('retention', 'Retention &amp; Alerts', dbLine('Regulars overdue 45+ days', dbNum(ra.overdue_regulars_count)) + dbLine('Memberships expiring &lt; 15 days', dbNum(ra.expiring_memberships_count)) + dbLine('No-show loss', dbMoney(lost.noshow_amt) + ' <span class="db-sub">(' + dbNum(lost.noshow_count) + ')</span>') + dbLine('Cancellation loss', dbMoney(lost.cancelled_amt) + ' <span class="db-sub">(' + dbNum(lost.cancelled_count) + ')</span>'), dbLine('Regulars overdue 45+ days', '14') + dbLine('Memberships expiring &lt; 15 days', '6') + dbLine('No-show loss', '₹4,200') + dbLine('Cancellation loss', '₹6,800'))
        + '</div>';
    return h;
}

/* ---- Export CSV (summary of what is on screen) ---- */
function dbExportCsv() {
    const d = DB.data; if (!d) { dvToast('Nothing to export yet', 'warn'); return; }
    const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const rows = [['section', 'name', 'value', 'extra']], k = d.kpis;
    rows.push(['period', d.period.start + ' → ' + d.period.end, '', '']);
    for (const key of Object.keys(k)) rows.push(['kpi', key, k[key], '']);
    for (const m of ['cash', 'upi', 'card']) rows.push(['payment', m, (d.payment_split || {})[m] || 0, '']);
    for (const b of (d.branches || [])) rows.push(['branch', b.branch_name, b.revenue, 'sessions ' + b.sessions + '; share ' + b.share_pct + '%; discounts ' + b.discounts + '; avg ticket ' + b.avg_ticket]);
    for (const s of (d.top_services || [])) rows.push(['service', s.name, s.revenue, 'sessions ' + s.sessions]);
    for (const s of (d.top_addons || [])) rows.push(['addon', s.name, s.revenue, 'sessions ' + s.sessions]);
    for (const [n, v] of Object.entries(d.booking_sources || {})) rows.push(['source', n, v, '']);
    for (const x of (d.daily || [])) rows.push(['daily', x.date, x.revenue, 'sessions ' + x.sessions + '; discounts ' + x.discounts + '; mem sales ' + x.mem_sales]);
    for (const t of (d.therapist_scorecard || [])) rows.push(['therapist', t.therapist, t.revenue, 'util ' + t.utilization_pct + '%; sessions ' + t.sessions + '; requested ' + t.requested_pct + '%; est commission ' + t.est_commission]);
    const csv = rows.map(r => r.map(q).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'dashboard_' + d.period.start + '_' + d.period.end + '.csv';
    a.click();
}

/* ============================================================
   DRILL-DOWN DRAWER
   ============================================================ */
/** Per-metric view model: branch value fn, daily value fn, drivers [{name, value(text), amt}], headline. */
function dbMetric(key, d) {
    const k = d.kpis, br = d.branches || [], daily = d.daily || [];
    const drv = (arr, f) => (arr || []).map(f);
    const M = {
        revenue:    { title: 'Net Revenue', head: dbMoney(k.net_revenue), cur: k.net_revenue, prev: k.prev_period_net_revenue, unit: 'money',
                      bv: b => b.revenue, dv: x => x.revenue, dtitle: 'Top services by revenue', drivers: drv(d.top_services, s => ({ name: s.name, amt: s.revenue, text: dbMoney(s.revenue) + ' · ×' + s.sessions })) },
        sessions:   { title: 'Completed Sessions', head: dbNum(k.completed_sessions), cur: k.completed_sessions, unit: 'count', bv: b => b.sessions, dv: x => x.sessions, dtitle: 'Top services by sessions',
                      drivers: drv(d.top_services, s => ({ name: s.name, amt: s.sessions, text: '×' + s.sessions })) },
        ticket:     { title: 'Avg Ticket', head: dbMoney(k.avg_ticket), cur: k.avg_ticket, unit: 'money', bv: b => b.avg_ticket, dv: x => x.sessions ? Math.round(x.revenue / x.sessions) : 0, dtitle: 'Top add-ons (ticket lifters)',
                      drivers: drv(d.top_addons, s => ({ name: s.name, amt: s.revenue, text: dbMoney(s.revenue) + ' · ×' + s.sessions })) },
        membership: { title: 'Membership Sales', head: dbMoney(k.membership_sales_amt), cur: k.membership_sales_amt, unit: 'money', bv: b => b.revenue, dv: x => x.mem_sales, dtitle: 'Top services (redemption demand)',
                      drivers: drv(d.top_services, s => ({ name: s.name, amt: s.sessions, text: '×' + s.sessions })) },
        discounts:  { title: 'Discounts', head: dbMoney(k.discounts_amt), cur: k.discounts_amt, unit: 'money', bv: b => b.discounts, dv: x => x.discounts, dtitle: 'Top discount reasons',
                      drivers: drv(d.discount_reasons, s => ({ name: s.name, amt: s.amount, text: dbMoney(s.amount) + ' · ×' + s.sessions })) },
        therapists: { title: 'Therapist Scorecard', head: dbNum((d.therapist_scorecard || []).length) + ' therapists', unit: 'money', bv: b => b.sessions, dv: x => x.sessions, dtitle: 'Top therapists (utilization)',
                      drivers: drv(d.therapist_scorecard, t => ({ name: t.therapist, amt: t.utilization_pct, text: dbPct(t.utilization_pct) + ' util · ' + t.sessions + ' sess' })) },
        peaks:      { title: 'Peak-Hour Bottlenecks', head: 'Occupancy by day', unit: 'count', bv: b => b.occupancy_pct, dv: x => x.sessions, dtitle: 'Occupancy by weekday',
                      drivers: drv((d.peak_bottlenecks || {}).by_day, x => ({ name: DB_DOW[x.dow], amt: x.occupancy_pct, text: dbPct(x.occupancy_pct) + ' · ' + x.sessions + ' sess' })) },
        retention:  { title: 'Retention & Alerts', head: dbMoney(((d.retention_alerts || {}).lost_revenue || {}).noshow_amt + ((d.retention_alerts || {}).lost_revenue || {}).cancelled_amt) + ' lost', unit: 'money', bv: b => b.revenue, dv: x => x.sessions, dtitle: 'Alert breakdown',
                      drivers: [{ name: 'Overdue regulars (45+ days)', amt: (d.retention_alerts || {}).overdue_regulars_count || 0, text: String((d.retention_alerts || {}).overdue_regulars_count || 0) },
                                { name: 'Memberships expiring < 15 days', amt: (d.retention_alerts || {}).expiring_memberships_count || 0, text: String((d.retention_alerts || {}).expiring_memberships_count || 0) }] }
    };
    return M[key] ? Object.assign({ key, branches: br, daily }, M[key]) : null;
}
const dbFmt = (m, v) => m.key === 'peaks' ? dbPct(v) : m.unit === 'money' && m.key !== 'therapists' ? dbMoney(v) : dbNum(v);

function dbDrill(key) {
    if (!DB.data) return;
    if (/^(therapists|peaks|retention)$/.test(key) && DB.data.pro_unlocked !== true) return;
    const m = dbMetric(key, DB.data); if (!m) return;
    DB.drawer = key;
    const maxB = Math.max(1, ...m.branches.map(b => Number(m.bv(b)) || 0));
    const totB = m.branches.reduce((s, b) => s + (Number(m.bv(b)) || 0), 0);
    const daily = m.daily.map(x => ({ date: x.date, v: Number(m.dv(x)) || 0 })), maxD = Math.max(1, ...daily.map(x => x.v));
    const maxV = Math.max(1, ...m.drivers.map(x => Number(x.amt) || 0));
    const bw = Math.max(4, Math.floor(440 / Math.max(daily.length, 1)) - 2);
    const bars = daily.map((x, i) => '<rect x="' + (i * (bw + 2)) + '" y="' + (80 - Math.round(x.v * 76 / maxD)) + '" width="' + bw + '" height="' + Math.max(1, Math.round(x.v * 76 / maxD)) + '" rx="2" fill="#3B6E5C"><title>' + esc(x.date) + ': ' + esc(dbFmt(m, x.v)) + '</title></rect>').join('');
    const html = '<div class="db-drawer-bg" onclick="dbDrawerClose()"></div><div id="dbDrawer" class="db-drawer" role="dialog" aria-modal="true">'
        + '<div style="display:flex;align-items:center;gap:8px;margin-bottom:10px"><div><div class="db-lbl">' + esc(m.title) + '</div><div class="db-val" id="dbDrawerHead">' + esc(m.head) + '</div></div>'
        + '<button class="db-btn" style="margin-left:auto" onclick="dbDrawerClose()" aria-label="Close drawer">✕</button></div>'
        + '<div class="db-card" id="dbBranchCmp" style="margin-bottom:10px"><div class="db-h">Branch Comparison</div>'
        + (m.branches.length ? m.branches.map(b => '<div style="margin-bottom:6px">' + dbLine(esc(b.branch_name), esc(dbFmt(m, m.bv(b))) + ' <span class="db-sub">' + (totB ? Math.round((Number(m.bv(b)) || 0) * 100 / totB) : 0) + '% share</span>') + dbBar((Number(m.bv(b)) || 0) * 100 / maxB) + '</div>').join('') : '<div class="db-sub">No branches</div>') + '</div>'
        + '<div class="db-card" id="dbTrend" style="margin-bottom:10px"><div class="db-h">Daily Trend</div><svg viewBox="0 0 ' + Math.max(daily.length * (bw + 2), 40) + ' 84" width="100%" height="96" preserveAspectRatio="none" role="img" aria-label="Daily trend">' + bars + '</svg>'
        + '<div class="db-sub">' + (daily.length ? esc(daily[0].date) + ' → ' + esc(daily[daily.length - 1].date) + ' · peak ' + esc(dbFmt(m, maxD)) : '') + '</div></div>'
        + '<div class="db-card" id="dbDrivers" style="margin-bottom:10px"><div class="db-h">' + esc(m.dtitle) + '</div>'
        + (m.drivers.length ? m.drivers.map(x => '<div style="margin-bottom:5px">' + dbLine(esc(x.name), esc(x.text)) + dbBar((Number(x.amt) || 0) * 100 / maxV, true) + '</div>').join('') : '<div class="db-sub">Nothing to show for this period</div>') + '</div>'
        + '<button id="dbAiBtn" class="db-ai" onclick="dbAiSuggest()">✨ Get Gemini AI Suggestions to Improve</button>'
        + '<div id="dbAiOut" class="db-card" style="margin-top:10px;display:none"></div></div>';
    const host = document.getElementById('dbDrawerHost'); host.innerHTML = html; host.classList.remove('hidden');
}
function dbDrawerClose() {
    const host = document.getElementById('dbDrawerHost'); if (host) { host.innerHTML = ''; host.classList.add('hidden'); }
    DB.drawer = null;
}

/* ---- Gemini suggestions: aggregated, anonymised numbers only (no guest names / phones; therapists become "Therapist N") ---- */
function dbAiPayload(key, d) {
    const m = dbMetric(key, d);
    const dailyVals = m.daily.map(x => Number(m.dv(x)) || 0);
    return {
        metric: key, label: m.title, period: DB.period, days: d.period.days,
        value: m.cur != null ? m.cur : null, previous: m.prev != null ? m.prev : null,
        kpis: d.kpis,
        branches: m.branches.map((b, i) => ({ name: 'Branch ' + String.fromCharCode(65 + i), value: Number(m.bv(b)) || 0, sessions: b.sessions, occupancy_pct: b.occupancy_pct })),
        drivers: m.drivers.slice(0, 6).map((x, i) => ({ name: key === 'therapists' ? 'Therapist ' + (i + 1) : x.name, value: Number(x.amt) || 0 })),
        daily: { min: dailyVals.length ? Math.min(...dailyVals) : 0, max: dailyVals.length ? Math.max(...dailyVals) : 0, avg: dailyVals.length ? Math.round(dailyVals.reduce((a, b) => a + b, 0) / dailyVals.length) : 0 }
    };
}
/** Data-driven benchmark tips (used when Gemini is not configured / offline). Always returns 3 tips. */
function dbFallbackTips(p) {
    const k = p.kpis || {}, tips = [], top = (p.drivers || [])[0], br = (p.branches || []).slice().sort((a, b) => b.value - a.value);
    const spread = br.length > 1 && br[0].value ? Math.round((br[0].value - br[br.length - 1].value) * 100 / br[0].value) : 0;
    switch (p.metric) {
        case 'revenue':
            tips.push(k.prev_period_net_revenue && k.net_revenue < k.prev_period_net_revenue ? 'Revenue is below the previous period — run a 2-week "bring a friend" offer on your slowest weekdays to recover volume.' : 'Revenue is ahead of the previous period — lock it in by pre-booking the next session at checkout.');
            tips.push(top ? '"' + top.name + '" drives the most revenue — feature it first on the booking page and train every therapist to upsell its add-ons.' : 'Promote your highest-margin service at the front desk.');
            tips.push(spread > 25 ? 'Branch revenue differs by ' + spread + '% — copy the top branch\'s roster and promotions to the weakest one.' : 'Branches are evenly matched — test one targeted promotion at a single branch before rolling it out.');
            break;
        case 'sessions':
            tips.push('Room occupancy is ' + dbPct(k.room_occupancy_pct) + (k.room_occupancy_pct < 60 ? ' — below the 60–70% healthy benchmark; fill gaps with off-peak pricing.' : ' — healthy; protect it with a small buffer between bookings.'));
            tips.push('Phone/walk-in bookings convert fastest — confirm every booking by WhatsApp the day before to cut no-shows.');
            tips.push(top ? '"' + top.name + '" is your most-booked service — add a 90-minute variant to lift session value.' : 'Review which services are booked least and retire or bundle them.');
            break;
        case 'ticket':
            tips.push('Average ticket is ' + dbMoney(k.avg_ticket) + ' — a ₹200–300 add-on offered at booking typically lifts it 8–12%.');
            tips.push(top ? '"' + top.name + '" is your best-selling add-on — pre-select it as a suggestion at checkout.' : 'No add-ons sold yet — introduce 2–3 simple add-ons (hot stone, head massage, aroma).');
            tips.push('Offer a "upgrade to 90 minutes" prompt on every 60-minute booking.');
            break;
        case 'membership':
            tips.push('Membership sales are ' + dbMoney(k.membership_sales_amt) + ' (' + (k.membership_sales_count || 0) + ' sold) — offer a membership at the end of every first visit.');
            tips.push('Introduce a time-limited "buy 10, get 1 free" pack to pull renewals forward.');
            tips.push('Remind members 15 days before expiry — expiring balances are your easiest repeat revenue.');
            break;
        case 'discounts':
            tips.push('Discounts are ' + dbPct(k.discounts_pct) + ' of gross' + (k.discounts_pct > 8 ? ' — above the ~8% guideline; require manager approval for anything above 10%.' : ' — within a healthy range; keep tracking reasons.'));
            tips.push(top ? '"' + top.name + '" is the top discount reason — replace ad-hoc discounts with a defined package or loyalty reward.' : 'Always record a reason with every discount so you can see what to fix.');
            tips.push('Prefer value-adds (free add-on) over rupee discounts — they protect margin.');
            break;
        case 'therapists':
            tips.push('Rebalance bookings so no therapist sits under 50% utilization while others exceed 85%.');
            tips.push('Reward high "client requested" rates — requested therapists are your retention engine.');
            tips.push('Use quiet therapist hours for training, upsell practice or membership follow-up calls.');
            break;
        case 'peaks':
            tips.push('Shift demand from your busiest day/hour with a 10–15% off-peak offer on the slowest slots.');
            tips.push('Add a therapist or room-turnover helper during the busiest hours to stop walk-ins leaving.');
            tips.push('Send "quiet-hour" WhatsApp offers to regulars for the slowest weekday.');
            break;
        default:
            tips.push('Call regulars overdue by 45+ days with a personal "we miss you" offer.');
            tips.push('Confirm bookings the day before and keep a waitlist to recover no-show and cancellation losses.');
            tips.push('Remind members 15 days before their pack expires to book remaining sessions.');
    }
    return tips.slice(0, 3);
}
async function dbAiSuggest() {
    if (!DB.data || !DB.drawer) return;
    const btn = document.getElementById('dbAiBtn'), out = document.getElementById('dbAiOut'); if (!out) return;
    const payload = dbAiPayload(DB.drawer, DB.data);
    if (btn) { btn.disabled = true; btn.textContent = 'Thinking…'; }
    let tips = null, source = 'benchmark';
    try {
        const r = await fetch('/.netlify/functions/gemini-insights', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (r && r.ok) { const j = await r.json(); if (j && Array.isArray(j.tips) && j.tips.length) { tips = j.tips.slice(0, 3); source = j.source || 'gemini'; } }
    } catch (e) { /* offline / no function in local demo → fall back below */ }
    if (!tips) tips = dbFallbackTips(payload);
    out.style.display = 'block';
    out.innerHTML = '<div class="db-h">' + (source === 'gemini' ? '✨ Gemini suggestions' : '✨ Suggestions <span class="db-sub">(benchmark based)</span>') + '</div>'
        + '<ol id="dbAiTips" style="padding-left:18px;font-size:12.5px;line-height:1.5">' + tips.map(t => '<li style="margin-bottom:6px">' + esc(t) + '</li>').join('') + '</ol>';
    if (btn) { btn.disabled = false; btn.textContent = '✨ Get Gemini AI Suggestions to Improve'; }
}
