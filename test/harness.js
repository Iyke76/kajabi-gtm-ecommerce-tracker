// Test helpers: a jsdom page with Kajabi's checkout API faked. All data is invented.
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const TRACKER = fs.readFileSync(path.join(__dirname, '..', 'kajabi-ecommerce-tracker.js'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const OFFERS = {
  demoOffer1: { offer: { id: 101, title: 'Demo Course' }, price: { amount: 4900, exponent: 2, currency: 'USD', price_type: 'one_time', free: false },
    site: { title: 'Demo Academy' }, order_bumps: [{ id: 501, title: 'Demo Workbook', price: { amount: 1500, exponent: 2 }, offer_token: 'bumpOffer1' }], member: {} },
  demoOffer2: { offer: { id: 102, title: 'Demo Coaching' }, price: { amount: 19900, exponent: 2, currency: 'USD', price_type: 'one_time', free: false },
    site: { title: 'Demo Academy' }, order_bumps: [], member: {} },
  freeOffer1: { offer: { id: 103, title: 'Demo Free Guide' }, price: { amount: 0, exponent: 2, currency: 'USD', price_type: 'free', free: true },
    site: { title: 'Demo Academy' }, order_bumps: [], member: {} }
};
const COUPONS = { SAVE10: { coupon_code: 'SAVE10', discount_amount: 1000, due_now_amount: 3900 } };

// Default fake API. Returns { status, body }.
function api(method, url, body, opts) {
  opts = opts || {};
  let m;
  if (opts.override) { const r = opts.override(method, url, body); if (r) return r; }
  if ((m = url.match(/\/api\/offers\/([A-Za-z0-9]+)\/checkout\/coupon\/([^/?#]+)/))) {
    const c = COUPONS[decodeURIComponent(m[2])];
    return c ? { status: 200, body: { data: { coupon: c } } } : { status: 422, body: { errors: ['invalid'] } };
  }
  if ((m = url.match(/\/api\/offers\/([A-Za-z0-9]+)\/checkout/))) {
    if (method === 'POST') return { status: 200, body: { data: { order_checkout_id: opts.orderId || 'oc_test_1' } } };
    const o = OFFERS[m[1]];
    return o ? { status: 200, body: { data: JSON.parse(JSON.stringify(o)) } } : { status: 404, body: {} };
  }
  if ((m = url.match(/\/api\/order_checkout\/([^/?#]+)\/status/))) {
    return { status: 200, body: { data: { status: (opts.statuses && opts.statuses[decodeURIComponent(m[1])]) || 'pending' } } };
  }
  return { status: 404, body: {} };
}

// Opens a page. storage: { local, session } copied from an earlier page (same tab).
function openPage(opts) {
  opts = opts || {};
  const dom = new JSDOM(opts.html || '<!doctype html><html><head><title>' + (opts.title || 'Demo page') + '</title></head><body></body></html>',
    { url: 'https://demo.example.test' + (opts.path || '/'), runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  Object.defineProperty(w, 'crypto', { value: require('crypto').webcrypto, configurable: true });
  w.TextEncoder = TextEncoder;
  const requests = [];
  const answer = (method, url, body) => { requests.push(method + ' ' + url); return api(method, url, body, opts); };
  function FakeXHR() { this.listeners = {}; this.status = 0; this.responseText = ''; }
  FakeXHR.prototype.open = function (m, u) { this.m = String(m).toUpperCase(); this.u = String(u); };
  FakeXHR.prototype.setRequestHeader = function () {};
  FakeXHR.prototype.addEventListener = function (t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); };
  FakeXHR.prototype.send = function (b) {
    const x = this;
    setTimeout(() => {
      const r = answer(x.m, x.u, b);
      x.status = r.status; x.responseText = JSON.stringify(r.body);
      if (x.onload) x.onload();
      (x.listeners.load || []).forEach((f) => f());
    }, 1);
  };
  w.XMLHttpRequest = FakeXHR;
  const sent = [];
  w.fetch = (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    const method = ((init && init.method) || 'GET').toUpperCase();
    if (!/\/api\//.test(url)) { sent.push({ url, body: init && init.body }); return Promise.resolve({ status: 204, clone() { return this; }, text: async () => '' }); }
    const r = answer(method, url, init && init.body);
    const res = { status: r.status, ok: r.status < 300, clone() { return res; }, text: async () => JSON.stringify(r.body), json: async () => r.body };
    return Promise.resolve(res);
  };
  w.navigator.sendBeacon = (url, blob) => { sent.push({ url, beacon: true }); return true; };
  if (opts.storage) {
    for (const [k, v] of Object.entries(opts.storage.local || {})) w.localStorage.setItem(k, v);
    for (const [k, v] of Object.entries(opts.storage.session || {})) w.sessionStorage.setItem(k, v);
  }
  if (opts.config) w.KJB_ECOM_CONFIG = JSON.parse(JSON.stringify(opts.config));
  return {
    w, requests, sent,
    load() { w.eval(TRACKER); },
    events(name) { return (w.dataLayer || []).filter((e) => e.event === name); },
    // Kajabi's own checkout app making calls through the page's XHR or fetch
    xhr(method, url, body) {
      return new Promise((res) => {
        const x = new w.XMLHttpRequest();
        x.open(method, url, true);
        x.onload = () => res(x);
        x.send(body === undefined ? null : JSON.stringify(body));
      });
    },
    fetchApi(method, url, body) { return w.fetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body) }); },
    storage() {
      const dump = (s) => { const o = {}; for (let i = 0; i < s.length; i++) o[s.key(i)] = s.getItem(s.key(i)); return o; };
      return { local: dump(w.localStorage), session: dump(w.sessionStorage) };
    },
    leave() { w.dispatchEvent(new w.Event('pagehide')); }
  };
}

let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)); }
}
function done() { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); }

module.exports = { TRACKER, OFFERS, sleep, openPage, check, done };
