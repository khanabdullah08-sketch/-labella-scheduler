# Central Biometric Device Management — architecture and plan (for the Cognitive Systems Command Centre)

Status: plan only. The Command Centre repository has not been inspected yet (its location is needed); no
cross-repository change has been made.

## Principles
- The Command Centre talks **only to the receiver's admin API**, never to client production databases.
- Authenticated and scoped: one token per operator role (read-only vs operator), sent in the `Authorization` header;
  later short-lived signed tokens issued by the Command Centre's own login.
- Data shown centrally: machine state, uptime, alerts, firmware, pending counts, command results. **Not** shown:
  employee names / attendance records, device secrets, branch network details (IPs, MACs) — those stay in the
  receiver's private store and are visible only per machine to an authorised operator for troubleshooting.

## Receiver API already available (token only)
| Need | Endpoint |
|---|---|
| All machines (clients, branches, labels, enabled, mode) | `GET /admin/devices` |
| Register / reassign / enable / disable | `PUT /admin/devices/<SN>` (tenant, branch, label, enabled, opHours …) |
| Health, uptime %, transitions, alerts, gaps, firmware history, audit | `GET /admin/devices/<SN>/health` |
| Approve a new branch internet address | `POST /admin/devices/<SN>/approve-ip` |
| Diagnostics / restart / resync (opt-in per machine) | `POST /admin/devices/<SN>/commands`, `GET …/commands` |

## To build next (receiver side, small)
1. `GET /admin/fleet`: one call returning state + uptime + pending + last alert for every machine (no network data).
2. Role-scoped tokens (`RECEIVER_READONLY_TOKEN` for dashboards; operator token for changes).
3. Registry fully in Blobs; remove the seed record from the repository.

## Command Centre side (after inspecting its architecture)
1. Server-side proxy (the admin token never reaches the browser).
2. Screens: fleet overview by client / branch; machine page (health timeline, uptime, alerts, commands with
   confirmation and branch-hours guard); registration / reassignment form; audit log.
3. Alerts: subscribe the Command Centre to the same webhook channel or poll `/admin/fleet`.

Questions for the owner: where is the Command Centre repository, which login does it use, and who are the operators?
