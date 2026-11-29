"""Apply Part 3a: mpHoursRender past-midnight checkbox."""
import sys
APP = '/Users/ab/Desktop/LaBella Live/src/app.js'
with open(APP, 'r', encoding='utf-8') as f:
    s = f.read()

if 'isMN' in s:
    print("3a already applied."); sys.exit(0)

# Locate the function: start at the JSDoc comment, end at the closing }
_start = s.find("/** Render one row per branch with open/close time pickers. */")
# End is the closing } of the function (next \n} after start)
_end = s.find("\n}", _start) + 2   # include the \n}

if _start == -1 or _end < 2:
    print("FAIL: 3a bounds not found", file=sys.stderr); sys.exit(1)

_old_fn = s[_start:_end]
print("Old function length:", len(_old_fn))

_new_fn = (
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
)


# The template literal inside the function contains backticks and embedded quotes.
# Build it via concatenation to avoid escaping issues.
_tmpl_parts = [
    '        return `<div class="flex flex-wrap items-center gap-3 py-2 border-b border-sand-100 last:border-0">\n',
    '            <span class="font-semibold text-brand-900 w-40 shrink-0">${esc(loc.name)}</span>\n',
    '            <label class="flex items-center gap-1">Open\n',
    '                <input type="time" id="mpHoOpen_${lid}" value="${ov}" step="1800"\n',
    '                       class="p-1.5 border border-sand-200 rounded-lg text-xs">\n',
    '            </label>\n',
    '            <label class="flex items-center gap-1">Close\n',
    '                <input type="time" id="mpHoClose_${lid}" value="${cv}" step="1800"\n',
    "                       oninput=\"mpHoursAutoMidnight('${lid}')\"\n",
    '                       class="p-1.5 border border-sand-200 rounded-lg text-xs">\n',
    '            </label>\n',
    '            <label class="flex items-center gap-1 text-xs font-semibold text-indigo-800"\n',
    '                   title="Check when the branch closes after midnight (e.g. 12:00 AM)">\n',
    "                <input type=\"checkbox\" id=\"mpHoMidnight_${lid}\" ${isMN ? 'checked' : ''}\n",
    '                       class="accent-indigo-700"> Next day (past midnight)\n',
    '            </label>\n',
    "            <button onclick=\"mpSaveHours('${lid}', this)\"\n",
    '                    class="px-3 py-1.5 bg-emerald-700 text-white font-bold rounded-lg text-xs">Save Hours</button>\n',
    '        </div>`;\n',
    "    }).join('') || '<div class=\"text-sand-800\">No branches found.</div>';\n",
    "}\n",
    "/** Auto-check 'Next day' checkbox when user picks a close time <= open time. */\n",
    "function mpHoursAutoMidnight(locId) {\n",
    "    const ov = document.getElementById('mpHoOpen_'     + locId)?.value;\n",
    "    const cv = document.getElementById('mpHoClose_'    + locId)?.value;\n",
    "    const cb = document.getElementById('mpHoMidnight_' + locId);\n",
    "    if (!ov || !cv || !cb) return;\n",
    "    const toM = v => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };\n",
    "    if (toM(cv) <= toM(ov)) cb.checked = true;\n",
    "}",
]

_new_fn += "".join(_tmpl_parts)
s = s[:_start] + _new_fn + s[_end:]

with open(APP, 'w', encoding='utf-8') as f:
    f.write(s)
print("OK: 3a — mpHoursRender replaced with past-midnight support.")

