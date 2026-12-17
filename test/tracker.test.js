// Tracker tests in jsdom with Kajabi's checkout API faked. Run: npm test
// All names, emails and orders here are invented test data.
'use strict';
const crypto = require('crypto');
const { sleep, openPage, check, done } = require('./harness');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const BODY = {
  member: { name: 'Jane Doe', email: 'Jane.Doe@Example.com', phone_number: '(217) 555-0100' },
  extra_contact_information: { address_line_1: '1 Example St', address_city: 'Springfield', address_state: 'IL', address_zip: '62701-1234', address_country: 'US' },
  coupon_code: 'SAVE10', selected_order_bumps: [501]
};

// Runs a checkout up to a succeeded status. leave: buyer navigates away right after.
async function checkout(config, opts) {
  opts = opts || {};
  const p = openPage({ path: '/offers/' + (opts.token || 'demoOffer1') + '/checkout', config, statuses: { oc_test_1: 'succeeded' } });
  p.load();
  await sleep(30);
  if (opts.coupon !== false) await p.xhr('GET', '/api/offers/' + (opts.token || 'demoOffer1') + '/checkout/coupon/SAVE10');
  await sleep(20);
  await p.fetchApi('POST', '/api/offers/' + (opts.token || 'demoOffer1') + '/checkout', opts.body || BODY);
  await sleep(60);
  await p.fetchApi('GET', '/api/order_checkout/oc_test_1/status');
  await sleep(30);
  if (opts.leave !== false) p.leave();
  return p;
}

(async () => {
  // --- checkout page events -------------------------------------------------
  {
    const p = await checkout({}, { leave: true });
    const vi = p.events('view_item')[0], bc = p.events('begin_checkout')[0];
    check('view_item on the checkout page with price, brand and category', !!vi && vi.ecommerce.value === 49 && vi.ecommerce.currency === 'USD' &&
      vi.ecommerce.items[0].item_id === 'demoOffer1' && vi.ecommerce.items[0].item_name === 'Demo Course' &&
      vi.ecommerce.items[0].item_brand === 'Demo Academy' && vi.ecommerce.items[0].item_category === 'Kajabi Offer' &&
      vi.ecommerce.items[0].kajabi_offer_id === '101', vi);
    check('begin_checkout on load of a dedicated checkout page', p.events('begin_checkout').length === 1 && bc.ecommerce.value === 49, bc);
    const ac = p.events('apply_coupon')[0];
    check('apply_coupon with the due-now value and code', !!ac && ac.ecommerce.value === 39 && ac.ecommerce.coupon === 'SAVE10' &&
      ac.ecommerce.items[0].discount === 10, ac);
    const api = p.events('add_payment_info')[0];
    check('add_payment_info includes the coupon and the selected order bump', !!api && api.ecommerce.value === 54 && api.ecommerce.payment_type === 'card' &&
      api.ecommerce.items.length === 2 && api.ecommerce.items[1].item_variant === 'order_bump' && api.ecommerce.items[1].price === 15, api);
    check('each event is preceded by an ecommerce reset', p.w.dataLayer.filter((e) => e.ecommerce === null).length === p.w.dataLayer.filter((e) => e.event && e.ecommerce).length);
    const pend = JSON.parse(p.w.localStorage.getItem('kjb_ecom_pending') || '{}');
    check('the order is kept as pending and marked succeeded', !!pend.oc_test_1 && pend.oc_test_1.status === 'succeeded');
    check('no customer data in localStorage', !JSON.stringify(p.storage().local).toLowerCase().includes('jane'));
    await sleep(1600);
    check('no purchase on a page the buyer has left', p.events('purchase').length === 0);

    const next = openPage({ path: '/library', storage: p.storage(), statuses: { oc_test_1: 'succeeded' } });
    next.load();
    await sleep(50);
    const pu = next.events('purchase');
    check('purchase fires on the next page with transaction_id and event_id', pu.length === 1 && pu[0].ecommerce.transaction_id === 'oc_test_1' &&
      pu[0].event_id === 'oc_test_1' && pu[0].ecommerce.value === 54 && pu[0].ecommerce.coupon === 'SAVE10', pu[0]);
    check('purchase has no customer data when userData is off (default)', pu.length === 1 && !pu[0].user_data && !pu[0].meta_user_data, pu[0]);
    const again = openPage({ path: '/library', storage: next.storage(), statuses: { oc_test_1: 'succeeded' } });
    again.load();
    await sleep(50);
    check('purchase is not sent twice on later pages', again.events('purchase').length === 0);
  }

  // --- buyer stays on the page ------------------------------------------------
  {
    const p = await checkout({}, { leave: false });
    await sleep(1600);
    check('purchase fires on the checkout page if the buyer is still there after 1.5s', p.events('purchase').length === 1);
    const next = openPage({ path: '/library', storage: p.storage() });
    next.load();
    await sleep(50);
    check('and is not repeated on the next page', next.events('purchase').length === 0);
  }

  // --- customer data modes ---------------------------------------------------------
  {
    const p = await checkout({ userData: 'plain' });
    const next = openPage({ path: '/library', storage: p.storage(), config: { userData: 'plain' } });
    next.load();
    await sleep(80);
    const pu = next.events('purchase')[0];
    const ud = pu && pu.user_data;
    check('plain: normalised user_data for Enhanced Conversions', !!ud && ud.email === 'jane.doe@example.com' && ud.phone_number === '+12175550100' &&
      ud.address.first_name === 'jane' && ud.address.postal_code === '62701' && ud.address.country === 'us', pu);
    check('plain: meta_user_data for Advanced Matching', !!pu && !!pu.meta_user_data && pu.meta_user_data.em === 'jane.doe@example.com' && pu.meta_user_data.ph === '12175550100', pu);
    check('customer data is cleared from sessionStorage once used', !Object.keys(next.storage().session).some((k) => k.indexOf('kjb_ecom_ud_') === 0));
  }
  {
    const p = await checkout({ userData: 'hashed' });
    const next = openPage({ path: '/library', storage: p.storage(), config: { userData: 'hashed' } });
    next.load();
    await sleep(120);
    const pu = next.events('purchase')[0];
    check('hashed: Google sha256_* keys with SHA-256 values', !!pu && !!pu.user_data && pu.user_data.sha256_email_address === sha('jane.doe@example.com') &&
      pu.user_data.sha256_phone_number === sha('+12175550100') && pu.user_data.address.sha256_first_name === sha('jane') &&
      pu.user_data.address.postal_code === '62701', pu);
    check('hashed: no readable email or phone in the dataLayer', !!pu && !JSON.stringify(next.w.dataLayer).includes('jane.doe') &&
      !JSON.stringify(next.w.dataLayer).includes('5550100'));
  }
  {
    const p = await checkout({ userData: 'off' });
    check('off: no customer data kept in the tab', !JSON.stringify(p.storage()).toLowerCase().includes('jane'));
  }

  // --- free offers and payment plans ------------------------------------------
  {
    const p = await checkout({}, { token: 'freeOffer1', coupon: false, body: { member: { name: 'Jane Doe', email: 'jane@example.com' } } });
    const api = p.events('add_payment_info')[0];
    check('free offer: value 0 and payment_type free', !!api && api.ecommerce.value === 0 && api.ecommerce.payment_type === 'free', api);
  }

  // --- offer links ------------------------------------------------------------------
  {
    const html = '<!doctype html><html><head><title>Demo Store</title></head><body>' +
      '<a id="a1" href="/offers/demoOffer1">Course</a><a href="/offers/demoOffer2/checkout">Coaching</a><a href="/offers/demoOffer1">Again</a></body></html>';
    const p = openPage({ path: '/store', html });
    p.load();
    await sleep(40);
    const vil = p.events('view_item_list')[0];
    check('view_item_list lists each linked offer once, in page order', !!vil && vil.ecommerce.items.length === 2 &&
      vil.ecommerce.items[0].item_id === 'demoOffer1' && vil.ecommerce.items[1].index === 1 && vil.ecommerce.item_list_name === 'Demo Store', vil);
    p.w.document.addEventListener('click', (e) => e.preventDefault());
    p.w.document.getElementById('a1').dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true }));
    await sleep(20);
    const si = p.events('select_item')[0];
    check('select_item on an offer link click', !!si && si.ecommerce.items[0].item_id === 'demoOffer1' && si.ecommerce.value === 49, si);
    const next = openPage({ path: '/offers/demoOffer1/checkout', storage: p.storage() });
    next.load();
    await sleep(40);
    const vi = next.events('view_item')[0];
    check('the checkout keeps the list it came from', !!vi && vi.ecommerce.items[0].item_list_name === 'Demo Store' && vi.ecommerce.items[0].index === 0, vi);

    const off = openPage({ path: '/store', html, config: { trackOfferLinks: false } });
    off.load();
    await sleep(40);
    check('trackOfferLinks false: no list events and no offer requests', off.events('view_item_list').length === 0 && off.requests.length === 0, off.requests);
    const few = openPage({ path: '/store', html, config: { maxListItems: 1 } });
    few.load();
    await sleep(40);
    check('maxListItems limits the offers fetched', few.requests.length === 1 && few.events('view_item_list')[0].ecommerce.items.length === 1, few.requests);
  }

  // --- embedded checkout on a sales page --------------------------------------------
  {
    const html = '<!doctype html><html><head><title>Sales</title></head><body>' +
      '<div id="emb" data-pages-embedded-checkout-react-mounter-props-value=\'{"offer":"demoOffer2"}\'><input id="in"></div></body></html>';
    const p = openPage({ path: '/sales', html, config: { trackOfferLinks: false } });
    p.load();
    await sleep(40);
    check('embedded checkout: view_item on load, no begin_checkout yet', p.events('view_item').length === 1 && p.events('begin_checkout').length === 0);
    p.w.document.getElementById('in').dispatchEvent(new p.w.MouseEvent('click', { bubbles: true }));
    await sleep(20);
    check('embedded checkout: begin_checkout on first interaction', p.events('begin_checkout').length === 1 && p.events('begin_checkout')[0].ecommerce.value === 199);
  }

  // --- config, guard, health, recovery --------------------------------------------------
  {
    const p = openPage({ path: '/offers/demoOffer1/checkout', config: { brand: 'Brand X', category: 'Courses', notAnOption: 1, userData: 'plain' } });
    p.load();
    p.load();
    await sleep(40);
    const vi = p.events('view_item');
    check('a preset KJB_ECOM_CONFIG is respected', vi.length >= 1 && vi[0].ecommerce.items[0].item_brand === 'Brand X' &&
      vi[0].ecommerce.items[0].item_category === 'Courses' && p.w.__kjbEcom.status().config.userData === 'plain', vi[0]);
    check('loading the tracker twice runs it once', vi.length === 1 && p.events('begin_checkout').length === 1);
    check('the tracker never writes KJB_ECOM_CONFIG', p.w.KJB_ECOM_CONFIG.notAnOption === 1 && Object.keys(p.w.KJB_ECOM_CONFIG).length === 4);
    check('status() reports the version', p.w.__kjbEcom.status().version === '1.3.0' && p.w.__kjbEcom.status().checkoutPage === true);
  }
  {
    const down = (m, u) => (/\/api\/offers\//.test(u) ? { status: 500, body: {} } : null);
    const p = openPage({ path: '/offers/demoOffer1/checkout', override: down });
    p.load();
    await sleep(40);
    const err = p.events('kajabi_ecom_error');
    check('health event when the offer API fails', err.length === 1 && err[0].error_type === 'offer_api_failed' && err[0].kajabi_ecom_version === '1.3.0', err);
    const q = openPage({ path: '/offers/demoOffer1/checkout', override: down, config: { healthEvents: false } });
    q.load();
    await sleep(40);
    check('healthEvents false: no health events', q.events('kajabi_ecom_error').length === 0);
  }
  {
    const rec = (ts, status) => ({ id: 'x', token: 'demoOffer1', ecom: { currency: 'USD', value: 49, items: [] }, ts, status });
    const old = Date.now() - 3 * 3600 * 1000;
    const storage = { local: { kjb_ecom_pending: JSON.stringify({ oc_old: Object.assign(rec(old, 'succeeded'), { id: 'oc_old' }),
      oc_fail: Object.assign(rec(Date.now(), 'pending'), { id: 'oc_fail' }), oc_ok: Object.assign(rec(Date.now(), 'pending'), { id: 'oc_ok' }) }) } };
    const p = openPage({ path: '/library', storage, statuses: { oc_fail: 'failed', oc_ok: 'succeeded' } });
    p.load();
    await sleep(60);
    const pu = p.events('purchase');
    check('recovery: a confirmed pending order fires, failed and expired ones are dropped', pu.length === 1 && pu[0].ecommerce.transaction_id === 'oc_ok' &&
      Object.keys(JSON.parse(p.w.localStorage.getItem('kjb_ecom_pending'))).length === 0, pu);
  }

  done();
})().catch((e) => { console.error(e); process.exit(2); });
