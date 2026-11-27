// Page d'administration des liens de candidature (diego-cortes.dev/admin/).
// Connexion avec le compte Supabase de Diego, création des liens, suivi des visites.

(function () {
  'use strict';

  var cfg = window.PORTFOLIO_CONFIG || {};
  var app = document.getElementById('app');
  var logoutBtn = document.getElementById('logout');
  var SITE = location.origin; // ex. https://diego-cortes.dev

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  var DIRECT_CODE = 'direct';
  function linkUrl(code) { return code === DIRECT_CODE ? SITE : SITE + '/' + code; }
  var CODE_RE = /^[a-z0-9][a-z0-9-]{1,19}$/;
  var RESERVED = ['admin', 'assets', 'balade', 'balade2', DIRECT_CODE];
  function ensureIgnoreDefault() {
    try { if (localStorage.getItem('pf_ignore') === null) localStorage.setItem('pf_ignore', '1'); } catch (e) { /* ignoré */ }
  }
  function isSelfIgnored() {
    try { return localStorage.getItem('pf_ignore') === '1'; } catch (e) { return false; }
  }
  function toggleSelfIgnore() {
    try { localStorage.setItem('pf_ignore', isSelfIgnored() ? '0' : '1'); } catch (e) { /* ignoré */ }
    renderDashboard();
  }
  function fmtDate(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) + ', ' +
      d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }
  function newCode() {
    var chars = 'abcdefghijkmnpqrstuvwxyz23456789'; // sans 0/o, 1/l : lisible à l'oral
    var bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    return Array.prototype.map.call(bytes, function (b) { return chars[b % chars.length]; }).join('');
  }
  function copy(text, btn) {
    var done = function () {
      var old = btn.textContent;
      btn.textContent = 'Copié';
      setTimeout(function () { btn.textContent = old; }, 1500);
    };
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, function () { window.prompt('Copier le lien :', text); });
    else window.prompt('Copier le lien :', text);
  }

  // Noms des projets, pour afficher « RunMates » plutôt que « runmates ».
  var projectNames = {};
  try {
    getContent('fr').projects.forEach(function (p) { projectNames[p.id] = p.name; });
  } catch (e) { /* data.js indisponible : on affiche les identifiants */ }

  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey || !window.supabase) {
    app.innerHTML =
      '<h1>Configuration manquante</h1>' +
      '<p class="muted">Renseigne l\'URL du projet et la clé « anon public » de Supabase dans <code>config.js</code>, à la racine du site.</p>';
    return;
  }

  var sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);

  // ---------------------------------------------------------------------------
  // Connexion
  // ---------------------------------------------------------------------------
  function showLogin(message) {
    logoutBtn.hidden = true;
    app.innerHTML =
      '<section class="card">' +
        '<h1>Connexion</h1>' +
        '<p class="muted" style="margin-bottom:20px">Réservé à Diego.</p>' +
        '<form id="login">' +
          '<div class="field"><label for="email">E-mail</label><input id="email" type="email" autocomplete="username" required></div>' +
          '<div class="field"><label for="password">Mot de passe</label><input id="password" type="password" autocomplete="current-password" required></div>' +
          '<button class="btn" type="submit">Se connecter</button>' +
        '</form>' +
        '<p class="msg error" id="login-msg">' + esc(message || '') + '</p>' +
      '</section>';
    document.getElementById('login').addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = e.target.querySelector('button');
      btn.disabled = true;
      sb.auth.signInWithPassword({
        email: document.getElementById('email').value.trim(),
        password: document.getElementById('password').value
      }).then(function (res) {
        btn.disabled = false;
        if (res.error) { document.getElementById('login-msg').textContent = 'E-mail ou mot de passe incorrect.'; return; }
        showDashboard();
      });
    });
  }

  logoutBtn.addEventListener('click', function () {
    sb.auth.signOut().then(function () { showLogin(); });
  });

  // ---------------------------------------------------------------------------
  // Tableau de bord
  // ---------------------------------------------------------------------------
  var state = {
    links: [], visits: [], lastCreated: null, confirmDelete: null, history: {}, directTried: false,
    dayOffset: 0, sourceFilter: 'all', selectedHour: null
  };

  function fmtDay(iso) {
    var d = new Date(iso);
    var s = d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  function fmtShortDay(d) {
    var s = d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  function fmtTime(iso) { return new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function dayBounds(offset) {
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + offset);
    var next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    return { date: d, start: d.getTime(), end: next.getTime() };
  }
  function offsetForDate(iso) {
    var t = new Date(iso);
    t.setHours(0, 0, 0, 0);
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    return Math.round((t.getTime() - today.getTime()) / 86400000);
  }

  // Regroupe les événements en sessions (une entrée par visite ouverte).
  function buildSessions() {
    var linkById = {};
    state.links.forEach(function (l) { linkById[l.id] = l; });
    var byKey = {}, keys = [];
    state.visits.slice().reverse().forEach(function (v) {
      var k = v.link_id + '|' + v.session_id;
      if (!byKey[k]) { byKey[k] = []; keys.push(k); }
      byKey[k].push(v);
    });
    var out = [];
    keys.forEach(function (k) {
      var evs = byKey[k];
      var openEv = evs.filter(function (v) { return v.event === 'open'; })[0];
      if (!openEv) return;
      var link = linkById[openEv.link_id] || null;
      var d = new Date(openEv.created_at);
      var last = evs[evs.length - 1].created_at;
      var projects = [];
      evs.forEach(function (v) {
        if (v.event === 'project' && v.detail && projects.indexOf(v.detail) === -1) projects.push(v.detail);
      });
      out.push({
        ts: d.getTime(),
        hour: d.getHours(),
        first: openEv.created_at,
        mins: Math.max(0, Math.round((new Date(last) - d) / 60000)),
        link: link,
        isDirect: !!(link && link.code === DIRECT_CODE),
        projects: projects,
        cv: evs.some(function (v) { return v.event === 'cv'; }),
        en: evs.some(function (v) { return v.event === 'lang' && v.detail === 'en'; })
      });
    });
    out.sort(function (a, b) { return b.ts - a.ts; });
    return out;
  }

  // Vue « Activité par heure » : 24 créneaux (00h–23h) + détail des visites du jour.
  function renderHourly() {
    var allSessions = buildSessions();
    var bounds = dayBounds(state.dayOffset);
    var dayAll = allSessions.filter(function (s) { return s.ts >= bounds.start && s.ts < bounds.end; });
    var dayDirectCount = dayAll.filter(function (s) { return s.isDirect; }).length;
    var dayLinksCount = dayAll.length - dayDirectCount;

    var matchingAllDays = allSessions.filter(function (s) {
      if (state.sourceFilter === 'direct') return s.isDirect;
      if (state.sourceFilter === 'links') return !s.isDirect;
      return true;
    });
    var daySessions = matchingAllDays.filter(function (s) { return s.ts >= bounds.start && s.ts < bounds.end; });

    var hours = [];
    for (var h = 0; h < 24; h++) hours.push([]);
    daySessions.forEach(function (s) { hours[s.hour].push(s); });

    var max = 1;
    hours.forEach(function (list) { if (list.length > max) max = list.length; });
    var isToday = state.dayOffset === 0;
    var nowHour = new Date().getHours();

    if (state.selectedHour !== null && !hours[state.selectedHour].length) state.selectedHour = null;

    var cols = hours.map(function (list, h) {
      var n = list.length;
      var pct = n ? Math.max(12, Math.round((n / max) * 82)) : 0;
      var cls = 'hour-col' +
        (n ? ' has-visits' : ' is-empty') +
        (isToday && h === nowHour ? ' is-now' : '') +
        (state.selectedHour === h ? ' is-selected' : '');
      var title = pad2(h) + 'h – ' + pad2((h + 1) % 24) + 'h : ' + n + ' visite' + (n > 1 ? 's' : '');
      return '<button type="button" class="' + cls + '" data-hour="' + h + '" title="' + esc(title) + '"' + (n ? '' : ' disabled') + '>' +
        '<span class="hour-track">' + (n ? '<span class="hour-val">' + n + '</span>' : '') + '<span class="hour-bar" style="height:' + pct + '%"></span></span>' +
        '<span class="hour-lbl">' + pad2(h) + '</span>' +
      '</button>';
    }).join('');

    var dayLabel = state.dayOffset === 0 ? 'Aujourd\'hui · ' + fmtShortDay(bounds.date)
      : (state.dayOffset === -1 ? 'Hier · ' + fmtShortDay(bounds.date) : fmtShortDay(bounds.date));

    var shown = state.selectedHour !== null ? hours[state.selectedHour] : daySessions;
    var listHtml;
    if (shown.length) {
      var head = state.selectedHour !== null
        ? '<div class="day-visits-head"><span>Créneau <strong>' + pad2(state.selectedHour) + 'h – ' + pad2((state.selectedHour + 1) % 24) + 'h</strong> · ' + shown.length + ' visite' + (shown.length > 1 ? 's' : '') + '</span>' +
          '<button type="button" class="btn ghost small" data-hour-clear>Toute la journée</button></div>'
        : '<div class="day-visits-head"><span><strong>' + shown.length + '</strong> visite' + (shown.length > 1 ? 's' : '') + ' · clique sur une barre pour filtrer une heure</span></div>';
      listHtml = '<div class="day-visits">' + head + '<ul class="visit-rows">' + shown.map(function (s) {
        var chips = s.projects.map(function (id) { return '<span class="chip">' + esc(projectNames[id] || id) + '</span>'; }).join('');
        if (s.cv) chips += '<span class="chip cv">CV téléchargé</span>';
        if (s.en) chips += '<span class="chip">EN</span>';
        var who = s.link ? s.link.company : 'Inconnu';
        return '<li>' +
          '<time>' + fmtTime(s.first) + '</time>' +
          '<span class="who' + (s.isDirect ? ' is-direct' : '') + '">' + esc(who) + '</span>' +
          (s.mins >= 1 ? '<span class="dur">' + s.mins + ' min</span>' : '') +
          (chips ? '<span class="chips">' + chips + '</span>' : '') +
        '</li>';
      }).join('') + '</ul></div>';
    } else {
      var latest = matchingAllDays[0];
      var jump = latest
        ? ' <button type="button" class="btn ghost small" data-jump-day="' + offsetForDate(latest.first) + '">Dernière visite (' + esc(fmtShortDay(new Date(latest.first))) + ')</button>'
        : '';
      listHtml = '<div class="day-visits"><p class="muted" style="font-size:13.5px">Aucune visite enregistrée ce jour.' + jump + '</p></div>';
    }

    var ignored = isSelfIgnored();
    return '' +
      '<section class="card">' +
        '<div class="toolbar">' +
          '<h2>Activité par heure</h2>' +
          '<div class="stats">' +
            '<span><strong>' + dayAll.length + '</strong> ce jour</span>' +
            '<span><strong>' + dayDirectCount + '</strong> direct</span>' +
            '<span><strong>' + dayLinksCount + '</strong> lien' + (dayLinksCount > 1 ? 's' : '') + '</span>' +
            '<button type="button" class="btn ghost small ignore-btn' + (ignored ? '' : ' off') + '" data-toggle-ignore title="' +
              esc(ignored ? 'Ce navigateur est exclu des statistiques. Cliquer pour le compter.' : 'Ce navigateur est compté dans les visites. Cliquer pour l\'ignorer.') + '">' +
              '<span class="ignore-dot" aria-hidden="true"></span>' + (ignored ? 'Mes visites ignorées' : 'Mes visites comptées') +
            '</button>' +
          '</div>' +
        '</div>' +
        '<div class="hourly-bar">' +
          '<div class="seg" role="group" aria-label="Source des visites">' +
            '<button type="button" data-source="all" class="' + (state.sourceFilter === 'all' ? 'on' : '') + '">Tout</button>' +
            '<button type="button" data-source="direct" class="' + (state.sourceFilter === 'direct' ? 'on' : '') + '">Accès direct</button>' +
            '<button type="button" data-source="links" class="' + (state.sourceFilter === 'links' ? 'on' : '') + '">Liens dédiés</button>' +
          '</div>' +
          '<div class="day-nav">' +
            '<button type="button" class="btn ghost small" data-day-step="-1" aria-label="Jour précédent">←</button>' +
            '<span class="day-label">' + esc(dayLabel) + '</span>' +
            '<button type="button" class="btn ghost small" data-day-step="1" aria-label="Jour suivant"' + (isToday ? ' disabled' : '') + '>→</button>' +
            (isToday ? '' : '<button type="button" class="btn ghost small" data-jump-day="0">Aujourd\'hui</button>') +
          '</div>' +
        '</div>' +
        '<div class="chart-box">' +
          '<div class="hour-chart" role="img" aria-label="Nombre de visites par heure de 00h à 23h">' + cols + '</div>' +
        '</div>' +
        listHtml +
      '</section>';
  }

  // Historique d'un lien : une visite par session, avec l'heure de chaque action.
  function renderHistory(link) {
    var vs = state.visits.filter(function (v) { return v.link_id === link.id; }).slice().reverse(); // du plus ancien au plus récent
    if (!vs.length) return '<p class="muted">Aucune visite pour l\'instant.</p>';
    var bySession = {}, order = [];
    vs.forEach(function (v) {
      if (!bySession[v.session_id]) { bySession[v.session_id] = []; order.push(v.session_id); }
      bySession[v.session_id].push(v);
    });
    return '<ol class="hist-list">' + order.slice().reverse().map(function (sid, i) {
      var evs = bySession[sid], opens = 0;
      var first = evs[0].created_at, last = evs[evs.length - 1].created_at;
      var mins = Math.round((new Date(last) - new Date(first)) / 60000);
      var items = evs.map(function (v) {
        var label;
        if (v.event === 'open') label = opens++ ? 'Revient sur la page' : 'Ouvre le portfolio';
        else if (v.event === 'project') label = 'Consulte le projet ' + (projectNames[v.detail] || v.detail || '');
        else if (v.event === 'cv') label = 'Télécharge le CV';
        else if (v.event === 'lang') label = 'Passe en ' + (v.detail === 'en' ? 'anglais' : 'français');
        else label = v.event;
        return '<li><time>' + fmtTime(v.created_at) + '</time><span>' + esc(label) + '</span></li>';
      }).join('');
      return '<li class="hist-visit"><p class="hist-head"><strong>Visite ' + (order.length - i) + '</strong> · ' + fmtDay(first) +
        (mins >= 1 ? ' <span class="muted">· ' + mins + ' min</span>' : '') + '</p><ul>' + items + '</ul></li>';
    }).join('') + '</ol>';
  }

  function summarize(link) {
    var vs = state.visits.filter(function (v) { return v.link_id === link.id; });
    var opens = vs.filter(function (v) { return v.event === 'open'; });
    var sessions = {};
    opens.forEach(function (v) { sessions[v.session_id] = true; });
    var projects = [];
    vs.forEach(function (v) {
      if (v.event === 'project' && v.detail && projects.indexOf(v.detail) === -1) projects.push(v.detail);
    });
    var last = vs.length ? vs[0].created_at : null; // visites triées de la plus récente à la plus ancienne
    var first = opens.length ? opens[opens.length - 1].created_at : null;
    return {
      opened: opens.length > 0,
      visits: Object.keys(sessions).length,
      first: first,
      last: last,
      projects: projects,
      cv: vs.some(function (v) { return v.event === 'cv'; }),
      en: vs.some(function (v) { return v.event === 'lang' && v.detail === 'en'; })
    };
  }

  function renderDashboard() {
    var sorted = state.links.slice().sort(function (a, b) {
      if (a.code === DIRECT_CODE) return -1;
      if (b.code === DIRECT_CODE) return 1;
      return 0;
    });
    var rows = sorted.map(function (l) {
      var isDirect = l.code === DIRECT_CODE;
      var s = summarize(l);
      var seen = s.projects.map(function (id) { return '<span class="chip">' + esc(projectNames[id] || id) + '</span>'; }).join('');
      if (s.cv) seen += '<span class="chip cv">CV téléchargé</span>';
      if (s.en) seen += '<span class="chip">Version anglaise</span>';
      var confirming = state.confirmDelete === l.id;
      return '' +
        '<tr' + (isDirect ? ' class="is-direct-row"' : '') + '>' +
          '<td><strong>' + esc(l.company) + '</strong>' + (l.note ? '<span class="sub">' + esc(l.note) + '</span>' : '') + '</td>' +
          '<td>' + fmtDate(l.created_at) + '</td>' +
          '<td><span class="status' + (s.opened ? ' open' : '') + '">' + (s.opened ? 'Ouvert' : 'Pas encore') + '</span>' +
            (s.opened ? '<span class="sub">1re fois : ' + fmtDate(s.first) + '</span>' : '') + '</td>' +
          '<td>' + (s.visits || '—') + '</td>' +
          '<td>' + (s.last ? fmtDate(s.last) : '—') + '</td>' +
          '<td>' + (seen ? '<div class="chips">' + seen + '</div>' : '<span class="muted">—</span>') + '</td>' +
          '<td class="code"' + (isDirect ? ' title="Code interne : direct"' : '') + '>' + esc(isDirect ? '/' : l.code) + '</td>' +
          '<td><div class="actions">' +
            '<button type="button" class="btn ghost small' + (state.history[l.id] ? ' on' : '') + '" data-history="' + esc(l.id) + '" aria-expanded="' + !!state.history[l.id] + '">Historique</button>' +
            '<button type="button" class="btn ghost small" data-copy="' + esc(l.code) + '">Copier</button>' +
            (isDirect ? '' : '<button type="button" class="btn danger small' + (confirming ? ' confirm' : '') + '" data-delete="' + esc(l.id) + '">' + (confirming ? 'Confirmer' : 'Supprimer') + '</button>') +
          '</div></td>' +
        '</tr>' +
        (state.history[l.id] ? '<tr class="hist"><td colspan="8">' + renderHistory(l) + '</td></tr>' : '');
    }).join('');

    var recruiterLinks = state.links.filter(function (l) { return l.code !== DIRECT_CODE; });
    var opened = recruiterLinks.filter(function (l) { return summarize(l).opened; }).length;
    var directLink = state.links.filter(function (l) { return l.code === DIRECT_CODE; })[0];
    var directVisits = directLink ? summarize(directLink).visits : 0;
    var created = state.lastCreated
      ? '<div class="newlink"><code>' + esc(linkUrl(state.lastCreated.code)) + '</code>' +
        '<button type="button" class="btn small" data-copy="' + esc(state.lastCreated.code) + '">Copier le lien</button>' +
        '<span class="muted" style="font-size:13px">Lien pour ' + esc(state.lastCreated.company) + '</span></div>'
      : '';

    app.innerHTML =
      '<section class="card">' +
        '<h1>Nouveau lien</h1>' +
        '<p class="muted" style="margin-bottom:18px">Un lien par candidature. Colle-le dans ta lettre, ton mail ou ton message LinkedIn.</p>' +
        '<form id="create">' +
          '<div class="field"><label for="company">Entreprise</label><input id="company" required maxlength="120" placeholder="ex. Capgemini"></div>' +
          '<div class="field"><label for="code">Code du lien (facultatif)</label><input id="code" maxlength="20" placeholder="ex. cg → diego-cortes.dev/cg" autocapitalize="off" autocomplete="off" spellcheck="false"></div>' +
          '<div class="field"><label for="note">Note (facultatif)</label><input id="note" maxlength="500" placeholder="ex. Ingénieur logiciel, via Welcome to the Jungle"></div>' +
          '<button class="btn" type="submit">Générer le lien</button>' +
        '</form>' +
        '<p class="msg error" id="create-msg"></p>' +
        created +
      '</section>' +
      renderHourly() +
      '<section class="card">' +
        '<div class="toolbar"><h2>Suivi</h2>' +
          '<div class="stats"><span><strong>' + recruiterLinks.length + '</strong> lien' + (recruiterLinks.length > 1 ? 's' : '') + '</span><span><strong>' + opened + '</strong> ouvert' + (opened > 1 ? 's' : '') + '</span>' +
          '<span><strong>' + directVisits + '</strong> visite' + (directVisits > 1 ? 's' : '') + ' directe' + (directVisits > 1 ? 's' : '') + '</span>' +
          '<button type="button" class="btn ghost small" id="refresh">Actualiser</button></div>' +
        '</div>' +
        (sorted.length
          ? '<div class="table-wrap"><table><thead><tr><th>Entreprise</th><th>Créé</th><th>Statut</th><th>Visites</th><th>Dernière activité</th><th>A consulté</th><th>Code</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
          : '<p class="empty">Aucun lien pour l\'instant. Crée le premier au-dessus.</p>') +
      '</section>';

    document.getElementById('create').addEventListener('submit', onCreate);
    document.getElementById('refresh').addEventListener('click', load);
  }

  function onCreate(e) {
    e.preventDefault();
    var btn = e.target.querySelector('button');
    var company = document.getElementById('company').value.trim();
    var note = document.getElementById('note').value.trim();
    var chosen = document.getElementById('code').value.trim().toLowerCase();
    var msg = document.getElementById('create-msg');
    msg.textContent = '';
    if (!company) return;
    if (chosen && (!CODE_RE.test(chosen) || RESERVED.indexOf(chosen) !== -1)) {
      msg.textContent = 'Code invalide : 2 à 20 caractères, lettres minuscules, chiffres ou tirets (et pas « admin », « assets », « balade », « balade2 » ni « direct »).';
      return;
    }
    btn.disabled = true;
    var attempt = 0;
    (function tryInsert() {
      var code = chosen || newCode();
      sb.from('links').insert({ code: code, company: company, note: note || null }).select().single().then(function (res) {
        if (res.error && res.error.code === '23505' && !chosen && attempt++ < 3) return tryInsert(); // code tiré au sort déjà pris : on en tire un autre
        btn.disabled = false;
        if (res.error && res.error.code === '23505') { msg.textContent = 'Ce code est déjà utilisé par un autre lien. Choisis-en un autre.'; return; }
        if (res.error && res.error.code === '23514') { msg.textContent = 'Code refusé par la base. As-tu exécuté supabase/migration-codes-courts.sql ?'; return; }
        if (res.error) { msg.textContent = 'Impossible de créer le lien : ' + res.error.message; return; }
        state.lastCreated = res.data;
        load();
      });
    })();
  }

  app.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.copy) { copy(linkUrl(b.dataset.copy), b); return; }
    if (b.dataset.history) { state.history[b.dataset.history] = !state.history[b.dataset.history]; renderDashboard(); return; }
    if (b.dataset.source) { state.sourceFilter = b.dataset.source; state.selectedHour = null; renderDashboard(); return; }
    if (b.dataset.dayStep) {
      var next = state.dayOffset + Number(b.dataset.dayStep);
      if (next <= 0) { state.dayOffset = next; state.selectedHour = null; renderDashboard(); }
      return;
    }
    if (b.dataset.jumpDay != null) { state.dayOffset = Math.min(0, Number(b.dataset.jumpDay)); state.selectedHour = null; renderDashboard(); return; }
    if (b.dataset.hour != null) {
      var h = Number(b.dataset.hour);
      state.selectedHour = state.selectedHour === h ? null : h;
      renderDashboard();
      return;
    }
    if (b.hasAttribute('data-hour-clear')) { state.selectedHour = null; renderDashboard(); return; }
    if (b.hasAttribute('data-toggle-ignore')) { toggleSelfIgnore(); return; }
    if (b.dataset.delete) {
      var id = b.dataset.delete;
      if (state.confirmDelete !== id) { state.confirmDelete = id; renderDashboard(); return; }
      sb.from('links').delete().eq('id', id).then(function () {
        state.confirmDelete = null;
        if (state.lastCreated && state.lastCreated.id === id) state.lastCreated = null;
        load();
      });
    }
  });

  function load() {
    return Promise.all([
      sb.from('links').select('*').order('created_at', { ascending: false }),
      sb.from('visits').select('link_id, session_id, event, detail, created_at').order('created_at', { ascending: false }).limit(10000)
    ]).then(function (res) {
      if (res[0].error || res[1].error) {
        app.innerHTML = '<h1>Accès refusé</h1><p class="muted">Ce compte n\'a pas accès aux liens. Vérifie l\'adresse e-mail indiquée dans <code>supabase/schema.sql</code>.</p>';
        return;
      }
      state.links = res[0].data || [];
      state.visits = res[1].data || [];
      // Crée automatiquement l'entrée 'direct' la première fois, pour compter les visites sans /code.
      var hasDirect = state.links.some(function (l) { return l.code === DIRECT_CODE; });
      if (!hasDirect && !state.directTried) {
        state.directTried = true;
        sb.from('links').insert({
          code: DIRECT_CODE,
          company: 'Accès direct',
          note: 'Visites sur diego-cortes.dev sans lien dédié'
        }).select().single().then(function (ins) {
          if (!ins.error && ins.data) state.links.unshift(ins.data);
          renderDashboard();
        });
        return;
      }
      renderDashboard();
    });
  }

  function showDashboard() {
    ensureIgnoreDefault();
    logoutBtn.hidden = false;
    app.innerHTML = '<p class="muted">Chargement…</p>';
    load();
  }

  sb.auth.getSession().then(function (res) {
    if (res.data && res.data.session) showDashboard(); else showLogin();
  });
})();
