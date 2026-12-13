// The daily review-invites job, against a fake database client. Nothing here
// connects: the pool is never queried, and every query goes to `fake`.
//
// Like cancel-unconfirmed.test.js, each case first asserts there IS someone
// due, so "nobody was emailed" can never pass for the wrong reason.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgres://unused@127.0.0.1:1/never-connected";
const { runReviewInvites, inviteWindow, RAN_STATUSES, BOOKED_STATUSES, WINDOW_DAYS } = await import("./review-invites.js");
const { reviewInviteDryRun } = await import("./scheduler.js");

// 13 Dec 2026, 09:00 Cairo (07:00 UTC).
const NOW = Date.UTC(2026, 11, 13, 7, 0, 0);

const booking = (over = {}) => ({
  id: "pl_1", status: "confirmed", customers: "Ana García", customer_email: "ana@example.com", booking_code: "SAWA-1",
  departure_id: 41, tour_product_id: "tour_x", route: "Giza Uncovered", date: "2026-12-12", start_date: "2026-12-12",
  end_date: null, departure_status: "supplier_confirmed", last_day: "2026-12-12", ...over,
});

function fakeClient(due) {
  const calls = [];
  let reviewId = 500;
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/to_regclass\('customer_reviews'\)/.test(sql)) return { rows: [{ ok: true }] };
      if (/FROM pledges p\s+JOIN departures d/.test(sql)) return { rows: due };
      if (/INSERT INTO customer_reviews/.test(sql)) return { rows: [{ id: ++reviewId, pledge_id: params[0], status: "invited" }] };
      return { rows: [] };
    },
  };
}

function fakeEmail() {
  const sent = [];
  return {
    sent,
    reviewRequestEmail: (m) => ({ ...m, subject: `How was ${m.route}?`, kind: "review_request" }),
    sendEmail: async (m) => { sent.push(m); return { ok: true }; },
  };
}

test("asks about tours that ended in the last few days, up to yesterday, Cairo time", () => {
  assert.deepEqual(inviteWindow(NOW), { from: "2026-12-10", to: "2026-12-12" });
  assert.equal(WINDOW_DAYS, 3);
  // Just after midnight Cairo is already the next Cairo day, though UTC is not.
  assert.deepEqual(inviteWindow(Date.UTC(2026, 11, 12, 22, 30)), { from: "2026-12-10", to: "2026-12-12" });
});

test("only bookings that travelled, on dates that ran", () => {
  assert.deepEqual(BOOKED_STATUSES, ["confirmed", "paid"]);
  assert.deepEqual(RAN_STATUSES, ["minimum_reached", "supplier_confirmed", "closed"]);
  assert.ok(!RAN_STATUSES.includes("open"), "a date that never reached its minimum did not run");
});

test("the query filters on status, the window, an email address and no existing link", async () => {
  const c = fakeClient([booking()]);
  await runReviewInvites({ client: c, now: NOW, dryRun: true, log: () => {}, email: fakeEmail() });
  const q = c.calls.find((x) => /FROM pledges p/.test(x.sql));
  assert.ok(q, "the due list was read");
  assert.deepEqual(q.params, [BOOKED_STATUSES, RAN_STATUSES, "2026-12-10", "2026-12-12"]);
  assert.match(q.sql, /NOT EXISTS \(SELECT 1 FROM customer_reviews r WHERE r\.pledge_id = p\.id\)/);
  assert.match(q.sql, /customer_email/);
});

test("a dry run lists who would be asked, and writes and sends nothing", async () => {
  const due = [booking(), booking({ id: "pl_2", customer_email: "ken@example.com", booking_code: "SAWA-2" })];
  const c = fakeClient(due);
  const e = fakeEmail();
  const lines = [];
  const r = await runReviewInvites({ client: c, now: NOW, dryRun: true, log: (l) => lines.push(l), email: e });
  assert.equal(r.due, 2, "there is someone to refrain from emailing");
  assert.equal(r.sent, 0);
  assert.equal(e.sent.length, 0, "no email in a dry run");
  assert.ok(!c.calls.some((x) => /INSERT/.test(x.sql)), "no row written in a dry run");
  assert.ok(lines.some((l) => l.includes("would email ana@example.com")));
  assert.ok(lines.some((l) => l.includes("would email ken@example.com")));
});

test("a live run makes the link, emails it, marks it emailed and records it", async () => {
  const c = fakeClient([booking()]);
  const e = fakeEmail();
  const r = await runReviewInvites({ client: c, now: NOW, dryRun: false, log: () => {}, email: e });
  assert.equal(r.due, 1);
  assert.equal(r.sent, 1);
  assert.equal(e.sent.length, 1);
  assert.equal(e.sent[0].to, "ana@example.com");
  assert.equal(e.sent[0].customerName, "Ana");
  assert.match(e.sent[0].url, /\/review\/[A-Za-z0-9_-]{20,}$/);
  const insert = c.calls.find((x) => /INSERT INTO customer_reviews/.test(x.sql));
  assert.equal(insert.params[7], "system@sawa.tours", "invited by the system, not a person");
  assert.ok(c.calls.some((x) => /UPDATE customer_reviews SET emailed_at/.test(x.sql)));
  const audit = c.calls.find((x) => /INSERT INTO audit_log/.test(x.sql));
  assert.equal(audit.params[1], "review.link_emailed");
  assert.equal(JSON.parse(audit.params[3]).automatic, true);
});

test("one failure does not stop the rest", async () => {
  const c = fakeClient([booking({ id: "pl_bad" }), booking({ id: "pl_ok", customer_email: "ok@example.com" })]);
  const e = fakeEmail();
  const send = e.sendEmail;
  e.sendEmail = async (m) => { if (m.to === "ana@example.com") throw new Error("provider down"); return send(m); };
  const r = await runReviewInvites({ client: c, now: NOW, dryRun: false, log: () => {}, email: e });
  assert.equal(r.due, 2);
  assert.equal(r.failed, 1);
  assert.equal(r.sent, 1);
  assert.deepEqual(e.sent.map((m) => m.to), ["ok@example.com"]);
});

test("the scheduled run is DRY unless explicitly set live", () => {
  assert.equal(reviewInviteDryRun({}), true, "unset means dry");
  assert.equal(reviewInviteDryRun({ REVIEW_INVITE_DRY_RUN: "false" }), true, "only an exact 0 goes live");
  assert.equal(reviewInviteDryRun({ NODE_ENV: "production" }), true, "production is not an opt-in to live");
  assert.equal(reviewInviteDryRun({ GOAHEAD_NOTIFY_DRY_RUN: "0" }), true, "another job's switch does not turn this on");
  assert.equal(reviewInviteDryRun({ REVIEW_INVITE_DRY_RUN: "0" }), false);
});
