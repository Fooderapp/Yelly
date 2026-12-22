/**
 * Forms on published sites, visitor side.
 *
 * Published pages are static HTML without React, so publishing adds this small
 * script to every page that has a form. It does what upstream's
 * LayerRendererPublic does on submit: collects the fields, sends them to the
 * builder's /ycode/api/site-forms, then shows the form's own success or error
 * alert, or follows its redirect.
 *
 * Forms carry `data-yelly-form` (written by layerToHtml in static exports):
 * {"id", "page", "password"?, "redirect"?}.
 */

import type { OutputFile } from '@/lib/apps/static-export/writers/types';
import { HONEYPOT_FIELD_NAME } from '@/lib/form-spam-settings';

export const SITE_FORMS_PATH = '/ycode/api/site-forms';

const FORM_MARK = 'data-yelly-form="';

/** Plain browser JavaScript: no build step touches it. */
const RUNTIME = `(function () {
  var ENDPOINT = __ENDPOINT__, HONEYPOT = __HONEYPOT__;
  var hu = /^hu/i.test(document.documentElement.lang || '');
  var TEXT = hu
    ? { success: 'Köszönjük, az üzenetet megkaptuk.', error: 'Az üzenetet nem sikerült elküldeni. Próbáld újra később.' }
    : { success: 'Thank you, we received your message.', error: 'Your message could not be sent. Please try again later.' };

  function setup(form) {
    var config = {};
    try { config = JSON.parse(form.getAttribute('data-yelly-form')) || {}; } catch (e) {}

    form.querySelectorAll('input, textarea, select').forEach(function (field) {
      if (!field.name) field.name = field.id || field.getAttribute('data-layer-id') || '';
      if ((field.type === 'checkbox' || field.type === 'radio') && !field.hasAttribute('value')) field.value = 'true';
    });
    form.querySelectorAll('button').forEach(function (button) {
      var type = button.getAttribute('type');
      if ((!type || type === 'button') && !button.closest('[data-slider-id]')) button.type = 'submit';
    });

    if (!config.password) {
      var trap = document.createElement('div');
      trap.setAttribute('aria-hidden', 'true');
      trap.style.cssText = 'position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden';
      var label = document.createElement('label');
      label.textContent = 'Leave this field empty';
      var input = document.createElement('input');
      input.type = 'text'; input.name = HONEYPOT; input.tabIndex = -1; input.autocomplete = 'off';
      label.appendChild(input); trap.appendChild(label); form.insertBefore(trap, form.firstChild);
    }

    function alertOf(kind) { return form.querySelector('[data-alert-type="' + kind + '"]'); }
    function show(kind) {
      ['success', 'error'].forEach(function (k) { var el = alertOf(k); if (el) el.style.display = 'none'; });
      var note = form.querySelector('[data-yelly-form-note]');
      if (note) note.remove();
      if (!kind) return;
      var el = alertOf(kind);
      if (!el) {
        el = document.createElement('p');
        el.setAttribute('data-yelly-form-note', '');
        el.textContent = TEXT[kind];
        form.appendChild(el);
      }
      el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
      el.style.display = '';
    }

    function collect() {
      var payload = {};
      new FormData(form).forEach(function (value, key) {
        if (typeof value !== 'string') value = value.name || '';
        if (!Object.prototype.hasOwnProperty.call(payload, key)) payload[key] = value;
        else if (Array.isArray(payload[key])) payload[key].push(value);
        else payload[key] = [payload[key], value];
      });
      form.querySelectorAll('select[name]').forEach(function (select) {
        if (select.multiple) return;
        var option = select.options[select.selectedIndex];
        if (option && option.value && option.text) payload[select.name] = option.text;
      });
      form.querySelectorAll('input[type="checkbox"]:checked, input[type="radio"]:checked').forEach(function (box) {
        var parent = box.closest('label') || box.parentElement;
        if (!box.name || !parent) return;
        var text = Array.prototype.filter.call(parent.children, function (n) { return n.tagName !== 'INPUT'; })
          .map(function (n) { return (n.textContent || '').trim(); }).filter(Boolean).join(' ');
        if (!text) return;
        var current = payload[box.name];
        if (Array.isArray(current)) { var i = current.indexOf(box.value); if (i >= 0) current[i] = text; }
        else if (current === box.value) payload[box.name] = text;
      });
      form.querySelectorAll('input[type="checkbox"][name]').forEach(function (box) {
        if (box.name && !Object.prototype.hasOwnProperty.call(payload, box.name)) payload[box.name] = 'false';
      });
      return payload;
    }

    var sending = false;
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      // Password-protected pages need a server and are not part of static sites.
      if (config.password) { show('error'); return; }
      if (sending) return;
      sending = true;
      show(null);
      form.setAttribute('aria-busy', 'true');
      // text/plain keeps this a "simple" request, so no CORS preflight.
      fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        credentials: 'omit',
        body: JSON.stringify({
          form_id: config.id,
          page_id: config.page,
          layer_id: form.getAttribute('data-layer-id') || undefined,
          page_url: location.href,
          payload: collect()
        })
      }).then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        form.reset();
        if (config.redirect) location.href = config.redirect;
        else show('success');
      }).catch(function () {
        show('error');
      }).then(function () {
        sending = false;
        form.removeAttribute('aria-busy');
      });
    });
  }

  document.querySelectorAll('form[data-yelly-form]').forEach(setup);
})();`;

export function formRuntimeScript(appOrigin: string): string {
  const literal = (value: string) => JSON.stringify(value).replace(/</g, '\\u003c');
  // Replacer functions: a "$" in the value must not be read as a pattern.
  return RUNTIME
    .replace('__ENDPOINT__', () => literal(`${appOrigin}${SITE_FORMS_PATH}`))
    .replace('__HONEYPOT__', () => literal(HONEYPOT_FIELD_NAME));
}

/** Add the form script to every exported page that contains a form. */
export function withFormRuntime(files: OutputFile[], appOrigin: string): OutputFile[] {
  const tag = `<script>${formRuntimeScript(appOrigin)}</script>\n`;
  return files.map((file) => {
    if (typeof file.body !== 'string' || !file.key.endsWith('.html') || !file.body.includes(FORM_MARK)) return file;
    const end = file.body.lastIndexOf('</body>');
    const body = end < 0 ? file.body + tag : file.body.slice(0, end) + tag + file.body.slice(end);
    return { ...file, body };
  });
}

/**
 * The builder's own address, which published pages send their forms to.
 * YELLY_APP_URL wins; otherwise the address Publish was pressed on, except
 * Vercel's preview addresses; then the project's production domain.
 */
export function resolveAppOrigin(
  requestHost: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const explicit = env.YELLY_APP_URL?.trim();
  if (explicit) {
    try {
      return new URL(/^https?:\/\//i.test(explicit) ? explicit : `https://${explicit}`).origin;
    } catch {
      console.warn('[yelly forms] YELLY_APP_URL is not a valid address');
    }
  }
  const host = requestHost?.split(',')[0].trim().toLowerCase();
  if (host && /^[a-z0-9.-]+(:\d+)?$/.test(host) && !host.endsWith('.vercel.app')) {
    return `${/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? 'http' : 'https'}://${host}`;
  }
  const production = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  return production ? `https://${production}` : null;
}
