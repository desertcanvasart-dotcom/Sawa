// What a traveller pays, when the balance falls due, and what cancelling costs.
// One declaration for all three, because they are one policy.
//
// ============================================================================
// WHY THESE LIVE TOGETHER
// ============================================================================
//
// The cancellation charge is a fraction of the DEPOSIT, and the deposit rate
// depends on whether the product is a package. So a cancellation band cannot be
// stated without the deposit rate, and neither can be stated without the type.
// Splitting them across three files would mean three files that must agree.
//
// This replaces shared/cancellation-schedule.js, which held only the bands, and
// absorbs three things that were duplicated or unreachable:
//
//   isPackage        declared in server/domain.js AND src/main.jsx, identically.
//                    check:duplication could not see it: its authority list is
//                    derived from shared/, and this lived in server/.
//
//   balanceDueDate   declared in both too — and NOT identically. The server
//                    returns an ISO date; the client returned a FORMATTED
//                    string. Same name, different return type, which is the
//                    `statusFor` collision again. The arithmetic is here and
//                    returns ISO; formatting belongs to whoever renders it.
//
//   deposit rates    10 / 20 lived in server/domain.js, so the browser bundle
//                    and the static pages could not read them — and the rate
//                    was consequently typed by hand into six copy locations.
//
// Deliberately dependency-free: imported into the browser bundle and into server
// modules that price a booking. Same constraint as group-size.js.
//
// ============================================================================
// THE POLICY, CONFIRMED BY THE CLIENT 13 AUGUST 2026
// ============================================================================
//
// A deposit falls due at GoAhead. Full payment follows before departure. If a
// traveller cancels, THE MOST THEY CAN LOSE IS THE DEPOSIT — any balance already
// paid is refunded in full, on both product types.
//
// That cap is the client's explicit instruction ("cap it at what we hold —
// deposit only, both types") and it is why every charge below is expressed as a
// fraction OF THE DEPOSIT rather than of the Tour Price. An earlier draft of the
// schedule quoted "50% of total tour price" and "full amount" for the late
// package bands; under the cap those are the deposit, and writing them as
// price-fractions would have overstated the charge by up to four times.

export function isPackage(item) {
  return item && item.type === "package";
}

// Percentage of the Tour Price taken at GoAhead.
export const DAY_TOUR_DEPOSIT_PCT = 10;
export const PACKAGE_DEPOSIT_PCT = 25;

export function depositPctFor(item) {
  return isPackage(item) ? PACKAGE_DEPOSIT_PCT : DAY_TOUR_DEPOSIT_PCT;
}

// How many days before departure the remaining balance is due.
//
// This was a single universal rule — departure minus one day, for everything —
// and it is now per type. A package needs the money before the operator commits
// to hotels and boats; a day tour does not.
export const DAY_TOUR_BALANCE_DUE_DAYS = 2;    // "48 hours prior to departure"
export const PACKAGE_BALANCE_DUE_DAYS = 14;    // "2 weeks before departure"

export function balanceDueDays(item) {
  return isPackage(item) ? PACKAGE_BALANCE_DUE_DAYS : DAY_TOUR_BALANCE_DUE_DAYS;
}

// Pure calendar arithmetic, wholly in UTC, returning YYYY-MM-DD.
//
// The client's copy of this stepped back a LOCAL day and read the result with
// toISOString(), so a viewer past +12 — New Zealand, Fiji, Samoa — was shown the
// balance falling due a day early. Doing it all in UTC is the fix, and having
// one copy is what stops it coming back.
//
// Returns a DATE, never a formatted string: the two old copies disagreed on
// exactly that, and a caller that wants words can format what it gets.
export function balanceDueDate(departureDate, item) {
  const d = new Date(`${departureDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() - balanceDueDays(item));
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Cancellation.
//
// `ofDeposit` is the fraction of the DEPOSIT charged, never of the Tour Price.
// Expressing it as a fraction is what keeps the percentages honest: half a 25%
// deposit is 12.5% of the price, and nobody has to remember to update that
// number when a deposit rate moves.
//
// `days` is the inclusive lower bound in days before departure, so a band runs
// from its own `days` up to the next band's. null means "right up to departure,
// and no-show". Nothing computes with these yet — they exist so a future refund
// calculation reads the schedule rather than a second copy of it.
export const CANCELLATION_SCHEDULE = {
  day_tour: [
    { days: 2, when: "48 hours or more before departure", ofDeposit: 0 },
    { days: null, when: "Less than 48 hours before departure, or no-show", ofDeposit: 1 },
  ],
  package: [
    { days: 30, when: "30 days or more before departure", ofDeposit: 0 },
    { days: 15, when: "29–15 days before departure", ofDeposit: 0.5 },
    // The client's schedule split this in two — "14–7 days: 50% of total tour
    // price" and "6–0 days: full amount". Under the deposit cap both are the
    // deposit, so the split charged the same money twice and a fee table with
    // two adjacent identical rows reads as an error. Merged on the client's
    // instruction, 13 August 2026. Splitting it again is one entry here.
    { days: null, when: "14 days or fewer before departure, or no-show", ofDeposit: 1 },
  ],
};

export function cancellationBandsFor(item) {
  return isPackage(item) ? CANCELLATION_SCHEDULE.package : CANCELLATION_SCHEDULE.day_tour;
}

// 12.5 stays 12.5; 25.0 becomes 25. A trailing ".0" on a fee reads as a typo.
const pct = (n) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));

// What a band costs, in words, for a given deposit rate. Generated rather than
// written out so the three surfaces cannot phrase the same charge differently.
export function chargeText(band, depositPct) {
  if (!band.ofDeposit) return "No charge — your deposit is refunded in full";
  const share = depositPct * band.ofDeposit;
  return band.ofDeposit === 1
    ? `Deposit retained (${pct(share)}% of the Tour Price)`
    : `Half the deposit (${pct(share)}% of the Tour Price)`;
}

export const CANCELLATION_COLUMNS = {
  when: "Written cancellation received",
  charge: "Cancellation charge",
};

// The headline, and it is genuinely the good news: the exposure is capped.
// Stated first everywhere, because "the most you can lose is the deposit" is
// what a reader actually needs before a table of dates.
export const CANCELLATION_CAP =
  "The most you can lose is your deposit. Any balance you have already paid is refunded in full.";

export const CANCELLATION_BEFORE_GOAHEAD =
  "Before GoAhead you can cancel free, at any time — no Tour Price is captured, so there is no charge and nothing to refund.";

// Stated wherever the bands are, because they are the DEFAULT and not
// necessarily the schedule that binds. Terms §13.2: an Operating Partner's own
// schedule applies "only if it was clearly disclosed before reservation".
export const CANCELLATION_QUALIFIER =
  "This is our default schedule. An operator's own schedule applies only where it was disclosed before you reserved.";

// ---------------------------------------------------------------------------
// A product's TYPE and its DURATION have to describe the same trip.
//
// "Full Day Minya Archaeological Tour from Cairo" was published as a `package`
// with a duration of "1 day · 15 hours". Nothing objected. `type` is what the
// system acts on, so a fifteen-hour road trip carried a Nile cruise's deposit,
// balance timing, cancellation schedule and thirty-day confirmation deadline —
// and the only visible symptom was a duration string that read oddly.
//
// A `nights >= 1` rule would NOT have caught it: the row said `nights: 1`. The
// tell was the duration, measured in hours on a product typed as multi-day. So
// that is what this checks.
//
// It doubles as the house-format rule, which was previously written down
// nowhere a machine could read:
//
//   day tour   "Half day · about 4 hours"        under five hours
//              "Full day · about 8 hours"        five to eight hours
//              "Extended day · about 15 hours"   beyond eight
//   package    "5 days · 4 nights"
//
// Checked only when a duration is given. Blank is left alone — an agency listing
// in draft has no duration yet, and refusing to save it would push the work
// somewhere this rule cannot see.
export const DAY_TOUR_DURATION = /^(Half day|Full day|Extended day) · about (\d+(?:\.\d+)?) hours?$/;
export const PACKAGE_DURATION = /^\d+ days? · \d+ nights?$/;

// Beyond this, a day tour is an "Extended day". Eight hours is still a full day.
export const EXTENDED_DAY_HOURS = 8;
// Under this, a day tour is a "Half day": a morning on the water at Kalabsha,
// an afternoon at Philae. Five hours is still a full day (the catalogue has
// five-hour tours listed as such); under five is a half day.
export const HALF_DAY_HOURS = 5;

// The label the hours call for. One place, so the check and the rewrite agree.
export function dayTourLabel(hours) {
  if (hours > EXTENDED_DAY_HOURS) return "Extended day";
  if (hours >= HALF_DAY_HOURS) return "Full day";
  return "Half day";
}

export function durationShapeError(type, duration) {
  const d = String(duration || "").trim();
  if (!d) return null;

  if (isPackage({ type })) {
    if (PACKAGE_DURATION.test(d)) return null;
    return DAY_TOUR_DURATION.test(d)
      ? `"${d}" is a day tour's duration, but this is saved as a package. `
        + `A package carries a package's deposit, balance date and cancellation schedule — `
        + `change the type, or write the duration as "5 days · 4 nights".`
      : `A package's duration reads "5 days · 4 nights". Got "${d}".`;
  }

  const m = DAY_TOUR_DURATION.exec(d);
  if (!m) {
    return PACKAGE_DURATION.test(d)
      ? `"${d}" is a package's duration, but this is saved as a day tour.`
      : `A day tour's duration reads "Half day · about 4 hours", "Full day · about 8 hours" or `
        + `"Extended day · about 10 hours". Got "${d}".`;
  }
  const hours = Number(m[2]);
  const wanted = dayTourLabel(hours);
  if (m[1] !== wanted) {
    const range = wanted === "Half day"
      ? `under ${HALF_DAY_HOURS} hours`
      : wanted === "Full day"
        ? `${HALF_DAY_HOURS} to ${EXTENDED_DAY_HOURS} hours`
        : `more than ${EXTENDED_DAY_HOURS} hours`;
    return `${hours} hours is a "${wanted}" (${range}), not a "${m[1]}".`;
  }
  return null;
}

// The house format, reached from what people actually type.
//
// The field is free text, the format above is exact, and its separator is a
// middle dot nobody can find on a keyboard — so "8 hours" (the field's own
// placeholder said "4 hours") was refused with an error at the foot of the
// form, and a new tour could not be saved. The rule stays; the input is read
// generously and rewritten into the format:
//
//   day tour   "8 hours", "8h", "8 hrs", "about 8 hours", "Full day - 8 hours"
//              → "Full day · about 8 hours"; under five → "Half day · …";
//              over eight → "Extended day · …"
//   package    "5 days 4 nights", "5d/4n", "5 days, 4 nights" → "5 days · 4 nights"
//              "5 days" alone → "5 days · 4 nights" (one fewer night than days);
//              "4 nights" alone → "5 days · 4 nights"
//
// Anything it cannot read is returned unchanged, so durationShapeError still
// explains what is wrong with it.
export function normalizeDuration(type, raw) {
  const d = String(raw ?? "").trim();
  if (!d) return d;
  const num = "(\\d+(?:[.,]\\d+)?)";
  if (isPackage({ type })) {
    const days = new RegExp(`${num}\\s*(?:days?|d)\\b`, "i").exec(d);
    const nights = new RegExp(`${num}\\s*(?:nights?|n)\\b`, "i").exec(d);
    const nd = days ? Math.round(Number(days[1].replace(",", "."))) : null;
    const nn = nights ? Math.round(Number(nights[1].replace(",", "."))) : null;
    const D = nd ?? (nn != null ? nn + 1 : null);
    const N = nn ?? (nd != null ? Math.max(0, nd - 1) : null);
    if (!D || N == null) return d;
    return `${D} day${D === 1 ? "" : "s"} · ${N} night${N === 1 ? "" : "s"}`;
  }
  const hours = new RegExp(`${num}\\s*(?:hours?|hrs?|h)\\b`, "i").exec(d) || new RegExp(`^${num}$`).exec(d);
  if (!hours) return d;
  const h = Number(hours[1].replace(",", "."));
  if (!(h > 0) || h > 24) return d;
  return `${dayTourLabel(h)} · about ${h} hour${h === 1 ? "" : "s"}`;
}

// ---------------------------------------------------------------------------
// The booking cutoff's unit (038). The stored number is ALWAYS hours —
// bookingClosed() reads it and nothing else may reinterpret it. The unit
// records how the operator expressed the cutoff, so a package set to "3 days"
// reopens saying 3 days, not 72. Hours suit a day tour; a multi-day package
// commits flights and cabins days out, and its cutoff is a number of days
// (client, 15 August 2026).

export const CUTOFF_UNITS = ["hours", "days"];

// Mirrors tour_products_cutoff_unit_chk in words an operator can act on,
// checked before anything is written (same shape as requestWindowError).
export function cutoffUnitError(hours, unit) {
  if (unit == null || unit === "" || unit === "hours") return null;
  if (unit !== "days") return `A booking cutoff is counted in "hours" or "days". Got "${unit}".`;
  const h = Number(hours);
  if (!Number.isFinite(h) || h % 24 !== 0) {
    return `A cutoff in days must store a whole number of days — ${hours} hours is not. `
      + `Pick the number of days and the editor stores it as days × 24.`;
  }
  return null;
}

// One label for every surface that shows the cutoff, so the admin review row
// and the agency preview cannot phrase the same rule two ways.
export function cutoffLabel(hours, unit) {
  const h = Number(hours);
  if (!Number.isFinite(h)) return "";
  if (unit === "days" && h % 24 === 0) {
    const d = h / 24;
    return `${d} day${d === 1 ? "" : "s"} before`;
  }
  return `${h}h before`;
}

// ---------------------------------------------------------------------------
// Does this package include a Nile cruise?
//
// The cruiser is always five-star — Sawa uses no four-star boat at any price —
// and the hotel-tier supplement buys hotel nights only. That sentence belongs
// beside the tier selector, where the money decision is made, but ONLY on a
// package that actually has a cruise: on one that does not it would be a claim
// about something the traveller is not buying.
//
// It reads the inclusions as well as the itinerary, and that is not belt-and-
// braces. "Egypt End to End" has twelve itinerary days and NO `accommodation` or
// `overnight` value on any of them — the fields are empty — while its inclusions
// say "3 nights Nile cruise (full board)". An itinerary-only test returns false
// for it, which is the one package most in need of the line: it is the longest,
// the most expensive, and the one whose cruise is easiest to miss among Cairo,
// Aswan and Hurghada nights.
//
// Free text is a weak signal, and it is the right weight here: this decides
// whether a clarifying sentence appears, never what anyone is charged. A false
// negative hides a helpful line; nothing breaks.
export function hasNileCruise(product) {
  if (!isPackage(product)) return false;
  const haystack = [
    ...(product.itinerary || []).flatMap((d) => [d?.accommodation, d?.overnight]),
    ...(product.included || []),
  ].filter(Boolean).join(" · ");
  return /\bcruises?\b|\bcruiser\b/i.test(haystack);
}

// Said once, next to the hotel tiers. Both halves are the client's: the boat
// never changes, and the supplement is for the hotel.
export const CRUISE_STANDARD_NOTE =
  "Hotel tier only — your Nile cruiser is five-star on every option.";
