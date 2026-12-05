/* ============================================================
   src/js/admin.js — Owner/manager panels: menu & prices, branch hours, expenses, memberships
   Concatenated at build time by scripts/build.mjs (no ES modules).
   ============================================================ */
/* ============================================================
   12b. MENU & PRICES  (owner / manager only, v2 backend)
   The tab is hidden for every other role. That is a convenience only — the real protection is
   the database: service_options can only be changed by owner / manager logins (RLS policy
   options_write). A blocked update returns ZERO rows (not an error), so mpSave checks for that.
   ============================================================ */
const MP_MAX_PRICE = 1000000;                 // same limit as the check constraint on service_options.price
const MP_DUR_MIN = 5, MP_DUR_MAX = 480, MP_MAX_OPTS = 10;       // same limits as the database functions

const mpIsManager = role => role === 'owner' || role === 'manager';
const mpPriceOk = raw => /^\d{1,7}$/.test(String(raw).trim()) && Number(raw) >= 1 && Number(raw) <= MP_MAX_PRICE;
const mpDirty = r => Number(String(r.raw).trim()) !== r.orig.price || r.active !== r.orig.active;
const mpDirtyRows = () => Object.values(MP.rows).filter(mpDirty);

/** Called after login (role from the staff table) and after logout (role = null). */
function dvApplyRole(role) {
    MP.canEdit = V2 && mpIsManager(role);
    MP.model = null; MP.rows = {}; MP.form = null;
    expApplyRole(role);
    document.getElementById('mpBody').innerHTML = '';
    mpFormRender();
    document.getElementById('dvTabs').classList[MP.canEdit ? 'remove' : 'add']('hidden');
    mpShow('day');
}
function mpShow(which) {
    const prices = which === 'prices' && MP.canEdit;
    MP.view = prices ? 'prices' : 'day';
    document.getElementById('mpView').classList[prices ? 'remove' : 'add']('hidden');
    document.getElementById('dvView').classList[prices ? 'add' : 'remove']('hidden');
    document.getElementById('dvTools').classList[prices ? 'add' : 'remove']('hidden');
    document.getElementById('dvTools').classList[prices ? 'remove' : 'add']('contents');   // `contents` keeps the buttons in the toolbar row
    document.getElementById('dvKpi').classList[prices ? 'add' : 'remove']('hidden');      // header KPIs belong to the Day View
    const on = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-brand-800 text-white';
    const off = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-brand-100 text-brand-800';
    document.getElementById('dvTabDay').className = prices ? off : on;
    document.getElementById('dvTabPrices').className = prices ? on : off;
}
function dvTab(which) {
    if (MP.view === 'prices' && which !== 'prices' && mpDirtyRows().length &&
        !confirm('You have unsaved price changes. Leave without saving?')) return;
    mpShow(which);
    if (MP.view === 'prices' && !MP.model) return mpLoad();
    if (MP.view === 'prices') mpHoursRender();
}

/* ---- Branch Operating Hours Editor ---- */
/** Render one row per branch with open/close time pickers.
 *  Supports post-midnight closing times (closeMin >= 1440).
 *  When closeMin >= 1440 the time input shows (closeMin - 1440) and
 *  the "Next day" checkbox is auto-checked. Works for both legacy and v2 backends. */
function mpHoursRender() {
    const box = document.getElementById('mpHoursBody');
    if (!box || !MP.canEdit) return;
    /* Helper: values >= 1440 are wrapped: 1440 -> 00:00, 1470 -> 00:30. */
    const toHHMM = m => {
        if (m == null) return '';
        const w = m >= 1440 ? m - 1440 : m;
        const h = Math.floor(w / 60) % 24, mm = w % 60;
        return String(h).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
    };
    box.innerHTML = LOCATIONS.map(loc => {
        const rawOpen  = loc.openMin  != null ? loc.openMin  : RULES.openMin;
        const rawClose = loc.closeMin != null ? loc.closeMin : RULES.closeMin;
        const ov = toHHMM(rawOpen), cv = toHHMM(rawClose);
        const isMN = rawClose >= 1440;
        const lid = esc(loc.id);
        return `<div class="flex flex-wrap items-center gap-3 py-2 border-b border-sand-100 last:border-0">
            <span class="font-semibold text-brand-900 w-40 shrink-0">${esc(loc.name)}</span>
            <label class="flex items-center gap-1">Open
                <input type="time" id="mpHoOpen_${lid}" value="${ov}" step="1800"
                       class="p-1.5 border border-sand-200 rounded-lg text-xs">
            </label>
            <label class="flex items-center gap-1">Close
                <input type="time" id="mpHoClose_${lid}" value="${cv}" step="1800"
                       oninput="mpHoursAutoMidnight('${lid}')"
                       class="p-1.5 border border-sand-200 rounded-lg text-xs">
            </label>
            <label class="flex items-center gap-1 text-xs font-semibold text-indigo-800"
                   title="Check when the branch closes after midnight (e.g. 12:00 AM)">
                <input type="checkbox" id="mpHoMidnight_${lid}" ${isMN ? 'checked' : ''}
                       class="accent-indigo-700"> Next day (past midnight)
            </label>
            <button onclick="mpSaveHours('${lid}', this)"
                    class="px-3 py-1.5 bg-emerald-700 text-white font-bold rounded-lg text-xs">Save Hours</button>
        </div>`;
    }).join('') || '<div class="text-sand-800">No branches found.</div>';
}
/** Auto-check the "Next day" checkbox when close <= open (e.g. user picks 00:00 or 00:30). */
function mpHoursAutoMidnight(locId) {
    const ov = document.getElementById('mpHoOpen_'      + locId)?.value;
    const cv = document.getElementById('mpHoClose_'     + locId)?.value;
    const cb = document.getElementById('mpHoMidnight_'  + locId);
    if (!ov || !cv || !cb) return;
    const toM = v => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };
    if (toM(cv) <= toM(ov)) cb.checked = true;
}

/** Save hours for one branch by calling manager_update_branch_hours(p_branch_id, p_open_min, p_close_min).
 *  When "Next day (past midnight)" is checked, 1440 is added so
 *  00:00 saves as 1440 and 00:30 saves as 1470. */
async function mpSaveHours(locId, btn) {
    if (!MP.canEdit) return;
    const toMins = v => { if (!v) return null; const [h, m] = v.split(':').map(Number); return h * 60 + m; };
    const openVal  = document.getElementById('mpHoOpen_'  + locId)?.value;
    const closeVal = document.getElementById('mpHoClose_' + locId)?.value;
    const openMin  = toMins(openVal);
    let   closeMin = toMins(closeVal);
    if (openMin == null || closeMin == null) { alert('Enter both opening and closing times.'); return; }
    // Apply next-day offset: checkbox checked OR auto-detect (close <= open with a small AM value)
    const mnCb = document.getElementById('mpHoMidnight_' + locId);
    if (mnCb ? mnCb.checked : (closeMin <= openMin && closeMin <= 30)) closeMin += 1440;
    if (closeMin <= openMin) { alert('Closing time must be after opening time (or tick "Next day (past midnight)").'); return; }
    btn.disabled = true; btn.innerText = 'Saving…';
    const { data, error } = await sb.rpc('manager_update_branch_hours', {
        p_branch_id: locId, p_open_min: openMin, p_close_min: closeMin
    });
    btn.disabled = false; btn.innerText = 'Save Hours';
    if (error) { alert('Could not save: ' + error.message); return; }
    if (data && data !== 'ok') { alert('Could not save: ' + data); return; }
    /* Patch the in-memory branch so openOf()/closeOf() reflects the new hours immediately. */
    const loc = LOCATIONS.find(l => l.id === locId);
    if (loc) { loc.openMin = openMin; loc.closeMin = closeMin; }
    alert('Hours saved for ' + (loc ? loc.name : locId) + '.');
    await loadLiveCatalog();     // refresh time slots on booking page
}

/** Read menus, treatments and durations (including switched-off ones) straight from the tables. */
async function mpLoad(force, keepEdits) {
    if (!MP.canEdit) return;
    if (force && !keepEdits && mpDirtyRows().length && !confirm('Reloading discards your unsaved price changes. Continue?')) return;
    const kept = keepEdits ? MP.rows : {};          // after adding a treatment, unsaved price edits stay on screen
    document.getElementById('mpBody').innerHTML = '<div class="p-6 text-sand-800 text-sm">Loading…</div>';
    const [m, s, o] = await Promise.all([
        sb.from('menus').select('id,code,name').order('name'),
        sb.from('services').select('id,menu_id,code,category,name,description,sort,active').order('sort').order('code'),
        sb.from('service_options').select('id,service_id,duration_min,price,active,sort').order('sort').order('duration_min')
    ]);
    const failed = m.error || s.error || o.error;
    if (failed) {
        document.getElementById('mpBody').innerHTML = '<div class="p-4 text-rose-700 text-sm">Could not load the menu: ' + esc(failed.message) + '</div>';
        return;
    }
    MP.model = { menus: m.data || [], services: s.data || [], options: o.data || [] };
    MP.rows = {};
    for (const op of MP.model.options) {
        const prev = kept[op.id];
        MP.rows[op.id] = { id: op.id, serviceId: op.service_id, duration: op.duration_min,
                           orig: { price: op.price, active: !!op.active },
                           raw: prev ? prev.raw : String(op.price), active: prev ? prev.active : !!op.active };
    }
    mpRender();
    mpHoursRender();
}
function mpRender() {
    if (!MP.model) return;
    const { menus, services, options } = MP.model;
    // order the menus the way the branches are listed, and name each group after its branches
    const rank = code => { const i = LOCATIONS.findIndex(l => l.menu === code); return i < 0 ? 999 : i; };
    const html = [...menus].sort((a, b) => rank(a.code) - rank(b.code)).map(menu => {
        const branches = LOCATIONS.filter(l => l.menu === menu.code).map(l => l.name);
        const items = services.filter(sv => sv.menu_id === menu.id).map(sv => {
            const opts = options.filter(op => op.service_id === sv.id);
            if (!opts.length) return '';
            return `<div class="py-2.5 border-t border-sand-200 first:border-t-0">
                <div class="text-xs font-bold text-brand-900">${esc(sv.name)}
                    <span class="font-normal text-sand-800">· ${esc(sv.category)}</span>
                    ${sv.active ? '' : '<span class="ml-1 px-1.5 py-0.5 bg-rose-100 text-rose-800 rounded text-[10px]">treatment switched off</span>'}
                    <button onclick="mpOpenDur('${esc(sv.id)}')" class="ml-2 underline font-semibold text-brand-600">+ duration</button>
                    <button onclick="mpOpenEdit('${esc(sv.id)}')" class="ml-1 underline font-semibold text-brand-600">edit details</button></div>
                <div class="mt-1.5 space-y-1.5">${opts.map(op => {
                    const r = MP.rows[op.id];
                    return `<div id="mpRow_${esc(op.id)}" class="flex items-center gap-3 text-xs rounded-lg px-2 py-1 ${mpDirty(r) ? 'bg-amber-50' : ''}">
                        <span class="w-16 text-sand-800">${r.duration} min</span>
                        <label class="flex items-center gap-1">${esc(CFG.locale.currencySymbol)}
                            <input type="number" min="1" max="${MP_MAX_PRICE}" step="1" inputmode="numeric" value="${esc(r.raw)}"
                                   oninput="mpEdit('${esc(op.id)}','price',this.value)" class="w-24 p-1.5 border border-sand-200 rounded-lg"></label>
                        <label class="flex items-center gap-1"><input type="checkbox" ${r.active ? 'checked' : ''}
                                   onchange="mpEdit('${esc(op.id)}','active',this.checked)"> Active</label>
                    </div>`;
                }).join('')}</div></div>`;
        }).join('');
        return `<div class="bg-white border border-sand-200 rounded-xl p-4">
            <div class="flex items-start justify-between gap-2"><div class="text-sm font-bold text-brand-900">${esc(branches.length ? branches.join(' · ') : menu.name)}</div>
                <button onclick="mpOpenAdd('${esc(menu.code)}')" class="px-2.5 py-1 bg-emerald-100 text-emerald-800 rounded-lg text-[11px] font-bold whitespace-nowrap">+ Add ${esc(CFG.labels.serviceSummary.toLowerCase())}</button></div>
            <div class="text-[11px] text-sand-800 mb-1">${esc(menu.name)}</div>${items}</div>`;
    }).join('');
    document.getElementById('mpBody').innerHTML = html || '<div class="p-4 text-sm text-sand-800">No menu found for this site.</div>';
    mpRefreshSave();
}
function mpRefreshSave() {
    const n = mpDirtyRows().length;
    const b = document.getElementById('mpSave');
    b.disabled = n === 0;
    b.innerText = n ? 'Save ' + n + ' change' + (n === 1 ? '' : 's') : 'Save changes';
}
function mpEdit(id, field, value) {
    const r = MP.rows[id];
    if (!r) return;
    if (field === 'price') r.raw = String(value);
    else r.active = !!value;
    const row = document.getElementById('mpRow_' + id);
    if (row) row.classList[mpDirty(r) ? 'add' : 'remove']('bg-amber-50');
    mpRefreshSave();
}

async function mpSave(btn) {
    const dirty = mpDirtyRows();
    if (!MP.canEdit || !dirty.length) return;
    const nameOf = r => {
        const sv = MP.model.services.find(x => x.id === r.serviceId);
        const menu = sv && MP.model.menus.find(x => x.id === sv.menu_id);
        const br = menu ? LOCATIONS.filter(l => l.menu === menu.code).map(l => l.shortName || l.name).join('/') : '';
        return (br ? br + ' · ' : '') + (sv ? sv.name : 'Treatment') + ' ' + r.duration + ' min';
    };
    const bad = dirty.filter(r => !mpPriceOk(r.raw));
    if (bad.length) {
        alert('Enter a whole-rupee price between 1 and ' + MP_MAX_PRICE.toLocaleString(CFG.locale.numberLocale) + ' for:\n' + bad.map(nameOf).join('\n'));
        return;
    }
    const lines = dirty.map(r => nameOf(r) + ': ' + money(r.orig.price) + ' → ' + money(Number(r.raw)) +
                                 (r.active !== r.orig.active ? (r.active ? '  (switched ON)' : '  (switched OFF)') : ''));
    if (!confirm('Save ' + dirty.length + ' change(s)? They go live on the booking page immediately.\n\n' + lines.join('\n'))) return;

    btn.disabled = true; btn.innerText = 'Saving…';
    const results = await Promise.all(dirty.map(async r => {
        const price = Number(String(r.raw).trim());
        const { data, error } = await sb.from('service_options').update({ price, active: r.active }).eq('id', r.id).select('id,price,active');
        if (error) return { r, ok: false, why: error.message };
        // a login without permission gets no error, just no row back
        if (!data || data.length !== 1) return { r, ok: false, why: 'not allowed (only an owner or manager can change prices)' };
        r.orig = { price: data[0].price, active: !!data[0].active };
        r.raw = String(data[0].price); r.active = !!data[0].active;
        return { r, ok: true };
    }));
    const failed = results.filter(x => !x.ok);
    for (const x of results) {
        const o = x.ok && MP.model.options.find(z => z.id === x.r.id);
        if (o) { o.price = x.r.orig.price; o.active = x.r.orig.active; }
    }
    mpRender();
    await loadLiveCatalog();                  // this page now shows the new prices too
    alert(failed.length
        ? (results.length - failed.length) + ' saved, ' + failed.length + ' NOT saved:\n' + failed.map(x => nameOf(x.r) + ' — ' + x.why).join('\n')
        : 'Saved. The booking page now shows the new prices.');
}
/* ---- 12c. add a treatment / add a duration / edit details (owner / manager) ----
   Each action is one database function call (manager_add_service, manager_add_option, manager_update_service)
   that validates everything and writes nothing if anything is wrong. The checks below only save a round trip. */
const MP_WHY = {
    forbidden: 'only an owner or manager can change the menu',
    badname: 'the name must be 2 to 80 characters',
    badcategory: 'the category must be 2 to 40 characters',
    baddescription: 'the description is too long (300 characters at most)',
    invalid_menu: 'that menu was not found',
    badoptions: 'add between 1 and ' + MP_MAX_OPTS + ' durations, each with minutes and a price',
    badduration: 'minutes must be a whole number from ' + MP_DUR_MIN + ' to ' + MP_DUR_MAX,
    badprice: 'the price must be a whole number from 1 to ' + MP_MAX_PRICE.toLocaleString(CFG.locale.numberLocale),
    dupduration: 'that duration already exists for this treatment (it may be switched off: tick Active instead)',
    dupname: 'a treatment with that name is already on the menu (it may be switched off)',
    toolong: 'that is longer than the branch is open',
    not_found: 'that treatment was not found'
};
const mpWhy = code => MP_WHY[code] || ('unexpected result: ' + code);
const mpIntOk = (raw, lo, hi) => /^\d{1,7}$/.test(String(raw).trim()) && Number(raw) >= lo && Number(raw) <= hi;

function mpOpenAdd(menuCode) {
    if (!MP.canEdit || !MP.model) return;
    const menu = MP.model.menus.find(m => m.code === menuCode); if (!menu) return;
    MP.form = { kind: 'add', menus: [menuCode], category: '', name: '', desc: '', opts: [{ d: '', p: '' }] };
    mpFormRender();
}
function mpOpenDur(serviceId) {
    if (!MP.canEdit || !MP.model) return;
    if (!MP.model.services.find(s => s.id === serviceId)) return;
    MP.form = { kind: 'dur', serviceId, d: '', p: '' };
    mpFormRender();
}
function mpOpenEdit(serviceId) {
    if (!MP.canEdit || !MP.model) return;
    const s = MP.model.services.find(x => x.id === serviceId); if (!s) return;
    MP.form = { kind: 'edit', serviceId, category: s.category, name: s.name, desc: s.description || '', active: !!s.active };
    mpFormRender();
}
function mpFormCancel() { MP.form = null; mpFormRender(); }
/** Keep what is typed in the form (it is re-rendered when a row is added or removed). */
function mpFormSet(field, value, idx) {
    const f = MP.form; if (!f) return;
    if (field === 'd' || field === 'p') { if (f.kind === 'add') f.opts[idx][field] = value; else f[field] = value; }
    else if (field === 'active') f.active = !!value;
    else f[field] = value;
}
function mpFormToggleMenu(code, on) {
    const f = MP.form; if (!f || f.kind !== 'add') return;
    f.menus = on ? [...new Set([...f.menus, code])] : f.menus.filter(c => c !== code);
}
function mpFormRow(add) {
    const f = MP.form; if (!f || f.kind !== 'add') return;
    if (add && f.opts.length < MP_MAX_OPTS) f.opts.push({ d: '', p: '' });
    else if (!add && f.opts.length > 1) f.opts.pop();
    mpFormRender();
}

const MP_IN = 'p-2 border border-sand-200 rounded-lg text-xs';
function mpFormRender() {
    const box = document.getElementById('mpForm'); const f = MP.form;
    if (!f || !MP.model) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    const cur = esc(CFG.locale.currencySymbol);
    const head = t => `<div class="flex items-center justify-between"><strong class="text-sm text-brand-900">${t}</strong>
        <button onclick="mpFormCancel()" class="text-xs text-sand-800 underline">Cancel</button></div>`;
    const foot = (fn, label) => `<button onclick="${fn}(this)" class="w-full py-2.5 bg-emerald-700 text-white font-bold rounded-lg text-xs">${label}</button>`;
    let html = '';
    if (f.kind === 'add') {
        const cats = [...new Set(MP.model.services.map(s => s.category))].sort();
        const menuBoxes = MP.model.menus.map(m => {
            const br = LOCATIONS.filter(l => l.menu === m.code).map(l => l.shortName || l.name).join(' / ') || m.name;
            return `<label class="flex items-center gap-1.5"><input type="checkbox" ${f.menus.includes(m.code) ? 'checked' : ''}
                onchange="mpFormToggleMenu('${esc(m.code)}', this.checked)"> ${esc(br)}</label>`;
        }).join('');
        html = head('Add a new ' + esc(CFG.labels.serviceSummary.toLowerCase())) + `
            <div class="grid sm:grid-cols-2 gap-2">
                <input value="${esc(f.name)}" maxlength="80" placeholder="Name" oninput="mpFormSet('name', this.value)" class="${MP_IN}">
                <input value="${esc(f.category)}" list="mpCats" maxlength="40" placeholder="Category (pick or type a new one)" oninput="mpFormSet('category', this.value)" class="${MP_IN}">
                <datalist id="mpCats">${cats.map(c => `<option value="${esc(c)}"></option>`).join('')}</datalist>
            </div>
            <textarea maxlength="300" rows="2" placeholder="Short description for guests (optional)" oninput="mpFormSet('desc', this.value)" class="${MP_IN} w-full">${esc(f.desc)}</textarea>
            <div class="text-[11px] text-sand-800">Add to: <span class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-brand-900 mt-1">${menuBoxes}</span></div>
            <div class="space-y-1.5">${f.opts.map((o, i) => `<div class="flex items-center gap-2 text-xs">
                <input value="${esc(o.d)}" inputmode="numeric" placeholder="Minutes" oninput="mpFormSet('d', this.value, ${i})" class="w-24 ${MP_IN}"> min
                <span>${cur}</span><input value="${esc(o.p)}" inputmode="numeric" placeholder="Price" oninput="mpFormSet('p', this.value, ${i})" class="w-28 ${MP_IN}"></div>`).join('')}
                <div class="flex gap-3 text-xs"><button onclick="mpFormRow(true)" class="underline font-semibold text-brand-600">+ another duration</button>
                ${f.opts.length > 1 ? '<button onclick="mpFormRow(false)" class="underline text-sand-800">remove last</button>' : ''}</div></div>`
            + foot('mpSubmitAdd', 'Add to the menu');
    } else if (f.kind === 'dur') {
        const s = MP.model.services.find(x => x.id === f.serviceId);
        html = head('Add a duration to ' + esc(s ? s.name : '')) + `
            <div class="flex items-center gap-2 text-xs">
                <input value="${esc(f.d)}" inputmode="numeric" placeholder="Minutes" oninput="mpFormSet('d', this.value)" class="w-24 ${MP_IN}"> min
                <span>${cur}</span><input value="${esc(f.p)}" inputmode="numeric" placeholder="Price" oninput="mpFormSet('p', this.value)" class="w-28 ${MP_IN}"></div>`
            + foot('mpSubmitDur', 'Add duration');
    } else {
        html = head('Edit details') + `
            <div class="grid sm:grid-cols-2 gap-2">
                <input value="${esc(f.name)}" maxlength="80" oninput="mpFormSet('name', this.value)" class="${MP_IN}">
                <input value="${esc(f.category)}" maxlength="40" oninput="mpFormSet('category', this.value)" class="${MP_IN}"></div>
            <textarea maxlength="300" rows="2" oninput="mpFormSet('desc', this.value)" class="${MP_IN} w-full">${esc(f.desc)}</textarea>
            <label class="flex items-center gap-1.5 text-xs"><input type="checkbox" ${f.active ? 'checked' : ''} onchange="mpFormSet('active', this.checked)">
                Active (untick to hide this ${esc(CFG.labels.serviceSummary.toLowerCase())} from guests and from phone / walk-in booking)</label>`
            + foot('mpSubmitEdit', 'Save details');
    }
    box.innerHTML = html; box.classList.remove('hidden');
}

/** Shared tail of every form submit: call the database, explain a refusal, refresh the editor and the live menu. */
async function mpFormCall(btn, label, rpcName, args, done) {
    btn.disabled = true; btn.innerText = 'Saving…';
    const { data, error } = await sb.rpc(rpcName, args);
    btn.disabled = false; btn.innerText = label;
    if (error) { alert('Could not save: ' + error.message); return; }
    if (!data || data.status !== 'ok') { alert('Not saved — ' + mpWhy(data && data.status) + '.'); return; }
    MP.form = null; mpFormRender();
    await mpLoad(true, true);            // reload the tables; unsaved price edits stay on screen
    await loadLiveCatalog();             // guests and the walk-in form see it now
    alert(done(data));
}

const mpClean = s => String(s || '').replace(/\s+/g, ' ').trim();

async function mpSubmitAdd(btn) {
    const f = MP.form; if (!MP.canEdit || !f || f.kind !== 'add') return;
    const name = mpClean(f.name), category = mpClean(f.category), desc = String(f.desc || '').trim();
    if (name.length < 2 || name.length > 80) { alert('Enter a name (2 to 80 characters).'); return; }
    if (category.length < 2 || category.length > 40) { alert('Enter a category (2 to 40 characters).'); return; }
    if (desc.length > 300) { alert('The description is too long (300 characters at most).'); return; }
    if (!f.menus.length) { alert('Tick at least one menu to add it to.'); return; }
    const opts = [];
    for (const o of f.opts) {
        if (!mpIntOk(o.d, MP_DUR_MIN, MP_DUR_MAX)) { alert('Minutes must be a whole number from ' + MP_DUR_MIN + ' to ' + MP_DUR_MAX + '.'); return; }
        if (!mpPriceOk(o.p)) { alert('Enter a whole-rupee price between 1 and ' + MP_MAX_PRICE.toLocaleString(CFG.locale.numberLocale) + '.'); return; }
        opts.push({ duration: Number(o.d), price: Number(o.p) });
    }
    if (new Set(opts.map(o => o.duration)).size !== opts.length) { alert('Each duration can only be listed once.'); return; }
    const where = MP.model.menus.filter(m => f.menus.includes(m.code))
        .map(m => LOCATIONS.filter(l => l.menu === m.code).map(l => l.shortName || l.name).join('/') || m.name).join(' and ');
    if (!confirm('Add "' + name + '" (' + category + ') to ' + where + '?\n\n' +
                 opts.map(o => o.duration + ' min · ' + money(o.price)).join('\n') +
                 '\n\nGuests can book it straight away.')) return;
    await mpFormCall(btn, 'Add to the menu', 'manager_add_service',
        { p_menus: f.menus, p_category: category, p_name: name, p_description: desc, p_options: opts },
        d => '"' + name + '" was added to ' + d.count + ' menu' + (d.count === 1 ? '' : 's') + '. The booking page shows it now.');
}

async function mpSubmitDur(btn) {
    const f = MP.form; if (!MP.canEdit || !f || f.kind !== 'dur') return;
    if (!mpIntOk(f.d, MP_DUR_MIN, MP_DUR_MAX)) { alert('Minutes must be a whole number from ' + MP_DUR_MIN + ' to ' + MP_DUR_MAX + '.'); return; }
    if (!mpPriceOk(f.p)) { alert('Enter a whole-rupee price between 1 and ' + MP_MAX_PRICE.toLocaleString(CFG.locale.numberLocale) + '.'); return; }
    const s = MP.model.services.find(x => x.id === f.serviceId);
    if (!confirm('Add ' + f.d + ' min · ' + money(Number(f.p)) + ' to "' + (s ? s.name : '') + '"?')) return;
    await mpFormCall(btn, 'Add duration', 'manager_add_option',
        { p_service: f.serviceId, p_duration: Number(f.d), p_price: Number(f.p) },
        () => 'Duration added. The booking page shows it now.');
}

async function mpSubmitEdit(btn) {
    const f = MP.form; if (!MP.canEdit || !f || f.kind !== 'edit') return;
    const name = mpClean(f.name), category = mpClean(f.category), desc = String(f.desc || '').trim();
    if (name.length < 2 || name.length > 80) { alert('Enter a name (2 to 80 characters).'); return; }
    if (category.length < 2 || category.length > 40) { alert('Enter a category (2 to 40 characters).'); return; }
    if (desc.length > 300) { alert('The description is too long (300 characters at most).'); return; }
    if (!f.active && !confirm('"' + name + '" will be hidden from guests and from phone / walk-in booking. Continue?')) return;
    await mpFormCall(btn, 'Save details', 'manager_update_service',
        { p_service: f.serviceId, p_category: category, p_name: name, p_description: desc, p_active: !!f.active },
        () => 'Saved.');
}




/* ============================================================
   17. EXPENSES  (expenses table)
   ============================================================ */

function expApplyRole(role) { EXP.canEdit = role === 'owner' || role === 'manager'; }
function expToggleAdd() { document.getElementById('expAddForm').classList.toggle('hidden'); }

/**
 * On the v2 backend the expenses.branch_id column is a UUID FK to branches(id).
 * The dvBranch <select> holds the branch *code* (e.g. "vv", "def", "cp") from the
 * catalog — not a UUID.  This helper resolves code → UUID with one DB call, cached
 * for the rest of the session so subsequent loads are instant.
 * On the legacy backend the select value is used as-is (expenses table doesn't exist there).
 */
async function expResolveBranchUuid(code) {
    if (!V2) return code;                              // legacy: no UUID needed
    if (EXP.uuidCache[code]) return EXP.uuidCache[code];
    const { data, error } = await sb.from('branches').select('id').eq('code', code).limit(1);
    if (error || !data || !data.length) return null;
    EXP.uuidCache[code] = data[0].id;
    return data[0].id;
}

async function expLoad() {
    const branchCode = document.getElementById('dvBranch').value;
    const date       = document.getElementById('dvDate').value || ymdLocal(new Date());
    const listEl     = document.getElementById('expList');
    const sumEl      = document.getElementById('expSummary');
    if (!listEl || !sumEl) return;
    if (branchCode === 'all') {
        listEl.innerHTML = '<div class="text-sand-800 py-2">Select a single branch to view expenses.</div>';
        sumEl.innerHTML = ''; EXP.rows = []; return;
    }
    const branchId = await expResolveBranchUuid(branchCode);
    if (!branchId) { listEl.innerHTML = '<div class="text-rose-700">Could not resolve branch ID.</div>'; return; }
    const { data, error } = await sb.from('expenses').select('*')
        .eq('branch_id', branchId).eq('expense_date', date).order('created_at', { ascending: true });
    if (error) { listEl.innerHTML = '<div class="text-rose-700">Could not load expenses: ' + esc(error.message) + '</div>'; return; }
    EXP.rows = data || [];
    expRender();
}

function expRender() {
    const listEl = document.getElementById('expList');
    const sumEl  = document.getElementById('expSummary');
    if (!listEl || !sumEl) return;
    if (!EXP.rows.length) { listEl.innerHTML = '<div class="text-sand-800 py-1">No expenses logged for this date.</div>'; sumEl.innerHTML = ''; return; }
    const pmCls = { cash: 'bg-teal-100 text-teal-800', upi: 'bg-cyan-100 text-cyan-800', card: 'bg-sky-100 text-sky-800' };
    listEl.innerHTML = EXP.rows.map(e => {
        const pc = pmCls[e.payment_mode] || 'bg-sand-100 text-sand-800';
        return `<div class="flex items-start justify-between gap-2 py-1.5 border-b border-sand-100 last:border-0">
            <div class="flex-1 min-w-0"><span class="font-semibold text-brand-900 break-words">${esc(e.description)}</span>
                <span class="ml-2 px-1.5 py-0.5 rounded text-[10px] font-semibold ${pc}">${e.payment_mode}</span></div>
            <div class="font-bold text-brand-900 whitespace-nowrap">${money(e.amount)}</div>
            ${EXP.canEdit ? `<button onclick="expEdit('${e.id}')" class="px-2 py-0.5 bg-sand-100 text-sand-800 rounded text-[10px] font-semibold no-print">Edit</button>
            <button onclick="expDelete('${e.id}')" class="px-2 py-0.5 bg-rose-100 text-rose-800 rounded text-[10px] font-semibold no-print">Del</button>` : ''}</div>`;
    }).join('');
    const totalExp = EXP.rows.reduce((s, e) => s + e.amount, 0);
    const cashExp  = EXP.rows.filter(e => e.payment_mode === 'cash').reduce((s, e) => s + e.amount, 0);
    const live     = DV.rows.filter(b => b.status === 'confirmed');
    const cashRev  = live.filter(b => b.payment_method === 'cash').reduce((s, b) => s + (b.price || 0) + (b.addon_amt || 0) - (b.discount_amt || 0), 0);
    const netCash  = cashRev - cashExp;
    sumEl.innerHTML = `<div class="flex flex-wrap gap-4 text-xs mt-1">
        <span>Total Expenses: <strong class="text-rose-700">${money(totalExp)}</strong></span>
        <span>Cash Expenses: <strong class="text-rose-700">${money(cashExp)}</strong></span>
        <span>Cash Revenue: <strong class="text-emerald-700">${money(cashRev)}</strong></span>
        <span class="font-bold">Net Cash in Hand: <strong class="${netCash >= 0 ? 'text-emerald-700' : 'text-rose-700'}">${money(netCash)}</strong></span>
        </div>`;
}

async function expSave(btn) {
    const branchCode = document.getElementById('dvBranch').value;
    const date       = document.getElementById('dvDate').value || ymdLocal(new Date());
    const desc       = document.getElementById('expDesc').value.trim();
    const amt        = Math.round(Number(document.getElementById('expAmt').value) || 0);
    const mode       = document.getElementById('expMode').value;
    if (branchCode === 'all') { alert('Select a specific branch before logging an expense.'); return; }
    if (!desc)             { alert('Enter a description.'); return; }
    if (desc.length > 160) { alert('Description must be 160 characters or less.'); return; }
    if (amt < 1)           { alert('Enter a valid amount (' + CFG.locale.currencySymbol + '1 or more).'); return; }
    btn.disabled = true; btn.innerText = 'Saving…';
    const branchId = await expResolveBranchUuid(branchCode);
    if (!branchId) { btn.disabled = false; btn.innerText = 'Save Expense'; alert('Could not resolve branch ID. Please try again.'); return; }
    const { error } = await sb.from('expenses').insert({ branch_id: branchId, expense_date: date, description: desc, amount: amt, payment_mode: mode });
    btn.disabled = false; btn.innerText = 'Save Expense';
    if (error) { alert('Could not save: ' + error.message); return; }
    document.getElementById('expDesc').value = '';
    document.getElementById('expAmt').value  = '';
    document.getElementById('expAddForm').classList.add('hidden');
    expLoad();
}

async function expEdit(id) {
    if (!EXP.canEdit) return;
    const e = EXP.rows.find(r => r.id === id); if (!e) return;
    const desc = prompt('Edit description:', e.description);
    if (desc === null) return;
    if (!desc.trim() || desc.trim().length > 160) { alert('Description must be 1–160 characters.'); return; }
    const amtStr = prompt('Edit amount (' + CFG.locale.currencySymbol + '):', String(e.amount));
    if (amtStr === null) return;
    const amt = Math.round(Number(amtStr));
    if (isNaN(amt) || amt < 1) { alert('Enter a valid amount.'); return; }
    const { error } = await sb.from('expenses').update({ description: desc.trim(), amount: amt }).eq('id', id);
    if (error) { alert('Could not update: ' + error.message); return; }
    expLoad();
}

async function expDelete(id) {
    if (!EXP.canEdit) return;
    const e = EXP.rows.find(r => r.id === id); if (!e) return;
    if (!confirm('Delete expense: ' + e.description + '?')) return;
    const { error } = await sb.from('expenses').delete().eq('id', id);
    if (error) { alert('Could not delete: ' + error.message); return; }
    expLoad();
}




/* ============================================================
   24. MEMBERSHIPS PANEL  (create_membership RPC)
   ============================================================ */
function mbrToggleAdd() {
    document.getElementById('mbrAddForm').classList.toggle('hidden');
}

async function mbrSave(btn) {
    const branchCode = document.getElementById('dvBranch').value;
    if (branchCode === 'all') { alert('Select a specific branch before creating a membership.'); return; }

    const kind     = document.getElementById('mbrKind').value;
    const code     = document.getElementById('mbrCode').value.trim() || null;
    const holder   = document.getElementById('mbrHolder').value.trim();
    const rawPhone = document.getElementById('mbrPhone').value.trim();
    const phone    = (!rawPhone || rawPhone.toUpperCase() === 'NA') ? 'NA' : cleanPhone(rawPhone);
    const cliCode  = document.getElementById('mbrClientCode').value.trim() || null;
    const sessions = Math.round(Number(document.getElementById('mbrSessions').value) || 0);
    const amt      = Math.round(Number(document.getElementById('mbrAmt').value) || 0);
    const mode     = document.getElementById('mbrPayMode').value;
    const expires  = document.getElementById('mbrExpires').value || null;
    const notes    = document.getElementById('mbrNotes').value.trim() || null;

    if (!holder)              { alert('Enter the holder name.'); return; }
    if (!sessions || sessions < 1) { alert('Enter the number of sessions (minimum 1).'); return; }
    if (phone !== 'NA' && rawPhone && !PHONE_RE.test(phone)) {
        alert('Enter a valid 10-digit phone, leave blank, or type NA.'); return;
    }

    btn.disabled = true; btn.innerText = 'Saving…';
    const branchId = await expResolveBranchUuid(branchCode);
    if (!branchId) {
        btn.disabled = false; btn.innerText = 'Save Package';
        alert('Could not resolve branch ID.'); return;
    }

    const { data, error } = await sb.rpc('create_membership', {
        p_branch_id: branchId, p_kind: kind, p_holder_name: holder,
        p_phone: phone, p_total_sessions: sessions,
        p_amount_paid: amt, p_payment_mode: mode,
        p_notes: notes, p_expires_on: expires || null,
        p_code: code, p_client_code: cliCode
    });
    btn.disabled = false; btn.innerText = 'Save Package';

    if (error) { alert('Could not save: ' + error.message); return; }
    const why = {
        forbidden: 'No permission to create memberships.',
        invalid_kind: 'Choose Membership or Gift Certificate.',
        invalid_sessions: 'Sessions must be a positive number.',
        invalid_amount: 'Amount cannot be negative.',
        invalid_payment_mode: 'Invalid payment mode selected.',
        invalid_name: 'Enter the holder name.',
        code_exists: 'A membership with that code already exists. Use a different code.'
    }[data && data.status];
    if (why) { alert(why); return; }
    if (!data || data.status !== 'ok') { alert('Unexpected result: ' + JSON.stringify(data)); return; }

    alert('Saved! Code: ' + data.code);
    ['mbrHolder','mbrPhone','mbrClientCode','mbrSessions','mbrAmt','mbrCode','mbrNotes','mbrExpires'].forEach(id => {
        const el = document.getElementById(id); if (el) el.value = '';
    });
    document.getElementById('mbrAddForm').classList.add('hidden');
    // Refresh the client card if one is open
    const codeEl = document.getElementById('aClientCode');
    if (codeEl && /^\d{4}$/.test(codeEl.value.trim())) aLookupClientByCode(codeEl.value.trim());
}

