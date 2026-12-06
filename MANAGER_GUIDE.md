# Manager & Front-Desk Operations Guide

*Staff Console · Operations Command Center. How to run the day: attendance, bookings, live sessions, billing, memberships and admin settings, step by step.*

> A printable version with the Warm Sand & Sage styling is in `docs/manager-guide.html` (open it in Safari → File → Export as PDF, or Print → Save as PDF). The same guide opens inside the console with the **Guide** button in the top bar. This Markdown file is a copy: when you change the guide, edit `docs/manager-guide.html` and update this file to match.

**Who does what?** Front-desk staff use sections 1–5. Owners and General Managers also see the **Admin** tab (section 6).

1. [Quick start & screen overview](#1-quick-start--screen-overview)
2. [Therapist attendance & rotation](#2-therapist-attendance--rotation)
3. [Phone, walk-in & group bookings](#3-phone-walk-in--group-bookings)
4. [Managing live sessions in the Room View](#4-managing-live-sessions-in-the-room-view)
5. [Selling, redeeming & importing memberships](#5-selling-redeeming--importing-memberships)
6. [Admin controls (Owners & GMs only)](#6-admin-controls-owners--gms-only)
7. [Daily checklist & quick answers](#7-daily-checklist--quick-answers)

---

## 1. Quick start & screen overview

*Everyone.* The console is one screen with three areas:

- **Top bar**: tabs, branch and date, tools, and the live numbers on the far right.
- **Therapist strip**: who is free, busy or not in yet.
- **Booking Ribbon (left) + Room View (right)**: take bookings and run the sessions on a timeline with one column per room.

### Branch & date switchers
1. Pick a **single branch** in the branch box to see its rooms, roster and bookings. "All branches" shows a quick occupancy overview (bookings per time slot per branch) only.
2. Pick any **date** to look back or ahead. Press **Refresh** to reload at any time.
3. New bookings from the Booking Ribbon are always made for **today**, whichever date you are looking at.

### Live numbers (top right)

| Box | What it shows |
|---|---|
| **Bookings** | Active bookings for the day (hover to see cancelled / no-show count). |
| **Net Revenue** | Money actually collected: paid bookings, the paid part of part-payments, and membership *sales*. Pending (unpaid) bookings and membership *redemptions* are not included. Hover to see the pending amount still to collect. |
| **Memberships** | Appears on days with membership sales: total of new / renewed packages sold that day at this branch. |
| **Discounts** | Total discounts given on paid bookings. |
| **Payment Modes** | Rupees per mode, e.g. *Cash ₹18,000 · UPI ₹16,000 · Card ₹8,500*. Use it to tally the cash drawer and the UPI / card machines. Adds up to Net Revenue. |
| **GST** (LaBella only) | Grand total including 5% GST, which applies to the non-cash part of payments only. |
| **In session** | Rooms occupied right now / total rooms (today only). |

> **Tip:** If a booking is missing from Net Revenue, it is still marked **Pending**. Open its Billing and record the payment.

---

## 2. Therapist attendance & rotation

*Everyone.* The **Therapists** strip above the Room View shows one capsule per therapist on today's roster. The number in brackets is how many sessions she has done or has booked today.

| Capsule | Meaning |
|---|---|
| 🟢 **Green**: "Priya (2)" | **Available**: arrived and free now. Listed in arrival order, first in first. |
| 🩷 **Light pink**: "Neha (3) · 4:30 PM" | **Busy**: in a session. The time is when she is free again (back-to-back sessions are chained). |
| ⚪ **Grey**: "Sana (0)" | **Not arrived**, on leave, or shift ended. Always listed last. |

### Start of day
1. Yesterday's therapists are copied onto today's roster automatically, shown grey (not arrived).
2. When a therapist walks in, **click her capsule** and press **Now** (or type the arrival time and press **Save**). She turns green.
3. To add someone new for today, use **+ Therapist** in the top bar: pick the branch, type the name and arrival time, and press **Save therapist**.

### During and end of day (click a capsule)
- **■ End shift now**: she leaves; she is no longer offered for new bookings. **Reopen shift** undoes it.
- **Mark on leave** / **Back on duty**.
- **remove** (click twice): take her off today's roster.
- **Hide Roster** / **Show Roster** collapses the strip.

### How rotation works
When you take a booking, the Booking Ribbon **pre-selects the next therapist automatically**:
1. Only therapists who have arrived and are free for the whole session are offered.
2. The one with the **fewest sessions today** is chosen.
3. If two are equal, the one who **came in first** is chosen.

A note under the therapist box says who was picked and why. You can always choose someone else. If the guest asked for a specific therapist, select her and tick **Client requested this therapist**.

---

## 3. Phone, walk-in & group bookings

*Everyone.* The **Booking Ribbon** is the panel on the left. Click the vertical **BOOKING RIBBON** tab to open or close it; closing it gives the Room View the full width. The console remembers your choice.

### Returning guests
- Type the guest's **mobile number**: the 4-digit **ID** fills in from the last four digits and the guest card appears with past visits, preferences and any active **memberships / gift certificates**.
- No phone? Type **NA** as the mobile and enter the guest's 4-digit ID instead.

### A single booking
1. Choose **Booking type**: Phone booking or Walk-in. Leave **Guests** on 1.
2. Enter the guest name and mobile (or NA + ID).
3. Choose the **therapy** (with duration and price) and the **start time**. The pill shows when it ends.
4. Check the pre-selected **therapist** (see rotation above).
5. Choose the **payment**: Pending, Cash, UPI, UPI 2, Card or Membership / GC. Add an add-on or discount (with a reason) and notes if needed.
6. Press **+ Add Booking**. The card appears in the **Unassigned** column; click it to give it a room.

**Split payment:** tick **Split (2 modes)**, enter the amount for the first mode, choose the second mode; the rest is calculated for you (e.g. ₹2,000 cash + ₹3,000 UPI).

### Couples therapy (1 room, 2 therapists)
Keep **Guests = 1**, pick the first therapist as normal and type the second therapist's name in **2nd therapist**. It stays one booking in one room with both therapists.

### Group bookings (2–6 guests)
1. Set **Guests** to 2–6. Guest 1 uses the main fields above, plus a **Room** box.
2. A block appears for each extra guest: **name** (pre-filled as "*Guest 1's name* (Guest 2)"), **therapy**, **start time**, **room**, **Therapist 1** and optional **Therapist 2**. Each guest can have a different therapy, time and room.
3. The **Combined Group Total** appears above the payment. One payment covers everyone and is taken on **Guest 1** (membership cannot pay for a whole group).
4. Press **+ Add Booking**. Each guest gets their own card: **GROUP (3)** on Guest 1 and **GROUP · Paid via Guest 1** on the others.

> **Good to know:** Pressing Billing on any guest of a group opens **Guest 1's** billing. When Guest 1 is paid, every guest shows as paid and the money is counted once. If a guest could not be saved (e.g. no room free), the message tells you which guest to add separately.

---

## 4. Managing live sessions in the Room View

*Everyone.* Each room is a column; time runs downwards; the red **NOW** line shows the current time. Each card shows *start time · guest · minutes*, then the therapy, then the therapist(s).

| Card colour | Meaning |
|---|---|
| **Green / Pink** | **Paid** session. Green = time already done, pink = time remaining; the split moves with the NOW line. Fully green when finished. |
| **Amber with PENDING** | Payment not collected yet (or a balance is still due). |
| **Dashed amber border** | In the Unassigned column: no room yet. Click it to choose a room; double-click to edit. |

### Card buttons
- **Edit**: opens a drawer under the card to change the **therapy**, **start time**, **duration**, **room** (busy rooms are marked), **Therapist 1** and **Therapist 2**. Press **Save Changes**. Upgrading to a longer or dearer session leaves the extra amount as a balance to collect.
- **Billing**: record the payment mode, a **split payment**, **add-ons** and **discounts**, or a membership / gift certificate. On LaBella the drawer shows the **5% GST** due on the non-cash part. Press **Save Billing**.
- **End Therapy**: ends the session now, with no pop-up. The card turns green and the room and therapist(s) are free **immediately** for the next guest.
- **No-Show** / **Cancel**: click once (the button turns red and asks to confirm), then click again within 4 seconds. Cancel is inside the Edit drawer.
- **Change a guest's name**: click the name on the card, type, press Enter (Esc to cancel).
- **Short sessions** (cards too small for buttons): click the card; the Edit drawer contains Billing, End Therapy, No-Show and Cancel too.

### Table View, CSV and print
- **Show Table View** below the Room View opens a read-only list of the day: Time, Guest Name, Number, Therapy, Room, Therapist, Payment, Payment Mode. Click a row to jump to its card.
- **CSV** in the top bar downloads the day for Excel; **Print** prints the screen.

---

## 5. Selling, redeeming & importing memberships

*Everyone · Import: Owners & GMs.*

### Sell or renew a membership (front desk)
1. Select the guest's **branch** in the top bar (a membership belongs to one branch).
2. Press **+ Membership** in the top bar. The **Sell / Renew Membership** drawer opens with the branch locked.
3. Fill in: Guest Name, Contact, M-No (leave blank for the next number), Type **New** or **Renewed**, Amount (₹), Payment Mode (Cash / UPI / Card), Total Sessions, Remaining Sessions, Purchase Date (today by default) and Expiry Date.
4. Press **Save membership**. The drawer closes and the sale appears straight away in **Net Revenue**, **Memberships** and the **Cash / UPI / Card** totals.

**Revenue rules**
- **Selling** a package with an amount = revenue on the purchase date, at that branch, in the chosen payment mode.
- **Amount 0** = record only (e.g. an old paper package being entered), no revenue.
- **Redeeming** a session with a membership is **not** revenue (it was paid when sold). If the guest also pays for an add-on, record it as a split (Membership + Cash/UPI/Card); only that part counts.
- **Renewed** uses the same M-No and adds to it. A New sale with an M-No that already exists is refused with a reminder to choose Renewed.

### Redeem a session
1. In the Booking Ribbon (or the Billing drawer) choose payment **Membership / GC**.
2. Type the code (e.g. **M-3** or **GC-1**) and press **Look up**. Remaining sessions are shown.
3. Save the booking. **Branch lock:** a membership is only found at the branch where it was sold.

### Import existing members from Excel / CSV (Owners & GMs)
1. Open **Admin** → **Memberships & Import**.
2. Choose the **Branch for this upload** (required; every row is locked to it) and the payment mode for rows that have an amount.
3. Press **Download Sample Template** and fill it in. The 9 columns are:

   | Name | Contact | M-No | Amount | Sessions | SessionsRemaining | Purchase Date | ExpiryDate | New or Renewed |
   |---|---|---|---|---|---|---|---|---|
   | Asha Verma | 9876543210 | M-1 | 0 | 10 | 6 | 2026-06-15 | 2027-06-14 | New |

   Headers can be in any letter case. Dates may be 2026-06-15, 15/06/2026 or "15 Jun 2026". Old packages: Amount blank or 0 so they are not counted as revenue.
4. Choose the file (**.xlsx** or **.csv**; an old **.xls** must first be saved as .xlsx or CSV in Excel).
5. Check the preview: **OK** (green) rows will import; **red** rows have a problem (e.g. duplicate M-No, missing name) and are skipped; **amber** notes are warnings only.
6. Press **Confirm & Import X Members**. Existing M-Nos at that branch are updated, new ones added.

---

## 6. Admin controls (Owners & GMs only)

Press **Admin** (top left). Four tabs keep everything on one screen: **Services & Pricing** · **Rooms & Hours** · **Memberships & Import** · **Therapists**. Press **Day View** to go back.

### Services & Pricing
- Use the **branch / menu** box, the **search** box and the **category pills** (All, Signature, Therapeutic…) to find a therapy.
- Each therapy card shows all its durations on one line, e.g. `60m ₹3500 ✓`  `90m ₹5000 ✓`.
- **Change a price**: type the new amount (the chip turns amber), then press **Save changes** and confirm. Guests see it immediately; existing bookings keep their price.
- **Switch a duration off**: untick its ✓ and save. It disappears for guests and the front desk.
- **+ Duration** adds a new length and price; **Edit** changes the name, category, description or switches the whole therapy off; **+ Add** in the toolbar creates a new therapy. These save straight away with their own button.

### Rooms & Hours
- **Rename rooms**: pick the branch, type a name next to each room (e.g. "Couples Suite", "VIP 1"), press **Save room names**. The Room View shows the new names at once; bookings stay in their rooms.
- **Add a room**: **+ Add Room** (saved immediately; the branch can take one more booking at a time).
- **Remove a room**: only the last room, with **Remove** clicked twice. It is refused while that room still has a booking today or later.
- **Opening hours**: set Open and Close for the branch. If you close after midnight, tick **Next day (past midnight)** (latest 6:00 AM). Press **Save Hours**. The new hours are permanent: the guest booking page, the Booking Ribbon and the Room View use them from then on.

### Memberships & Import · Therapists
- **Memberships & Import**: the same sell / renew form for any branch, plus the Excel / CSV import (section 5).
- **Therapists**: everyone on file per branch. **+ Add to today's roster** opens the attendance form on the Day View.

### Owner & Manager Dashboard (Owners & GMs only)
Press **Dashboard** (between Day View and Admin). Front-desk staff never see it.
- **Filters**: pick one branch or **All branches**, and **Today / This Week / This Month / Last 30 Days**. **Export CSV** saves what is on screen.
- **Top row**: Net Revenue (with the % change against the previous period), Completed sessions (and membership sessions redeemed), Average Ticket (with room occupancy), Membership Sales (count and GST) and Discounts (% of gross). Membership redemptions are never counted as revenue.
- **Payment & Branch Split** shows Cash / UPI / Card and each branch's share; **Top Services & Add-ons** also shows Phone / Walk-in / Web bookings.
- **Click any card** to open the side drawer: branch-by-branch comparison, a daily trend chart and the top drivers. **Get Gemini AI Suggestions to Improve** returns 3 short recommendations (only totals are sent, never guest names or phone numbers).
- **Pro add-on** (Therapist Scorecard, Peak-Hour Bottlenecks, Retention & Alerts) shows a lock until your Platform Admin switches it on for your business.

---

## 7. Daily checklist & quick answers

**Opening**
- Select your branch and today's date.
- Mark each therapist's arrival (**Now**).
- Check today's bookings have rooms (Unassigned column empty).

**During the day**
- Take bookings in the Booking Ribbon.
- Press **End Therapy** as each session finishes.
- Collect payment for every amber PENDING card.

**Closing**
- No amber PENDING cards left.
- Tally the drawer and machines with **Payment Modes**.
- End each therapist's shift; download the **CSV** if needed.

**Quick answers**
- *No rooms visible?* Choose a single branch, not "All".
- *"Fully booked"?* Every room is taken at that time; try another time.
- *Membership not found?* It was sold at another branch.
- *Therapist not offered?* She has not arrived, is busy, or her shift has ended.
- *Message asks to install a database update?* Contact your system administrator.
