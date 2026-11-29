#!/usr/bin/env python3
import sys
path = '/Users/ab/Desktop/LaBella Live/src/app.js'
with open(path, 'r', encoding='utf-8') as f:
    src = f.read()
ok = []
def R(label, old, new):
    global src
    if old not in src:
        print('FAIL: ' + label, file=sys.stderr); sys.exit(1)
    src = src.replace(old, new, 1)
    ok.append(label); print('OK: ' + label)

# 1a: BRANCH_THERAPISTS map
R('1a',
 "let TH = { date: null, loc: null, roster: [], bookings: [], cands: [] };",
 "let TH = { date: null, loc: null, roster: [], bookings: [], cands: [] };\n"
 "let BRANCH_THERAPISTS = {}; // id->name, pre-fetched in dvLoad() for v2"
)
# 2a: FEATURES default memberships:false
R('2a',
 "const FEATURES = Object.assign({ addons: false, roomAssign: false, adjustSession: false }, CFG.features || {});",
 "const FEATURES = Object.assign({ addons: false, roomAssign: false, adjustSession: false, memberships: false }, CFG.features || {});"
)



# 1b: dvLoad() fetches therapists before dvGrid/dvList
R('1b',
 "    DV.rows = (data || []).sort((a, b) => a.start_min - b.start_min);\n"
 "    dvKpi(); dvGrid(); dvList(); thLoad(); expLoad();\n"
 "}",
 "    DV.rows = (data || []).sort((a, b) => a.start_min - b.start_min);\n"
 "    // Part 1: pre-fetch id->name for therapists so therapist_id_2 names are always\n"
 "    // resolved in dvGrid()/dvList() even before thLoad() finishes (no UUID shown).\n"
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

# 1c: therNames() inside dvGrid() uses BRANCH_THERAPISTS
R('1c',
 "        /* resolve therapist name(s) for a booking: \"Eva\" or \"Eva + Priya\" */\n"
 "        const therNames = b => {\n"
 "            const t1 = b.therapist_name ? esc(b.therapist_name) : '';\n"
 "            const t2name = b.therapist_id_2\n"
 "                ? (TH.roster.find(r => r.therapist_id === b.therapist_id_2)?.name || '')\n"
 "                : '';\n"
 "            const t2 = t2name ? esc(t2name) : '';\n"
 "            if (t1 && t2) return t1 + ' + ' + t2;\n"
 "            return t1 || t2;\n"
 "        };",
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

# 1d: dvList() 2nd therapist line
R('1d',
 "            ${b.therapist_id_2 ? `<div class=\\\"text-xs text-purple-800 font-semibold\\\">2nd Therapist: ${esc(TH.roster.find(r => r.therapist_id === b.therapist_id_2)?.name || b.therapist_id_2)}</div>` : ''}",
 "            ${b.therapist_id_2 ? `<div class=\\\"text-xs text-purple-800 font-semibold\\\">2nd Therapist: ${esc(BRANCH_THERAPISTS[b.therapist_id_2] || TH.roster.find(r => r.therapist_id === b.therapist_id_2)?.name || b.therapist_id_2)}</div>` : ''}"
)
# 1e: dvCsv() therapist_2 column
R('1e',
 "            : c === 'therapist_2' ? (r.therapist_id_2 ? (TH.roster.find(x => x.therapist_id === r.therapist_id_2)?.name || r.therapist_id_2) : '')",
 "            : c === 'therapist_2' ? (r.therapist_id_2 ? (BRANCH_THERAPISTS[r.therapist_id_2] || TH.roster.find(x => x.therapist_id === r.therapist_id_2)?.name || r.therapist_id_2) : '')"
)


# 1f: thLoad() refreshes dvList+dvGrid after roster loads
R('1f',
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
 "    // Part 1: re-render cards + room view now that TH.roster is populated\n"
 "    dvList(); dvGrid();\n"
 "}"

# 2b: dvInitPickers() strips membership option
R('2b',
 "    document.getElementById('aAddonWrap').classList[FEATURES.addons ? 'remove' : 'add']('hidden');",
 "    document.getElementById('aAddonWrap').classList[FEATURES.addons ? 'remove' : 'add']('hidden');\n"
 "    // Part 2: hide Membership/GC option from walk-in payment dropdown when flag is off\n"
 "    if (!FEATURES.memberships) {\n"
 "        document.querySelectorAll('#aPayMethod option[value=\"membership\"]').forEach(o => o.remove());\n"
 "    }"
)
# 2e: dvBillingToggle() billing payment options gated
R('2e',
 "    const pmLabels = { pending: 'Pending', cash: 'Cash', upi: 'UPI', upi2: 'UPI 2', card: 'Card', membership: 'Membership / GC' };\n"
 "    const pmOpts = ['pending','cash','upi','upi2','card','membership'].map(pm =>",
 "    const pmLabels = { pending: 'Pending', cash: 'Cash', upi: 'UPI', upi2: 'UPI 2', card: 'Card', membership: 'Membership / GC' };\n"
 "    // Part 2: exclude Membership/GC when flag is off\n"
 "    const pmKeys = FEATURES.memberships\n"
 "        ? ['pending','cash','upi','upi2','card','membership']\n"
 "        : ['pending','cash','upi','upi2','card'];\n"
 "    const pmOpts = pmKeys.map(pm =>"

with open(path, 'w', encoding='utf-8') as f:
    f.write(src)
print('All OK:', ok)


