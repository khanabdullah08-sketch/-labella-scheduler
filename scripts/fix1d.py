"""Patch app.js — Parts 1a-1f, 2a-2e, 3a-3b"""
import sys
APP = '/Users/ab/Desktop/LaBella Live/src/app.js'
with open(APP, 'r', encoding='utf-8') as f:
    s = f.read()

def R(lbl, old, new):
    global s
    if old not in s:
        if new in s:
            print('SKIP (already):', lbl); return
        print('FAIL:', lbl, file=sys.stderr); sys.exit(1)
    s = s.replace(old, new, 1)
    print('OK:', lbl)

# 1a — BRANCH_THERAPISTS declaration
_A = "let TH = { date: null, loc: null, roster: [], bookings: [], cands: [] };"
R("1a", _A, _A + "\nlet BRANCH_THERAPISTS = {}; // id->name, pre-fetched in dvLoad() for v2")

# 2a — FEATURES default memberships:false
R("2a",
  "const FEATURES = Object.assign({ addons: false, roomAssign: false, adjustSession: false }, CFG.features || {});",
  "const FEATURES = Object.assign({ addons: false, roomAssign: false, adjustSession: false, memberships: false }, CFG.features || {});")

# 1b — dvLoad() pre-fetches therapist names before dvGrid/dvList
R("1b",
  "    DV.rows = (data || []).sort((a, b) => a.start_min - b.start_min);\n"
  "    dvKpi(); dvGrid(); dvList(); thLoad(); expLoad();\n"
  "}",
  "    DV.rows = (data || []).sort((a, b) => a.start_min - b.start_min);\n"
  "    // Part 1: pre-fetch id->name so therapist_id_2 names are always\n"
  "    // resolved in dvGrid/dvList (no raw UUID ever shown).\n"
  "    if (V2) {\n"
  "        const thQ = DV.branch === 'all'\n"
  "            ? sb.from('therapists').select('id,name')\n"
  "            : sb.from('therapists').select('id,name').eq('loc_id', DV.branch);\n"
  "        const { data: thData } = await thQ;\n"
  "        BRANCH_THERAPISTS = {};\n"
  "        (thData || []).forEach(t => { BRANCH_THERAPISTS[t.id] = t.name; });\n"
  "    }\n"
  "    dvKpi(); dvGrid(); dvList(); thLoad(); expLoad();\n"
  "}")




# 1c — therNames() inside dvGrid() uses BRANCH_THERAPISTS
# Extract old text directly from s to handle embedded quotes correctly
_1c_marker = '        /* resolve therapist name(s) for a booking: "Eva" or "Eva + Priya" */'
_1c_si = s.find(_1c_marker)
_1c_ei = s.find("        };", _1c_si) + len("        };")
_1c_old = s[_1c_si:_1c_ei]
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
R("1c", _1c_old, _1c_new)

# 1d — dvList() 2nd therapist span uses BRANCH_THERAPISTS (unique-substring approach)
_1d_find = "TH.roster.find(r => r.therapist_id === b.therapist_id_2)?.name || b.therapist_id_2)}</div>`"
_1d_repl = "BRANCH_THERAPISTS[b.therapist_id_2] || TH.roster.find(r => r.therapist_id === b.therapist_id_2)?.name || b.therapist_id_2)}</div>`"
_ctx_s = s.find("function dvList()")
_ctx_e = s.find("function dvMark(")
_chunk = s[_ctx_s:_ctx_e]
if _1d_find not in _chunk:
    if _1d_repl in _chunk: print("SKIP (already): 1d")
    else: print("FAIL: 1d", file=sys.stderr); sys.exit(1)
else:
    s = s[:_ctx_s] + _chunk.replace(_1d_find, _1d_repl, 1) + s[_ctx_e:]
    print("OK: 1d")

# 1e — dvCsv() therapist_2 column uses BRANCH_THERAPISTS
_1e_find = "TH.roster.find(x => x.therapist_id === r.therapist_id_2)?.name || r.therapist_id_2) : '')"
_1e_repl = "BRANCH_THERAPISTS[r.therapist_id_2] || TH.roster.find(x => x.therapist_id === r.therapist_id_2)?.name || r.therapist_id_2) : '')"
if _1e_find not in s:
    if _1e_repl in s: print("SKIP (already): 1e")
    else: print("FAIL: 1e", file=sys.stderr); sys.exit(1)
else:
    s = s.replace(_1e_find, _1e_repl, 1); print("OK: 1e")


# 1f — thLoad() refreshes dvList+dvGrid after roster populates
R("1f",
  "    TH.bookings = DV.rows.filter(b => b.status === 'confirmed' && (b.therapist_id || b.therapist_id_2));\n"
  "\n"
  "    document.getElementById('tLoc').value = DV.branch;\n"
  "    thLoadDir();\n"
  "    thRenderGrid();\n"
  "}",
  "    TH.bookings = DV.rows.filter(b => b.status === 'confirmed' && (b.therapist_id || b.therapist_id_2));\n"
  "\n"
  "    document.getElementById('tLoc').value = DV.branch;\n"
  "    thLoadDir();\n"
  "    thRenderGrid();\n"
  "    // Part 1: re-render booking cards + room view now that TH.roster is populated\n"
  "    dvList(); dvGrid();\n"
  "}")

# 2b — dvInitPickers() strips membership option when flag is off
R("2b",
  "    document.getElementById('aAddonWrap').classList[FEATURES.addons ? 'remove' : 'add']('hidden');",
  "    document.getElementById('aAddonWrap').classList[FEATURES.addons ? 'remove' : 'add']('hidden');\n"
  "    // Part 2: hide Membership/GC payment option when memberships feature is off\n"
  "    if (!FEATURES.memberships) {\n"
  "        document.querySelectorAll('#aPayMethod option[value=\"membership\"]').forEach(o => o.remove());\n"
  "    }")

# 2e — dvBillingToggle() billing payment options gated by flag
R("2e",
  "    const pmLabels = { pending: 'Pending', cash: 'Cash', upi: 'UPI', upi2: 'UPI 2', card: 'Card', membership: 'Membership / GC' };\n"
  "    const pmOpts = ['pending','cash','upi','upi2','card','membership'].map(pm =>",
  "    const pmLabels = { pending: 'Pending', cash: 'Cash', upi: 'UPI', upi2: 'UPI 2', card: 'Card', membership: 'Membership / GC' };\n"
  "    // Part 2: exclude Membership/GC when flag is off\n"
  "    const pmKeys = FEATURES.memberships\n"
  "        ? ['pending','cash','upi','upi2','card','membership']\n"
  "        : ['pending','cash','upi','upi2','card'];\n"
  "    const pmOpts = pmKeys.map(pm =>")



# 3a — mpHoursRender: replace entire function with past-midnight checkbox support
_3a_start_marker = "/** Render one row per branch with open/close time pickers. */"
_3a_end_marker   = "    }).join('') || '<div class=\"text-sand-800\">No branches found.</div>';\n}"
_3a_si = s.find(_3a_start_marker)
_3a_ei = s.find(_3a_end_marker, _3a_si)
if _3a_si == -1 or _3a_ei == -1:
    if "isMN" in s: print("SKIP (already): 3a")
    else: print("FAIL: 3a bounds", file=sys.stderr); sys.exit(1)
else:
    _3a_ei += len(_3a_end_marker)
    _3a_new = (
        "/** Render one row per branch with open/close time pickers.\n"
        " *  Supports post-midnight closing times (closeMin >= 1440):\n"
        " *  the input shows (closeMin - 1440) and a 'Next day' checkbox is auto-checked. */\n"
        "function mpHoursRender() {\n"
        "    const box = document.getElementById('mpHoursBody');\n"
        "    if (!box || !MP.canEdit) return;\n"
        "    /* Values >= 1440 are wrapped: 1440 -> 00:00, 1470 -> 00:30. */\n"
        "    const toHHMM = m => {\n"
        "        if (m == null) return '';\n"
        "        const w = m >= 1440 ? m - 1440 : m;\n"
        "        const h = Math.floor(w / 60) % 24, mm = w % 60;\n"
        "        return String(h).padStart(2, '0') + ':' + String(mm).padStart(2, '0');\n"
        "    };\n"
        "    box.innerHTML = LOCATIONS.map(loc => {\n"
        "        const rawOpen  = loc.openMin  != null ? loc.openMin  : RULES.openMin;\n"
        "        const rawClose = loc.closeMin != null ? loc.closeMin : RULES.closeMin;\n"
        "        const ov = toHHMM(rawOpen), cv = toHHMM(rawClose);\n"
        "        const isMN = rawClose >= 1440;\n"
        "        const lid = esc(loc.id);\n"
        "        return `<div class=\"flex flex-wrap items-center gap-3 py-2 border-b border-sand-100 last:border-0\">\n"
        "            <span class=\"font-semibold text-brand-900 w-40 shrink-0\">${esc(loc.name)}</span>\n"
        "            <label class=\"flex items-center gap-1\">Open\n"
        "                <input type=\"time\" id=\"mpHoOpen_${lid}\" value=\"${ov}\" step=\"1800\"\n"
        "                       class=\"p-1.5 border border-sand-200 rounded-lg text-xs\">\n"
        "            </label>\n"
        "            <label class=\"flex items-center gap-1\">Close\n"
        "                <input type=\"time\" id=\"mpHoClose_${lid}\" value=\"${cv}\" step=\"1800\"\n"
        "                       oninput=\"mpHoursAutoMidnight('${lid}')\"\n"
        "                       class=\"p-1.5 border border-sand-200 rounded-lg text-xs\">\n"
        "            </label>\n"
        "            <label class=\"flex items-center gap-1 text-xs font-semibold text-indigo-800\"\n"
        "                   title=\"Check when the branch closes after midnight (e.g. 12:00 AM)\">\n"
        "                <input type=\"checkbox\" id=\"mpHoMidnight_${lid}\" ${isMN ? 'checked' : ''}\n"
        "                       class=\"accent-indigo-700\"> Next day (past midnight)\n"
        "            </label>\n"
        "            <button onclick=\"mpSaveHours('${lid}', this)\"\n"
        "                    class=\"px-3 py-1.5 bg-emerald-700 text-white font-bold rounded-lg text-xs\">Save Hours</button>\n"
        "        </div>`;\n"
        "    }).join('') || '<div class=\"text-sand-800\">No branches found.</div>';\n"
        "}\n"
        "/** Auto-check 'Next day' checkbox when close <= open (e.g. user picks 00:00). */\n"
        "function mpHoursAutoMidnight(locId) {\n"
        "    const ov = document.getElementById('mpHoOpen_'      + locId)?.value;\n"
        "    const cv = document.getElementById('mpHoClose_'     + locId)?.value;\n"
        "    const cb = document.getElementById('mpHoMidnight_'  + locId);\n"
        "    if (!ov || !cv || !cb) return;\n"
        "    const toM = v => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };\n"
        "    if (toM(cv) <= toM(ov)) cb.checked = true;\n"
        "}"
    )

# 3b — mpSaveHours: apply +1440 when past-midnight checkbox is checked
# Extract the old function header from the live s to avoid quote issues
_3b_si = s.find("/** Save hours for one branch by calling manager_update_branch_hours")
_3b_ei = s.find("    if (closeMin <= openMin) { alert('Closing time must be after opening time.'); return; }", _3b_si)
if _3b_si == -1 or _3b_ei == -1:
    if "mnCb" in s: print("SKIP (already): 3b")
    else: print("FAIL: 3b bounds", file=sys.stderr); sys.exit(1)
else:
    _3b_ei += len("    if (closeMin <= openMin) { alert('Closing time must be after opening time.'); return; }")
    _3b_old_text = s[_3b_si:_3b_ei]
    _3b_new_text = (
        "/** Save hours for one branch by calling manager_update_branch_hours(p_branch_id, p_open_min, p_close_min).\n"
        " *  When 'Next day (past midnight)' is checked, 1440 is added so\n"
        " *  00:00 saves as 1440 and 00:30 saves as 1470. */\n"
        "async function mpSaveHours(locId, btn) {\n"
        "    if (!MP.canEdit) return;\n"
        "    const toMins = v => { if (!v) return null; const [h, m] = v.split(':').map(Number); return h * 60 + m; };\n"
        "    const openVal  = document.getElementById('mpHoOpen_'  + locId)?.value;\n"
        "    const closeVal = document.getElementById('mpHoClose_' + locId)?.value;\n"
        "    const openMin  = toMins(openVal);\n"
        "    let   closeMin = toMins(closeVal);\n"
        "    if (openMin == null || closeMin == null) { alert('Enter both opening and closing times.'); return; }\n"
        "    // Apply next-day offset: checkbox checked OR auto-detect (close <= open, small value)\n"
        "    const mnCb = document.getElementById('mpHoMidnight_' + locId);\n"
        "    if (mnCb ? mnCb.checked : (closeMin <= openMin && closeMin <= 30)) closeMin += 1440;\n"
        "    if (closeMin <= openMin) { alert('Closing time must be after opening time (or tick \"Next day\").'); return; }"
    )
    s = s[:_3b_si] + _3b_new_text + s[_3b_ei:]
    print("OK: 3b")

# Write the patched file
with open(APP, 'w', encoding='utf-8') as f:
    f.write(s)
print("\nAll patches written successfully.")

