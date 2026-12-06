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
    if (typeof dbReset === 'function') dbReset();
    expApplyRole(role);
    document.getElementById('mpBody').innerHTML = '';
    mpFormRender();
    document.getElementById('dvTabs').classList[MP.canEdit ? 'remove' : 'add']('hidden');
    /* selling / renewing a membership is a front-desk job too (save_membership_purchase allows any staff of the branch) */
    for (const id of ['mbrNewBtn', 'dvMbrBtn']) { const el = document.getElementById(id); if (el) el.classList[V2 && role ? 'remove' : 'add']('hidden'); }
    if (!role) dvMbrClose();
    mpShow('day');
}
function mpShow(which) {
    const prices = which === 'prices' && MP.canEdit;
    const dash = which === 'dash' && MP.canEdit;
    MP.view = prices ? 'prices' : dash ? 'dash' : 'day';
    document.getElementById('mpView').classList[prices ? 'remove' : 'add']('hidden');
    document.getElementById('dbView').classList[dash ? 'remove' : 'add']('hidden');
    document.getElementById('dvView').classList[prices || dash ? 'add' : 'remove']('hidden');
    document.getElementById('dvTools').classList[prices || dash ? 'add' : 'remove']('hidden');
    document.getElementById('dvTools').classList[prices || dash ? 'remove' : 'add']('contents');   // `contents` keeps the buttons in the toolbar row
    document.getElementById('dvKpi').classList[prices || dash ? 'add' : 'remove']('hidden');      // header KPIs belong to the Day View
    const on = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-brand-800 text-white';
    const off = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-brand-100 text-brand-800';
    document.getElementById('dvTabDay').className = prices || dash ? off : on;
    document.getElementById('dvTabDash').className = dash ? on : off;
    document.getElementById('dvTabPrices').className = prices ? on : off;
    if (!dash && typeof dbDrawerClose === 'function') dbDrawerClose();
}
function dvTab(which) {
    if (MP.view === 'prices' && which !== 'prices' && mpDirtyRows().length &&
        !confirm('You have unsaved price changes. Leave without saving?')) return;
    mpShow(which);
    if (MP.view === 'dash') return dbLoad();
    if (MP.view !== 'prices') return;
    adTab(MP.adTab || 'services');
    mbrInitForm();
    if (!MP.model) return mpLoad();
    mpHoursRender();
}

/* ---- Admin sub-tabs: Services & Pricing · Rooms & Hours · Memberships & Import · Therapists ---- */
const AD_TABS = ['services', 'rooms', 'members', 'therapists'];
function adTab(which) {
    if (!AD_TABS.includes(which)) which = 'services';
    MP.adTab = which;
    for (const t of AD_TABS) {
        const sec = document.getElementById('adSec_' + t), btn = document.getElementById('adTab_' + t);
        if (sec) sec.classList[t === which ? 'remove' : 'add']('hidden');
        if (btn) { btn.classList[t === which ? 'add' : 'remove']('ad-tab-on'); btn.setAttribute('aria-selected', t === which ? 'true' : 'false'); }
    }
    if (which === 'rooms') { rmRender(); mpHoursRender(); }
    if (which === 'members') mbrInitForm();
    if (which === 'therapists') adTherapistsLoad();
}

/* ---- Services & Pricing: menu switcher, search, category pills, 2-column cards with every duration on ONE row ---- */
function mpFilter(field, value) {
    MP.filter = Object.assign({ menu: '', branch: '', q: '', cat: 'All' }, MP.filter || {});
    if (field === 'menu') { MP.filter.branch = value; MP.filter.cat = 'All'; }     // the switcher lists BRANCHES (value = branch id)
    else MP.filter[field] = value;
    mpRender();
}
/** One entry per BRANCH (in branch order) with that branch's menu; `shared` = how many branches still use the same menu
 *  (1 after migration 20261206000300 gave every branch its own copy). */
function mpMenusOrdered() {
    const out = [];
    for (const l of LOCATIONS) {
        const menu = MP.model.menus.find(m => m.code === l.menu); if (!menu) continue;
        out.push({ ...menu, branchId: l.id, label: l.name || l.shortName || l.id, shared: LOCATIONS.filter(x => x.menu === l.menu).length });
    }
    return out;
}
function mpAddForSelected() {
    if (!MP.model) return;
    const menus = mpMenusOrdered(); const f = MP.filter || {};
    const m = menus.find(x => x.branchId === f.branch) || menus[0];
    if (m) mpOpenAdd(m.code);
}
function mpRender() {
    if (!MP.model) return;
    const { services, options } = MP.model;
    const menus = mpMenusOrdered();
    const f = MP.filter = Object.assign({ menu: '', branch: '', q: '', cat: 'All' }, MP.filter || {});
    if (!menus.some(m => m.branchId === f.branch)) f.branch = menus.length ? menus[0].branchId : '';
    const menu = menus.find(m => m.branchId === f.branch);
    f.menu = menu ? menu.code : '';
    /* toolbar: menu switcher + category pills (search box keeps its own value while typing) */
    const sel = document.getElementById('mpMenuSel');
    if (sel) { sel.innerHTML = menus.map(m => `<option value="${esc(m.branchId)}">${esc(m.label)}${m.shared > 1 ? ' ⚠ shared menu (' + m.shared + ' branches)' : ''}</option>`).join(''); sel.value = f.branch; }
    const inMenu = menu ? services.filter(sv => sv.menu_id === menu.id && options.some(op => op.service_id === sv.id)) : [];
    const cats = ['All', ...new Set(inMenu.map(sv => sv.category).filter(Boolean))];
    if (!cats.includes(f.cat)) f.cat = 'All';
    const pills = document.getElementById('mpCatPills');
    if (pills) pills.innerHTML = cats.map(c => `<button type="button" class="ad-pill${c === f.cat ? ' ad-pill-on' : ''}" onclick="mpFilter('cat', ${esc(JSON.stringify(c))})">${esc(c)}</button>`).join('');
    const q = String(f.q || '').trim().toLowerCase();
    const shown = inMenu.filter(sv => (f.cat === 'All' || sv.category === f.cat) &&
        (!q || (sv.name + ' ' + sv.category + ' ' + (sv.description || '')).toLowerCase().includes(q)));
    const cur = esc(CFG.locale.currencySymbol);
    const cards = shown.map(sv => {
        const opts = options.filter(op => op.service_id === sv.id);
        const chips = opts.map(op => {
            const r = MP.rows[op.id];
            return `<span id="mpRow_${esc(op.id)}" class="mp-dur${mpDirty(r) ? ' mp-dur-dirty' : ''}${r.active ? '' : ' mp-dur-off'}">` +
                `<b>${r.duration}m</b> ${cur}<input type="number" min="1" max="${MP_MAX_PRICE}" step="1" inputmode="numeric" value="${esc(r.raw)}" ` +
                `oninput="mpEdit('${esc(op.id)}','price',this.value)" aria-label="${esc(sv.name)} ${r.duration} min price">` +
                `<label title="Active (untick to switch this duration off)"><input type="checkbox" ${r.active ? 'checked' : ''} onchange="mpEdit('${esc(op.id)}','active',this.checked)"> ✓</label></span>`;
        }).join('');
        return `<div class="mp-card" data-sid="${esc(sv.id)}">
            <div class="flex items-center gap-1.5 text-xs"><b class="text-brand-900 truncate">${esc(sv.name)}</b>
                <span class="text-sand-800 whitespace-nowrap">· ${esc(sv.category)}</span>
                ${sv.active ? '' : '<span class="px-1.5 bg-rose-100 text-rose-800 rounded text-[10px] whitespace-nowrap">switched off</span>'}</div>
            <div class="mp-durs">${chips}
                <button type="button" class="mp-mini" onclick="mpOpenDur('${esc(sv.id)}')">+ Duration</button>
                <button type="button" class="mp-mini" onclick="mpOpenEdit('${esc(sv.id)}')">Edit</button></div></div>`;
    }).join('');
    document.getElementById('mpBody').innerHTML = cards ||
        `<div class="p-4 text-sm text-sand-800">${menus.length ? 'No ' + esc(CFG.labels.serviceSummary.toLowerCase()) + ' matches this filter.' : 'No menu found for this site.'}</div>`;
    mpRefreshSave();
}

/* ---- Rooms & Hours → Room Management (rpc manager_update_branch_rooms, migration 20261206000100) ---- */
const RM_MIGRATION = '20261206000100_branch_room_names.sql';
let RM = { branch: '', names: {} };          // names: unsaved name edits per branch { [locId]: [..] }
function rmCur() { return RM.branch && LOCATIONS.some(l => l.id === RM.branch) ? RM.branch : (DV.branch && DV.branch !== 'all' ? DV.branch : (LOCATIONS[0] || {}).id); }
function rmDraft(locId) {
    if (!RM.names[locId]) RM.names[locId] = Array.from({ length: capOf(locId) }, (_, i) => String((ROOM_NAMES[locId] || [])[i] || ''));
    return RM.names[locId];
}
function rmRender() {
    const sel = document.getElementById('rmBranch'), body = document.getElementById('rmBody');
    if (!body) return;
    RM.branch = (sel && sel.value && LOCATIONS.some(l => l.id === sel.value)) ? sel.value : rmCur();
    if (sel) { sel.innerHTML = LOCATIONS.map(l => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join(''); sel.value = RM.branch; }
    const id = RM.branch, names = rmDraft(id), n = names.length;
    const dirty = names.some((x, i) => x.trim() !== String((ROOM_NAMES[id] || [])[i] || '').trim());
    body.innerHTML = names.map((nm, i) => `<div class="flex items-center gap-2" data-room="${i + 1}">
            <span class="w-16 font-semibold text-sand-800 whitespace-nowrap">Room ${i + 1}</span>
            <input id="rmName_${i + 1}" value="${esc(nm)}" maxlength="40" placeholder="Room ${i + 1}" oninput="rmEdit(${i + 1}, this.value)" class="flex-1 p-1.5 border border-sand-200 rounded-lg">
            ${i === n - 1 && n > 1 ? `<button type="button" onclick="dvArmThen(this, 'Confirm remove?', () => rmRemoveLast(this))" class="px-2 py-1 rounded-lg bg-rose-50 text-rose-800 font-semibold whitespace-nowrap" title="Remove this room (click twice)">Remove</button>`
                                   : '<span class="w-16"></span>'}
        </div>`).join('') +
        `<div class="flex gap-2 pt-1">
            <button type="button" onclick="rmAdd(this)" class="px-3 py-1.5 bg-emerald-100 text-emerald-800 rounded-lg font-bold">+ Add Room</button>
            <button type="button" id="rmSaveBtn" onclick="rmSaveNames(this)" ${dirty ? '' : 'disabled'} class="ml-auto px-3 py-1.5 bg-emerald-700 text-white rounded-lg font-bold disabled:opacity-40">Save room names</button>
        </div>`;
}
function rmEdit(n, value) {
    const names = rmDraft(RM.branch || rmCur()); names[n - 1] = String(value || '').slice(0, 40);
    const b = document.getElementById('rmSaveBtn'); if (b) b.disabled = false;
}
/** Persist count + names for the selected branch, then refresh everything that shows rooms. */
async function rmPersist(count, names, btn) {
    const id = RM.branch || rmCur();
    const say = (t, ok) => mbrSay('rmMsg', t, ok);
    if (!MP.canEdit) { say('Only an owner or manager can change rooms.'); return false; }
    const clean = Array.from({ length: count }, (_, i) => String(names[i] || '').trim().slice(0, 40));
    const label = btn ? btn.innerText : '';
    if (btn) { btn.disabled = true; btn.innerText = 'Saving…'; }
    const branchId = await expResolveBranchUuid(id);
    const { data, error } = branchId ? await sb.rpc('manager_update_branch_rooms', { p_branch_id: branchId, p_rooms: count, p_room_names: clean })
                                     : { data: null, error: { message: 'could not resolve the branch' } };
    if (btn) { btn.disabled = false; btn.innerText = label; }
    if (error) { say(isMissingRpc(error) ? 'Room management is not installed yet — run ' + RM_MIGRATION + ' in Supabase.' : 'Could not save: ' + error.message); return false; }
    const why = { forbidden: 'Only an owner or manager can change rooms.', not_found: 'Branch not found.', invalid: 'Use 1–30 rooms and names of 40 characters or less.',
                  room_in_use: 'That room still has a booking today or later — move those bookings to another room first.' }[data];
    if (why) { say(why); return false; }
    if (data !== 'ok') { say('Unexpected result: ' + data); return false; }
    applyBranchRooms(id, count, clean);
    delete RM.names[id];
    rmRender();
    say('Saved — ' + count + ' room' + (count === 1 ? '' : 's') + ' at ' + ((LOCATIONS.find(l => l.id === id) || {}).name || id) + '.', true);
    if (DV.branch === id) { dvGrid(); dvList(); }                     // Room View columns + names update at once
    if (typeof aGroupCount === 'function' && aGroupCount() > 1) aGroupRender();
    return true;
}
function rmAdd(btn) {
    const id = RM.branch || rmCur(), names = rmDraft(id).slice();
    if (names.length >= 30) { mbrSay('rmMsg', 'A branch can have at most 30 rooms.'); return Promise.resolve(false); }
    names.push('');
    return rmPersist(names.length, names, btn);
}
function rmRemoveLast(btn) {
    const id = RM.branch || rmCur(), names = rmDraft(id).slice();
    if (names.length <= 1) { mbrSay('rmMsg', 'A branch needs at least one room.'); return Promise.resolve(false); }
    names.pop();
    return rmPersist(names.length, names, btn);
}
function rmSaveNames(btn) { const id = RM.branch || rmCur(); const names = rmDraft(id); return rmPersist(names.length, names, btn); }

/* ---- Therapists: directory per branch (read-only; daily roster stays on the Day View) ---- */
async function adTherapistsLoad() {
    const box = document.getElementById('adThBody'); if (!box) return;
    box.innerHTML = '<div class="text-sand-800">Loading…</div>';
    const { data, error } = await sb.from('therapists').select('id,name,loc_id,active').order('name');
    if (error) { box.innerHTML = '<div class="text-rose-700">Could not load therapists: ' + esc(error.message) + '</div>'; return; }
    const rows = data || [];
    box.innerHTML = LOCATIONS.map(l => {
        const list = rows.filter(t => t.loc_id === l.id);
        const on = list.filter(t => t.active !== false), off = list.filter(t => t.active === false);
        return `<div class="border border-sand-200 rounded-xl p-2.5 bg-white"><div class="font-bold text-brand-900 mb-1">${esc(l.name)} <span class="font-normal text-sand-800">· ${on.length} active</span></div>` +
            (on.map(t => `<span class="inline-block m-0.5 px-2 py-0.5 rounded-full th-cap th-cap-free" style="cursor:default">${esc(t.name)}</span>`).join('') || '<span class="text-sand-800">No therapists yet.</span>') +
            (off.length ? `<div class="mt-1 text-[10px] text-sand-800">Inactive: ${off.map(t => esc(t.name)).join(', ')}</div>` : '') + '</div>';
    }).join('');
}
function adTherapistAdd() { mpShow('day'); const el = document.getElementById('thAdd'); if (el) el.classList.remove('hidden'); }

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

/** Save hours for one branch by calling manager_update_branch_hours(p_branch_id uuid, p_open_min, p_close_min), which writes
 *  branches.open_min / close_min permanently. p_branch_id is the branch UUID (expResolveBranchUuid — the same lookup as the
 *  room and membership saves), never the short code. On load, loadLiveCatalog() → applyBranchHours() reads them back.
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
    if (closeMin > 1800) { alert('A past-midnight closing time can be 06:00 at the latest.'); return; }
    btn.disabled = true; btn.innerText = 'Saving…';
    const branchId = await expResolveBranchUuid(locId);
    if (!branchId) { btn.disabled = false; btn.innerText = 'Save Hours'; alert('Could not save: the branch was not found.'); return; }
    const { data, error } = await sb.rpc('manager_update_branch_hours', {
        p_branch_id: branchId, p_open_min: openMin, p_close_min: closeMin
    });
    btn.disabled = false; btn.innerText = 'Save Hours';
    if (error) { alert('Could not save: ' + error.message); return; }
    const why = { forbidden: 'only an owner or manager can change branch hours', not_found: 'the branch was not found',
                  invalid: 'opening must be before closing (closing up to 06:00 next day)' }[data];
    if (data !== 'ok') { alert('Could not save: ' + (why || data)); return; }
    /* Patch the in-memory branch so openOf()/closeOf() reflect the new hours immediately (the database keeps them for reloads). */
    applyBranchHours(locId, openMin, closeMin);
    const loc = LOCATIONS.find(l => l.id === locId);
    alert('Hours saved for ' + (loc ? loc.name : locId) + ': ' + minsToText(openMin) + ' – ' + minsToText(closeMin) + (closeMin >= 1440 ? ' (next day)' : '') + '.');
    await loadLiveCatalog();     // re-read from the database: booking page slots + walk-in form
    mpHoursRender();
    if (DV.branch === locId) { dvGrid(); aUpdateEnds(); }   // Room View timeline uses the new hours at once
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
    if (row) { row.classList[mpDirty(r) ? 'add' : 'remove']('mp-dur-dirty'); row.classList[r.active ? 'remove' : 'add']('mp-dur-off'); }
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
    const sharedHit = mpMenusOrdered().find(m => m.shared > 1 && dirty.some(r => (MP.model.services.find(x => x.id === r.serviceId) || {}).menu_id === m.id));
    if (sharedHit && !confirm('This menu is still shared by ' + sharedHit.shared + ' branches, so saving changes all of them.\nRun migration 20261206000300 to give each branch its own menu. Save anyway?')) return;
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
   24. ADMIN → MEMBERSHIPS
   New / Renewed package (rpc save_membership_purchase) and a branch-locked Excel / CSV bulk upload
   (rpc import_memberships). Both need supabase/migrations/20261205000100_membership_sales_and_import.sql.
   A package is locked to ONE branch (memberships.branch_id): redemption look-ups only search that branch.
   Purchases with Amount > 0 write a membership_sales row → the Day View header adds them to that branch's
   Net Revenue and Cash / UPI / Card totals on the purchase date. Redeeming a session is never revenue.
   ============================================================ */
const MBR_MIGRATION = '20261205000100_membership_sales_and_import.sql';
let MBR_IMP = { rows: [], file: '' };

/** Fill the branch pickers and default dates (called when the Admin view opens). */
function mbrInitForm() {
    const opts = '<option value="">Select branch…</option>' + LOCATIONS.map(l => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('');
    for (const id of ['mbrBranch', 'mbrImpBranch']) {
        const el = document.getElementById(id); if (!el) continue;
        const keep = el.value; el.innerHTML = opts;
        const cur = keep || (document.getElementById('dvBranch') || {}).value || '';
        if (cur && cur !== 'all') el.value = cur;
    }
    const pd = document.getElementById('mbrPurchase'); if (pd && !pd.value) pd.value = ymdLocal(new Date());
}
/** Day View "+ New / Renewed (Admin)" → open Admin → Memberships. */
function mbrOpenAdmin() {
    if (!MP.canEdit) { dvToast('Only an owner or manager can add memberships (Admin → Memberships).', 'err'); return; }
    dvTab('prices'); mbrInitForm();
    const card = document.getElementById('mbrAdminCard'); if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
const mbrSay = (id, text, ok) => { const el = document.getElementById(id); if (el) { el.innerText = text; el.className = 'text-[11px] font-semibold ' + (ok ? 'text-emerald-800' : 'text-rose-700'); } };

/* Field ids of the two membership forms: Admin → Memberships (owner / manager, any branch) and the Day View
   "+ Membership" drawer (front desk too, branch = the Day View branch). Both save through mbrSubmit. */
const MBR_ADMIN_IDS = { type: 'mbrType', kind: 'mbrKind', code: 'mbrCode', holder: 'mbrHolder', phone: 'mbrPhone', amt: 'mbrAmt', mode: 'mbrPayMode',
    sessions: 'mbrSessions', remaining: 'mbrRemaining', purchase: 'mbrPurchase', expires: 'mbrExpires', notes: 'mbrNotes', msg: 'mbrFormMsg' };
const MBR_DV_IDS = { type: 'dmbType', kind: 'dmbKind', code: 'dmbCode', holder: 'dmbHolder', phone: 'dmbPhone', amt: 'dmbAmt', mode: 'dmbPayMode',
    sessions: 'dmbSessions', remaining: 'dmbRemaining', purchase: 'dmbPurchase', expires: 'dmbExpires', notes: null, msg: 'dmbMsg' };

async function mbrSave(btn) {
    const branchCode = String((document.getElementById('mbrBranch') || {}).value || '').trim();
    const r = await mbrSubmit(MBR_ADMIN_IDS, branchCode, btn);
    if (r && r.amt > 0 && DV.date === r.purchase) dvLoad();       // refresh the header revenue / payment-mode totals
    return r;
}

/** Validate + save one New / Renewed membership (rpc save_membership_purchase). Messages go to ids.msg.
 *  → null on failure, else { code, amt, mode, purchase, branchCode, branchId }. */
async function mbrSubmit(ids, branchCode, btn) {
    const v = id => id ? String((document.getElementById(id) || {}).value || '').trim() : '';
    const say = (t, ok) => { mbrSay(ids.msg, t, ok); return null; };
    if (!branchCode || branchCode === 'all') return say('Select the branch this membership belongs to.');
    const type     = v(ids.type) || 'new';
    const kind     = v(ids.kind) || 'membership';
    const code     = v(ids.code).toUpperCase() || null;
    const holder   = v(ids.holder);
    const rawPhone = v(ids.phone);
    const phone    = (!rawPhone || rawPhone.toUpperCase() === 'NA') ? 'NA' : cleanPhone(rawPhone);
    const sessions = Math.round(Number(v(ids.sessions)) || 0);
    const remRaw   = v(ids.remaining);
    const remaining= remRaw === '' ? sessions : Math.round(Number(remRaw));
    const amt      = Math.round(Number(v(ids.amt)) || 0);
    const mode     = amt > 0 ? (v(ids.mode) || 'cash') : 'legacy';
    const purchase = v(ids.purchase) || ymdLocal(new Date());
    const expires  = v(ids.expires) || null;
    const notes    = v(ids.notes) || null;
    if (!holder) return say('Enter the guest name.');
    if (!sessions || sessions < 1) return say('Enter the total sessions (minimum 1).');
    if (!Number.isInteger(remaining) || remaining < 0 || remaining > sessions) return say('Remaining sessions must be between 0 and ' + sessions + '.');
    if (amt < 0) return say('Amount cannot be negative.');
    if (amt > 0 && !['cash', 'upi', 'card'].includes(mode)) return say('Choose Cash, UPI or Card for the payment.');
    if (phone !== 'NA' && !PHONE_RE.test(phone)) return say('Enter a valid 10-digit contact, leave it blank, or type NA.');
    if (expires && expires < purchase) return say('The expiry date is before the purchase date.');

    const label = btn ? btn.innerText : '';
    if (btn) { btn.disabled = true; btn.innerText = 'Saving…'; }
    const done = () => { if (btn) { btn.disabled = false; btn.innerText = label || 'Save membership'; } };
    const branchId = await expResolveBranchUuid(branchCode);
    if (!branchId) { done(); return say('Could not resolve the branch.'); }
    const { data, error } = await sb.rpc('save_membership_purchase', {
        p_branch_id: branchId, p_kind: kind, p_code: code, p_holder_name: holder, p_phone: phone,
        p_total_sessions: sessions, p_remaining_sessions: remaining, p_amount_paid: amt, p_payment_mode: mode,
        p_purchase_date: purchase, p_expires_on: expires, p_purchase_type: type, p_notes: notes
    });
    done();
    if (error) return say(isMissingRpc(error) ? 'The membership database update is not installed yet — run ' + MBR_MIGRATION + ' in Supabase.' : 'Could not save: ' + error.message);
    const why = {
        forbidden: 'You are not allowed to add memberships for this branch.',
        invalid_kind: 'Choose Membership or Gift Certificate.', invalid_type: 'Choose New or Renewed.',
        invalid_sessions: 'Sessions must be a positive number.', invalid_remaining: 'Remaining sessions must be between 0 and the total.',
        invalid_amount: 'Amount cannot be negative.', invalid_payment_mode: 'Choose Cash, UPI or Card for the payment.',
        invalid_name: 'Enter the guest name.',
        code_exists: 'M-No ' + ((data && data.code) || code) + ' already exists at this branch. Choose "Renewed" to renew it, or use another M-No.'
    }[data && data.status];
    if (why) return say(why);
    if (!data || data.status !== 'ok') return say('Unexpected result: ' + JSON.stringify(data));
    const today = ymdLocal(new Date());
    say('Saved ' + data.code + (type === 'renewed' ? ' (renewed)' : '') +
        (amt > 0 ? ' — ' + money(amt) + ' ' + pmShort(mode) + ' counted in ' + (purchase === today ? "today's" : purchase + "'s") + ' revenue.' : ' — no revenue (amount 0).'), true);
    for (const f of ['holder', 'phone', 'sessions', 'remaining', 'amt', 'code', 'notes', 'expires']) { const el = ids[f] && document.getElementById(ids[f]); if (el) el.value = ''; }
    return { code: data.code, amt, mode, purchase, branchCode, branchId, type };
}

/* ---- Day View "+ Membership" drawer (front desk + managers) ---- */
function dvMbrOpen() {
    const d = document.getElementById('dvMbrDrawer'); if (!d) return;
    if (!V2) { dvToast('Memberships need the shared (v2) database.', 'err'); return; }
    if (MP.view === 'prices') mpShow('day');
    const lbl = document.getElementById('dmbBranchLbl');
    const br = DV.branch && DV.branch !== 'all' ? LOCATIONS.find(l => l.id === DV.branch) : null;
    if (lbl) lbl.innerText = br ? 'Branch: ' + br.name + ' (locked)' : 'Pick one branch in the top bar first';
    const pd = document.getElementById('dmbPurchase'); if (pd && !pd.value) pd.value = ymdLocal(new Date());
    mbrSay('dmbMsg', br ? '' : 'Select a single branch in the top bar — the membership is locked to that branch.', !!br);
    d.classList.remove('hidden');
    const h = document.getElementById('dmbHolder'); if (h && h.focus) h.focus();
}
function dvMbrClose() { const d = document.getElementById('dvMbrDrawer'); if (d) d.classList.add('hidden'); }
async function dvMbrSave(btn) {
    const r = await mbrSubmit(MBR_DV_IDS, DV.branch, btn);
    if (!r) return null;
    /* the header updates at once (Net Revenue · Memberships · Payment Modes), then the day reloads from the database */
    if (r.amt > 0 && r.purchase === DV.date) {
        DV.mbrSales = (DV.mbrSales || []).concat([{ amount: r.amt, payment_mode: r.mode, branch_id: r.branchId, purchase_type: r.type }]);
        dvKpi();
    }
    dvMbrClose();
    document.getElementById('dmbPurchase').value = '';
    dvToast('Membership ' + r.code + ' saved' + (r.amt > 0 ? ' — ' + money(r.amt) + ' ' + pmShort(r.mode) + ' added to revenue.' : ' (no amount).'), 'ok');
    if (r.amt > 0) dvLoad();
    return r;
}

/* ---------------- Excel / CSV bulk upload ---------------- */
const MBR_TEMPLATE_HEADERS = ['Name', 'Contact', 'M-No', 'Amount', 'Sessions', 'SessionsRemaining', 'Purchase Date', 'ExpiryDate', 'New or Renewed'];
/* normalised header (lower case, letters + digits only) → field */
const MBR_HEADER_MAP = {
    name: 'name', guestname: 'name', holdername: 'name', membername: 'name',
    contact: 'contact', phone: 'contact', mobile: 'contact', contactno: 'contact',
    mno: 'code', membershipno: 'code', code: 'code', membershipcode: 'code', mnumber: 'code',
    amount: 'amount', amountpaid: 'amount',
    sessions: 'sessions', totalsessions: 'sessions',
    sessionsremaining: 'remaining', remaining: 'remaining', remainingsessions: 'remaining',
    purchasedate: 'purchase', purchased: 'purchase', dateofpurchase: 'purchase',
    expirydate: 'expiry', expiry: 'expiry', expireson: 'expiry', expires: 'expiry',
    neworrenewed: 'type', newrenewed: 'type', type: 'type',
    paymentmode: 'mode', mode: 'mode'
};
const MBR_REQUIRED = ['name', 'code', 'sessions'];

/** Download a ready-to-fill CSV with the exact headers. */
function mbrTemplateCsv() {
    const today = ymdLocal(new Date());
    const body = [MBR_TEMPLATE_HEADERS.join(','),
        ['Asha Verma', '9876543210', 'M-1', '0', '10', '6', '2026-06-15', '2027-06-14', 'New'].join(','),
        ['Rohan Mehta', '9811122233', 'M-2', '25000', '12', '12', today, '', 'Renewed'].join(',')].join('\n') + '\n';
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([body], { type: 'text/csv;charset=utf-8;' }));
    link.download = 'membership_import_template.csv';
    document.body.appendChild(link); link.click(); link.remove();
    return body;
}

/** RFC 4180 CSV → array of rows (quoted fields, "" escapes, commas / newlines inside quotes, CRLF, BOM). */
function mbrParseCsv(text) {
    const s = String(text || '').replace(/^﻿/, '');
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (q) {
            if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; }
            else f += c;
        } else if (c === '"') q = true;
        else if (c === ',') { row.push(f); f = ''; }
        else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
        else f += c;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows;
}

/** Minimal zero-dependency ZIP reader (stored + deflate via the browser's DecompressionStream). → { path: {method, data} } */
function mbrUnzip(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let e = u8.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('This is not a valid .xlsx file.');
    const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
    const files = {}, dec = new TextDecoder();
    for (let i = 0; i < n && dv.getUint32(p, true) === 0x02014b50; i++) {
        const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
        const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
        const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
        const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
        files[name] = { method, data: u8.subarray(start, start + csize) };
        p += 46 + nlen + xlen + clen;
    }
    return files;
}
async function mbrInflate(f) {
    if (f.method === 0) return f.data;
    if (f.method !== 8) throw new Error('Unsupported compression in this .xlsx file.');
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open .xlsx files — save the sheet as CSV and upload that.');
    const stream = new Blob([f.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}
/** First worksheet of an .xlsx → array of rows (strings / numbers). Shared strings, inline strings and numbers. */
async function mbrParseXlsx(buf) {
    const files = mbrUnzip(buf), dec = new TextDecoder();
    const txt = async n => files[n] ? dec.decode(await mbrInflate(files[n])) : '';
    const unx = s => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d)).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/&amp;/g, '&');
    const texts = x => unx([...String(x).matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join(''));
    const shared = [...(await txt('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => texts(m[1]));
    let sheet = 'xl/worksheets/sheet1.xml';
    const rid = ((await txt('xl/workbook.xml')).match(/<sheet\b[^>]*\br:id="([^"]+)"/) || [])[1];
    if (rid) {
        const rel = [...(await txt('xl/_rels/workbook.xml.rels')).matchAll(/<Relationship\b[^>]*>/g)].map(m => m[0]).find(r => r.includes('Id="' + rid + '"'));
        const target = rel && (rel.match(/Target="([^"]+)"/) || [])[1];
        if (target) sheet = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
    }
    const xml = await txt(sheet);
    if (!xml) throw new Error('No worksheet found in this .xlsx file.');
    const colIdx = ref => [...ref].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    const rows = [];
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const row = [];
        for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
            const at = cm[1], body = cm[2] || '';
            const ref = (at.match(/\br="([A-Z]+)\d+"/) || [])[1];
            const t = (at.match(/\bt="(\w+)"/) || [])[1];
            const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
            const val = t === 's' ? (shared[Number(v)] ?? '') : t === 'inlineStr' ? texts(body)
                : (t === 'str' || t === 'b' || t === 'e') ? unx(v || '') : (v === undefined ? '' : Number(v));
            row[ref ? colIdx(ref) : row.length] = val;
        }
        rows.push(Array.from(row, x => x === undefined ? '' : x));
    }
    return rows;
}

/** Excel serial number, YYYY-MM-DD, DD/MM/YYYY (also - or .), or "5 Dec 2026" / "5-Dec-26" → 'YYYY-MM-DD'; '' when blank; null when invalid. */
function mbrDate(v) {
    if (v === '' || v == null) return '';
    const ok = (y, m, d) => { const dt = new Date(Date.UTC(y, m - 1, d)); return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? y + '-' + pad2(m) + '-' + pad2(d) : null; };
    const y4 = y => y < 100 ? 2000 + y : y;
    if (typeof v === 'number' || /^\d{5}(\.\d+)?$/.test(String(v).trim())) {
        const n = Math.floor(Number(v)); if (n < 20000 || n > 80000) return null;      // ~1954 … 2119
        const d = new Date(Date.UTC(1899, 11, 30) + n * 864e5);
        return ok(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
    const s = String(v).trim();
    let m;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/))) return ok(+m[1], +m[2], +m[3]);
    if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/))) return ok(y4(+m[3]), +m[2], +m[1]);          // DD/MM/YYYY
    const mon = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    if ((m = s.match(/^(\d{1,2})[\s\-/]+([A-Za-z]{3,})[\s\-/,]+(\d{2,4})$/)) && mon.includes(m[2].slice(0, 3).toLowerCase()))
        return ok(y4(+m[3]), mon.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1]);
    return null;
}

/** Table (header row + data rows) → { rows: [{line, name, contact, code, amount, sessions, remaining, purchase, expiry, type, mode, errs, warns}], missing } */
function mbrRowsFromTable(table) {
    const t = (table || []).filter(r => r && r.some(c => String(c).trim() !== ''));
    if (!t.length) return { rows: [], missing: MBR_REQUIRED.slice(), cols: {} };
    const cols = {};
    t[0].forEach((h, i) => { const f = MBR_HEADER_MAP[String(h).toLowerCase().replace(/[^a-z0-9]/g, '')]; if (f && cols[f] === undefined) cols[f] = i; });
    const missing = MBR_REQUIRED.filter(f => cols[f] === undefined);
    const today = ymdLocal(new Date());
    const seen = {};
    const rows = t.slice(1).map((r, i) => {
        const g = f => cols[f] === undefined ? '' : (r[cols[f]] === undefined ? '' : r[cols[f]]);
        const str = f => String(g(f)).trim();
        const num = f => { const x = String(g(f)).replace(/[,\s₹]/g, ''); return x === '' ? '' : Number(x); };
        const errs = [], warns = [];
        const name = str('name');
        let code = str('code').toUpperCase().replace(/\s+/g, '');
        if (/^\d+$/.test(code)) code = 'M-' + code;
        else if (/^(M|GC)(\d+)$/.test(code)) code = code.replace(/^(M|GC)(\d+)$/, '$1-$2');
        const amount = num('amount'), sessions = num('sessions'), remRaw = num('remaining');
        const remaining = remRaw === '' ? sessions : remRaw;
        const pRaw = mbrDate(g('purchase')), eRaw = mbrDate(g('expiry'));
        const typeRaw = str('type').toLowerCase();
        const type = !typeRaw || typeRaw.startsWith('new') ? 'new' : typeRaw.startsWith('renew') ? 'renewed' : null;
        const rawPhone = String(g('contact')).trim();
        const phone = !rawPhone || rawPhone.toUpperCase() === 'NA' ? 'NA' : cleanPhone(rawPhone.replace(/\.0$/, ''));
        const modeRaw = str('mode').toLowerCase();
        if (!name) errs.push('name missing');
        if (!code) errs.push('M-No missing');
        if (sessions === '' || !Number.isInteger(sessions) || sessions < 1) errs.push('Sessions must be a whole number ≥ 1');
        if (remaining !== '' && (!Number.isInteger(remaining) || remaining < 0 || (Number.isInteger(sessions) && remaining > sessions))) errs.push('SessionsRemaining must be 0…Sessions');
        if (amount !== '' && (!Number.isFinite(amount) || amount < 0)) errs.push('Amount must be 0 or more');
        if (pRaw === null) errs.push('Purchase Date not understood');
        if (eRaw === null) errs.push('ExpiryDate not understood');
        if (type === null) errs.push('"New or Renewed" must be New or Renewed');
        if (modeRaw && !['cash', 'upi', 'card'].includes(modeRaw)) errs.push('Payment mode must be Cash, UPI or Card');
        if (phone !== 'NA' && !PHONE_RE.test(phone)) warns.push('contact is not a 10-digit mobile (saved as typed)');
        if (code) { if (seen[code]) errs.push('duplicate M-No in this file (row ' + seen[code] + ')'); else seen[code] = i + 2; }
        const purchase = pRaw || today;
        if (eRaw && purchase && eRaw < purchase) warns.push('expiry is before the purchase date');
        const amt = amount === '' ? 0 : Math.round(amount);
        if (amt > 0 && purchase === today) warns.push('counts in today\'s revenue');
        return { line: i + 2, name, contact: phone === 'NA' ? 'NA' : (PHONE_RE.test(phone) ? phone : rawPhone), code, amount: amt,
                 sessions, remaining, purchase, expiry: eRaw || '', type: type || 'new', mode: modeRaw, errs, warns };
    });
    return { rows, missing, cols };
}

async function mbrImpFileChosen(input) {
    const f = input && input.files && input.files[0];
    MBR_IMP = { rows: [], file: '', missing: [] };
    mbrSay('mbrImpMsg', '', true);
    if (!f) return mbrPreviewRender();
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    try {
        let table;
        if (ext === 'csv') table = mbrParseCsv(await f.text());
        else if (ext === 'xlsx') table = await mbrParseXlsx(await f.arrayBuffer());
        else if (ext === 'xls') return mbrSay('mbrImpMsg', 'Old .xls files cannot be read in the browser. Open it in Excel and "Save As" .xlsx or CSV, then upload that.');
        else return mbrSay('mbrImpMsg', 'Choose a .xlsx or .csv file.');
        const parsed = mbrRowsFromTable(table);
        MBR_IMP = { rows: parsed.rows, file: f.name, missing: parsed.missing };
    } catch (e) { return mbrSay('mbrImpMsg', 'Could not read ' + f.name + ': ' + (e && e.message || e)); }
    mbrPreviewRender();
}

/** Live preview with OK / error / warning badges; enables "Confirm & Import X Members". */
function mbrPreviewRender() {
    const box = document.getElementById('mbrImpPreview'), btn = document.getElementById('mbrImpBtn');
    const rows = MBR_IMP.rows || [], good = rows.filter(r => !r.errs.length);
    const branch = (document.getElementById('mbrImpBranch') || {}).value || '';
    if (MBR_IMP.missing && MBR_IMP.missing.length && MBR_IMP.file) {
        const lbl = { name: 'Name', code: 'M-No', sessions: 'Sessions' };
        mbrSay('mbrImpMsg', 'Missing column(s): ' + MBR_IMP.missing.map(m => lbl[m]).join(', ') + '. Use the sample template headers.');
    } else if (MBR_IMP.file) {
        mbrSay('mbrImpMsg', MBR_IMP.file + ': ' + rows.length + ' row(s) · ' + good.length + ' ready · ' + (rows.length - good.length) + ' with errors (skipped)' + (branch ? '' : ' · select the branch first'), !!good.length && !!branch);
    }
    if (box) box.innerHTML = rows.length ? '<table class="w-full text-[11px] border-collapse"><thead><tr class="bg-sand-100 text-left">' +
        ['Row', 'Status', 'Name', 'Contact', 'M-No', 'Amount', 'Sessions', 'Remaining', 'Purchase', 'Expiry', 'Type'].map(h => '<th class="px-2 py-1">' + h + '</th>').join('') + '</tr></thead><tbody>' +
        rows.map(r => '<tr class="border-t border-sand-100' + (r.errs.length ? ' bg-rose-50' : '') + '">' +
            '<td class="px-2 py-1">' + r.line + '</td><td class="px-2 py-1">' +
            (r.errs.length ? '<span class="mbr-badge mbr-bad">' + esc(r.errs.join('; ')) + '</span>' : '<span class="mbr-badge mbr-ok">OK</span>') +
            (r.warns.length ? ' <span class="mbr-badge mbr-warn">' + esc(r.warns.join('; ')) + '</span>' : '') + '</td>' +
            [r.name, r.contact, r.code, r.amount ? money(r.amount) : '0', r.sessions, r.remaining, r.purchase, r.expiry || '—', r.type === 'renewed' ? 'Renewed' : 'New']
                .map(x => '<td class="px-2 py-1 whitespace-nowrap">' + esc(x) + '</td>').join('') + '</tr>').join('') + '</tbody></table>' : '';
    if (btn) {
        btn.classList[rows.length ? 'remove' : 'add']('hidden');
        btn.disabled = !good.length || !branch;
        btn.innerText = 'Confirm & Import ' + good.length + ' Member' + (good.length === 1 ? '' : 's');
    }
}

async function mbrImportConfirm(btn) {
    const branchCode = (document.getElementById('mbrImpBranch') || {}).value || '';
    if (!branchCode || branchCode === 'all') return mbrSay('mbrImpMsg', 'Select the branch these memberships belong to.');
    const good = (MBR_IMP.rows || []).filter(r => !r.errs.length);
    if (!good.length) return mbrSay('mbrImpMsg', 'No valid rows to import.');
    const mode = (document.getElementById('mbrImpMode') || {}).value || 'cash';
    const branchId = await expResolveBranchUuid(branchCode);
    if (!branchId) return mbrSay('mbrImpMsg', 'Could not resolve the branch.');
    const payload = good.map(r => ({ code: r.code, holder_name: r.name, phone: r.contact, amount: r.amount,
        total_sessions: r.sessions, remaining_sessions: r.remaining, purchase_date: r.purchase, expires_on: r.expiry || null,
        purchase_type: r.type, payment_mode: r.amount > 0 ? (r.mode || mode) : 'legacy' }));
    if (btn) { btn.disabled = true; btn.innerText = 'Importing…'; }
    const tot = { inserted: 0, updated: 0, sales: 0, errors: [] };
    for (let i = 0; i < payload.length; i += 500) {
        const { data, error } = await sb.rpc('import_memberships', { p_branch_id: branchId, p_rows: payload.slice(i, i + 500) });
        if (error || !data || data.status !== 'ok') {
            const msg = error ? (isMissingRpc(error) ? 'The membership database update is not installed yet — run ' + MBR_MIGRATION + ' in Supabase.' : error.message)
                : ({ forbidden: 'Only an owner or manager can import memberships for this branch.', no_rows: 'No rows to import.', too_many_rows: 'Too many rows in one batch.' })[data && data.status] || ('Unexpected result: ' + JSON.stringify(data));
            if (btn) { btn.disabled = false; btn.innerText = 'Confirm & Import ' + good.length + ' Members'; }
            return mbrSay('mbrImpMsg', (i ? 'Imported the first ' + i + ' rows, then stopped: ' : '') + msg);
        }
        tot.inserted += data.inserted || 0; tot.updated += data.updated || 0; tot.sales += data.sales || 0; tot.errors.push(...(data.errors || []));
    }
    MBR_IMP = { rows: [], file: '', missing: [] };
    const f = document.getElementById('mbrImpFile'); if (f) f.value = '';
    mbrPreviewRender();
    mbrSay('mbrImpMsg', 'Imported to ' + ((LOCATIONS.find(l => l.id === branchCode) || {}).name || branchCode) + ': ' + tot.inserted + ' new, ' + tot.updated + ' updated' +
        (tot.sales ? ', ' + tot.sales + ' sale(s) with an amount recorded as revenue on their purchase date' : '') +
        (tot.errors.length ? '. ' + tot.errors.length + ' row(s) refused by the database: ' + tot.errors.slice(0, 5).map(e => (e.code || 'row ' + e.row) + ' (' + e.reason + ')').join(', ') : '.'), !tot.errors.length);
    if (tot.sales) dvLoad();
    return tot;
}

