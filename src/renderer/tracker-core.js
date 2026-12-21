// Play-time tracker, fed by the game's own log (Player.log).
// Port of RobRun Companion (Overwolf) js/tracker-core.js.
//
// The log says which role you load in with, and that tells where you are:
//   settler            → at your base
//   citizen            → in the city, not wanted yet
//   robber             → in the city, robbing
//   cop                → in the city, on police duty
//   hubber             → at Lenny's Motel: place "hub"
//   prisoner           → in prison: place "prison". Any role with "prison" in it counts.
//   any other role     → place "other" (a clan battle writes "clan_battle_member")
// It also logs your state (on foot, in a vehicle, hidden, knocked out, dead,
// arrested). This file turns those lines into time totals per day and a list
// of city runs. Pure logic, no UI and no Electron calls: the main process uses
// it to read the log, the renderer uses it to draw the Stats tab.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RRTracker = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const KEY = 'rr.tracker';
  const blank = () => ({
    v: 1,
    lastTs: 0,
    seen: 0,
    cur: { place: 'off', since: 0, state: 'Idle', stateSince: 0, inBattle: false, role: '' },
    session: null,
    run: null,
    days: {},
    runs: [],
  });
  const dayKey = ms => {
    const d = new Date(ms);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  // Local calendar boundaries also work on 23- and 25-hour days.
  function midnight(ms, offset = 0) {
    const date = new Date(ms);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime();
  }
  function splitDays(start, end, add) {
    while (start < end) {
      const next = Math.min(end, midnight(start, 1));
      add(start, next - start);
      start = next;
    }
  }
  const STATE_BUCKET = {
    Idle: 'foot',
    InVehicle: 'vehicle',
    Hidden: 'hidden',
    KnockedOut: 'down',
    Dead: 'down',
    ArrestFinished: 'down',
  };

  // Beta. cashConfig distinguishes SettlementCash from CashLootNode and
  // CargoExchanger. Require a settlement-specific cash target or provider,
  // never an amount, a generic cash pickup, or a category inferred from the role.
  function settlementPickup(line) {
    const use = /\bUse target: (\w+) via (\w+)TargetProvider\s*$/.exec(line);
    if (!use) return false;
    const [, target, provider] = use;
    if (/^Settlement(?:Cash|Tax)(?:LootPoint|Pickup)?$/.test(provider)) return true;
    return (
      /^(?:CashLootPoint|CashLootNode|Settlement)$/.test(provider) &&
      /^(?:hint_targetname_)?settlement_(?:cash|tax)(?:_\d+)?(?:_name)?$/i.test(target)
    );
  }

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) || 'null');
      return d && d.v === 1 ? d : blank();
    } catch (e) {
      return blank();
    }
  }
  // Two copies of the data (the one in the app's storage and the backup file):
  // each day keeps the copy that counted more time, runs are joined, newest first.
  function merge(a, b) {
    if (!a || a.v !== 1) return b;
    if (!b || b.v !== 1) return a;
    const total = x => (x ? Object.values(x.t || {}).reduce((s, n) => s + (n || 0), 0) : -1);
    const newer = (a.lastTs || 0) >= (b.lastTs || 0) ? a : b;
    const older = newer === a ? b : a;
    const out = JSON.parse(JSON.stringify(newer));
    for (const [k, day] of Object.entries(older.days || {})) if (total(day) > total(out.days[k])) out.days[k] = day;
    const seen = new Set(out.runs.map(r => Math.round(r.start / 1000)));
    for (const r of older.runs || []) {
      if (!seen.has(Math.round(r.start / 1000))) {
        out.runs.push(r);
        seen.add(Math.round(r.start / 1000));
      }
    }
    out.runs.sort((x, y) => y.start - x.start);
    if (out.runs.length > 200) out.runs.length = 200;
    return out;
  }
  function save(d) {
    try {
      localStorage.setItem(KEY, JSON.stringify(d));
    } catch (e) {
      /* storage unavailable */
    }
  }

  function create(data, opts) {
    const d = data || blank();
    const onUse = opts && opts.onUse; // told when you use a grow table or a workbench
    let ts = 0; // timestamp of the log entry being read
    let prevLine = 0; // timestamp of the entry before it
    let edge = null; // last long silence in the log: where one game run stopped and the next began
    const resume = d.lastTs; // everything up to here was counted by an earlier reading
    // On upgrade, reconstruct the session from the already-counted prefix of
    // Player.log. This scratch reader never touches saved totals or fires timers.
    let legacy = resume && !d.session ? create(blank()) : null;
    const day = ms => {
      const k = (d.days[dayKey(ms)] = d.days[dayKey(ms)] || {
        t: { base: 0, city: 0, robbing: 0, menu: 0 },
        s: { foot: 0, vehicle: 0, hidden: 0, down: 0 },
        knocked: 0,
        deaths: 0,
        arrests: 0,
        revived: 0,
        runs: 0,
        baseVisits: 0,
      });
      k.t.cop = k.t.cop || 0;
      k.t.hub = k.t.hub || 0;
      k.t.prison = k.t.prison || 0;
      k.t.other = k.t.other || 0;
      k.handled = k.handled || 0;
      return k;
    };

    // Books the time since the last change to wherever you were.
    function book(until) {
      const c = d.cur;
      if (c.place !== 'off' && c.since && until > c.since) {
        splitDays(c.since, until, (at, ms) => {
          day(at).t[c.place] += ms;
        });
        if (d.session) d.session.t[c.place] = (d.session.t[c.place] || 0) + (until - c.since);
        if (d.run && (c.place === 'city' || c.place === 'robbing')) d.run[c.place === 'city' ? 'clean' : 'hot'] += until - c.since;
      }
      if (c.inBattle && c.stateSince)
        splitDays(c.stateSince, until, (at, ms) => {
          day(at).s[STATE_BUCKET[c.state] || 'foot'] += ms;
        });
      c.since = until;
      c.stateSince = until;
    }
    function endRun(at) {
      if (!d.run) return;
      const r = d.run;
      r.end = at;
      r.result = r.arrests ? 'arrested' : r.deaths ? 'died' : 'out';
      d.runs.unshift(r);
      if (d.runs.length > 200) d.runs.length = 200;
      d.run = null;
    }
    // In the city, whatever the role: that is when the 40-minute city clock runs.
    const inCity = p => p === 'city' || p === 'robbing' || p === 'cop';
    function setPlace(place, at) {
      if (d.cur.place === place) return;
      if (onUse && inCity(place) !== inCity(d.cur.place)) onUse(inCity(place) ? 'city' : 'cityOut', at);
      book(at);
      if (d.cur.place === 'off') d.session = { start: at, t: {} };
      if (place !== 'city' && place !== 'robbing') endRun(at);
      if (place === 'city' && !d.run) {
        d.run = { start: at, end: 0, clean: 0, hot: 0, knocked: 0, deaths: 0, arrests: 0, result: '', realm: d.realm || 0 };
        day(at).runs++;
      }
      // The role change and the end of the run can share a timestamp.
      if (place === 'robbing' && d.run) d.run.wasCriminal = true;
      if (place === 'base') day(at).baseVisits++;
      d.cur.place = place;
    }

    // One line of Player.log. Lines already counted in an earlier reading are skipped.
    function feed(line) {
      if (legacy) {
        legacy.feed(line);
        if (legacy.data.seen > resume) legacy = null;
        else if (legacy.data.lastTs === resume && legacy.data.session) {
          if (d.cur.place === 'off') {
            legacy.data.seen = d.cur.since;
            legacy.close();
          }
          d.session = legacy.data.session;
          legacy = null;
        }
      }
      const m = /^\[(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\.(\d+)\]/.exec(line);
      if (m) {
        prevLine = ts;
        const was = ts;
        ts = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7].slice(0, 3)).getTime();
        if (was && ts - was > 180000) edge = { at: was, seenAt: ts };
        if (ts > d.seen) d.seen = ts;
        return;
      }
      // Skip what an earlier reading already counted, and anything out of order.
      if (!ts || ts <= resume || ts < d.lastTs || line[0] !== '[') return;
      let x;
      // The game is starting up. Each run normally gets its own log file, but if two
      // runs end up in one reading, the earlier one ended at the line before this.
      if (/ChangeStartLoadingStep Start\b|Init prod environment/.test(line)) {
        if (d.cur.place !== 'off') {
          book(Math.max(d.cur.since, edge && ts - edge.seenAt < 120000 ? edge.at : prevLine || d.cur.since));
          endRun(d.cur.since);
          d.cur.place = 'off';
          d.cur.inBattle = false;
        }
        d.session = null;
        d.lastTs = ts;
        return;
      }
      if ((x = /NetworkStep - Changed on "(\w+)"/.exec(line))) {
        const inBattle = x[1] === 'InBattle';
        book(ts);
        d.cur.inBattle = inBattle;
        if (!inBattle) setPlace('menu', ts);
      } else if ((x = /(?:Init role|Role changed): (?:\w+ -> )?(\w+)/.exec(line))) {
        d.cur.role = x[1];
        if (x[1] === 'cop') d.cur.handledIds = [];
        // Only "citizen" is the city. Lenny's Motel ("hubber") and the prison
        // are not city runs.
        setPlace(
          x[1] === 'settler'
            ? 'base'
            : x[1] === 'robber'
              ? 'robbing'
              : x[1] === 'cop'
                ? 'cop'
                : x[1] === 'citizen'
                  ? 'city'
                  : /prison/i.test(x[1])
                    ? 'prison'
                    : /hub/i.test(x[1])
                      ? 'hub'
                      : 'other',
          ts,
        );
      } else if ((x = /Use target: character (\d+) via BattleCharacterTargetProvider/.exec(line))) {
        // On police duty, using another player's character is an arrest.
        // Each player is counted once per shift.
        if (d.cur.role !== 'cop') return;
        const ids = (d.cur.handledIds = d.cur.handledIds || []);
        if (ids.includes(x[1])) return;
        ids.push(x[1]);
        day(ts).handled++;
      } else if (onUse && line.includes('Use target:') && settlementPickup(line)) {
        onUse('tax', ts);
        return;
      } else if (
        onUse &&
        d.cur.place === 'base' &&
        (x = /^\[Info\] Use target: (garden_bed|skill_cargo_open_workbench_\d+_name)\s*$/.exec(line))
      ) {
        // Some logs omit the provider. Match only a station at base.
        if (x[1] === 'garden_bed') onUse('weed', ts, x[1]);
        else onUse('cargoIn', ts);
        return;
      } else if ((x = /Use target: (\w+) via CargoOpenWorkbenchSlotTargetProvider(.*)/.exec(line))) {
        // A Cargo Workbench slot, with the kind of cargo in it ("cargo_equip_name").
        // The meth lab's Lab Table writes the same line with a crystal in it: not a cargo.
        if (onUse && !/crystal/i.test(x[1]) && !/^\s*failed\b/i.test(x[2])) onUse('cargoSlot', ts, x[1]);
        return;
      } else if ((x = /Use target: (\w+) via CargoOpenWorkbenchTargetProvider(.*)/.exec(line))) {
        // The workbench itself ("skill_cargo_open_workbench_0_name"): putting a cargo in.
        if (
          onUse &&
          !/lab_table|_lab_|^(?:workbench_)?(?:upgrade|modification)$/i.test(x[1]) &&
          !/^\s*failed\b/i.test(x[2])
        )
          onUse('cargoIn', ts);
        return;
      } else if (/Use target: \w+ via CargoExchangerTargetProvider/.test(line)) {
        // The Contraband Workbench ("hint_targetname_exchange_cargo").
        if (onUse) onUse('contraband', ts);
        return;
      } else if (/Use target: \w+ via BuyerCashLootPointTargetProvider/.test(line)) {
        // Taking the cash a buyer or the smuggler pays out.
        if (onUse) onUse('buyerCash', ts);
        return;
      } else if ((x = /Use target: (\w+) via (CargoChargeWorkbench|CargoProductionWorkbench|Cargo)TargetProvider(.*)/.exec(line))) {
        // Using a grow table or a workbench: the moment to start its timer.
        const name = x[1].toLowerCase();
        if (name === 'garden_bed' ? /^\s*failed\b/i.test(x[3]) : x[3].trim()) return;
        const kind =
          name === 'garden_bed'
            ? 'weed'
            : /freez/.test(name)
              ? 'freezer'
              : /reactor|production/.test(name)
                ? 'reactor'
                : x[2] === 'Cargo' && d.cur.role === 'settler'
                  ? 'cargo'
                  : '';
        if (kind && onUse) onUse(kind, ts, name);
        return;
      } else if ((x = /(Init|Change) state: (?:(\w+) -> )?(\w+)/.exec(line))) {
        book(ts);
        const from = x[2] || '';
        const to = x[3];
        const k = day(ts);
        if (x[1] === 'Change') {
          if (to === 'KnockedOut') {
            k.knocked++;
            if (d.run) d.run.knocked++;
          }
          if (to === 'Dead') {
            k.deaths++;
            if (d.run) d.run.deaths++;
          }
          if (to === 'ArrestFinished') {
            k.arrests++;
            if (d.run) d.run.arrests++;
          }
          if (from === 'KnockedOut' && to === 'Idle') k.revived++;
        }
        d.cur.state = to;
      } else return;
      d.lastTs = ts;
    }
    function feedText(text) {
      for (const l of String(text || '').split(/\r?\n/)) feed(l);
    }
    // The game closed: stop the clock at the last thing the log recorded.
    function close() {
      if (d.cur.place === 'off') return;
      book(Math.max(d.cur.since, d.seen));
      endRun(d.cur.since);
      d.cur.place = 'off';
      d.cur.inBattle = false;
    }
    return { data: d, feed, feedText, close };
  }

  // Only finished runs that reached Criminal count towards survival. Older
  // saves record milliseconds in that role (hot) but have no explicit flag.
  const wentCriminal = r => r.wasCriminal === true || r.hot > 0;
  function survival(runs) {
    let total = 0;
    let out = 0;
    for (const r of runs) {
      if (!r.result || !wentCriminal(r)) continue;
      total++;
      if (r.result === 'out') out++;
    }
    return { total, out, rate: total ? Math.round((100 * out) / total) : null };
  }

  // Return independent snapshots. Reading Stats must never book the open
  // interval, even if the user switches between a session and today repeatedly.
  function breakdown(d, live, now = Date.now()) {
    const c = d.cur;
    const running = live && c.place !== 'off' && c.since;
    function times(saved, start, end) {
      const t = { ...saved };
      if (running && end > c.since) {
        const ms = end - Math.max(start, c.since);
        if (ms > 0) t[c.place] = (t[c.place] || 0) + ms;
      }
      return t;
    }
    const session = d.session && times(d.session.t, d.session.start, now);
    const days = Array.from({ length: 7 }, (_, i) => {
      const ms = midnight(now, i - 6);
      const key = dayKey(ms);
      const t = times(d.days[key] && d.days[key].t, ms, i === 6 ? now : midnight(ms, 1));
      return { ms, key, t };
    });
    return { session, days };
  }

  // Totals for the last n days (0 = everything), plus the open segment when the game is live.
  // since (ms) instead of days: everything from that moment on, e.g. the current server wipe.
  function summary(d, days, live, since, now = Date.now()) {
    const start = since || (days ? midnight(now, 1 - days) : 0);
    const from = start ? dayKey(start) : '';
    const out = {
      handled: 0,
      t: { base: 0, city: 0, robbing: 0, menu: 0, cop: 0, hub: 0, prison: 0, other: 0 },
      s: { foot: 0, vehicle: 0, hidden: 0, down: 0 },
      knocked: 0,
      deaths: 0,
      arrests: 0,
      revived: 0,
      runs: 0,
      baseVisits: 0,
    };
    for (const [k, v] of Object.entries(d.days || {})) {
      if (from && k < from) continue;
      for (const f of ['base', 'city', 'robbing', 'menu', 'cop', 'hub', 'prison', 'other']) out.t[f] += v.t[f] || 0;
      out.handled += v.handled || 0;
      for (const f of ['foot', 'vehicle', 'hidden', 'down']) out.s[f] += v.s[f] || 0;
      for (const f of ['knocked', 'deaths', 'arrests', 'revived', 'runs', 'baseVisits']) out[f] += v[f] || 0;
    }
    if (live && d.cur.place !== 'off' && d.cur.since) {
      out.t[d.cur.place] = (out.t[d.cur.place] || 0) + Math.max(0, now - Math.max(start, d.cur.since));
      if (d.cur.inBattle) out.s[STATE_BUCKET[d.cur.state] || 'foot'] += Math.max(0, now - Math.max(start, d.cur.stateSince));
    }
    out.list = (d.runs || []).filter(r => r.start >= start && (!since || !d.realm || !r.realm || r.realm === d.realm));
    return out;
  }

  return { KEY, blank, load, save, merge, create, summary, wentCriminal, survival, breakdown, settlementPickup, dayKey };
});
