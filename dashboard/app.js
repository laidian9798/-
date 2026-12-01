// Token Launch Radar dashboard — renders window.RADAR (written by main.ts
// from the frozen snapshot). No network, no frameworks.
(function () {
  'use strict';
  var D = window.RADAR;
  if (!D) { document.body.innerHTML = '<p style="padding:20px">data.js failed to load.</p>'; return; }

  var $ = function (id) { return document.getElementById(id); };
  var fmtUsd = function (n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  };
  var fmtPct = function (x) {
    if (x == null) return '—';
    var s = (x >= 0 ? '+' : '') + x.toFixed(1) + '%';
    return '<span class="' + (x >= 0 ? 'up' : 'down') + '">' + s + '</span>';
  };
  var fmtAge = function (d) {
    if (d == null) return '—';
    if (d < 30) return d + 'd';
    if (d < 365) return Math.round(d / 30) + 'mo';
    return (d / 365).toFixed(1) + 'y';
  };
  var esc = function (s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };

  // ---- header stats ----
  var c = D.counts;
  $('stats').innerHTML =
    stat(c.farmable_ranked, 'ranked pre-token') +
    stat(c.watchlist, 'on watchlist') +
    stat(c.live_token, 'already have a token') +
    stat(fmtUsd(maxImplied()), 'top implied value');
  function stat(v, label) { return '<div class="stat"><b>' + v + '</b><span>' + label + '</span></div>'; }
  function maxImplied() { return D.rows.length ? D.rows[0].implied_value_usd : 0; }

  $('subtitle').textContent =
    'Pre-token protocols, ranked by implied value — snapshot ' + D.as_of +
    ' · ' + c.farmable_ranked + ' ranked of ' + c.protocols_in_snapshot + ' protocols';
  $('foot').textContent =
    'Source: DefiLlama protocol snapshot as of ' + D.as_of +
    ' · floor $' + (D.floor_usd / 1e6).toFixed(0) + 'M TVL · generated offline by main.ts';

  // ---- filters ----
  var cats = [], chains = [];
  D.rows.forEach(function (r) {
    if (cats.indexOf(r.category) < 0) cats.push(r.category);
    (r.chains || []).forEach(function (ch) { if (chains.indexOf(ch) < 0) chains.push(ch); });
  });
  cats.sort(); chains.sort();
  cats.forEach(function (x) { addOpt($('cat'), x); });
  chains.forEach(function (x) { addOpt($('chain'), x); });
  function addOpt(sel, v) { var o = document.createElement('option'); o.value = v; o.textContent = v; sel.appendChild(o); }

  var state = { q: '', cat: '', chain: '', watch: false, sort: 'value', selected: null };

  function filtered() {
    var rows = D.rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (state.q) {
        var q = state.q.toLowerCase();
        if (r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      }
      return true;
    });
    if (state.sort === 'tvl') rows.sort(function (a, b) { return b.tvl_usd - a.tvl_usd; });
    else if (state.sort === 'change') rows.sort(function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0); });
    else if (state.sort === 'age') rows.sort(function (a, b) { return (b.age_days || 0) - (a.age_days || 0); });
    else rows.sort(function (a, b) { return a.rank - b.rank; });
    return rows;
  }

  function render() {
    var rows = filtered();
    var maxV = D.rows.length ? D.rows[0].implied_value_usd : 1;
    $('count').textContent = rows.length + ' of ' + D.rows.length + ' ranked protocols shown';
    $('rows').innerHTML = rows.map(function (r) {
      var w = Math.max(2, Math.round(100 * r.implied_value_usd / maxV));
      return '<tr data-slug="' + esc(r.slug) + '"' + (state.selected === r.slug ? ' class="selected"' : '') + '>' +
        '<td class="num">' + r.rank + '</td>' +
        '<td class="name"><b>' + esc(r.name) + (r.watchlist ? '<span class="badge">WATCHLIST</span>' : '') + '</b><span>' + esc(r.slug) + '</span></td>' +
        '<td><span class="pill">' + esc(r.category) + '</span></td>' +
        '<td class="chains">' + esc((r.chains || []).slice(0, 2).join(', ')) + ((r.chains || []).length > 2 ? ' +' + ((r.chains || []).length - 2) : '') + '</td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="num">' + fmtPct(r.change_7d) + '</td>' +
        '<td class="num">' + fmtAge(r.age_days) + '</td>' +
        '<td class="num val"><b>' + fmtUsd(r.implied_value_usd) + '</b><div class="bar"><i style="width:' + w + '%"></i></div></td>' +
        '</tr>';
    }).join('');
  }

  function showDetail(slug) {
    var r = null;
    D.rows.forEach(function (x) { if (x.slug === slug) r = x; });
    if (!r) return;
    state.selected = slug;
    var m = r.model;
    var base = r.tvl_usd * m.category_multiple;
    $('detail').innerHTML =
      '<h2>' + esc(r.name) + (r.watchlist ? ' <span class="badge">WATCHLIST</span>' : '') + '</h2>' +
      '<p class="slug">' + esc(r.slug) + ' · ' + esc(r.category) + ' · ' + esc((r.chains || []).join(', ')) + '</p>' +
      '<h3>Implied value — how it is built</h3>' +
      '<dl class="kv">' +
      kv('TVL', fmtUsd(r.tvl_usd)) +
      kv('Category multiple (' + esc(r.category) + ')', '× ' + m.category_multiple.toFixed(3)) +
      kv('Base value (TVL × multiple)', fmtUsd(base)) +
      kv('Growth factor (7d ' + (r.change_7d == null ? 'n/a' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + ')', '× ' + m.growth_factor.toFixed(3)) +
      kv('Maturity factor (' + (r.age_days == null ? 'age unknown' : fmtAge(r.age_days) + ' old') + ')', '× ' + m.maturity_factor.toFixed(3)) +
      kv('Breadth factor (' + (r.chains || []).length + ' chain' + ((r.chains || []).length === 1 ? '' : 's') + ')', '× ' + m.breadth_factor.toFixed(3)) +
      kv('Implied value', fmtUsd(r.implied_value_usd), true) +
      '</dl>' +
      '<h3>Farm plan — 7 steps</h3>' +
      '<ol class="plan">' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
    render();
  }
  function kv(k, v, total) {
    return '<dt>' + esc(k) + '</dt><dd' + (total ? ' class="total"' : '') + '>' + v + '</dd>';
  }

  $('rows').addEventListener('click', function (e) {
    var tr = e.target.closest('tr');
    if (tr) showDetail(tr.getAttribute('data-slug'));
  });
  $('q').addEventListener('input', function (e) { state.q = e.target.value; render(); });
  $('cat').addEventListener('change', function (e) { state.cat = e.target.value; render(); });
  $('chain').addEventListener('change', function (e) { state.chain = e.target.value; render(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; render(); });
  $('watch').addEventListener('change', function (e) { state.watch = e.target.checked; render(); });

  // ---- set aside ----
  var reasons = {};
  D.set_aside.forEach(function (s) { reasons[s.reason] = (reasons[s.reason] || 0) + 1; });
  var reasonText = Object.keys(reasons).sort().map(function (k) { return reasons[k] + ' ' + k; }).join(', ');
  $('asideNote').textContent =
    D.set_aside.length + ' token-less protocols are not ranked: ' + reasonText +
    '. ' + c.live_token + ' protocols already have a live token, so they are not ranked either — a token launch radar ranks what has not launched yet.';
  $('asideSummary').textContent = 'Show the ' + D.set_aside.length + ' set-aside protocols';
  $('asideList').innerHTML = D.set_aside.map(function (s) {
    return '<li><b>' + esc(s.name) + '</b> — ' + esc(s.reason) + ' · ' + fmtUsd(s.tvl_usd) + ' TVL</li>';
  }).join('');
  $('method').textContent = D.method;

  // used by screenshot automation
  window.__selectProtocol = showDetail;
  window.__setFilter = function (patch) {
    Object.assign(state, patch);
    if (patch.watch !== undefined) $('watch').checked = !!patch.watch;
    if (patch.cat !== undefined) $('cat').value = patch.cat;
    if (patch.chain !== undefined) $('chain').value = patch.chain;
    if (patch.sort !== undefined) $('sort').value = patch.sort;
    if (patch.q !== undefined) $('q').value = patch.q;
    render();
  };

  render();
  if (D.rows.length) showDetail(D.rows[0].slug);
})();
