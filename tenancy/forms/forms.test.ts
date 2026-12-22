import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { NextRequest } from 'next/server';

import { layerToHtml } from '@/lib/page-fetcher';
import { isSameOriginRequest } from '@/lib/request-utils';
import type { Layer } from '@/types';

import { getPlatformMailer, notificationChoice, ownerEmails } from './notify';
import { formRuntimeScript, resolveAppOrigin, withFormRuntime } from './runtime';
import { parseSiteOrigin, siteOfOrigin } from './site-origin';
import { parseSiteFormBody, screeningHeaders } from './submission';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const AGENCY = 'cccccccc-0000-4000-8000-000000000003';

/** Just enough of a Supabase client: rows filtered by eq(), one row back. */
function fakeClient(tables: Record<string, Array<Record<string, unknown>>>) {
  return {
    from(table: string) {
      let rows = tables[table] ?? [];
      const q = {
        select: () => q,
        eq: (col: string, value: unknown) => { rows = rows.filter((r) => r[col] === value); return q; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      };
      return q;
    },
  } as never;
}

describe('site of a form message', () => {
  const client = fakeClient({
    tenants: [
      { id: A, slug: 'berc', status: 'active' },
      { id: B, slug: 'paused', status: 'suspended' },
    ],
    yelly_domains: [
      { hostname: 'www.kovacs.hu', tenant_id: A, status: 'active' },
      { hostname: 'www.pending.hu', tenant_id: A, status: 'pending' },
      { hostname: 'www.paused.hu', tenant_id: B, status: 'active' },
    ],
  });
  const site = async (origin: string | null) => (await siteOfOrigin(client, origin, 'yelly.hu'))?.tenantId ?? null;

  it('finds the site by its free address or connected domain', async () => {
    assert.equal(await site('https://berc.yelly.hu'), A);
    assert.equal(await site('https://www.kovacs.hu'), A);
  });

  it('refuses unknown, unverified, suspended and forged-looking origins', async () => {
    for (const origin of [
      null, 'null', '', 'https://other.hu', 'https://www.pending.hu', 'https://www.paused.hu',
      'https://paused.yelly.hu', 'https://yelly.hu', 'https://a.berc.yelly.hu', 'http://berc.yelly.hu',
      'https://berc.yelly.hu:8443', 'https://berc.yelly.hu.evil.com', 'https://evilyelly.hu',
    ]) assert.equal(await site(origin), null, String(origin));
  });

  it('works without a sites domain configured', () => {
    assert.deepEqual(parseSiteOrigin('https://berc.yelly.hu', ''), {
      kind: 'domain', hostname: 'berc.yelly.hu', host: 'berc.yelly.hu',
    });
  });

  it('passes upstream’s same-origin check only as the matched site', () => {
    const headers = new Headers({ origin: 'https://berc.yelly.hu', host: 'www.yelly.hu', 'x-forwarded-for': '1.2.3.4' });
    assert.equal(isSameOriginRequest(headers), false);
    const screened = screeningHeaders(headers, 'berc.yelly.hu');
    assert.equal(isSameOriginRequest(screened), true);
    assert.equal(screened.get('x-forwarded-for'), '1.2.3.4');
  });
});

describe('form message body', () => {
  it('reads what the form script sends', () => {
    const body = parseSiteFormBody(JSON.stringify({
      form_id: 'contact', page_id: 'p', layer_id: 'l', page_url: 'https://berc.yelly.hu/', payload: { name: 'Éva', topics: ['a', 'b'] },
    }));
    assert.deepEqual(body, {
      formId: 'contact', pageId: 'p', layerId: 'l', pageUrl: 'https://berc.yelly.hu/', payload: { name: 'Éva', topics: ['a', 'b'] },
    });
  });

  it('refuses anything else', () => {
    for (const raw of ['', 'x', 'null', '[]', '{}', '{"form_id":"a"}', '{"form_id":"a","payload":[]}',
      '{"form_id":"a","payload":{"x":{"y":1}}}', '{"form_id":1,"payload":{}}']) {
      assert.equal(parseSiteFormBody(raw), null, raw);
    }
  });
});

describe('published form pages', () => {
  const form = (settings: Layer['settings']) => ({
    id: 'lyr-form', name: 'form', classes: [], settings, children: [],
  }) as unknown as Layer;
  const render = (layer: Layer, isStaticExport = true) => layerToHtml(
    layer, undefined, [], [], {}, null, undefined, {}, undefined, undefined, {}, undefined, [], undefined, false,
    { isStaticExport, currentPageId: 'page-1' },
  );
  const configOf = (html: string) => JSON.parse(
    /data-yelly-form="([^"]*)"/.exec(html)![1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'),
  );

  it('marks forms in static exports only', () => {
    assert.deepEqual(configOf(render(form({ id: 'contact' }))), { id: 'contact', page: 'page-1' });
    assert.equal(render(form({ id: 'contact' }), false).includes('data-yelly-form'), false);
  });

  it('carries the redirect and never the notification address', () => {
    const html = render(form({
      id: 'contact',
      form: {
        success_action: 'redirect',
        redirect_url: { type: 'url', url: { type: 'dynamic_text', data: { content: 'https://x.hu/koszonjuk' } } },
        email_notification: { enabled: true, to: 'secret@owner.hu' },
      },
    } as Layer['settings']));
    assert.equal(configOf(html).redirect, 'https://x.hu/koszonjuk');
    assert.equal(html.includes('secret@owner.hu'), false);
  });

  it('marks the form’s own alerts, hidden until needed', () => {
    const alert = { id: 'ok', name: 'div', classes: [], alertType: 'success', hiddenGenerated: true, children: [] };
    const html = render({ ...form({ id: 'contact' }), children: [alert] } as unknown as Layer);
    assert.match(html, /data-layer-id="ok"[^>]*data-alert-type="success"/);
    assert.match(html, /data-layer-id="ok"[^>]*display:\s*none/);
  });

  it('names fields that have no name, and keeps the ones that do', () => {
    const field = (id: string, attributes: object, settings: object) =>
      ({ id, name: 'input', classes: [], attributes, settings }) as unknown as Layer;
    const html = render({ ...form({ id: 'contact' }), children: [
      field('i1', { type: 'checkbox' }, { id: 'terms' }), field('i2', { name: 'email' }, { id: 'x' }), field('i3', {}, {}),
    ] } as unknown as Layer);
    assert.deepEqual([...html.matchAll(/ name="([^"]*)"/g)].map((m) => m[1]), ['terms', 'email', 'i3']);
  });

  it('adds the script once, only to pages with a form', () => {
    const page = (body: string) => ({ key: 'index.html', body, contentType: 'text/html' });
    const [withForm, without, css] = withFormRuntime([
      page('<html><body><form data-yelly-form="{}"></form></body></html>'),
      page('<html><body>hi</body></html>'),
      { key: 'a.css', body: 'data-yelly-form="', contentType: 'text/css' },
    ], 'https://www.yelly.hu');
    assert.equal(String(withForm.body).split('<script>').length, 2);
    assert.match(String(withForm.body), /"https:\/\/www\.yelly\.hu\/ycode\/api\/site-forms"[^]*<\/script>\n<\/body><\/html>$/);
    assert.equal(without.body, '<html><body>hi</body></html>');
    assert.equal(css.body, 'data-yelly-form="');
  });

  it('is valid JavaScript with nothing left to fill in', () => {
    const script = formRuntimeScript('https://www.yelly.hu');
    assert.doesNotThrow(() => new Function(script));
    assert.equal(/__[A-Z]+__/.test(script), false);
    assert.equal(script.includes('</'), false);
  });

  it('knows the builder address', () => {
    assert.equal(resolveAppOrigin('www.yelly.hu', {}), 'https://www.yelly.hu');
    assert.equal(resolveAppOrigin('x-git-y.vercel.app', { VERCEL_PROJECT_PRODUCTION_URL: 'www.yelly.hu' }), 'https://www.yelly.hu');
    assert.equal(resolveAppOrigin('www.yelly.hu', { YELLY_APP_URL: 'app.yelly.hu/' }), 'https://app.yelly.hu');
    assert.equal(resolveAppOrigin('localhost:3002', {}), 'http://localhost:3002');
    assert.equal(resolveAppOrigin(null, {}), null);
    assert.equal(resolveAppOrigin('evil"<script>', {}), null);
  });
});

describe('who gets the email', () => {
  const tree = (email_notification?: unknown): Layer[][] => [[
    { id: 'f1', name: 'form', classes: [], settings: { id: 'contact', form: { email_notification } } } as unknown as Layer,
  ]];

  it('uses the form’s address, nothing when switched off, the owner otherwise', () => {
    assert.deepEqual(notificationChoice(tree({ enabled: true, to: 'a@x.hu' }), [], 'contact', 'f1'), { to: 'a@x.hu' });
    assert.equal(notificationChoice(tree({ enabled: false, to: 'a@x.hu' }), [], 'contact', 'f1'), 'off');
    assert.equal(notificationChoice(tree({ enabled: true, to: '' }), [], 'contact', 'f1'), 'default');
    assert.equal(notificationChoice(tree({ enabled: false, to: '' }), [], 'contact', 'f1'), 'default');
    assert.equal(notificationChoice(tree(), [], 'contact', 'f1'), 'default');
  });

  it('finds owners of this site only, then the agency’s', () => {
    const users = [
      { email: 'owner@x.hu', app_metadata: { sites: { [A]: 'owner' } } },
      { email: 'designer@x.hu', app_metadata: { sites: { [A]: 'designer', [B]: 'designer' } } },
      { email: 'boss@agency.hu', app_metadata: { agency_id: AGENCY, agency_role: 'owner' } },
      { email: 'staff@agency.hu', app_metadata: { agency_id: AGENCY, agency_role: 'member' } },
    ];
    assert.deepEqual(ownerEmails(users, A, AGENCY), ['owner@x.hu']);
    assert.deepEqual(ownerEmails(users, B, AGENCY), ['boss@agency.hu']);
    assert.deepEqual(ownerEmails(users, B, null), []);
  });

  it('has a Yelly sender only when fully set up', () => {
    const env = { YELLY_SMTP_HOST: 'smtp.x', YELLY_SMTP_USER: 'u', YELLY_SMTP_PASSWORD: 'p', YELLY_MAIL_FROM: 'Yelly <hello@yelly.hu>' };
    assert.equal(getPlatformMailer(env)?.port, 465);
    assert.equal(getPlatformMailer({ ...env, YELLY_MAIL_FROM: '' }), null);
  });
});

describe('the endpoint', () => {
  it('refuses a request without a known site and never opens CORS for it', async () => {
    const { POST } = await import('../../app/(builder)/ycode/api/site-forms/route');
    const res = await POST(new NextRequest('https://www.yelly.hu/ycode/api/site-forms', { method: 'POST', body: '{}' }));
    assert.ok([403, 503].includes(res.status));
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });
});
