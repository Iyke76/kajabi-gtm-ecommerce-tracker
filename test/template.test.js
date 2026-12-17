// GTM template tests, run outside GTM. Run: npm test
// 1. Runs the template's own ___TESTS___ scenarios against a small stand-in for the
//    GTM sandbox test API (mock, runCode, assertThat, assertApi).
// 2. Checks the permissions and fields.
// 3. Runs the template's sandboxed code in jsdom, with injectScript mapped to the
//    local tracker file, and checks the tracker starts with the template's config.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { TRACKER, sleep, openPage, check, done } = require('./harness');

const VERSION = (TRACKER.match(/var VERSION = '([^']+)'/) || [])[1];
const tpl = fs.readFileSync(path.join(__dirname, '..', 'template', 'template.tpl'), 'utf8');
const section = (name) => {
  const m = tpl.split(/^___([A-Z_]+)___\s*$/m);
  const i = m.indexOf(name);
  if (i < 0) throw new Error('missing section ' + name);
  return m[i + 1].trim();
};
const code = section('SANDBOXED_JS_FOR_WEB_TEMPLATE');
const params = JSON.parse(section('TEMPLATE_PARAMETERS'));
const perms = JSON.parse(section('WEB_PERMISSIONS'));
const info = JSON.parse(section('INFO'));
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// GTM's makeInteger: numbers and numeric strings become integers, anything else NaN.
const makeInteger = (v) => { const n = Number(v); return isFinite(n) && String(v).trim() !== '' ? Math.trunc(n) : NaN; };
const runSandbox = (apis, data) => vm.runInNewContext('(function(){' + code + '\n})()', {
  require: (n) => { if (!(n in apis)) throw new Error('API not provided: ' + n); return apis[n]; },
  data,
});
const baseApis = () => ({
  setInWindow: () => true,
  injectScript: (u, ok) => ok(),
  logToConsole: () => {},
  makeString: (v) => (v === undefined || v === null ? '' : String(v)),
  makeInteger,
});

// --- 1. the template's own test scenarios ------------------------------------
const testsYaml = section('TESTS');
const setup = testsYaml.split(/^setup: \|-\n/m)[1].replace(/^  /gm, '');
const scenarios = [...testsYaml.matchAll(/^- name: (.*)\n  code: \|-\n((?:    .*\n?|\n)*)/gm)]
  .map((m) => ({ name: m[1], body: m[2].replace(/^    /gm, '') }));
check('template has 4 test scenarios', scenarios.length === 4, scenarios.map((s) => s.name));
for (const sc of scenarios) {
  const apis = baseApis();
  const calls = {};
  let ok = true, why = '';
  const fail_ = (msg) => { ok = false; why = why || msg; };
  const assertThat = (v) => ({
    isEqualTo: (x) => { if (!eq(v, x)) fail_(JSON.stringify(v) + ' != ' + JSON.stringify(x)); },
    isTrue: () => { if (v !== true) fail_(v + ' is not true'); },
    isFalse: () => { if (v !== false) fail_(v + ' is not false'); },
  });
  try {
    vm.runInNewContext(setup + '\n' + sc.body, {
      mock: (n, fn) => { apis[n] = function () { calls[n] = 1; return fn.apply(null, arguments); }; },
      assertThat,
      assertApi: (n) => ({
        wasCalled: () => { if (!calls[n]) fail_(n + ' not called'); },
        wasNotCalled: () => { if (calls[n]) fail_(n + ' was called'); },
      }),
      runCode: (d) => {
        const wrap = (n, fn) => function () { calls[n] = 1; return fn.apply(null, arguments); };
        for (const n of Object.keys(apis)) if (!apis[n].__wrapped) { apis[n] = wrap(n, apis[n]); apis[n].__wrapped = true; }
        const data = Object.assign({}, d, {
          gtmOnSuccess: () => { calls.gtmOnSuccess = 1; },
          gtmOnFailure: () => { calls.gtmOnFailure = 1; },
        });
        runSandbox(apis, data);
      },
    });
  } catch (e) { fail_(String(e)); }
  check('scenario: ' + sc.name, ok, why);
}

// --- 2. info, permissions and fields ------------------------------------------
check('description is 200 characters or fewer', info.description.length <= 200, info.description.length);
check('no em dashes in the template', !/\u2014/.test(tpl));
const permIds = perms.map((p) => p.instance.key.publicId).sort();
check('permissions are exactly access_globals, inject_script, logging', eq(permIds, ['access_globals', 'inject_script', 'logging']), permIds);
const gKeys = perms.find((p) => p.instance.key.publicId === 'access_globals').instance.param[0].value.listItem
  .map((it) => it.mapValue.map((v) => (v.type === 1 ? v.string : v.boolean)));
check('access_globals only covers KJB_ECOM_CONFIG, read and write, no execute', eq(gKeys, [['KJB_ECOM_CONFIG', true, true, false]]), gKeys);
const urlPerm = JSON.stringify(perms.find((p) => p.instance.key.publicId === 'inject_script'));
check('inject_script only allows this repo on jsDelivr', urlPerm.includes('https://cdn.jsdelivr.net/gh/Iyke76/kajabi-gtm-ecommerce-tracker@*') && (urlPerm.match(/https:\/\//g) || []).length === 1);
const logPerm = JSON.stringify(perms.find((p) => p.instance.key.publicId === 'logging'));
check('logging is limited to debug', logPerm.includes('"debug"'));
const flat = [];
const walk = (ps) => ps.forEach((p) => { flat.push(p); if (p.subParams) walk(p.subParams); });
walk(params);
const field = (n) => flat.find((p) => p.name === n);
const DEFAULT_URL = field('scriptUrl').defaultValue;
const re = (n) => new RegExp(field(n).valueValidators[0].args[0]);
const urlRe = re('scriptUrl');
check('default URL is pinned to a full commit', /@[0-9a-f]{40}\/kajabi-ecommerce-tracker\.js$/.test(DEFAULT_URL), DEFAULT_URL);
check('code fallback URL matches the field default', code.includes("'" + DEFAULT_URL + "'"));
check('default script URL passes its own validator', urlRe.test(DEFAULT_URL));
check('validator accepts a version tag and the minified file', urlRe.test('https://cdn.jsdelivr.net/gh/Iyke76/kajabi-gtm-ecommerce-tracker@1.3.0/kajabi-ecommerce-tracker.min.js'));
check('validator rejects other hosts and repos', !urlRe.test('https://evil.example.com/kajabi-ecommerce-tracker.js') &&
  !urlRe.test('https://cdn.jsdelivr.net/gh/someone/kajabi-gtm-ecommerce-tracker@1/kajabi-ecommerce-tracker.js'));
check('server URL validator allows empty or https only', re('serverUrl').test('') && re('serverUrl').test('https://track.example.com') &&
  !re('serverUrl').test('http://track.example.com') && !re('serverUrl').test('javascript:alert(1)'));
check('GA4 ID validator allows empty or G- IDs', re('ga4MeasurementId').test('') && re('ga4MeasurementId').test('G-ABC123') && !re('ga4MeasurementId').test('UA-1-1'));
check('customer data is off by default for new template installs', field('userData').defaultValue === 'off');
check('other template defaults match the tracker defaults', field('trackOfferLinks').defaultValue === true && field('healthEvents').defaultValue === true &&
  field('brand').defaultValue === '' && field('category').defaultValue === 'Kajabi Offer' && field('maxListItems').defaultValue === '12' &&
  field('pendingTtlMin').defaultValue === '120' && field('serverUrl').defaultValue === '' && field('ga4MeasurementId').defaultValue === '' &&
  field('debug').defaultValue === false);
const cfgKeys = [...TRACKER.match(/var CFG = \{([\s\S]*?)\n  \};/)[1].matchAll(/^\s+(\w+):/gm)].map((m) => m[1]).sort();
const tplKeys = [...code.match(/const config = \{([\s\S]*?)\n\};/)[1].matchAll(/^\s+(\w+):/gm)].map((m) => m[1]).sort();
check('template sets every tracker option and no others', eq(cfgKeys, tplKeys), { cfgKeys, tplKeys });

// --- 3. end to end: template code + real tracker in jsdom ---------------------
function viaTemplate(data, pageOpts) {
  const p = openPage(pageOpts);
  const w = p.w;
  let injected = null, result = '';
  const apis = baseApis();
  apis.setInWindow = (k, v, override) => { if (k !== 'KJB_ECOM_CONFIG') return false; if (w[k] && !override) return false; w[k] = JSON.parse(JSON.stringify(v)); return true; };
  apis.injectScript = (url, ok, bad) => { injected = url; try { p.load(); ok(); } catch (e) { console.error(e); bad(); } };
  runSandbox(apis, Object.assign({}, data, { gtmOnSuccess: () => { result = 'success'; }, gtmOnFailure: () => { result = 'failure'; } }));
  return Object.assign(p, { injected: () => injected, result: () => result });
}

(async () => {
  const blank = viaTemplate({ scriptUrl: '' }, { path: '/offers/demoOffer1/checkout' });
  await sleep(40);
  check('a tag with empty fields loads the pinned URL with tracker defaults', blank.injected() === DEFAULT_URL && blank.result() === 'success' &&
    blank.w.__kjbEcom.status().version === VERSION && blank.w.__kjbEcom.status().config.userData === 'off' &&
    blank.w.__kjbEcom.status().config.trackOfferLinks === true && blank.w.__kjbEcom.status().config.healthEvents === true, blank.w.__kjbEcom.status());
  const vi = blank.events('view_item')[0];
  check('view_item through the template uses the default brand and category', !!vi && vi.ecommerce.items[0].item_brand === 'Demo Academy' &&
    vi.ecommerce.items[0].item_category === 'Kajabi Offer', vi);

  const fields = { userData: 'hashed', trackOfferLinks: false, healthEvents: false, brand: 'Brand X', category: 'Courses', maxListItems: '3',
    pendingTtlMin: '30', serverUrl: '', ga4MeasurementId: '', debug: false, scriptUrl: DEFAULT_URL };
  const a = viaTemplate(fields, { path: '/offers/demoOffer1/checkout', config: { userData: 'plain', brand: 'Old' } });
  await sleep(40);
  const st = a.w.__kjbEcom.status();
  const v2 = a.events('view_item')[0];
  check('template fields reach the tracker and replace an older preset config', st.config.userData === 'hashed' && st.config.trackOfferLinks === false &&
    st.config.healthEvents === false && !!v2 && v2.ecommerce.items[0].item_brand === 'Brand X' && v2.ecommerce.items[0].item_category === 'Courses' &&
    a.w.KJB_ECOM_CONFIG.maxListItems === 3 && a.w.KJB_ECOM_CONFIG.pendingTtlMin === 30, { st, v2, cfg: a.w.KJB_ECOM_CONFIG });

  const bad = viaTemplate({ maxListItems: 'abc', pendingTtlMin: '-5', userData: 'something', scriptUrl: '' }, { path: '/' });
  check('bad numbers and unknown customer data values fall back to safe defaults', bad.w.KJB_ECOM_CONFIG.maxListItems === 12 &&
    bad.w.KJB_ECOM_CONFIG.pendingTtlMin === 120 && bad.w.KJB_ECOM_CONFIG.userData === 'off', bad.w.KJB_ECOM_CONFIG);

  const b = viaTemplate(Object.assign({}, fields, { userData: 'plain' }), { path: '/offers/demoOffer1/checkout', statuses: { oc_test_1: 'succeeded' } });
  await sleep(40);
  await b.fetchApi('POST', '/api/offers/demoOffer1/checkout', { member: { name: 'Jane Doe', email: 'jane@example.com' } });
  await sleep(40);
  await b.fetchApi('GET', '/api/order_checkout/oc_test_1/status');
  await sleep(1600);
  const pu = b.events('purchase')[0];
  check('a full checkout through the template ends in one purchase with plain user_data', b.events('purchase').length === 1 && !!pu &&
    pu.ecommerce.transaction_id === 'oc_test_1' && pu.ecommerce.value === 49 && pu.user_data && pu.user_data.email === 'jane@example.com', pu);
  check('only Kajabi API calls were made', b.requests.every((r) => / \/api\/(offers|order_checkout)\//.test(r)) && b.sent.length === 0, { r: b.requests, s: b.sent });

  done();
})().catch((e) => { console.error(e); process.exit(2); });
