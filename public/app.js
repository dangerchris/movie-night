const IMG = "https://image.tmdb.org/t/p/";
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

let state = null;      // /api/state
let session = null;    // /api/me
const movieCache = new Map(); // id -> details (from state or /api/movie)
const overriding = new Set();  // night dates where an admin has switched on override controls

// ---------- api ----------

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || data.error || `HTTP ${res.status}`), { status: res.status, data });
  return data;
}

function toast(msg, isError = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast" + (isError ? " error" : "");
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), isError ? 5000 : 2500);
}

async function act(fn, okMsg) {
  try {
    const next = await fn();
    if (next && next.upcoming) setState(next);
    if (okMsg) toast(okMsg);
    return true;
  } catch (e) {
    toast(e.message, true);
    return false;
  }
}

// ---------- formatting ----------

function fmtDate(iso, opts) {
  return new Date(iso + "T12:00:00Z").toLocaleDateString(undefined, { timeZone: "UTC", ...opts });
}
function fmtTime(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(Date.UTC(2000, 0, 1, h, m)).toLocaleTimeString(undefined, { timeZone: "UTC", hour: "numeric", minute: "2-digit" });
}
function fmtRuntime(min) {
  if (!min) return "";
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h}h ${m ? m + "m" : ""}`.trim() : `${m}m`;
}
const isMe = (p) => p && state?.me && p.email === state.me.email;
const personHtml = (p) => p ? `<span class="${isMe(p) ? "you" : ""}">${esc(p.name)}${isMe(p) ? " (you)" : ""}</span>` : `<span class="muted">nobody</span>`;

function posterHtml(m, { size = "w342", cls = "", ribbon = "" } = {}) {
  const src = m.posterPath ? `${IMG}${size}${esc(m.posterPath)}` : m.jellyfinId ? `/api/library/poster/${esc(m.jellyfinId)}` : null;
  const img = src ? `<img src="${src}" alt="${esc(m.title)} poster" loading="lazy">` : `<span class="no-img">${esc(m.title)}</span>`;
  return `<button type="button" class="poster ${cls}" data-movie="${m.id}" aria-label="${esc(m.title)}">${img}${ribbon ? `<span class="ribbon">${esc(ribbon)}</span>` : ""}</button>`;
}

// ---------- ratings ----------

const fmtStars = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

// Ratings chosen but not yet saved, by night date (null = clearing your rating). Clicking the stars only
// stages a rating; it is saved with the Save button.
const pendingRating = new Map();

/** Five stars filled to `value`; when editable, each half star is a button that sets the rating. */
function starsHtml(value, { date = null, label = "" } = {}) {
  const pct = ((value ?? 0) / 5) * 100;
  const halves = date
    ? Array.from({ length: 10 }, (_, i) => {
        const v = (i + 1) / 2;
        return `<button type="button" class="star-half" style="left:${i * 10}%" data-action="rate" data-date="${date}" data-stars="${v}"
          aria-label="${v} star${v === 1 ? "" : "s"}" aria-pressed="${value === v}"></button>`;
      }).join("")
    : "";
  return `<span class="star-rating ${date ? "editable" : ""}" data-value="${value ?? 0}" role="${date ? "group" : "img"}"
      aria-label="${esc(label || (value ? `${fmtStars(value)} of 5 stars` : "Not rated"))}">
    <span class="star-base" aria-hidden="true">★★★★★</span>
    <span class="star-fill" aria-hidden="true" style="width:${pct}%">★★★★★</span>${halves}
  </span>`;
}

/** Your rating control plus the group's average for a watched night. */
function ratingHtml(n) {
  if (!n.canRate) return "";
  const who = n.ratings.map((r) => `${r.person?.name ?? "?"}: ${fmtStars(r.stars)}`).join(", ");
  const avg = n.averageRating !== null
    ? `<span class="rating-avg" title="${esc(who)}">★ ${fmtStars(n.averageRating)} <span class="muted">· ${n.ratings.length} rating${n.ratings.length === 1 ? "" : "s"}</span></span>`
    : `<span class="muted">No ratings yet</span>`;
  const likers = n.likes.map((p) => p?.name ?? "?").join(", ");
  const pending = pendingRating.has(n.date);
  const staged = pending ? pendingRating.get(n.date) : n.myRating;
  const confirmHtml = pending
    ? `<span class="rating-confirm"><button type="button" class="btn primary small" data-action="rate-save" data-date="${n.date}">${
        staged === null ? "Clear rating" : `Save ${fmtStars(staged)}★`}</button><button type="button" class="link-btn"
        data-action="rate-cancel" data-date="${n.date}">Cancel</button></span>`
    : "";
  return `<div class="rating${pending ? " pending" : ""}">
    <span class="rating-mine">${starsHtml(staged, { date: n.date, label: "Your rating" })}${likeBtnHtml(n)}</span>
    ${confirmHtml}
    ${pending ? "" : avg}
    ${n.likes.length ? `<span class="like-count" title="Liked by ${esc(likers)}">${heartSvg()} ${n.likes.length}</span>` : ""}
  </div>`;
}

/** Your like toggle for a watched night. */
const likeBtnHtml = (n) => `<button type="button" class="like-btn" data-action="like" data-date="${n.date}"
  aria-pressed="${n.myLike}" aria-label="${n.myLike ? "Unlike" : "Like"}" title="${n.myLike ? "You liked this" : "Like"}">${heartSvg(n.myLike)}</button>`;

/** A heart sized to the surrounding text: filled, or outlined when `filled` is false. */
const heartSvg = (filled = true) => `<svg class="heart ${filled ? "filled" : ""}" viewBox="0 0 24 24" aria-hidden="true">
  <path d="M12 20.5 4.2 12.9a4.9 4.9 0 0 1 0-7 4.9 4.9 0 0 1 6.9 0l.9.9.9-.9a4.9 4.9 0 0 1 6.9 0 4.9 4.9 0 0 1 0 7Z"/></svg>`;

// Hovering a half star previews that rating; leaving shows the saved one again.
document.addEventListener("pointerover", (e) => {
  const half = e.target.closest?.(".star-half");
  if (half) half.parentElement.querySelector(".star-fill").style.width = `${(Number(half.dataset.stars) / 5) * 100}%`;
});
document.addEventListener("pointerout", (e) => {
  const box = e.target.closest?.(".star-rating.editable");
  if (box && !box.contains(e.relatedTarget)) box.querySelector(".star-fill").style.width = `${(Number(box.dataset.value) / 5) * 100}%`;
});

// ---------- rendering ----------

function setState(s) {
  state = s;
  for (const n of [...s.upcoming, ...s.past]) for (const m of n.proposals) movieCache.set(m.id, m);
  render();
}

function render() {
  const s = state;
  document.title = s.settings.title;
  $("#title").textContent = s.settings.title;
  renderUserbar();

  const [next, ...rest] = s.upcoming;
  const main = $("#main");
  main.innerHTML = `
    ${toRateHtml()}
    <section>${next ? nightHtml(next, true) : `<p class="muted">No upcoming nights.</p>`}</section>
    ${rest.length || state.skipped?.length ? `<section><h2 class="section-title">Coming up</h2>${withSkipped(rest)}</section>` : ""}
    ${s.past.length ? `<section><h2 class="section-title">Past nights</h2><div class="past-list">${s.past.map(pastHtml).join("")}</div></section>` : ""}
  `;
}

// Upcoming nights with any skipped dates shown where they fall.
function withSkipped(nights) {
  const items = [...nights.map((n) => ({ date: n.date, html: nightHtml(n, false) })),
    ...(state.skipped ?? []).map((d) => ({ date: d, html: skippedHtml(d) }))];
  return items.sort((a, b) => a.date.localeCompare(b.date)).map((x) => x.html).join("");
}
function skippedHtml(date) {
  return `<div class="skipped-row">
    <span><s>${esc(fmtDate(date, { weekday: "short", month: "short", day: "numeric" }))}</s> skipped</span>
    ${state.me.isAdmin ? `<button class="link-btn" data-action="unskip" data-date="${date}">Restore</button>` : ""}
  </div>`;
}

function statusHtml(n) {
  const picked = n.proposals.find((m) => m.id === n.selectedId);
  if (picked) return `Watching <strong>${esc(picked.title)}</strong>${n.selectedBy ? `, picked by ${personHtml(n.selectedBy)}` : ""}.`;
  if (n.proposals.length === 3)
    return isMe(n.chooser) ? `<strong>You're picking.</strong> Choose one of these three.` : `Waiting for ${personHtml(n.chooser)} to pick one of these.`;
  return isMe(n.proposer) ? `<strong>You're proposing.</strong> Choose 3 movies for ${personHtml(n.chooser)} to pick from.` : `Waiting for ${personHtml(n.proposer)} to propose 3 movies.`;
}

// Stable per-person colour for avatars.
function hue(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
function avatarHtml(p) {
  if (!p) return `<span class="avatar empty">?</span>`;
  return `<span class="avatar" style="--h:${hue(p.email)}">${esc(p.name.trim().charAt(0).toUpperCase())}</span>`;
}

function turnHtml(role, p, phase, doneText, activeText, pendingText) {
  const mine = isMe(p);
  const stateText = phase === "done" ? doneText : phase === "active" ? (mine ? "Your turn" : activeText) : pendingText;
  return `<div class="turn ${phase} ${mine ? "mine" : ""}">
    ${avatarHtml(p)}
    <div class="turn-text">
      <div class="turn-role">${role}</div>
      <div class="turn-name">${p ? esc(p.name) : "Nobody"}${mine ? ` <span class="you-tag">you</span>` : ""}</div>
      <div class="turn-state">${phase === "done" ? "✓ " : ""}${esc(stateText)}</div>
    </div>
  </div>`;
}

function turnsHtml(n) {
  const proposed = n.proposals.length === 3;
  const picked = n.selectedId !== null;
  const past = n.isPast;
  const pPhase = proposed ? "done" : past ? "missed" : "active";
  const cPhase = picked ? "done" : proposed && !past ? "active" : past ? "missed" : "pending";
  return `<div class="turns">
    ${turnHtml("Proposes 3", n.proposer, pPhase, "Proposed", "Choosing movies", "Didn't propose")}
    <span class="turn-arrow" aria-hidden="true">→</span>
    ${turnHtml("Picks 1", n.chooser, cPhase, "Picked", "Picking now", cPhase === "missed" ? "No pick" : "Up next")}
  </div>`;
}

function nightHtml(n, isNext) {
  const picked = n.selectedId !== null;
  const override = n.canOverride && overriding.has(n.date);
  const canChoose = n.canChoose || (override && n.proposals.length === 3);
  const canPropose = n.canPropose || override;
  const slots = [0, 1, 2].map((i) => {
    const m = n.proposals[i];
    if (!m) return `<div class="poster-wrap"><div class="slot-empty">?</div></div>`;
    const isPick = m.id === n.selectedId;
    const cls = picked ? (isPick ? "picked" : "dimmed") : "";
    const pickBtn = canChoose && !isPick
      ? `<button class="btn small ${picked ? "ghost" : "primary"}" data-action="pick" data-date="${n.date}" data-id="${m.id}">${picked ? "Switch to this" : "Pick this"}</button>`
      : canChoose && isPick
        ? `<button class="btn small ghost" data-action="unpick" data-date="${n.date}">Undo pick</button>` : "";
    return `<div class="poster-wrap">
      ${posterHtml(m, { cls, ribbon: isPick ? "Picked" : "" })}
      <div class="poster-title">${esc(m.title)} <span class="yr">${esc(m.year ?? "")}</span></div>
      ${pickBtn}
    </div>`;
  }).join("");

  const badge = n.isToday ? `<span class="badge">Tonight</span>` : isNext ? `<span class="badge">Next up</span>` : "";
  const actions = [];
  if (canPropose) actions.push(`<button class="btn ${n.proposals.length ? "" : "primary"}" data-action="propose" data-date="${n.date}">${n.proposals.length ? "Change proposals" : "Propose movies"}</button>`);
  if (n.canOverride) {
    actions.push(`<button class="btn ghost small" data-action="override" data-date="${n.date}" aria-pressed="${override}">${override ? "Done overriding" : "Admin override"}</button>`);
    if (override) actions.push(`<button class="btn ghost small" data-action="roles" data-date="${n.date}">Edit roles</button>`);
  }

  return `<article class="night ${isNext ? "next" : ""} ${override ? "overriding" : ""}" data-date="${n.date}">
    <div class="night-head">
      <div class="night-date">
        <span class="day">${esc(fmtDate(n.on, { weekday: "short", month: "short", day: "numeric" }))}</span>
        <span class="time">${esc(fmtTime(n.time))}</span>
        ${badge}${picked ? `<span class="badge picked">Picked</span>` : ""}
        ${n.movedFrom ? `<span class="moved">moved from ${esc(fmtDate(n.movedFrom, { weekday: "short", month: "short", day: "numeric" }))}</span>` : ""}
      </div>
      ${n.canOverride ? `<button class="btn ghost small" data-action="schedule" data-date="${n.date}">Change date</button>` : ""}
    </div>
    ${turnsHtml(n)}
    <p class="status">${statusHtml(n)}</p>
    ${n.canRate ? `<div class="rate-row"><span class="rate-label">Your rating</span>${ratingHtml(n)}</div>` : ""}
    <div class="posters">${slots}</div>
    ${actions.length ? `<div class="night-actions">${actions.join("")}</div>` : ""}
  </article>`;
}

/** Watched nights you haven't rated yet, newest first, each with big stars to rate it in a tap. */
function toRateHtml() {
  const nights = [...state.upcoming, ...state.past].filter((n) => n.canRate && n.myRating === null)
    .sort((a, b) => b.on.localeCompare(a.on));
  if (!nights.length) return "";
  const rows = nights.map((n) => {
    const m = n.proposals.find((p) => p.id === n.selectedId);
    if (!m) return "";
    const pending = pendingRating.has(n.date);
    const staged = pending ? pendingRating.get(n.date) : null;
    return `<div class="to-rate-item${pending ? " pending" : ""}">
      ${posterHtml(m, { size: "w185" })}
      <div class="meta"><b>${esc(m.title)}</b>${esc(fmtDate(n.on, { weekday: "short", month: "short", day: "numeric" }))}</div>
      <div class="to-rate-controls">
        ${starsHtml(staged, { date: n.date, label: `Rate ${m.title}` })}
        ${likeBtnHtml(n)}
        ${pending && staged !== null ? `<button type="button" class="btn primary small" data-action="rate-save" data-date="${n.date}">Save ${fmtStars(staged)}★</button>
          <button type="button" class="link-btn" data-action="rate-cancel" data-date="${n.date}">Cancel</button>` : ""}
      </div>
    </div>`;
  }).join("");
  return `<section class="to-rate"><h2 class="section-title">Rate what you watched<span class="muted small"> · ${nights.length}</span></h2>${rows}</section>`;
}

function pastHtml(n) {
  const m = n.proposals.find((p) => p.id === n.selectedId);
  const date = fmtDate(n.on, { month: "short", day: "numeric", year: "numeric" });
  const edit = n.canOverride ? `<button class="link-btn" data-action="schedule" data-date="${n.date}">Change date</button>` : "";
  const moved = n.movedFrom ? ` <span class="moved">(moved)</span>` : "";
  if (!m) return `<div class="past-item"><div class="slot-empty">-</div><div class="meta"><b>No pick</b>${esc(date)}${moved}${edit}</div></div>`;
  return `<div class="past-item" data-date="${n.date}">${posterHtml(m, { size: "w185" })}<div class="meta"><b>${esc(m.title)}</b>${esc(date)} · ${esc(n.chooser?.name ?? "")}${moved}${edit}</div>${ratingHtml(n)}</div>`;
}

function renderUserbar() {
  const bar = $("#userbar");
  const me = session?.me;
  if (!me) { bar.innerHTML = ""; return; }
  bar.innerHTML = `
    <button class="user-chip" data-action="rename" title="Change your display name">${esc(me.name)}</button>
    ${session.mode === "picker" ? `<button class="btn ghost small" data-action="switch-user">Switch user</button>` : ""}
    ${me.isAdmin ? `<button class="btn ghost small" data-action="settings">Settings</button>` : ""}
  `;
}

// ---------- gate screens ----------

function renderGate() {
  const main = $("#main");
  $("#title").textContent = session?.title ?? "Movie Night";
  renderUserbar();
  if (session.mode === "denied") {
    main.innerHTML = `<div class="gate"><h2>Can't sign you in</h2><p class="muted">${esc(session.reason)}</p></div>`;
  } else if (session.mode === "access" && !session.me) {
    main.innerHTML = `<div class="gate"><h2>Not on the list yet</h2>
      <p>You're signed in as <b>${esc(session.email)}</b>, but you aren't a movie night participant.</p>
      <p class="muted">Ask an admin to add this email in Settings.</p></div>`;
  } else if (session.needsSetup) {
    main.innerHTML = `<form class="gate" id="setup-form"><h2>Set up movie night</h2>
      <p class="muted">Create the first participant. You'll be the admin and can add everyone else.</p>
      <label class="field">Your name <input name="name" required maxlength="40"></label>
      <label class="field">Your Google account email <input name="email" type="email" required></label>
      <p class="muted small">Use the address you'll sign in with through the public URL.</p>
      <button class="btn primary">Create</button></form>`;
    $("#setup-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      if (await act(() => api("POST", "/api/setup", { name: f.get("name"), email: f.get("email") }))) boot();
    });
  } else {
    main.innerHTML = `<div class="gate"><h2>Who's watching?</h2>
      <div class="picker-list">${session.choices.map((p) => `<button class="btn" data-action="pick-user" data-email="${esc(p.email)}">${esc(p.name)}</button>`).join("")}</div></div>`;
  }
}

// ---------- movie popover ----------

const pop = $("#movie-pop");
let popFor = null;      // element the card is showing for
let showTimer = null;
let hideTimer = null;

/** What the viewer can do with this movie from the card, based on where the poster is. */
function popAction(el, m) {
  if (el.closest("#propose-dialog")) {
    const added = draft.some((d) => d.id === m.id);
    if (added) return `<span class="muted small">In your choices</span>`;
    return draft.length < 3 ? `<button class="btn primary small" data-action="draft-add" data-id="${m.id}">Add to choices</button>` : "";
  }
  const date = el.closest(".night")?.dataset.date;
  const n = date && state.upcoming.find((x) => x.date === date);
  if (!n) return "";
  const override = n.canOverride && overriding.has(n.date);
  if (!(n.canChoose || (override && n.proposals.length === 3))) return "";
  if (n.selectedId === m.id) return `<span class="badge picked">Picked</span>`;
  return `<button class="btn primary small" data-action="pick" data-date="${n.date}" data-id="${m.id}">${n.selectedId ? "Switch to this" : "Pick this"}</button>`;
}

/** The night a poster belongs to, if it is the pick of a night that has ratings. */
function ratedNight(el, m) {
  const date = el.closest("[data-date]")?.dataset.date;
  const n = date && [...state.upcoming, ...state.past].find((x) => x.date === date);
  return n && n.selectedId === m.id && (n.ratings.length || n.likes.length) ? n : null;
}

/** Each person's stars and/or heart, for the hover card. */
function popRatingsHtml(n) {
  const people = new Map();
  for (const r of n.ratings) people.set(r.person?.email, { name: r.person?.name ?? "?", stars: r.stars, liked: false });
  for (const p of n.likes) {
    const row = people.get(p?.email) ?? { name: p?.name ?? "?", stars: null, liked: false };
    people.set(p?.email, { ...row, liked: true });
  }
  return [...people.values()].map((p) => `<span>${esc(p.name)} ${p.stars !== null ? starsHtml(p.stars) : ""}${p.liked
    ? ` <span class="like-mark" aria-label="liked">${heartSvg()}</span>` : ""}</span>`).join("");
}

function popHtml(m, action, night = null) {
  const meta = [
    m.certification ? `<span class="cert">${esc(m.certification)}</span>` : "",
    m.rating ? `<span class="stars">★ ${m.rating.toFixed(1)}</span><span>(${m.voteCount.toLocaleString()})</span>` : "",
    m.runtime ? `<span>${fmtRuntime(m.runtime)}</span>` : "",
    m.genres?.length ? `<span>${esc(m.genres.slice(0, 3).join(", "))}</span>` : "",
  ].filter(Boolean).join(`<span class="dot">·</span>`);
  const cast = (m.cast ?? []).slice(0, 5).map((c) => esc(c.name)).join(", ");
  const streaming = m.streaming == null ? ""
    : m.streaming.length
      ? `<dt>Streaming</dt><dd>${esc(m.streaming.slice(0, 4).join(", "))}</dd>`
      : `<dt>Streaming</dt><dd class="muted">Not on subscription services in ${esc(m.region)}</dd>`;
  return `
    ${m.backdropPath ? `<div class="pop-backdrop" style="background-image:url('${IMG}w780${esc(m.backdropPath)}')"></div>` : ""}
    <div class="pop-content">
      <h3>${esc(m.title)} <span class="yr">${esc(m.year ?? "")}</span></h3>
      ${m.originalTitle ? `<div class="muted small">${esc(m.originalTitle)}</div>` : ""}
      <div class="pop-meta">${meta}</div>
      ${m.tagline ? `<p class="tagline">${esc(m.tagline)}</p>` : ""}
      ${m.overview ? `<p class="overview">${esc(m.overview)}</p>` : ""}
      <dl class="credits">
        ${m.directors?.length ? `<dt>Director</dt><dd>${esc(m.directors.join(", "))}</dd>` : ""}
        ${cast ? `<dt>Starring</dt><dd>${cast}</dd>` : ""}
        ${streaming}
        ${m.passedOver ? `<dt>History</dt><dd>${passedHtml(m)}</dd>` : ""}
        ${night ? `<dt>Our ratings</dt><dd class="pop-ratings">${popRatingsHtml(night)}</dd>` : ""}
      </dl>
      <div class="pop-foot">
        <div class="pop-links">
          ${m.trailerKey ? `<a href="https://www.youtube.com/watch?v=${esc(m.trailerKey)}" target="_blank" rel="noopener">▶ Trailer</a>` : ""}
          <a href="https://www.themoviedb.org/movie/${m.id}" target="_blank" rel="noopener">TMDB</a>
          ${m.imdbId ? `<a href="https://www.imdb.com/title/${esc(m.imdbId)}/" target="_blank" rel="noopener">IMDb</a>` : ""}
        </div>
        ${action}
      </div>
    </div>`;
}

async function showPop(el) {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  const id = Number(el.dataset.movie);
  popFor = el;
  let m = movieCache.get(id);
  if (!m || !("streaming" in m) || m.streaming === null) {
    // Search results and older cache entries lack full details; show what we have while loading.
    if (m) renderPop(el, m);
    try { m = await api("GET", `/api/movie/${id}`); movieCache.set(id, m); } catch { if (!m) return; }
    if (popFor !== el) return;
  }
  renderPop(el, m);
}

function renderPop(el, m) {
  pop.innerHTML = popHtml(m, popAction(el, m), state ? ratedNight(el, m) : null);
  // Modal dialogs live in the top layer; the card must be inside one to show above it.
  const host = el.closest("dialog") ?? document.body;
  if (pop.parentElement !== host) host.appendChild(pop);
  pop.hidden = false;
  placePop(el);
}

function placePop(el) {
  const r = el.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight, gap = 12, pad = 12;
  let left = r.right + gap;
  if (left + w > innerWidth - pad) left = r.left - gap - w;
  let top = r.top + Math.min(0, (r.height - h) / 2);
  if (left < pad) { // no room on either side: go below/above
    left = Math.min(Math.max(pad, r.left + r.width / 2 - w / 2), innerWidth - w - pad);
    top = r.bottom + gap + h < innerHeight ? r.bottom + gap : r.top - gap - h;
  }
  top = Math.min(Math.max(pad, top), innerHeight - h - pad);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function hidePop() {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  popFor = null;
  pop.hidden = true;
}

function scheduleShow(el) {
  clearTimeout(hideTimer);
  if (el === popFor) return;
  clearTimeout(showTimer);
  // Moving between posters while a card is open switches immediately.
  showTimer = setTimeout(() => showPop(el), pop.hidden ? 160 : 0);
}

function scheduleHide() {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  hideTimer = setTimeout(hidePop, 200); // grace period to move the mouse onto the card
}

const posterOf = (node) => node?.closest?.("[data-movie]") ?? null;

document.addEventListener("pointerover", (e) => {
  if (e.pointerType !== "mouse") return;
  const el = posterOf(e.target);
  if (el) scheduleShow(el);
  else if (pop.contains(e.target)) clearTimeout(hideTimer);
});
document.addEventListener("pointerout", (e) => {
  if (e.pointerType !== "mouse") return;
  const from = posterOf(e.target) ?? (pop.contains(e.target) ? pop : null);
  if (!from) return;
  const to = e.relatedTarget;
  if (to && (from.contains(to) || pop.contains(to) || (popFor && popFor.contains(to)))) return;
  scheduleHide();
});
// Keyboard: focusing a poster (or a search result) shows its card.
document.addEventListener("focusin", (e) => {
  const el = posterOf(e.target) ?? e.target.querySelector?.("[data-movie]");
  if (el) showPop(el);
  else if (!pop.contains(e.target)) hidePop();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !pop.hidden) { hidePop(); e.stopPropagation(); } }, true);
// Hide on page/list scroll, but not when scrolling inside the card itself.
addEventListener("scroll", (e) => { if (!pop.contains(e.target)) hidePop(); }, { passive: true, capture: true });
addEventListener("resize", hidePop);

// ---------- proposing ----------

const proposeDlg = $("#propose-dialog");
let draft = [];      // movie objects (search results or details)
let draftDate = null;
let searchSeq = 0;

function openPropose(date) {
  const n = state.upcoming.find((x) => x.date === date) ?? state.past.find((x) => x.date === date);
  draftDate = date;
  draft = n.proposals.map((m) => ({ ...m }));
  $("#propose-date").textContent = fmtDate(n.on, { weekday: "short", month: "short", day: "numeric" });
  $("#search-input").value = "";
  pastProposals = null;
  libraryMovies = null;
  watchlistMovies = null;
  showSuggestions();
  renderDraft();
  proposeDlg.showModal();
  $("#search-input").focus();
  api("GET", `/api/proposal-history?exclude=${date}`).then(({ movies }) => {
    pastProposals = movies;
    for (const m of movies) movieCache.set(m.id, m);
    if ($("#search-input").value.trim().length < 2) showSuggestions();
  }).catch(() => { pastProposals = []; showSuggestions(); });
  api("GET", "/api/library").then((lib) => {
    libraryMovies = lib.movies;
    libraryUsers = lib.matchedUsers;
    for (const m of lib.movies) if ("streaming" in m) movieCache.set(m.id, m);
    if ($("#search-input").value.trim().length < 2) showSuggestions();
  }).catch(() => { libraryMovies = []; showSuggestions(); });
  api("GET", "/api/watchlists").then((wl) => {
    watchlistMovies = wl.movies;
    watchlistInfo = wl;
    for (const m of wl.movies) if ("streaming" in m) movieCache.set(m.id, m);
    if ($("#search-input").value.trim().length < 2) showSuggestions();
  }).catch(() => { watchlistMovies = []; showSuggestions(); });
}

let watchlistMovies = null; // Letterboxd watchlist movies not picked yet (null while loading)
let watchlistInfo = { users: [], failed: [] };

/** "On Chris's watchlist" / "On Chris and Liam's watchlists". */
function watchlistCaption(m) {
  const who = m.watchlistOf;
  const names = who.length > 1 ? `${who.slice(0, -1).join(", ")} and ${who.at(-1)}` : who[0];
  return `On ${esc(names)}'s watchlist${who.length > 1 ? "s" : ""}`;
}

let libraryMovies = null; // Jellyfin movies nobody has seen (null while loading)
let libraryUsers = [];

let pastProposals = null; // previously proposed, never-picked movies (null while loading)
const known = new Map(); // id -> movie for anything shown in the results area

function resultHtml(m, caption) {
  return `<button type="button" class="result" data-action="draft-add" data-id="${m.id}">
    ${posterHtml(m, { size: "w185" }).replace("<button", "<span").replace(/<\/button>$/, "</span>")}
    <span class="poster-title">${esc(m.title)} <span class="yr">${esc(m.year ?? "")}</span></span>
    ${caption ? `<span class="result-caption">${caption}</span>` : ""}
  </button>`;
}

/** "Passed over 2×": proposed on that many settled nights without being picked. */
function passedHtml(m) {
  const n = m.passedOver ?? 0;
  if (!n) return "";
  return `<span class="passed" title="Proposed on ${n} night${n > 1 ? "s" : ""} without being picked">Passed over ${n === 1 ? "once" : `${n}×`}</span>`;
}

function showSuggestions() {
  searchSeq++; // drop any in-flight search
  const box = $("#search-results");
  if (pastProposals === null && libraryMovies === null && watchlistMovies === null) { box.innerHTML = `<p class="muted small">Loading suggestions…</p>`; return; }
  const past = pastProposals ?? [];
  const pastIds = new Set(past.map((m) => m.id));
  const lib = (libraryMovies ?? []).filter((m) => !pastIds.has(m.id));
  const libIds = new Set(lib.map((m) => m.id));
  const wlOf = new Map((watchlistMovies ?? []).map((m) => [m.id, m]));
  const wl = (watchlistMovies ?? []).filter((m) => !pastIds.has(m.id) && !libIds.has(m.id));
  for (const m of [...past, ...lib, ...wl]) known.set(m.id, m);
  const when = (m) => fmtDate(m.lastProposed, { month: "short", day: "numeric" });
  let html = "";
  if (past.length)
    html += `<p class="results-heading">Proposed before, never picked</p>`
      + past.map((m) => resultHtml(m, `${passedHtml(m)}<br>Last: ${esc(when(m))}${m.proposedBy ? ` · ${esc(m.proposedBy)}` : ""}`)).join("");
  if (libraryMovies === null)
    html += `<p class="results-heading muted">Loading the Jellyfin library…</p>`;
  else if (lib.length) {
    const who = libraryUsers.length ? `nobody (${libraryUsers.join(", ")}) has watched` : "unwatched";
    html += `<p class="results-heading">In the library, ${esc(who)}<span class="muted small"> · ${lib.length}, newest first</span></p>`
      + lib.map((m) => resultHtml(m, [wlOf.has(m.id) ? watchlistCaption(wlOf.get(m.id)) : "",
          passedHtml(m)].filter(Boolean).join(" "))).join("");
  }
  if (watchlistMovies === null)
    html += `<p class="results-heading muted">Loading Letterboxd watchlists…</p>`;
  else if (wl.length)
    html += `<p class="results-heading">On Letterboxd watchlists<span class="muted small"> · ${wl.length}</span></p>`
      + wl.map((m) => resultHtml(m, [watchlistCaption(m), m.inLibrary ? `<span class="badge lib">In library</span>` : "",
          passedHtml(m)].filter(Boolean).join(" "))).join("");
  if (watchlistInfo.failed?.length)
    html += `<p class="results-heading muted small">Couldn't load ${esc(watchlistInfo.failed.join(", "))}'s Letterboxd watchlist right now.</p>`;
  box.innerHTML = html
    ? `<p class="results-hint muted small">Pick from these, or search for any movie above.</p>` + html
    : `<p class="muted small">Search for a movie, then click it to add it to a slot.</p>`;
  renderDraft();
}

function renderDraft() {
  $("#draft-slots").innerHTML = [0, 1, 2].map((i) => {
    const m = draft[i];
    if (!m) return `<div class="draft-slot empty">Choice ${i + 1}</div>`;
    const src = m.posterPath ? `${IMG}w92${esc(m.posterPath)}` : m.jellyfinId ? `/api/library/poster/${esc(m.jellyfinId)}` : null;
    const img = src ? `<img src="${src}" alt="">` : `<span class="thumb"></span>`;
    return `<div class="draft-slot">${img}<div class="info"><b>${esc(m.title)}</b><span class="muted">${esc(m.year ?? "")}</span></div>
      <button type="button" class="icon-btn" data-action="draft-remove" data-index="${i}" aria-label="Remove">&times;</button></div>`;
  }).join("");
  const n = draft.length;
  $("#propose-save").disabled = n !== 3;
  $("#propose-hint").textContent = n === 3 ? "All set." : `${3 - n} more to go.`;
  for (const b of document.querySelectorAll("#search-results .result")) b.disabled = n >= 3 || draft.some((m) => m.id === Number(b.dataset.id));
}

async function runSearch() {
  const qv = $("#search-input").value.trim();
  const box = $("#search-results");
  if (qv.length < 2) return showSuggestions();
  const seq = ++searchSeq;
  box.innerHTML = `<p class="muted small">Searching…</p>`;
  try {
    const { results } = await api("GET", `/api/search?q=${encodeURIComponent(qv)}`);
    if (seq !== searchSeq) return;
    for (const m of results) known.set(m.id, m);
    box.innerHTML = results.length
      ? results.map((m) => resultHtml(m, [
          m.watched ? `<span class="badge picked">Watched ${esc(fmtDate(m.watched, { month: "short", day: "numeric" }))}</span>` : "",
          m.inLibrary ? `<span class="badge lib">In library</span>` : "",
          passedHtml(m),
          m.seenBy?.length ? `Seen by ${esc(m.seenBy.join(", "))}` : "",
        ].filter(Boolean).join(" "))).join("")
      : `<p class="muted small">No matches.</p>`;
    renderDraft();
  } catch (e) {
    if (seq === searchSeq) box.innerHTML = `<p class="muted small">${esc(e.message)}</p>`;
  }
}

let searchTimer;
$("#search-input").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 300); });
$("#search-input").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); clearTimeout(searchTimer); runSearch(); } });
$("#propose-save").addEventListener("click", async () => {
  const ok = await act(() => api("PUT", `/api/nights/${draftDate}/proposals`, { tmdbIds: draft.map((m) => m.id) }), "Choices saved");
  if (ok) proposeDlg.close();
});
proposeDlg.addEventListener("close", hidePop);

// ---------- roles ----------

const rolesDlg = $("#roles-dialog");
let rolesDate = null;
function openRoles(date) {
  const n = state.upcoming.find((x) => x.date === date) ?? state.past.find((x) => x.date === date);
  rolesDate = date;
  $("#roles-date").textContent = fmtDate(n.on, { weekday: "short", month: "short", day: "numeric" });
  const opts = (sel) => state.participants.filter((p) => p.active)
    .map((p) => `<option value="${esc(p.email)}" ${sel === p.email ? "selected" : ""}>${esc(p.name)}</option>`).join("");
  const f = $("#roles-form");
  f.proposer.innerHTML = opts(n.proposer?.email);
  f.chooser.innerHTML = opts(n.chooser?.email);
  rolesDlg.showModal();
}
$("#roles-save").addEventListener("click", async () => {
  const f = $("#roles-form");
  if (await act(() => api("PUT", `/api/nights/${rolesDate}/roles`, { proposer: f.proposer.value || null, chooser: f.chooser.value || null }), "Roles updated")) rolesDlg.close();
});

// ---------- night date / time ----------

const scheduleDlg = $("#schedule-dialog");
let scheduleDate = null;
function openSchedule(date) {
  const n = state.upcoming.find((x) => x.date === date) ?? state.past.find((x) => x.date === date);
  scheduleDate = date;
  const f = $("#schedule-form");
  f.on.value = n.on;
  f.time.value = n.time;
  $("#schedule-regular").textContent = n.isPast ? "Correct the date this night happened on."
    : n.movedFrom ? `Moved from ${fmtDate(n.movedFrom, { weekday: "long", month: "short", day: "numeric" })}.`
    : n.extra ? "An extra night, off the weekly schedule." : `Regular start time: ${fmtTime(n.regularTime)}.`;
  $("#schedule-help").hidden = n.isPast;
  f.time.closest("label").hidden = n.isPast;
  $("#schedule-reset").hidden = n.isPast || (!n.movedFrom && !n.customTime);
  $("#schedule-skip").hidden = n.isPast;
  scheduleDlg.showModal();
}
$("#schedule-save").addEventListener("click", async () => {
  const f = $("#schedule-form");
  if (!f.on.value || !f.time.value) return toast("Pick a date and time", true);
  if (f.on.value < state.today && !confirm(`${fmtDate(f.on.value, { weekday: "long", month: "short", day: "numeric" })} has already passed. Move this night into the past?`)) return;
  if (await act(() => api("PUT", `/api/nights/${scheduleDate}/schedule`, { on: f.on.value, time: f.time.value }), "Night updated")) scheduleDlg.close();
});
$("#schedule-skip").addEventListener("click", async () => {
  const label = fmtDate(scheduleDate, { weekday: "long", month: "short", day: "numeric" });
  if (!confirm(`Skip ${label}? No movie night that day; this night and the ones after it move to the next dates.`)) return;
  if (await act(() => api("PUT", `/api/nights/${scheduleDate}/skip`, {}), `${label} skipped`)) scheduleDlg.close();
});
$("#schedule-reset").addEventListener("click", async () => {
  if (await act(() => api("PUT", `/api/nights/${scheduleDate}/schedule`, { on: null, time: null }), "Back on the regular schedule")) scheduleDlg.close();
});

// ---------- settings ----------

const settingsDlg = $("#settings-dialog");
function openSettings() {
  const f = $("#settings-form");
  const s = state.settings;
  f.title.value = s.title;
  renderDays(s.schedule);
  f.timezone.value = s.timezone;
  f.region.value = s.region;
  if (!$("#tz-list").children.length && Intl.supportedValuesOf)
    $("#tz-list").innerHTML = Intl.supportedValuesOf("timeZone").map((z) => `<option value="${z}">`).join("");
  renderParticipants();
  settingsDlg.showModal();
}

// Weekly nights: one row per weekday (Monday first), with a start time when switched on.
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
function renderDays(schedule) {
  const byDay = new Map(schedule.map((d) => [d.weekday, d.time]));
  const fallback = schedule[0]?.time ?? "19:30";
  $("#day-list").innerHTML = DAY_ORDER.map((w) => {
    const on = byDay.has(w);
    return `<label class="day-row ${on ? "on" : ""}">
      <input type="checkbox" data-day="${w}" ${on ? "checked" : ""}>
      <span class="day-name">${DAYS[w]}</span>
      <input type="time" data-day-time="${w}" value="${esc(byDay.get(w) ?? fallback)}" ${on ? "" : "disabled"}>
    </label>`;
  }).join("");
}
function readDays() {
  return DAY_ORDER.filter((w) => $(`[data-day="${w}"]`).checked).map((w) => ({ weekday: w, time: $(`[data-day-time="${w}"]`).value }));
}
document.addEventListener("change", (e) => {
  const w = e.target.dataset?.day;
  if (w === undefined) return;
  const time = $(`[data-day-time="${w}"]`);
  time.disabled = !e.target.checked;
  e.target.closest(".day-row").classList.toggle("on", e.target.checked);
});

function renderParticipants() {
  const active = state.participants.filter((p) => p.active);
  const inactive = state.participants.filter((p) => !p.active);
  const row = (p, i) => `<li class="${p.active ? "" : "inactive"}">
    <span class="pos">${p.active ? i + 1 : ""}</span>
    <span class="who">${esc(p.name)}${p.isAdmin ? ` <span class="badge">admin</span>` : ""}<small>${esc(p.email)}${p.matrixId ? ` · ${esc(p.matrixId)}` : ""}${p.letterboxd ? ` · letterboxd.com/${esc(p.letterboxd)}` : ""}</small></span>
    <span class="ctrl">
      ${p.active ? `
        <button class="btn small ghost" data-action="p-up" data-email="${esc(p.email)}" ${i === 0 ? "disabled" : ""} aria-label="Move up">↑</button>
        <button class="btn small ghost" data-action="p-down" data-email="${esc(p.email)}" ${i === active.length - 1 ? "disabled" : ""} aria-label="Move down">↓</button>
        <button class="btn small ghost" data-action="p-rename" data-email="${esc(p.email)}">Rename</button>
        <button class="btn small ghost" data-action="p-matrix" data-email="${esc(p.email)}">Matrix ID</button>
        <button class="btn small ghost" data-action="p-letterboxd" data-email="${esc(p.email)}">Letterboxd</button>
        ${p.email !== state.me.email ? `<button class="btn small ghost" data-action="p-email" data-email="${esc(p.email)}">Change email</button>` : ""}
        <button class="btn small ghost" data-action="p-admin" data-email="${esc(p.email)}">${p.isAdmin ? "Revoke admin" : "Make admin"}</button>
        <button class="btn small ghost" data-action="p-remove" data-email="${esc(p.email)}">Remove</button>`
      : `<button class="btn small" data-action="p-restore" data-email="${esc(p.email)}">Restore</button>`}
    </span></li>`;
  $("#participant-list").innerHTML = active.map(row).join("") + inactive.map((p) => row(p, -1)).join("");
}

$("#settings-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  await act(() => api("PUT", "/api/settings", {
    title: f.title.value, schedule: readDays(),
    timezone: f.timezone.value, region: f.region.value,
  }), "Settings saved");
});
$("#add-participant").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  if (await act(() => api("POST", "/api/participants", { name: f.name.value, email: f.email.value }), "Participant added")) {
    f.reset();
    renderParticipants();
  }
});

async function reorder(email, delta) {
  const order = state.participants.filter((p) => p.active).map((p) => p.email);
  const i = order.indexOf(email), j = i + delta;
  if (j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  await act(() => api("PUT", "/api/participants/order", { emails: order }));
  renderParticipants();
}
const patchP = (email, body, msg) => act(() => api("PATCH", `/api/participants/${encodeURIComponent(email)}`, body), msg).then(renderParticipants);

// ---------- event delegation ----------

document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-action]");
  // Tapping a poster toggles its card (touch has no hover); clicks outside the card close it.
  const posterEl = e.target.closest(".posters [data-movie], .past-item [data-movie], .to-rate [data-movie]");
  if (posterEl && !t) {
    if (e.pointerType === "mouse") showPop(posterEl);
    else posterEl === popFor && !pop.hidden ? hidePop() : showPop(posterEl);
    return;
  }
  if (!e.target.closest("#movie-pop") && !e.target.closest(".result")) hidePop();
  if (!t) return;
  const { action, date, id, email } = t.dataset;
  switch (action) {
    case "propose": return openPropose(date);
    case "roles": return openRoles(date);
    case "schedule": return openSchedule(date);
    case "unskip": return act(() => api("DELETE", `/api/skipped/${date}`), "Date restored");
    case "override": overriding.has(date) ? overriding.delete(date) : overriding.add(date); return render();
    case "settings": return openSettings();
    case "pick": hidePop(); return act(() => api("PUT", `/api/nights/${date}/selection`, { tmdbId: Number(id) }), "Picked!");
    case "unpick": return act(() => api("PUT", `/api/nights/${date}/selection`, { tmdbId: null }), "Pick cleared");
    case "like": {
      const n = [...state.upcoming, ...state.past].find((x) => x.date === date);
      return act(() => api("PUT", `/api/nights/${date}/like`, { liked: !n?.myLike }), n?.myLike ? "Like removed" : "Liked");
    }
    case "rate": {
      // Stages a rating to confirm. Clicking your saved rating stages clearing it, or, while another
      // rating is staged, goes back to the saved one.
      const n = [...state.upcoming, ...state.past].find((x) => x.date === date);
      const stars = Number(t.dataset.stars);
      if (n?.myRating !== stars) pendingRating.set(date, stars);
      else if (pendingRating.has(date)) pendingRating.delete(date);
      else pendingRating.set(date, null);
      return render();
    }
    case "rate-save": {
      if (!pendingRating.has(date)) return;
      const stars = pendingRating.get(date);
      const ok = await act(() => api("PUT", `/api/nights/${date}/rating`, { stars }),
        stars === null ? "Rating cleared" : `Rated ${fmtStars(stars)} star${stars === 1 ? "" : "s"}`);
      if (ok) { pendingRating.delete(date); render(); }
      return;
    }
    case "rate-cancel": pendingRating.delete(date); return render();
    case "draft-add": {
      const m = known.get(Number(id));
      if (m && draft.length < 3 && !draft.some((d) => d.id === m.id)) { draft.push(m); renderDraft(); }
      if (t.closest("#movie-pop")) hidePop();
      return;
    }
    case "draft-remove": draft.splice(Number(t.dataset.index), 1); return renderDraft();
    case "rename": {
      const name = prompt("Your display name", state.me.name);
      if (name && name.trim()) await act(() => api("PATCH", `/api/participants/${encodeURIComponent(state.me.email)}`, { name: name.trim() }), "Name updated");
      session.me = state.me;
      return renderUserbar();
    }
    case "switch-user": await api("DELETE", "/api/picker"); return boot();
    case "pick-user": await act(() => api("POST", "/api/picker", { email })); return boot();
    case "p-up": return reorder(email, -1);
    case "p-down": return reorder(email, 1);
    case "p-email": {
      const p = state.participants.find((x) => x.email === email);
      const next = prompt(`New Google account email for ${p.name}. Their nights, proposals and picks move with them.`, p.email);
      if (next && next.trim() && next.trim().toLowerCase() !== p.email) await patchP(email, { email: next.trim() }, "Email updated");
      return;
    }
    case "p-matrix": {
      const p = state.participants.find((x) => x.email === email);
      const id = prompt(`Matrix ID for ${p.name}, used to mention them in chat reminders (e.g. @alice:matrix.example.com). Leave empty for none.`, p.matrixId ?? "");
      if (id !== null) await patchP(email, { matrixId: id.trim() }, "Matrix ID saved");
      return;
    }
    case "p-letterboxd": {
      const p = state.participants.find((x) => x.email === email);
      const user = prompt(`Letterboxd username for ${p.name}, to suggest movies from their watchlist when proposing (a profile link works too). Leave empty for none.`, p.letterboxd ?? "");
      if (user !== null) await patchP(email, { letterboxd: user.trim() }, "Letterboxd saved");
      return;
    }
    case "p-rename": {
      const p = state.participants.find((x) => x.email === email);
      const name = prompt(`Display name for ${p.email}`, p.name);
      if (name && name.trim()) await patchP(email, { name: name.trim() }, "Renamed");
      return;
    }
    case "p-admin": {
      const p = state.participants.find((x) => x.email === email);
      return patchP(email, { isAdmin: !p.isAdmin });
    }
    case "p-remove": if (confirm("Remove this participant from the rotation? Past nights keep their name.")) await patchP(email, { active: false }, "Removed"); return;
    case "p-restore": return patchP(email, { active: true }, "Restored");
  }
});

// ---------- boot ----------

async function boot() {
  hidePop();
  try {
    session = await api("GET", "/api/me");
  } catch (e) {
    $("#main").innerHTML = `<div class="gate"><h2>Can't reach the server</h2><p class="muted">${esc(e.message)}</p></div>`;
    return;
  }
  if (!session.me) return renderGate();
  try {
    setState(await api("GET", "/api/state"));
  } catch (e) {
    $("#main").innerHTML = `<div class="gate"><h2>Something went wrong</h2><p class="muted">${esc(e.message)}</p></div>`;
  }
}

// Keep the page fresh when people come back to it.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && session?.me && !document.querySelector("dialog[open]"))
    api("GET", "/api/state").then(setState).catch(() => {});
});

boot();
