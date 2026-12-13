// Email travelers their private review link the day after their tour ends.
//
// Until now a review link went out only when someone opened the booking in the
// admin dashboard and pressed "Review link" → email. This job presses that
// button for them, once a day, using exactly the same code (inviteForReview in
// reviews.js), so the row written and the email sent are the ones a person
// would have produced.
//
// WHO IS ASKED
//
//   - the booking is confirmed or paid (not pending, not cancelled);
//   - its departure actually ran: GoAhead or later, never open, pending review
//     or cancelled — an "open" date that reached its last day without the
//     minimum did not run, and asking those people how it went would be absurd;
//   - the tour's last day (a package's end date, a day tour's date) was in the
//     last WINDOW_DAYS days, Cairo time, ending yesterday;
//   - the booking has an email address;
//   - and nobody has made a review link for it yet, by hand or by this job.
//
// The window is what stops a first live run from emailing every traveler who
// ever went on a trip: the queue is derived from history, so without it the
// backlog on day one would be all of history. A few days, rather than one,
// means a tick missed by a deploy or a restart is made up the next day.
//
// DRY BY DEFAULT — the same reasoning as notify-goahead.js. This emails
// CUSTOMERS without a human action, so it refuses to send until told. The dry
// run prints exactly who would be asked; read it for a few days, then set
// REVIEW_INVITE_DRY_RUN=0 to go live.
//
//   node server/jobs/review-invites.js            # dry
//   DRY_RUN=0 node server/jobs/review-invites.js  # live
import { pathToFileURL } from "node:url";
import { pool } from "../db/index.js";
import { inviteForReview, reviewsAvailable } from "../reviews.js";
import { SYSTEM_ACTOR } from "../goahead-alert.js";

export const WINDOW_DAYS = 3;
export const RAN_STATUSES = ["minimum_reached", "supplier_confirmed", "closed"];
export const BOOKED_STATUSES = ["confirmed", "paid"];
export const REVIEW_INVITE_EMAILED = "review.link_emailed";

const cairoDay = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date(ms));

// [from, to]: the Cairo days whose tours are asked for a review today.
// `to` is yesterday, so a tour is asked about the day after it ends, never the
// same evening while the group may still be together.
export function inviteWindow(now = Date.now(), days = WINDOW_DAYS) {
  const DAY = 24 * 60 * 60 * 1000;
  return { from: cairoDay(now - days * DAY), to: cairoDay(now - DAY) };
}

// The bookings due a review link today. Read-only.
export async function pendingReviewInvites({ client = pool, now = Date.now(), days = WINDOW_DAYS } = {}) {
  const { from, to } = inviteWindow(now, days);
  const { rows } = await client.query(
    `SELECT p.id, p.status, p.customers, p.customer_email, p.booking_code, p.departure_id,
            d.tour_product_id, d.route, d.date, d.start_date, d.end_date, d.status AS departure_status,
            COALESCE(d.end_date, d.start_date, d.date)::date AS last_day
       FROM pledges p
       JOIN departures d ON d.id = p.departure_id
      WHERE p.status = ANY($1)
        AND d.status = ANY($2)
        AND NULLIF(btrim(p.customer_email), '') IS NOT NULL
        AND COALESCE(d.end_date, d.start_date, d.date)::date BETWEEN $3::date AND $4::date
        AND NOT EXISTS (SELECT 1 FROM customer_reviews r WHERE r.pledge_id = p.id)
      ORDER BY last_day, p.id`,
    [BOOKED_STATUSES, RAN_STATUSES, from, to]
  );
  return { from, to, due: rows };
}

export async function runReviewInvites({ dryRun = process.env.DRY_RUN !== "0", log = console.log, client = pool, now = Date.now(), email } = {}) {
  if (!(await reviewsAvailable(client))) {
    log("reviews are not switched on (migration 069 not applied) — nothing to do");
    return { due: 0, sent: 0, skipped: "no-reviews-table" };
  }
  const { from, to, due } = await pendingReviewInvites({ client, now });
  log(`${due.length} traveler(s) due a review link for tours that ended ${from} to ${to}${dryRun ? " (dry run)" : ""}`);

  const { sendEmail, reviewRequestEmail } = email || (await import("../email.js"));
  let sent = 0;
  let failed = 0;
  for (const b of due) {
    const line = `  booking ${b.booking_code || b.id} — ${b.route} — ended ${String(b.last_day instanceof Date ? cairoDay(b.last_day.getTime()) : b.last_day).slice(0, 10)}`;
    if (dryRun) { log(`${line}  [would email ${b.customer_email}]`); continue; }
    try {
      const r = await inviteForReview(b, { invitedBy: SYSTEM_ACTOR, send: true, client, sendEmail, reviewRequestEmail });
      if (!r) { log(`${line}  [already reviewed — skipped]`); continue; }
      await client.query(
        `INSERT INTO audit_log (actor_email, actor_role, action, entity, entity_id, detail)
         VALUES ($1, 'system', $2, 'booking', $3, $4)`,
        [SYSTEM_ACTOR, REVIEW_INVITE_EMAILED, String(b.id), JSON.stringify({ reviewId: Number(r.row.id), emailed: r.emailed, automatic: true })]
      );
      if (r.emailed) { sent += 1; log(`${line}  [emailed]`); }
      else { failed += 1; log(`${line}  [link made, email not accepted — it can be resent from the booking]`); }
    } catch (e) {
      failed += 1;
      log(`${line}  [failed: ${e.message}]`);
    }
  }
  return { window: `${from}..${to}`, due: due.length, sent, failed, dryRun };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  runReviewInvites()
    .then((r) => { console.log(JSON.stringify(r)); return pool.end(); })
    .catch((e) => { console.error(e); process.exitCode = 1; return pool.end(); });
}
