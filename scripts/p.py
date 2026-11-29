import sys
SRC = '/Users/ab/Desktop/LaBella Live/src/app.js'
with open(SRC,'r',encoding='utf-8') as f: s = f.read()
n = [0]
def R(lbl,a,b):
    global s
    if a not in s: print('FAIL:',lbl,file=sys.stderr); sys.exit(1)
    s=s.replace(a,b,1); n[0]+=1; print('OK:',lbl)

# 1a
R('1a',
 'let TH = { date: null, loc: null, roster: [], bookings: [], cands: [] };',
 'let TH = { date: null, loc: null, roster: [], bookings: [], cands: [] };\n'
 'let BRANCH_THERAPISTS = {}; // id->name, pre-fetched in dvLoad() for v2'
)
# 2a
R('2a',
 'const FEATURES = Object.assign({ addons: false, roomAssign: false, adjustSession: false }, CFG.features || {});',
 'const FEATURES = Object.assign({ addons: false, roomAssign: false, adjustSession: false, memberships: false }, CFG.features || {});'
)


# 1b
_1b_old = (
    "    DV.rows = (data || []).sort((a, b) => a.start_min - b.start_min);\n"
    "    dvKpi(); dvGrid(); dvList(); thLoad(); expLoad();\n"
    "}"
)
_1b_new = (
    "    DV.rows = (data || []).sort((a, b) => a.start_min - b.start_min);\n"
    "    // Part 1: pre-fetch id->name for therapists so dvGrid/dvList always\n"
    "    // resolve therapist_id_2 names (never show raw UUID).\n"
    "    if (V2) {\n"
    "        const thQ = DV.branch === 'all'\n"
    "            ? sb.from('therapists').select('id,name')\n"
    "            : sb.from('therapists').select('id,name').eq('loc_id', DV.branch);\n"
    "        const { data: thData } = await thQ;\n"
    "        BRANCH_THERAPISTS = {};\n"
    "        (thData || []).forEach(t => { BRANCH_THERAPISTS[t.id] = t.name; });\n"
    "    }\n"
    "    dvKpi(); dvGrid(); dvList(); thLoad(); expLoad();\n"
    "}"
)
R('1b', _1b_old, _1b_new)


# 1c
_1c_old = (
    '        /* resolve therapist name(s) for a booking: "Eva" or "Eva + Priya" */\n'
    "        const therNames = b => {\n"
    "            const t1 = b.therapist_name ? esc(b.therapist_name) : '';\n"
    "            const t2name = b.therapist_id_2\n"
    "                ? (TH.roster.find(r => r.therapist_id === b.therapist_id_2)?.name || '')\n"
    "                : '';\n"
    "            const t2 = t2name ? esc(t2name) : '';\n"
    "            if (t1 && t2) return t1 + ' + ' + t2;\n"
    "            return t1 || t2;\n"
    "        };"
)
_1c_new = (
    "        /* resolve therapist name(s): 'Eva' or 'Eva + Priya'\n"
    "           BRANCH_THERAPISTS loaded first in dvLoad(); TH.roster as fallback. */\n"
    "        const resolveThName = (tid, fb) =>\n"
    "            (tid && BRANCH_THERAPISTS[tid])\n"
    "            || (tid && TH.roster.find(r => r.therapist_id === tid)?.name)\n"
    "            || fb || '';\n"
    "        const therNames = b => {\n"
    "            const t1 = esc(resolveThName(b.therapist_id, b.therapist_name));\n"
    "            const t2 = b.therapist_id_2 ? esc(resolveThName(b.therapist_id_2, '')) : '';\n"
    "            if (t1 && t2) return t1 + ' + ' + t2;\n"
    "            return t1 || t2;\n"
    "        };"
)

# 1d - dvList 2nd therapist using BRANCH_THERAPISTS
R("1d", src[69326:69507], src[69326:69507].replace("TH.roster.find(r => r.therapist_id === b.therapist_id_2)?.name || b.therapist_id_2", "BRANCH_THERAPISTS[b.therapist_id_2] || TH.roster.find(r => r.therapist_id === b.therapist_id_2)?.name || b.therapist_id_2"))
# 1e - dvCsv therapist_2 using BRANCH_THERAPISTS

# 1f - thLoad calls dvList+dvGrid after roster
_1f_old = (
    "    TH.bookings = DV.rows.filter(b => b.status === 'confirmed' && (b.therapist_id || b.therapist_id_2));\n"
    "\n"
    "    document.getElementById('tLoc').value = DV.branch;\n"
    "    thLoadDir();\n"
    "    thRenderGrid();\n"
    "}"
)
_1f_new = (
    "    TH.bookings = DV.rows.filter(b => b.status === 'confirmed' && (b.therapist_id || b.therapist_id_2));\n"
    "\n"
    "    document.getElementById('tLoc').value = DV.branch;\n"
    "    thLoadDir();\n"
    "    thRenderGrid();\n"
    "    // Part 1: re-render booking cards + room view now that TH.roster is populated\n"
    "    dvList(); dvGrid();\n"
    "}"
)
R('1f', _1f_old, _1f_new)

# 2b - dvInitPickers strips membership option
_2b_old = "    document.getElementById('aAddonWrap').classList[FEATURES.addons ? 'remove' : 'add']('hidden');"
_2b_new = (
    "    document.getElementById('aAddonWrap').classList[FEATURES.addons ? 'remove' : 'add']('hidden');\n"
    "    // Part 2: hide Membership/GC option from walk-in payment dropdown when flag is off\n"
    "    if (!FEATURES.memberships) {\n"
    "        document.querySelectorAll('#aPayMethod option[value=\"membership\"]').forEach(o => o.remove());\n"
    "    }"
)
R('2b', _2b_old, _2b_new)
# 2e - billing panel membership option gated
_2e_old = (
    "    const pmLabels = { pending: 'Pending', cash: 'Cash', upi: 'UPI', upi2: 'UPI 2', card: 'Card', membership: 'Membership / GC' };\n"
    "    const pmOpts = ['pending','cash','upi','upi2','card','membership'].map(pm =>"
)
_2e_new = (
    "    const pmLabels = { pending: 'Pending', cash: 'Cash', upi: 'UPI', upi2: 'UPI 2', card: 'Card', membership: 'Membership / GC' };\n"
    "    // Part 2: exclude Membership/GC when flag is off\n"
    "    const pmKeys = FEATURES.memberships\n"
    "        ? ['pending','cash','upi','upi2','card','membership']\n"
    "        : ['pending','cash','upi','upi2','card'];\n"
    "    const pmOpts = pmKeys.map(pm =>"
)
R('2e', _2e_old, _2e_new)

# 3a - mpHoursRender: add past-midnight checkbox
_3a_old = (
    '/** Render one row per branch with open/close time pickers. */\n'
    'function mpHoursRender() {\n'
    '    const box = document.getElementById(\'mpHoursBody\');\n'
    '    if (!box || !MP.canEdit) return;\n'
    '    /* Helper: convert total-minutes integer (0\u20131470) to HH:MM string for <input type="time"> */\n'
    '    const toHHMM = m => {\n'
    '        if (m == null) return \'\';\n'
    '        const h = Math.floor(m / 60) % 24, mm = m % 60;\n'
    '        return String(h).padStart(2, \'0\') + \':\' + String(mm).padStart(2, \'0\');\n'
    '    };\n'
    '    box.innerHTML = LOCATIONS.map(loc => {\n'
    '        const ov = toHHMM(loc.openMin != null ? loc.openMin : RULES.openMin);\n'
    '        const cv = toHHMM(loc.closeMin != null ? loc.closeMin : RULES.closeMin);\n'
    '        return `<div class="flex flex-wrap items-center gap-3 py-2 border-b border-sand-100 last:border-0">\n'
    '            <span class="font-semibold text-brand-900 w-40 shrink-0">${esc(loc.name)}</span>\n'
    '            <label class="flex items-center gap-1">Open\n'
    '                <input type="time" id="mpHoOpen_${esc(loc.id)}" value="${ov}" step="1800"\n'
    '                       class="p-1.5 border border-sand-200 rounded-lg text-xs">\n'
    '            </label>\n'
    '            <label class="flex items-center gap-1">Close\n'
    '                <input type="time" id="mpHoClose_${esc(loc.id)}" value="${cv}" step="1800"\n'
    '                       class="p-1.5 border border-sand-200 rounded-lg text-xs">\n'
    '            </label>\n'
    '            <button onclick="mpSaveHours(\'${esc(loc.id)}\', this)"\n'
    '                    class="px-3 py-1.5 bg-emerald-700 text-white font-bold rounded-lg text-xs">Save Hours</button>\n'
    '        </div>`;\n'
    '    }).join(\'\') || \'<div class="text-sand-800">No branches found.</div>\';\n'
    '}'
)

_3a_new = (
    '/** Render one row per branch with open/close time pickers.\n'
    ' *  Supports post-midnight closing times (closeMin >= 1440).\n'
    ' *  When closeMin >= 1440 the time input shows (closeMin - 1440) and\n'
    ' *  the "Next day" checkbox is auto-checked. */\n'
    'function mpHoursRender() {\n'
    '    const box = document.getElementById(\'mpHoursBody\');\n'
    '    if (!box || !MP.canEdit) return;\n'
    '    /* Helper: values >= 1440 are wrapped: 1440 -> 00:00, 1470 -> 00:30. */\n'
    '    const toHHMM = m => {\n'
    '        if (m == null) return \'\';\n'
    '        const w = m >= 1440 ? m - 1440 : m;\n'
    '        const h = Math.floor(w / 60) % 24, mm = w % 60;\n'
    '        return String(h).padStart(2, \'0\') + \':\' + String(mm).padStart(2, \'0\');\n'
    '    };\n'
    '    box.innerHTML = LOCATIONS.map(loc => {\n'
    '        const rawOpen  = loc.openMin  != null ? loc.openMin  : RULES.openMin;\n'
    '        const rawClose = loc.closeMin != null ? loc.closeMin : RULES.closeMin;\n'
    '        const ov = toHHMM(rawOpen), cv = toHHMM(rawClose);\n'
    '        const isMN = rawClose >= 1440;\n'
    '        const lid = esc(loc.id);\n'
    '        return `<div class="flex flex-wrap items-center gap-3 py-2 border-b border-sand-100 last:border-0">\n'
    '            <span class="font-semibold text-brand-900 w-40 shrink-0">${esc(loc.name)}</span>\n'
    '            <label class="flex items-center gap-1">Open\n'
    '                <input type="time" id="mpHoOpen_${lid}" value="${ov}" step="1800"\n'
    '                       class="p-1.5 border border-sand-200 rounded-lg text-xs">\n'
    '            </label>\n'
    '            <label class="flex items-center gap-1">Close\n'
    '                <input type="time" id="mpHoClose_${lid}" value="${cv}" step="1800"\n'
    '                       oninput="mpHoursAutoMidnight(\'${lid}\')"\n'
    '                       class="p-1.5 border border-sand-200 rounded-lg text-xs">\n'
    '            </label>\n'
    '            <label class="flex items-center gap-1 text-xs font-semibold text-indigo-800"\n'
    '                   title="Check when the branch closes after midnight (e.g. 12:00 AM)">\n'
    '                <input type="checkbox" id="mpHoMidnight_${lid}" ${isMN ? \'checked\' : \'\'}\n'
    '                       class="accent-indigo-700"> Next day (past midnight)\n'
    '            </label>\n'
    '            <button onclick="mpSaveHours(\'${lid}\', this)"\n'
    '                    class="px-3 py-1.5 bg-emerald-700 text-white font-bold rounded-lg text-xs">Save Hours</button>\n'
    '        </div>`;\n'
    '    }).join(\'\') || \'<div class="text-sand-800">No branches found.</div>\';\n'
    '}\n'
    '/** Auto-check the "Next day" checkbox when close <= open (e.g. 00:00). */\n'
    'function mpHoursAutoMidnight(locId) {\n'
    '    const ov = document.getElementById(\'mpHoOpen_\'  + locId)?.value;\n'
    '    const cv = document.getElementById(\'mpHoClose_\' + locId)?.value;\n'
    '    const cb = document.getElementById(\'mpHoMidnight_\' + locId);\n'
    '    if (!ov || !cv || !cb) return;\n'
    '    const toM = v => { const [h, m] = v.split(\':\').map(Number); return h * 60 + m; };\n'
    '    if (toM(cv) <= toM(ov)) cb.checked = true;\n'
    '}'
)

# 3b - mpSaveHours handles past-midnight checkbox
_3b_old = (
    '/** Save hours for one branch by calling manager_update_branch_hours(p_branch_id, p_open_min, p_close_min). */\n'
    'async function mpSaveHours(locId, btn) {\n'
    '    if (!MP.canEdit) return;\n'
    '    const toMins = v => { if (!v) return null; const [h, m] = v.split(\':\').map(Number); return h * 60 + m; };\n'
    '    const openVal  = document.getElementById(\'mpHoOpen_\'  + locId)?.value;\n'
    '    const closeVal = document.getElementById(\'mpHoClose_\' + locId)?.value;\n'
    '    const openMin  = toMins(openVal);\n'
    '    const closeMin = toMins(closeVal);\n'
    '    if (openMin == null || closeMin == null) { alert(\'Enter both opening and closing times.\'); return; }\n'
    '    if (closeMin <= openMin) { alert(\'Closing time must be after opening time.\'); return; }'
)
_3b_new = (
    '/** Save hours for one branch by calling manager_update_branch_hours(p_branch_id, p_open_min, p_close_min).\n'
    ' *  When "Next day (past midnight)" is checked, 1440 is added so\n'
    ' *  00:00 saves as 1440 and 00:30 saves as 1470. */\n'
    'async function mpSaveHours(locId, btn) {\n'
    '    if (!MP.canEdit) return;\n'
    '    const toMins = v => { if (!v) return null; const [h, m] = v.split(\':\').map(Number); return h * 60 + m; };\n'
    '    const openVal  = document.getElementById(\'mpHoOpen_\'  + locId)?.value;\n'
    '    const closeVal = document.getElementById(\'mpHoClose_\' + locId)?.value;\n'
    '    const openMin  = toMins(openVal);\n'
    '    let   closeMin = toMins(closeVal);\n'
    '    if (openMin == null || closeMin == null) { alert(\'Enter both opening and closing times.\'); return; }\n'
    '    // Apply next-day offset: checkbox checked OR auto-detect (close <= open with small value)\n'
    '    const mnCb = document.getElementById(\'mpHoMidnight_\' + locId);\n'
    '    if (mnCb ? mnCb.checked : (closeMin <= openMin && closeMin <= 30)) closeMin += 1440;\n'
    '    if (closeMin <= openMin) { alert(\'Closing time must be after opening time (or tick "Next day (past midnight)").\'); return; }'
)
R('3b', _3b_old, _3b_new)

with open(SRC, 'w', encoding='utf-8') as f: f.write(s)
print('Done. Total changes:', n[0])


R('3a', _3a_old, _3a_new)



R('1c', _1c_old, _1c_new)


