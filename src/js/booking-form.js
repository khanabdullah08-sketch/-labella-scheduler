/* ============================================================
   src/js/booking-form.js — Guest booking flow (steps 1-4, holds, .ics) + staff walk-in form (dvAddBooking, GST preview, split UI, client/membership lookup)
   Concatenated at build time by scripts/build.mjs (no ES modules).
   ============================================================ */
/* ---- hold countdown (length comes from tenant config) ---- */
function startHoldCountdown() {
    holdDeadline = Date.now() + HOLD_MINS * 60 * 1000;
    clearInterval(holdTicker);
    const bar = document.getElementById('holdBar');
    bar.classList.remove('hidden');
    const tick = () => {
        const left = Math.max(0, Math.round((holdDeadline - Date.now()) / 1000));
        bar.innerText = 'Slot held for you — ' + Math.floor(left / 60) + ':' + pad2(left % 60) + ' remaining';
        if (left <= 0) {
            clearInterval(holdTicker);
            bar.classList.add('hidden');
            holdToken = null;
            alert('Your ' + HOLD_MINS + '-minute hold has expired. Please choose a time again.');
            goToStep(3); renderTimeSlots();
        }
    };
    tick();
    holdTicker = setInterval(tick, 1000);
}
function stopHoldCountdown() {
    clearInterval(holdTicker);
    document.getElementById('holdBar').classList.add('hidden');
}
async function releaseHold() {
    if (!holdToken) return;
    const t = holdToken; holdToken = null; stopHoldCountdown();
    try { await sb.rpc('release_hold', { p_token: t }); } catch (e) {}
}
window.addEventListener('beforeunload', () => {
    if (holdToken) sb.rpc('release_hold', { p_token: holdToken });
});

/* ============================================================
   5. INITIALISATION
   ============================================================ */
document.addEventListener('DOMContentLoaded', () => {
    renderLocations();
    renderCategories();
    renderServices('All');
    generateDates();
    dvInitPickers();
    loadLiveCatalog();
});

/* ============================================================
   6. STEP 1 — LOCATIONS
   ============================================================ */
function renderLocations() {
    document.getElementById('locationsGrid').innerHTML = LOCATIONS.map(loc => `
        <div onclick="selectLocation('${loc.id}')" class="p-4 bg-white border border-sand-200 rounded-xl hover:border-brand-500 hover:shadow-sm cursor-pointer transition flex justify-between items-center gap-3">
            <div>
                <h3 class="font-bold text-brand-900">${esc(loc.name)}</h3>
                <p class="text-xs text-sand-800">${esc(loc.address)}</p>
            </div>
            <span class="text-xs font-semibold text-brand-600 bg-brand-50 px-2.5 py-1 rounded-full whitespace-nowrap">${esc(loc.city)}</span>
        </div>`).join('');
}
/* Show the selected branch's own opening hours on the time step. */
function applyHours(id) {
    const hrs = document.getElementById('hoursText');
    const cap = document.getElementById('capText');
    if (hrs) hrs.innerText = 'Operating Hours: ' + minsToText(openOf(id)) + ' – ' + minsToText(closeOf(id)) + ' daily.';
    if (cap) cap.innerText = 'Capped at ' + minsToText(closeOf(id));
}
async function selectLocation(id) {
    await releaseHold();
    bookingState.location = LOCATIONS.find(l => l.id === id);
    SERVICES = menuFor(id);
    applyHours(id);
    bookingState.service = null;
    bookingState.selectedOption = null;
    bookingState.startMinutes = null;
    bookingState.timeSlot = null;
    renderCategories();
    renderServices('All');
    goToStep(2);
}

/* ============================================================
   7. STEP 2 — SERVICES
   ============================================================ */
function renderCategories() {
    const categories = ['All', ...new Set(SERVICES.map(s => s.cat))];
    document.getElementById('categoryTabs').innerHTML = categories.map((cat, idx) => `
        <button onclick="filterCategory('${cat}', this)" class="px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition ${idx === 0 ? 'bg-brand-800 text-white' : 'bg-sand-100 text-brand-800 hover:bg-sand-200'}">${cat}</button>`).join('');
}
function filterCategory(cat, btnEl) {
    document.querySelectorAll('#categoryTabs button').forEach(b => {
        b.className = 'px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition bg-sand-100 text-brand-800 hover:bg-sand-200';
    });
    btnEl.className = 'px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition bg-brand-800 text-white';
    renderServices(cat);
}
function renderServices(cat) {
    const filtered = cat === 'All' ? SERVICES : SERVICES.filter(s => s.cat === cat);
    document.getElementById('servicesList').innerHTML = filtered.map(s => `
        <div class="p-4 bg-white border border-sand-200 rounded-xl space-y-3">
            <div>
                <div class="flex justify-between items-start gap-2">
                    <h3 class="font-bold text-brand-900 text-sm">${esc(s.name)}</h3>
                    <span class="text-[10px] uppercase font-bold text-brand-600 bg-brand-50 px-2 py-0.5 rounded whitespace-nowrap">${esc(s.cat)}</span>
                </div>
                <p class="text-xs text-sand-800 mt-1">${esc(s.desc)}</p>
            </div>
            <div class="flex flex-wrap gap-2 pt-1 border-t border-sand-100">
                ${s.options.map(opt => `
                    <button onclick="selectServiceOption('${s.id}', ${opt.duration}, ${opt.price})" class="flex-1 py-2 px-3 bg-sand-50 border border-sand-200 rounded-lg hover:border-brand-500 hover:bg-brand-50 transition text-left flex justify-between items-center gap-2">
                        <span class="text-xs font-medium text-brand-800">${opt.duration} Mins</span>
                        <span class="text-xs font-bold text-brand-900">${money(opt.price)}</span>
                    </button>`).join('')}
            </div>
        </div>`).join('');
}
async function selectServiceOption(serviceId, duration, price) {
    await releaseHold();
    bookingState.service = SERVICES.find(s => s.id === serviceId);
    bookingState.selectedOption = { duration, price };
    bookingState.startMinutes = null;
    bookingState.timeSlot = null;
    document.getElementById('selectedServiceDurationText').innerText = duration + ' mins';
    document.getElementById('timeNextBtn').disabled = true;
    goToStep(3);
    renderTimeSlots();
}

/* ============================================================
   8. STEP 3 — DATES & LIVE SLOTS
   ============================================================ */
function generateDates() {
    const container = document.getElementById('dateChips');
    const dates = [], today = new Date();
    for (let i = 0; i < BOOKING_DAYS; i++) { const d = new Date(today); d.setDate(today.getDate() + i); dates.push(d); }

    container.innerHTML = dates.map((d, idx) => `
        <button onclick="selectDate('${ymdLocal(d)}', this)" class="flex-shrink-0 px-4 py-2 rounded-xl border text-center transition ${idx === 0 ? 'bg-brand-800 text-white border-brand-800' : 'bg-white border-sand-200 text-brand-800 hover:border-brand-500'}">
            <div class="text-[10px] uppercase font-semibold opacity-80">${d.toLocaleDateString(CFG.locale.numberLocale, { weekday: 'short' })}</div>
            <div class="text-base font-extrabold">${d.getDate()} ${d.toLocaleDateString(CFG.locale.numberLocale, { month: 'short' })}</div>
        </button>`).join('');

    bookingState.date = ymdLocal(dates[0]);
}

async function selectDate(dateStr, btnEl) {
    await releaseHold();
    bookingState.date = dateStr;
    bookingState.timeSlot = null;
    bookingState.startMinutes = null;
    document.getElementById('timeNextBtn').disabled = true;
    if (btnEl) {
        document.querySelectorAll('#dateChips button').forEach(b => {
            b.className = 'flex-shrink-0 px-4 py-2 rounded-xl border text-center transition bg-white border-sand-200 text-brand-800 hover:border-brand-500';
        });
        btnEl.className = 'flex-shrink-0 px-4 py-2 rounded-xl border text-center transition bg-brand-800 text-white border-brand-800';
    }
    renderTimeSlots();
}

async function renderTimeSlots() {
    const container = document.getElementById('timeSlotsGrid');
    if (!bookingState.location || !bookingState.date) return;

    const duration = bookingState.selectedOption ? bookingState.selectedOption.duration : 60;
    const capacity = capOf(bookingState.location.id);
    const openAt = openOf(bookingState.location.id), closeAt = closeOf(bookingState.location.id);

    container.innerHTML = '<div class="col-span-full text-xs text-sand-800 py-4 text-center">Checking live availability…</div>';

    const { data, error } = V2
        ? await sb.rpc('get_busy_v2', {
            p_tenant: TENANT,
            p_branch: bookingState.location.id,
            p_date: bookingState.date,
            p_token: holdToken
        })
        : await sb.rpc('get_busy', {
            p_loc: bookingState.location.id,
            p_date: bookingState.date,
            p_token: holdToken
        });

    if (error) {
        container.innerHTML = '<div class="col-span-full text-xs text-red-700 py-4 text-center">Could not load availability. Check your internet, then tap the date again.</div>';
        return;
    }

    const busy = (data || []).filter(b => !b.mine);
    const isToday = bookingState.date === ymdLocal(new Date());
    const n = nowMins();
    const slots = [];

    for (let current = openAt; current <= closeAt - SLOT_STEP; current += SLOT_STEP) {
        const end = current + duration;
        let disabled = false;
        if (end > closeAt) disabled = true;
        else if (isToday && current < n + LEAD_MINS) disabled = true;
        else {
            const clashes = busy.filter(b => (current - BUFFER_MINS) < b.e_min && (end + BUFFER_MINS) > b.s_min).length;
            if (clashes >= capacity) disabled = true;
        }
        slots.push({ text: minsToText(current), start: current, disabled });
    }

    container.innerHTML = slots.map(s => `
        <button ${s.disabled ? 'disabled' : ''} data-start="${s.start}" onclick="selectTimeSlot(${s.start}, this)"
            class="py-2.5 px-2 rounded-xl border text-center transition text-xs font-bold ${s.disabled
                ? 'bg-sand-100 border-sand-200 text-sand-800 opacity-40 cursor-not-allowed line-through'
                : 'bg-white border-sand-200 text-brand-900 hover:border-brand-500 hover:bg-brand-50'}">${s.text}</button>`).join('');

    if (bookingState.startMinutes) highlightSlot(bookingState.startMinutes);
}

function highlightSlot(start) {
    const btn = document.querySelector('#timeSlotsGrid button[data-start="' + start + '"]');
    if (!btn) return;
    btn.disabled = false;
    btn.className = 'py-2.5 px-2 rounded-xl border text-center transition text-xs font-bold bg-brand-800 text-white border-brand-800 shadow-sm';
}

/* Plain-English text for the codes the hold functions return. */
function holdMessage(code) {
    if (!V2 && code !== 'full') code = 'error';      // the legacy database only ever returns 'full'
    return ({
        full:          'Sorry — that slot was just taken by someone else. Please pick another time.',
        toosoon:       'That time is too soon to book online. Please pick a later slot.',
        closed:        'That time is outside our opening hours. Please pick another slot.',
        baddate:       'That date is not open for booking. Please pick another date.',
        price_changed: 'Our prices were just updated. Please refresh the page and choose your treatment again.'
    })[code] || 'Could not hold that slot. Please check your internet and try again.';
}
async function selectTimeSlot(startMinutes, btnEl) {
    document.getElementById('timeNextBtn').disabled = true;
    const original = btnEl.innerText;
    btnEl.innerText = '…';
    await releaseHold();

    const token = 'h-' + Date.now() + '-' + Math.random().toString(36).slice(2, 9);
    const { data, error } = V2
        ? await sb.rpc('create_hold_v2', {
            p_tenant: TENANT,
            p_branch: bookingState.location.id,
            p_date: bookingState.date,
            p_start: startMinutes,
            p_service: bookingState.service.id,
            p_duration: bookingState.selectedOption.duration,
            p_token: token,
            p_price_seen: bookingState.selectedOption.price
        })
        : await sb.rpc('create_hold', {
            p_loc: bookingState.location.id,
            p_date: bookingState.date,
            p_start: startMinutes,
            p_duration: bookingState.selectedOption.duration,
            p_rooms: capOf(bookingState.location.id),
            p_token: token
        });

    if (error || data !== 'ok') {
        btnEl.innerText = original;
        alert(holdMessage(error ? 'error' : data));
        renderTimeSlots();
        return;
    }

    holdToken = token;
    bookingState.startMinutes = startMinutes;
    bookingState.timeSlot = minsToText(startMinutes);
    startHoldCountdown();
    await renderTimeSlots();
    document.getElementById('timeNextBtn').disabled = false;
}

/* ============================================================
   9. NAVIGATION
   ============================================================ */
function goToStep(stepNum) {
    bookingState.step = stepNum;
    ['stepLocation','stepService','stepTime','stepConfirm','stepSuccess'].forEach(id => {
        document.getElementById(id).classList.add('hidden');
    });
    const backBtn = document.getElementById('backBtn');
    if (stepNum > 1 && stepNum < 5) backBtn.classList.remove('hidden'); else backBtn.classList.add('hidden');

    for (let i = 1; i <= 4; i++) {
        const el = document.getElementById('stepLabel' + i);
        if (!el) continue;
        if (i === stepNum) el.className = 'text-brand-800 font-bold';
        else if (i < stepNum) el.className = 'text-brand-600 font-semibold';
        else el.className = 'text-sand-800';
    }

    if (stepNum === 1) document.getElementById('stepLocation').classList.remove('hidden');
    if (stepNum === 2) document.getElementById('stepService').classList.remove('hidden');
    if (stepNum === 3) document.getElementById('stepTime').classList.remove('hidden');
    if (stepNum === 4) { populateSummary(); document.getElementById('stepConfirm').classList.remove('hidden'); }
    if (stepNum === 5) document.getElementById('stepSuccess').classList.remove('hidden');

    window.scrollTo({ top: 0, behavior: 'smooth' });
}
function handleBackNav() { if (bookingState.step > 1) goToStep(bookingState.step - 1); }
function populateSummary() {
    document.getElementById('summaryLocation').innerText = bookingState.location.name;
    document.getElementById('summaryService').innerText  = bookingState.service.name + ' (' + bookingState.selectedOption.duration + ' Mins)';
    document.getElementById('summaryDateTime').innerText = bookingState.date + ' @ ' + bookingState.timeSlot;
    document.getElementById('summaryPrice').innerText    = money(bookingState.selectedOption.price);
    document.getElementById('summaryLocation').title = bookingState.location.address;
}

/* ============================================================
   10. STEP 4 — CONFIRM IN CLOUD, THEN WHATSAPP
   ============================================================ */
async function handleFormSubmit(e) {
    e.preventDefault();
    const submitBtn = e.target.querySelector('button[type="submit"]');
    const label = submitBtn.querySelector('span');

    const name  = document.getElementById('custName').value.trim();
    const phone = cleanPhone(document.getElementById('custPhone').value);
    const notes = document.getElementById('custNotes').value.trim() || 'None';

    if (name.length < 2) { alert('Please enter your full name.'); return; }
    if (!PHONE_RE.test(phone)) { alert(CFG.locale.phoneError); return; }
    if (!holdToken) { alert('Your ' + HOLD_MINS + '-minute hold has expired. Please choose a time again.'); goToStep(3); renderTimeSlots(); return; }

    submitBtn.disabled = true; label.innerText = 'Confirming…';
    /* legacy: the reference is made here. v2: the database issues it (guaranteed unique). */
    let refCode = CFG.brand.refPrefix + Math.floor(100000 + Math.random() * 900000);
    let status, error;
    if (V2) {
        const res = await sb.rpc('confirm_booking_v2', {
            p_tenant: TENANT,
            p_token: holdToken,
            p_name: name,
            p_phone: phone,
            p_notes: notes
        });
        error = res.error;
        status = res.data ? res.data.status : undefined;
        if (status === 'ok') refCode = res.data.ref;
    } else {
        const res = await sb.rpc('confirm_booking', {
            p_token: holdToken,
            p_ref: refCode,
            p_loc_name: bookingState.location.name,
            p_service_id: bookingState.service.id,
            p_service_name: bookingState.service.name + ' (' + bookingState.selectedOption.duration + ' Mins)',
            p_price: bookingState.selectedOption.price,
            p_name: name,
            p_phone: phone,
            p_notes: notes,
            p_source: 'online',
            p_created_by: null
        });
        error = res.error;
        status = res.data;
    }

    submitBtn.disabled = false; label.innerText = 'Confirm Booking via WhatsApp';

    if (error || status !== 'ok') {
        if (status === 'expired') {
            holdToken = null; stopHoldCountdown();
            alert('Your hold expired. Please pick a time again.');
            goToStep(3); renderTimeSlots();
        } else {
            alert('Could not save your booking. Please check your internet and try again.');
        }
        return;
    }

    holdToken = null; stopHoldCountdown();
    bookingState.refCode = refCode;
    bookingState.customer = { name, phone, notes };

    const waMsg =
'*NEW APPOINTMENT BOOKING*\n' +
'----------------------------------------\n' +
'*Ref Code:* ' + refCode + '\n' +
'*' + CFG.labels.location + ':* ' + bookingState.location.name + '\n' +
'*Service:* ' + bookingState.service.name + ' (' + bookingState.selectedOption.duration + ' Mins)\n' +
'*Date:* ' + bookingState.date + '\n' +
'*Time Slot:* ' + bookingState.timeSlot + '\n' +
'*Price:* ' + money(bookingState.selectedOption.price) + '\n\n' +
'*GUEST DETAILS:*\n' +
'*Name:* ' + name + '\n' +
'*Phone:* ' + CFG.locale.dialCode + ' ' + phone + '\n' +
'*Chat:* https://wa.me/' + CFG.locale.countryCode + phone + '\n' +
'*Notes:* ' + notes + '\n' +
'----------------------------------------\n' +
'This slot is now locked in the scheduler.';

    document.getElementById('succRef').innerText     = refCode;
    document.getElementById('succLoc').innerText     = bookingState.location.name;
    document.getElementById('succService').innerText = bookingState.service.name;
    document.getElementById('succTime').innerText    = bookingState.date + ' @ ' + bookingState.timeSlot;

    window.open('https://api.whatsapp.com/send?phone=' + bookingState.location.phone + '&text=' + encodeURIComponent(waMsg), '_blank');
    goToStep(5);
}

/* ============================================================
   11. .ICS CALENDAR FILE
   ============================================================ */
function downloadCalendarEvent() {
    if (!bookingState.date || bookingState.startMinutes == null) return;
    const [y, m, d] = bookingState.date.split('-').map(Number);
    const startLocal = new Date(y, m - 1, d, Math.floor(bookingState.startMinutes / 60), bookingState.startMinutes % 60);
    const endLocal   = new Date(startLocal.getTime() + bookingState.selectedOption.duration * 60000);
    const utc = dt => dt.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

    const ics =
'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//' + CFG.brand.calendarProdId + '//Booking Engine//EN\r\nBEGIN:VEVENT\r\n' +
'UID:' + bookingState.refCode + '@' + CFG.brand.calendarUidDomain + '\r\n' +
'DTSTAMP:' + utc(new Date()) + '\r\n' +
'DTSTART:' + utc(startLocal) + '\r\n' +
'DTEND:' + utc(endLocal) + '\r\n' +
'SUMMARY:' + bookingState.service.name + ' - ' + CFG.brand.name + '\r\n' +
'DESCRIPTION:Appointment at ' + bookingState.location.name + '. Ref: ' + bookingState.refCode + '\r\n' +
'LOCATION:' + bookingState.location.address + '\r\n' +
'STATUS:CONFIRMED\r\nEND:VEVENT\r\nEND:VCALENDAR';

    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8;' }));
    link.download = CFG.brand.icsFilePrefix + bookingState.refCode + '.ics';
    document.body.appendChild(link); link.click(); link.remove();
}

async function resetApp() {
    await releaseHold();
    bookingState = { step: 1, location: null, service: null, selectedOption: null,
                     date: null, timeSlot: null, startMinutes: null, customer: {} };
    document.getElementById('bookingForm').reset();
    generateDates();
    SERVICES = defaultMenu();
    renderCategories();
    renderServices('All');
    goToStep(1);
}

function staffBookingReason(code) {
    return ({
        forbidden:            'your account is not allowed to book for this branch',
        invalid:              'that branch, treatment or duration is not on the menu',
        badname:              'the guest name is too short',
        badphone:             'the phone number is not valid',
        closed:               'that time is outside the branch opening hours',
        badaddon:             'the add-on needs a description and an amount between 0 and ' + ADDON_MAX.toLocaleString(CFG.locale.numberLocale),
        baddiscount:          'discount amount exceeds the booking total, or reason is too long (80 chars max)',
        th2_wrong_branch:     '2nd therapist does not belong to this branch',
        th2_busy:             '2nd therapist is already booked at that time',
        th1_busy_as_secondary:'primary therapist is already a secondary on another booking at that time'
    })[code] || ('unexpected result: ' + code);
}
async function dvAddBooking(btn) {
    const locId = aLocId();
    if (!locId || locId === 'all') { alert('Please select a specific branch from the top dropdown before adding a booking.'); return; }
    const loc   = LOCATIONS.find(l => l.id === locId);
    const [sid, durStr, priceStr] = document.getElementById('aSrv').value.split('|');
    const srv   = menuFor(locId).find(s => s.id === sid);
    const duration = Number(durStr), price = Number(priceStr);
    if (!srv) { alert('Choose a treatment first (this branch may have no active treatments).'); return; }
    /* Always use today's real calendar date for new bookings. */
    const date  = ymdLocal(new Date());
    const start = textToMins(document.getElementById('aTime').value);
    const name  = document.getElementById('aName').value.trim();
    const rawPhone = document.getElementById('aPhone').value.trim();
    const phone = rawPhone.toUpperCase() === 'NA' ? 'NA' : cleanPhone(rawPhone);
    const clientCode = document.getElementById('aClientCode').value.trim() || null;
    const therapistRequested = document.getElementById('aTherapistRequested').checked;
    const source= document.getElementById('aSource').value;
    /* Combine J. Notes and P. Additional Notes into a single notes string (no schema change needed). */
    const notesRaw  = document.getElementById('aNotes').value.trim();
    const addlRaw   = document.getElementById('aAdditionalNotes').value.trim();
    const baseNotes = [notesRaw, addlRaw].filter(Boolean).join(' | ') || 'None';
    const therId  = document.getElementById('aTher').value || null;
    const ther    = (TH.cands || []).find(c => c.id === therId);
    /* 2nd therapist: staff type a name; resolve it to an arrived therapist (blank = none) */
    const th2r = aResolveTher2();
    if (th2r.err) { alert(th2r.err); return; }
    const ther2Id = th2r.empty ? null : th2r.id;
    const payMethod = document.getElementById('aPayMethod').value || 'pending';
    const addonText = FEATURES.addons ? document.getElementById('aAddon').value.trim() : '';
    const addonAmt  = FEATURES.addons ? Math.round(Number(document.getElementById('aAddonAmt').value) || 0) : 0;
    const discText  = document.getElementById('aDiscText').value.trim();
    const discAmt   = Math.round(Number(document.getElementById('aDiscAmt').value) || 0);
    // Membership ID from the hidden field populated by the lookup
    const membershipId = document.getElementById('aMembershipId') ? document.getElementById('aMembershipId').value || null : null;

    if (name.length < 2) { alert('Enter the guest name.'); return; }
    // Allow NA as phone (only if 4-digit client code is set)
    if (phone === 'NA') {
        if (!clientCode || !/^\d{4}$/.test(clientCode)) { alert('Enter a 4-digit Client ID when phone is NA.'); return; }
    } else if (!PHONE_RE.test(phone)) { alert(CFG.locale.phoneErrorStaff); return; }
    if (start === null) { alert('Enter a start time.'); return; }
    if (start < openOf(locId)) { alert('We open at ' + minsToText(openOf(locId)) + '. Pick a later start.'); return; }
    if (start + duration > closeOf(locId)) { alert('That session would run past ' + minsToText(closeOf(locId)) + '.'); return; }
    if (addonAmt < 0 || addonAmt > ADDON_MAX) { alert('Add-on amount must be between 0 and ' + ADDON_MAX.toLocaleString(CFG.locale.numberLocale) + '.'); return; }
    if (addonAmt > 0 && !addonText) { alert('Describe the add-on, or clear the amount.'); return; }
    if (discAmt < 0) { alert('Discount amount cannot be negative.'); return; }
    if (discText.length > 80) { alert('Discount reason must be 80 characters or less.'); return; }

    /* FIX #4: resolve split payment — appends [[SP:...]] tag to notes */
    const net = Math.max(0, price + addonAmt - discAmt);
    const splitPayload = aGetSplitPayload(net, payMethod);
    if (splitPayload && splitPayload.err) { alert(splitPayload.err); return; }
    const finalPayMethod = (splitPayload && splitPayload.dominant) || payMethod;
    const notes = baseNotes + (splitPayload ? splitPayload.noteTag : '');

    btn.disabled = true; btn.innerText = 'Saving…';
    let ref = CFG.brand.refPrefix + Math.floor(100000 + Math.random() * 900000);
    let newId = null, hardError = null, full = false;

    /* Staff bookings start WITHOUT a room: pick one afterwards with the room selector. The database refuses
       to overbook the branch. v2: the database picks the reference and takes the price from the menu. */
    if (V2) {
        const { data, error } = await sb.rpc('staff_create_booking', {
            p_branch: locId, p_service: srv.id, p_duration: duration, p_date: date, p_start: start,
            p_name: name, p_phone: phone, p_notes: notes, p_source: source,
            p_addon_text: addonText || null, p_addon_amt: addonAmt,
            p_payment_method: finalPayMethod,
            p_discount_text: discText || null, p_discount_amt: discAmt,
            p_therapist_id_2: ther2Id || null,
            p_therapist_requested: therapistRequested,
            p_membership_id: membershipId || null,
            p_client_code: clientCode || null
        });
        if (error) hardError = error.message;
        else if (data.status === 'ok') { newId = data.id; ref = data.ref; }
        else if (data.status === 'full') full = true;
        else hardError = staffBookingReason(data.status);
    } else {
        const who = (await sb.auth.getUser()).data.user?.email || 'staff';
        const ins = await sb.from('bookings').insert({
            kind: 'booking', status: 'confirmed', ref: ref,
            loc_id: locId, loc_name: loc.name,
            service_id: srv.id, service_name: srv.name + ' (' + duration + ' Mins)',
            duration: duration, price: price,
            date: date, start_min: start, end_min: start + duration,
            name: name, phone: phone, notes: notes, source: source,
            addon_text: addonText || null, addon_amt: addonAmt,
            created_by: who
        }).select('id').single();
        if (ins.error) { if (String(ins.error.message).includes('CENTRE_FULL')) full = true; else hardError = ins.error.message; }
        else newId = ins.data.id;
    }

    btn.disabled = false; btn.innerText = '+ Add Booking';
    if (hardError) { alert('Could not save: ' + hardError); return; }
    if (full || !newId) { alert('The ' + CFG.labels.branchWord + ' is fully booked at that time. Pick another slot.'); return; }

    let msg = 'Booked. Ref ' + ref;
    if (therId) {
        const { data, error } = await sb.rpc('assign_therapist', {
            p_booking_id: newId, p_therapist_id: therId, p_slot: 'primary',
            p_therapist_requested: therapistRequested
        });
        if (error)          msg += '\n\n⚠️ Saved, but therapist not assigned: ' + error.message;
        else if (data === 'ok') msg += '\nTherapist: ' + (ther ? ther.name : '');
        else                msg += '\n\n⚠️ Saved WITHOUT a therapist — ' + thReason(data) + '\nAssign someone else from the list below.';
    }
    /* Legacy backend: the insert has no 2nd-therapist column, so assign the 2nd slot right after */
    if (ther2Id && !V2) {
        const r2 = await sb.rpc('assign_therapist', { p_booking_id: newId, p_therapist_id: ther2Id, p_slot: 'secondary' });
        if (r2.error)              msg += '\n\n⚠️ Saved, but 2nd therapist not assigned: ' + r2.error.message;
        else if (r2.data === 'ok') msg += '\n2nd therapist: ' + th2r.name;
        else                       msg += '\n\n⚠️ Saved WITHOUT the 2nd therapist — ' + thReason(r2.data) + '.';
    }
    alert(msg);

    document.getElementById('aTher2').value = ''; TH.cands2 = [];
    document.getElementById('aName').value     = '';
    document.getElementById('aPhone').value    = '';
    document.getElementById('aClientCode').value = '';
    document.getElementById('aTherapistRequested').checked = false;
    document.getElementById('aNotes').value    = '';
    document.getElementById('aAdditionalNotes').value = '';
    document.getElementById('aAddon').value    = '';
    document.getElementById('aAddonAmt').value = '';
    document.getElementById('aDiscText').value = '';
    document.getElementById('aDiscAmt').value  = '';
    document.getElementById('aPayMethod').value= 'pending';
    aSplitReset();
    document.getElementById('aMembershipRow').classList.add('hidden');
    document.getElementById('aGstPreview').classList.add('hidden');
    document.getElementById('aClientCard').classList.add('hidden');
    if (document.getElementById('aMembershipId')) document.getElementById('aMembershipId').value = '';
    document.getElementById('dvDate').value    = date;
    dvLoad();
}

/* ============================================================
   19. GST PREVIEW in walk-in booking form
   FIX #5: GST is calculated only on the non-cash portion.
   ============================================================ */
function aGstRefresh() {
    const el = document.getElementById('aGstPreview');
    if (!el || GST_PCT <= 0) return;
    const pm = document.getElementById('aPayMethod').value;
    const [, , priceStr] = (document.getElementById('aSrv').value || '').split('|');
    const price  = Number(priceStr) || 0;
    const addonAmt = FEATURES.addons ? Math.round(Number(document.getElementById('aAddonAmt').value) || 0) : 0;
    const discAmt  = Math.round(Number(document.getElementById('aDiscAmt').value) || 0);
    const net = Math.max(0, price + addonAmt - discAmt);
    if (!net) { el.classList.add('hidden'); return; }
    /* FIX #5: determine non-cash portion for split payment UI */
    const splitOn = document.getElementById('aSplitToggle')?.checked;
    let ncPortion = 0;
    if (splitOn) {
        const pm2 = document.getElementById('aSplitMode')?.value || '';
        const a1  = Math.round(Number(document.getElementById('aSplitAmt1')?.value) || 0);
        const a2  = Math.max(0, net - a1);
        if (!CASH_MODES.includes(pm))  ncPortion += a1;
        if (!CASH_MODES.includes(pm2)) ncPortion += a2;
        ncPortion = Math.min(ncPortion, net);
    } else {
        ncPortion = CASH_MODES.includes(pm) ? 0 : net;
    }
    if (ncPortion <= 0) { el.classList.add('hidden'); el.innerText = ''; return; }
    const gst = Math.round(ncPortion * GST_PCT / 100);
    el.innerText = '+' + GST_PCT + '% GST on ' + money(ncPortion) + ' non-cash = ' + money(gst) + ' → Grand Total ' + money(net + gst);
    el.classList.remove('hidden');
}

/* ============================================================
   20. MEMBERSHIP ROW TOGGLE in walk-in form
   ============================================================ */
function aMembershipRowToggle() {
    const pm  = document.getElementById('aPayMethod').value;
    const row = document.getElementById('aMembershipRow');
    if (!row) return;
    if (pm === 'membership') row.classList.remove('hidden');
    else row.classList.add('hidden');
}

/* ============================================================
   20b. SPLIT PAYMENT UI HELPERS (Fix #4)
   ============================================================ */
function aSplitToggleChange() {
    const on = document.getElementById('aSplitToggle')?.checked;
    const row = document.getElementById('aSplitRow');
    if (row) row.classList[on ? 'remove' : 'add']('hidden');
    if (on) aSplitAmt1Change();
}
function aSplitAmt1Change() {
    const [, , priceStr] = (document.getElementById('aSrv').value || '').split('|');
    const price  = Number(priceStr) || 0;
    const addonAmt = FEATURES.addons ? Math.round(Number(document.getElementById('aAddonAmt')?.value) || 0) : 0;
    const discAmt  = Math.round(Number(document.getElementById('aDiscAmt')?.value) || 0);
    const net = Math.max(0, price + addonAmt - discAmt);
    const a1 = Math.round(Number(document.getElementById('aSplitAmt1')?.value) || 0);
    const a2 = net - a1;
    const lbl = document.getElementById('aSplitAmt2Label');
    if (lbl) lbl.innerText = a2 >= 0 ? (a2 > 0 ? '= ' + money(a2) : '(remaining ₹0)') : '⚠ exceeds total';
}
/* Reset split UI fields after booking saved */
function aSplitReset() {
    const tog = document.getElementById('aSplitToggle');
    if (tog) tog.checked = false;
    aSplitToggleChange();
    const a1 = document.getElementById('aSplitAmt1');
    if (a1) a1.value = '';
    const sm = document.getElementById('aSplitMode');
    if (sm) sm.value = 'cash';
    const lbl = document.getElementById('aSplitAmt2Label');
    if (lbl) lbl.innerText = '';
}
/* Build the notes suffix + dominant payment method from walk-in form split fields */
function aGetSplitPayload(net, pm1) {
    const on = document.getElementById('aSplitToggle')?.checked;
    if (!on) return { noteTag: '', dominant: pm1 };
    const pm2 = document.getElementById('aSplitMode')?.value || 'cash';
    const a1  = Math.round(Number(document.getElementById('aSplitAmt1')?.value) || 0);
    const result = buildSplitPayload(pm1, a1, pm2, null, net, false);
    return result;
}


/* ============================================================
   21. NA PHONE AUTO-CODE + 4-DIGIT CLIENT CODE TRIGGER
   ============================================================ */
function aPhoneAutoCode() {
    const raw    = document.getElementById('aPhone').value.trim();
    const codeEl = document.getElementById('aClientCode');
    if (/^\d{10}$/.test(raw)) {
        const last4 = raw.slice(-4);
        if (!codeEl.value || codeEl.value === codeEl.dataset.auto) {
            codeEl.value = last4;
            codeEl.dataset.auto = last4;
            aClientCodeTrigger();
        }
    }
}

function aClientCodeTrigger() {
    clearTimeout(_clientCodeTimer);
    const code = document.getElementById('aClientCode').value.trim();
    if (!/^\d{4}$/.test(code)) return;
    _clientCodeTimer = setTimeout(() => aLookupClientByCode(code), 600);
}

async function aLookupClientByCode(code) {
    const card    = document.getElementById('aClientCard');
    const body    = document.getElementById('aClientCardBody');
    const mbrList = document.getElementById('mbrList');
    if (!card || !body) return;
    body.innerHTML = '<div class="text-sand-800">Looking up…</div>';
    card.classList.remove('hidden');

    const { data, error } = await sb.rpc('lookup_client_by_code', { p_code: code });
    if (error || !data || data.status !== 'ok') {
        body.innerHTML = '<div class="text-rose-700">Could not look up: ' + esc(error ? error.message : (data && data.status) || 'unknown') + '</div>';
        return;
    }

    const profiles = data.profiles || [];
    const mbrs     = data.memberships || [];

    let html = `<div class="font-semibold text-brand-900">Code: ${esc(code)} · ${data.visit_count} visit(s)${data.last_visit_date ? ' · Last: ' + esc(data.last_visit_date) + (data.last_treatment ? ' — ' + esc(data.last_treatment) : '') : ''}</div>`;

    if (profiles.length) {
        html += '<div class="mt-1 font-semibold text-brand-800">Known guests:</div>';
        html += profiles.map(p => `<div class="pl-2 border-l-2 border-brand-300">
            <span class="font-semibold">${esc(p.client_name || '—')}</span>${p.phone ? ' · ' + esc(p.phone) : ''}
            ${p.preferences ? `<div class="text-sand-800 italic">${esc(p.preferences)}</div>` : ''}
        </div>`).join('');
    } else {
        html += '<div class="text-sand-800 italic">No profile on file for this code.</div>';
    }

    if (mbrs.length) {
        html += '<div class="mt-2 font-semibold text-brand-800">Active Memberships / GC:</div>';
        html += mbrs.map(m => {
            const cls = m.kind === 'membership' ? 'bg-indigo-50 border-indigo-200' : 'bg-emerald-50 border-emerald-200';
            return `<div class="border ${cls} rounded-lg p-2 flex items-center justify-between gap-2">
                <div><span class="font-bold text-brand-900">${esc(m.code)}</span>
                <span class="text-sand-800 ml-1">${esc(m.holder_name)} · ${m.remaining_sessions}/${m.total_sessions} sessions${m.expires_on ? ' · exp ' + esc(m.expires_on) : ''}</span></div>
                <button type="button" onclick="aSelectMembership('${esc(m.id)}','${esc(m.code)}')" class="px-2 py-1 bg-indigo-700 text-white rounded font-bold text-[10px]">Use</button>
            </div>`;
        }).join('');
    }
    body.innerHTML = html;

    if (mbrList) {
        mbrList.innerHTML = mbrs.length
            ? mbrs.map(m => `<div class="flex flex-wrap items-center justify-between gap-2 py-1 border-b border-sand-100 last:border-0">
                <span class="font-bold">${esc(m.code)}</span>
                <span class="text-sand-800">${esc(m.holder_name)} · ${m.remaining_sessions}/${m.total_sessions} sessions · ${esc(m.branch_name)}</span>
                ${m.expires_on ? `<span class="text-sand-800">exp ${esc(m.expires_on)}</span>` : ''}
              </div>`).join('')
            : '<div class="text-sand-800">No active memberships for this code.</div>';
    }
}

function aClientCardClose() { document.getElementById('aClientCard').classList.add('hidden'); }

function aSelectMembership(id, code) {
    let hiddenEl = document.getElementById('aMembershipId');
    if (!hiddenEl) {
        hiddenEl = document.createElement('input');
        hiddenEl.type = 'hidden'; hiddenEl.id = 'aMembershipId';
        document.getElementById('dvAdd').appendChild(hiddenEl);
    }
    hiddenEl.value = id;
    document.getElementById('aPayMethod').value = 'membership';
    document.getElementById('aMembershipRow').classList.remove('hidden');
    document.getElementById('aMembershipCode').value = code;
    document.getElementById('aMembershipResult').innerText = '✓ Selected: ' + code;
    aGstRefresh();
}


/* ============================================================
   22. MEMBERSHIP LOOKUP in walk-in form (by code like M-3)
   ============================================================ */
async function aLookupMembership(btn) {
    const code    = document.getElementById('aMembershipCode').value.trim();
    const resEl   = document.getElementById('aMembershipResult');
    const locId   = aLocId();
    if (!code) { resEl.innerText = 'Enter a code (e.g. M-3 or GC-1).'; return; }

    btn.disabled = true; btn.innerText = '…';
    const branchId = await expResolveBranchUuid(locId);
    if (!branchId) { resEl.innerText = 'Could not resolve branch.'; btn.disabled = false; btn.innerText = 'Look up'; return; }

    const { data, error } = await sb.from('memberships')
        .select('id,code,kind,holder_name,remaining_sessions,total_sessions,expires_on,active')
        .eq('code', code).eq('branch_id', branchId).limit(1);

    btn.disabled = false; btn.innerText = 'Look up';
    if (error || !data || !data.length) { resEl.innerText = 'No membership found with code "' + code + '" at this branch.'; return; }
    const m = data[0];
    if (!m.active)                 { resEl.innerText = '⚠️ ' + m.code + ' is inactive.'; return; }
    if (m.remaining_sessions <= 0) { resEl.innerText = '⚠️ ' + m.code + ' has no sessions remaining.'; return; }
    if (m.expires_on && m.expires_on < ymdLocal(new Date())) { resEl.innerText = '⚠️ ' + m.code + ' expired on ' + m.expires_on + '.'; return; }

    aSelectMembership(m.id, m.code);
    resEl.innerText = '✓ ' + m.code + ' — ' + m.holder_name + ' · ' + m.remaining_sessions + '/' + m.total_sessions + ' sessions' + (m.expires_on ? ' · exp ' + m.expires_on : '');
}

