"""Verify all patches are present in app.js"""
APP = '/Users/ab/Desktop/LaBella Live/src/app.js'
with open(APP) as f: s = f.read()
checks = [
    ("1a BRANCH_THERAPISTS decl",     "let BRANCH_THERAPISTS = {};"),
    ("1b dvLoad pre-fetch",           "pre-fetch id->name so therapist_id_2"),
    ("1c resolveThName",              "const resolveThName = (tid, fb)"),
    ("1d list BRANCH_THERAPISTS",     "BRANCH_THERAPISTS[b.therapist_id_2]"),
    ("1e csv BRANCH_THERAPISTS",      "BRANCH_THERAPISTS[r.therapist_id_2]"),
    ("1f thLoad dvList dvGrid",       "dvList(); dvGrid();"),
    ("2a memberships:false default",  "memberships: false"),
    ("2b aPayMethod strip",           "FEATURES.memberships) {"),
    ("2c client card guard",          "FEATURES.memberships && mbrs"),
    ("2d mbrList guard",              "mbrList && FEATURES.memberships"),
    ("2e pmKeys billing",             "const pmKeys = FEATURES.memberships"),
    ("3a isMN checkbox",              "const isMN = rawClose >= 1440"),
    ("3a AutoMidnight fn",            "function mpHoursAutoMidnight"),
    ("3b mnCb checkbox",              "const mnCb = document.getElementById"),
]
all_ok = True
for name, needle in checks:
    found = needle in s
    print(("OK   " if found else "MISS ") + name)
    if not found: all_ok = False
print()
print("ALL OK" if all_ok else "SOME MISSING — check above")

