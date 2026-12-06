/* ============================================================
   src/js/state.js — Tenant config, branches, menus, booking state + all shared mutable globals (DV, TH, MP, EXP, timers)
   Concatenated at build time by scripts/build.mjs (no ES modules).
   ============================================================ */
/* ============================================================
   1. TENANT CONFIG
   Injected at build time as window.APP_CONFIG (see scripts/build.mjs).
   Nothing client-specific may be hardcoded in this file — it lives in
   tenants/<slug>/tenant.json and tenants/<slug>/catalog.json.
   ============================================================ */
const CFG = window.APP_CONFIG;
const RULES = CFG.rules;

const SUPA_URL = CFG.supabase.url;
const SUPA_KEY = CFG.supabase.anonKey;
const sb = supabase.createClient(SUPA_URL, SUPA_KEY);

/* Two database flavours share this engine:
   legacy = the original single-tenant project (browser sends room count / price, fixed hours);
   v2     = shared multi-tenant project (database decides rooms, hours, price, reference). */
const V2 = CFG.backend === 'v2';
const TENANT = CFG.tenant;

/* Optional staff-console features, switched per client in tenant.json ("features"). Anything missing = off. */
const FEATURES = Object.assign({ addons: false, roomAssign: false, adjustSession: false }, CFG.features || {});
const ADDON_MAX = 100000;                    // same limit as the database (bookings.addon_amt)
const DUR_MIN = 15, DUR_MAX = 240;           // custom session length limits (adjust_session)

const SLOT_STEP     = RULES.slotStep;
const BUFFER_MINS   = RULES.bufferMins ?? 0; // cleaning gap between sessions (0 = back-to-back allowed)
const LEAD_MINS     = RULES.leadMins;        // minimum notice for same-day bookings
const HOLD_MINS     = RULES.holdMinutes;     // must match the hold length enforced in the database
const BOOKING_DAYS  = RULES.bookingDays;     // how many days ahead guests can book
const TH_MAX        = RULES.therapistMax;    // therapists per branch per day
const GST_PCT       = Number(RULES.digitalGstPercent) || 0;  // 5 for LaBella, 0 for Thalasso

/* ============================================================
   2. BRANCHES  (id, name, shortName, city, phone, address, rooms, menu,
                 optional openMin / closeMin overriding the tenant default)
   ============================================================ */
const LOCATIONS = CFG.branches;
const ROOMS = Object.fromEntries(LOCATIONS.map(l => [l.id, l.rooms]));
/* Optional room display names per branch (Admin → Rooms & Hours). Index 0 = Room 1; '' / missing = "Room N".
   Source: branches.room_names via get_catalog (v2), else tenant.json "roomNames" (fallback). Bookings store the NUMBER. */
const ROOM_NAMES = Object.fromEntries(LOCATIONS.map(l => [l.id, Array.isArray(l.roomNames) ? l.roomNames.slice() : []]));
const roomName = (locId, n) => { const v = String(((ROOM_NAMES[locId] || [])[n - 1]) || '').trim(); return v || 'Room ' + n; };
/** Apply a branch's live opening hours (branches.open_min / close_min from get_catalog, or an Admin save).
 *  They override tenant.json, so openOf() / closeOf() — Room View grid, guest time slots, walk-in checks — use them.
 *  close > 1440 = past midnight (1470 = 00:30 next day, up to 1800). Invalid values are ignored (config stays). */
function applyBranchHours(locId, openMin, closeMin) {
    const loc = LOCATIONS.find(l => l.id === locId); if (!loc) return false;
    const o = Number(openMin), c = Number(closeMin);
    if (openMin == null || closeMin == null || !Number.isInteger(o) || !Number.isInteger(c) || o < 0 || o > 1439 || c > 1800 || c <= o) return false;
    loc.openMin = o; loc.closeMin = c;
    return true;
}
/** Apply a branch's live room count + names (get_catalog or an Admin save). */
function applyBranchRooms(locId, rooms, names) {
    if (!LOCATIONS.some(l => l.id === locId)) return;
    const n = Number(rooms);
    if (Number.isInteger(n) && n >= 1 && n <= 30) ROOMS[locId] = n;
    if (Array.isArray(names)) ROOM_NAMES[locId] = names.map(x => String(x == null ? '' : x)).slice(0, ROOMS[locId]);
}
const branchOf = id => LOCATIONS.find(l => l.id === id);
const openOf   = id => { const b = branchOf(id); return b && b.openMin  != null ? b.openMin  : RULES.openMin; };
const closeOf  = id => { const b = branchOf(id); return b && b.closeMin != null ? b.closeMin : RULES.closeMin; };

/* ============================================================
   3. SERVICES MENUS  (each branch points at a named menu)
   ============================================================ */
/* The menus baked into the page (catalog.json) are only the starting point / offline fallback.
   On the v2 backend loadLiveCatalog() replaces them with the live prices from get_catalog(). */
let MENU_LIST = CFG.menus;
let MENUS = {};
const indexMenus = () => { MENUS = Object.fromEntries(LOCATIONS.map(l => [l.id, MENU_LIST[l.menu]])); };
indexMenus();
const defaultMenu = () => MENU_LIST[CFG.defaultMenu] || [];
const menuFor = id => MENUS[id] || defaultMenu();

/* Active menu — swapped when the guest picks a branch. Must be `let`, not `const`. */
let SERVICES = defaultMenu();

/** Fetch the live menu + prices (v2 only). Returns true when the page now shows live data.
 *  Any failure keeps the baked-in menu, so the page still works; the database refuses a stale price anyway. */
async function loadLiveCatalog() {
    if (!V2) return false;
    try {
        const { data, error } = await sb.rpc('get_catalog', { p_slug: TENANT });
        if (error || !data || !data.menus || typeof data.menus !== 'object') return false;
        const live = {};
        for (const [code, list] of Object.entries(data.menus)) {
            live[code] = (Array.isArray(list) ? list : [])
                .map(s => ({ ...s, options: (Array.isArray(s.options) ? s.options : [])
                    .map(o => ({ duration: Number(o.duration), price: Number(o.price) })) }))
                .filter(s => s.options.length > 0);          // every duration switched off = treatment hidden
        }
        /* live room count + room names per branch (Admin → Rooms & Hours) */
        /* live per-branch settings from the branches table win over tenant.json: rooms, room names, opening hours */
        if (Array.isArray(data.branches)) for (const br of data.branches) if (br && br.id) {
            applyBranchRooms(br.id, br.rooms, br.roomNames);
            applyBranchHours(br.id, br.openMin, br.closeMin);
            /* each branch's OWN menu (migration 20261206000300): tenant.json only knows the old shared code */
            const loc = LOCATIONS.find(l => l.id === br.id);
            if (loc && typeof br.menu === 'string' && br.menu && live[br.menu]) loc.menu = br.menu;
        }
        MENU_LIST = { ...CFG.menus, ...live };
        indexMenus();
        SERVICES = bookingState.location ? menuFor(bookingState.location.id) : defaultMenu();
        if (bookingState.step <= 2) { renderCategories(); renderServices('All'); }
        dvFillSrv();
        return true;
    } catch (e) {
        console.warn('Live menu unavailable, using the built-in menu.', e);
        return false;
    }
}



/* ============================================================
   4. STATE + HELPERS
   ============================================================ */
let bookingState = { step: 1, location: null, service: null, selectedOption: null,
                     date: null, timeSlot: null, startMinutes: null, customer: {} };

let holdToken = null, holdDeadline = null, holdTicker = null;


/* ---- shared mutable globals (moved here from the sections that use them) ---- */
let DV = { date: null, branch: 'all', rows: [], mbrSales: [] };   // mbrSales: membership_sales rows of DV.date (revenue)
let MP = { canEdit: false, view: 'day', model: null, rows: {}, form: null, adTab: 'services', filter: null };   // adTab: Admin sub-tab · filter: services toolbar {menu,q,cat}
/* Click-timer state for unassigned blocks (single-click vs double-click) */
const _dvClickTimers = {};
let dvRoomPickerEl = null, dvRoomPickerOutside = null, dvRoomPickerKey = null;   // floating room-picker popover
let TH = { date: null, loc: null, roster: [], bookings: [], cands: [], cands2: [], pick2: {}, therapistMap: {}, rolloverErr: '' };   // therapistMap: { [therapist_id]: name } for ALL branches
let aTherTimer = null;
let aTher2Timer = null;
let EXP = { rows: [], canEdit: false, uuidCache: {} };
let _clientCodeTimer = null;
