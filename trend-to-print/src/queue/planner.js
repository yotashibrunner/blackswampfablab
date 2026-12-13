// Pure scheduling logic (no DB) — unit tested in test/planner.test.js
//
// Rules from the plan:
//  * Tier order: 1 paid orders (oldest first) > 2 restock > 3 trend launches > 4 filler
//  * Long prints run overnight; short prints run during the day when someone can clear the plate
//  * Group jobs by filament color/material to cut swaps
//  * Overnight a printer gets exactly ONE job (nobody is there to clear the plate)
//  * Jobs whose filament would run out are blocked and flagged

const MIN = 60_000;

/** Offset (minutes) of `tz` from UTC at `date`. */
export function tzOffsetMinutes(date, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(date).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / MIN);
}

// Fast clock for the planning loop: one tz lookup per plan (fine for a 24-48h horizon).
export function makeClock(s, ref = new Date()) {
  const off = tzOffsetMinutes(ref, s.timezone);
  const a = s.overnight_start_hour * 60, b = s.overnight_end_hour * 60;
  const lm = d => (((Math.floor(d.getTime() / MIN) + off) % 1440) + 1440) % 1440; // local minute of day
  const inNight = m => (a > b ? (m >= a || m < b) : (m >= a && m < b));
  return {
    localHour: d => lm(d) / 60,
    isOvernight: d => inNight(lm(d)),
    /** first attended minute at/after d */
    nextMorning: d => { const m = lm(d); if (!inNight(m)) return d; const wait = (b - m + 1440) % 1440; return new Date(d.getTime() + wait * MIN); },
    /** minutes until the overnight window starts (0 if inside) */
    minutesUntilOvernight: d => { const m = lm(d); return inNight(m) ? 0 : (a - m + 1440) % 1440; }
  };
}

export const localHour = (date, tz) => makeClock({ timezone: tz, overnight_start_hour: 0, overnight_end_hour: 0 }, date).localHour(date);
export const isOvernight = (date, s) => makeClock(s, date).isOvernight(date);
export const nextMorning = (date, s) => makeClock(s, date).nextMorning(date);
export const minutesUntilOvernight = (date, s) => makeClock(s, date).minutesUntilOvernight(date);

const key = (m, c) => `${String(m).toLowerCase()}|${String(c).toLowerCase()}`;

/**
 * @param printers [{id,name,status,materials[],loaded[{material,color}],speed_factor,busy_until}]
 * @param jobs     [{id,tier,sku_code,label,qty,material,color,est_minutes,est_grams,created_at,due_by,units_per_plate}]
 * @param filament [{material,color,grams_left}]  (on-hand, before reservations)
 * @returns { assignments: {printerId: [{job,start,end,overnight}]}, blocked:[{job,reason}], unscheduled:[job], utilization }
 */
export function planSchedule({ printers, jobs, filament, settings: s, now = new Date(), horizonHours = 24 }) {
  const horizonEnd = new Date(now.getTime() + horizonHours * 60 * MIN);
  const clk = makeClock(s, now);
  const grams = new Map();
  for (const f of filament) grams.set(key(f.material, f.color), (grams.get(key(f.material, f.color)) || 0) + Number(f.grams_left || 0));

  const live = printers.filter(p => !['maintenance', 'offline'].includes(p.status));
  const state = live.map(p => {
    let t = p.busy_until && new Date(p.busy_until) > now ? new Date(p.busy_until) : now;
    if (p.status === 'plate_full') t = clk.nextMorning(t);
    return { p, t, loaded: new Set((p.loaded || []).map(l => key(l.material, l.color))), last: null, out: [] };
  });

  const blocked = [];
  let pending = [];
  // filament check, oldest/most important first so they get the grams
  const sorted = [...jobs].sort((a, b) => a.tier - b.tier || new Date(a.created_at) - new Date(b.created_at));
  for (const j of sorted) {
    const k = key(j.material, j.color);
    const have = grams.get(k) || 0;
    if (!live.some(p => (p.materials || []).map(m => m.toLowerCase()).includes(String(j.material).toLowerCase()))) {
      blocked.push({ job: j, reason: `no printer can run ${j.material}` }); continue;
    }
    if (have < (j.est_grams || 0)) { blocked.push({ job: j, reason: `filament short: ${j.material} ${j.color} needs ${Math.round(j.est_grams)}g, ${Math.round(have)}g free` }); continue; }
    grams.set(k, have - (j.est_grams || 0));
    pending.push(j);
  }

  const cost = (j, st, t) => {
    const minutes = j.est_minutes * (st.p.speed_factor || 1);
    const end = new Date(t.getTime() + minutes * MIN);
    let c = (j.tier - 1) * 10_000;
    const ageH = (now - new Date(j.created_at)) / 3_600_000;
    if (j.tier === 1) {
      c -= ageH * 20;                                       // oldest first
      if (ageH >= s.paid_order_sla_hours) c -= 8_000;       // late orders ignore batching
    }
    const k = key(j.material, j.color);
    if (st.last !== k) c += st.loaded.has(k) ? s.color_swap_penalty_minutes * 2 : s.color_swap_penalty_minutes * 20;
    // Idle-time objective: a print that ends overnight leaves the printer waiting for morning
    // (nobody clears the plate). Penalise that wasted time, so long prints land overnight and
    // short prints run while someone is around.
    const idle = (clk.nextMorning(end) - end) / MIN;
    c += idle * 3;
    // In the daytime, a long print that would finish well before evening is fine; one that
    // eats the evening loading slot is not.
    if (!clk.isOvernight(t) && minutes >= s.long_print_minutes) {
      const untilNight = clk.minutesUntilOvernight(t);
      if (minutes < untilNight - 60) c += 200;              // mild: daytime capacity better used by short jobs
    }
    return c;
  };

  let guard = 0;
  while (pending.length && guard++ < 5000) {
    const st = state.filter(x => x.t < horizonEnd).sort((a, b) => a.t - b.t)[0];
    if (!st) break;
    // Jobs already assigned to a printer ("what to run next") stay pinned to it and go first.
    const pinned = pending.filter(j => j.status === 'assigned' && j.printer_id === st.p.id);
    const can = pinned.length ? pinned : pending.filter(j => !(j.status === 'assigned' && j.printer_id && live.some(p => p.id === j.printer_id))
      && (st.p.materials || []).map(m => m.toLowerCase()).includes(String(j.material).toLowerCase()));
    if (!can.length) { st.t = horizonEnd; continue; }
    can.sort((a, b) => cost(a, st, st.t) - cost(b, st, st.t));
    const j = can[0];
    const minutes = j.est_minutes * (st.p.speed_factor || 1);
    const start = st.t;
    const end = new Date(start.getTime() + minutes * MIN);
    const overnight = clk.isOvernight(start) || clk.isOvernight(end) || clk.minutesUntilOvernight(start) < minutes;
    st.out.push({ job: j, start, end, minutes: Math.round(minutes), overnight });
    st.last = key(j.material, j.color);
    st.loaded.add(st.last);
    // Plate must be cleared by a person: if the print ends overnight the printer waits for morning.
    st.t = clk.isOvernight(end) ? clk.nextMorning(end) : end;
    pending = pending.filter(x => x !== j);
  }

  const horizonMin = horizonHours * 60 * Math.max(1, live.length);
  const busyMin = state.reduce((a, st) => a + st.out.reduce((b, x) =>
    b + Math.max(0, (Math.min(x.end, horizonEnd) - Math.max(x.start, now)) / MIN), 0), 0);
  const utilization = live.length ? busyMin / horizonMin : 0;

  return {
    assignments: Object.fromEntries(state.map(st => [st.p.id, st.out])),
    printers: live,
    blocked,
    unscheduled: pending,
    utilization: Math.round(utilization * 1000) / 1000,
    swaps: state.reduce((a, st) => a + st.out.reduce((acc, x, i) =>
      acc + (i > 0 && key(x.job.material, x.job.color) !== key(st.out[i - 1].job.material, st.out[i - 1].job.color) ? 1 : 0), 0), 0)
  };
}

/** Restock math: reorder point and target shelf level from sales velocity. */
export function restockLevels(dailyVelocity, s, override = {}) {
  const clamp = n => Math.max(s.restock_min_units, Math.min(s.restock_max_units, n));
  const target = override.restock_max ?? clamp(Math.ceil(dailyVelocity * s.restock_days_cover));
  const reorder = override.restock_min ?? Math.min(target, clamp(Math.ceil(dailyVelocity * 7)));
  return { reorder, target };
}

/** Round a quantity up so the plate is full. */
export function fillPlate(qty, unitsPerPlate) {
  const u = Math.max(1, unitsPerPlate || 1);
  return Math.ceil(qty / u) * u;
}
