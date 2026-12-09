/* Every line Jarvis speaks in the walkthrough, as fixed text, so each can be recorded once as /audio/<id>.mp3
   (npm run generate-audio) and served for free. Nothing here may include visitor-typed text: the visitor's business
   name appears on screen only. Keep each line under 350 characters (ElevenLabs request limit with margin). */

import durations from './durations.json' with { type: 'json' };

export interface Clip { id: string; audioPath: string; text: string; estimatedSec: number }

const WORDS_PER_SECOND = 2.5; // pace of the "George" voice at stability 0.7
const clip = (id: string, text: string): Clip => ({ id, audioPath: `/audio/${id}.mp3`, text, estimatedSec: (durations as Record<string, number>)[id] ?? Math.round(text.split(/\s+/).length / WORDS_PER_SECOND) }); // the recorded length once the file exists

export const NARRATION: Clip[] = [
  clip('onboard', 'Welcome to Cognitive Systems. Tell me a little about your business, and I shall build your operations console.'),
  clip('welcome', 'Welcome to Cognitive Systems. Let me walk you through the features of your operations platform. This guided presentation takes about six minutes and covers your entire daily operation, from opening to closing. Sit back, or skip straight to the interactive console at any time.'),

  clip('ch01-a', 'The morning opening. It is a quarter to ten, and your team is arriving. Each person touches the fingerprint terminal by the door, and their name turns green on the floor roster, with the exact time. This is a hardware-ready preview of a ZKTeco Wi-Fi terminal integration.'),
  clip('ch01-b', 'As each person is verified, their column on the scheduler unlocks, so nobody can be booked before they have arrived. One arrival is late, and the branch general manager is alerted at once, with the minutes recorded. There is no paper register to chase at the end of the day.'),

  clip('ch02-a', 'Customer self-booking. A guest opens your own branded booking link, chooses a centre and a treatment, and sees only the times that genuinely fit, with a room and a practitioner checked together. Prices are shown in rupees, so there are no surprises at the desk.'),
  clip('ch02-b', 'The moment a time is chosen, it is held for seven minutes. While the guest completes their details, nobody else can take that room, that practitioner or that machine. If the hold expires, the time simply returns to the grid. Double-booking is prevented by design.'),

  clip('ch03-a', 'The concierge that never sleeps. A guest messages your WhatsApp number late in the evening, asking what you offer and where you are. The concierge replies at once with your address, a Google Maps pin and your menu in rupees. This is in active rollout.'),
  clip('ch03-b', 'The guest chooses a treatment and a time, and the concierge checks the live schedule before it answers. It confirms with the branch, name, service, duration and time, and the booking appears on your grid without anyone at the front desk lifting a finger.'),

  clip('ch04-a', 'The floor in motion. A guest arrives, the front desk checks them in, and their session begins. Every room, chair or suite now carries a live countdown, so the whole team can see who is in session, and exactly how many minutes remain.'),
  clip('ch04-b', 'When a session ends, the room is not released at once. A fifteen minute cleaning and preparation buffer is held automatically, so a rushed turnover is blocked, and the next guest always walks into a ready space. The length of the buffer is yours to set for each centre.'),

  clip('ch05-a', 'A change of plan at midday. Your most valued guest asks to move from four o\'clock to six, and to see a different practitioner. The front desk makes both changes in seconds, and the schedule updates for everyone who needs to see it.'),
  clip('ch05-b', 'Quietly, the system records who made each edit, when, and the reason given, in the manager\'s audit log. Nothing changes without a trace, which helps to stop revenue leakage at the front desk. The audit log is shown here as a preview of what is coming.'),

  clip('ch06-clinic-a', 'For aesthetic and skin clinics. A laser hair reduction course is tracked for each client. Here is session three of six, with the next visit scheduled automatically at the twenty eight day interval, so that no client quietly falls out of their course.'),
  clip('ch06-clinic-b', 'The laser machine and the dermatologist are locked together for every visit, so neither can be double-booked. A signed digital consent and the patch test record sit on the client\'s file, and the procedure cannot begin without them. These are previews.'),
  clip('ch06-salon-a', 'For salons and salon chains. The stylist chair queue shows appointments and walk-ins together, with who is next, and on which chair. When a guest is seated, an add-on such as a bond repair or a keratin ritual can be offered, and it is recorded.'),
  clip('ch06-salon-b', 'Retail sales are tracked beside services, so each stylist\'s commission is calculated from both, with no spreadsheet at the month end. Every upsell is credited to the stylist who made it, which keeps the team motivated and the books fair. These are previews.'),
  clip('ch06-spa-a', 'For spas and wellness centres. A couple\'s suite is paired automatically, reserving one suite and two therapists together for the same time. Ayurvedic treatments carry their own preparation buffer for warming the oils, built into the booking. These are previews.'),
  clip('ch06-spa-b', 'Membership credits are deducted as sessions are used, so guests and staff always know the balance. The desk no longer hunts through a ledger to learn whether a package has any sessions left, and no session is given away by mistake.'),

  clip('ch07-a', 'Consumables and stock. When a treatment is completed, its oils, serums and kits are deducted automatically, centre by centre. Low-stock alerts appear before a shelf is empty, so purchasing is never a surprise. This feature is a roadmap preview.'),
  clip('ch07-b', 'Linen is tracked as well. Soiled sets are counted as sessions finish, sent to the wash as a batch, and marked clean on their return. You always know what is ready for tomorrow, without anyone counting towels in a cupboard.'),

  clip('ch08-a', 'Control by role. The front desk sees today\'s floor and nothing more, with no revenue figures. A branch general manager sees their own centre, its targets and its staff. This role split is shown here as a preview.'),
  clip('ch08-b', 'The owner sees every centre in one command view. Junior staff never see what the business earns, yet each person has exactly the tools their job requires. Switch between the three roles yourself later, and watch the same console change shape.'),

  clip('ch09-a', 'The numbers that matter. Your centres sit side by side in rupees, with peak hour occupancy and the quiet windows that could be filled. Regular guests who are overdue by forty five days are flagged, so that your team can invite them back.'),
  clip('ch09-b', 'Staff commission and payroll are worked out from the same bookings, and a GST-ready file is prepared for your chartered accountant in one click. The dashboards are live today, while payroll and the accountant export are on the roadmap.'),

  clip('ch10-a', 'Getting started. The configuration for your operations console is already prepared, with your centres, your team and your menu in rupees. Deployment takes forty eight to ninety six hours, depending on the features and customisations you request. Launch is three steps: confirm, connect, and go live.'),
  clip('ch10-b', 'That concludes the presentation. The console is now yours to explore: create and move bookings, simulate a fingerprint punch, message the concierge and switch roles. When you are ready, book a fifteen minute site visit for any final questions.'),
];

export const BY_ID: Record<string, Clip> = Object.fromEntries(NARRATION.map(c => [c.id, c]));
export const MAX_CLIP_CHARS = 349;
