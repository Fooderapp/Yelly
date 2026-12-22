/**
 * Emails a site's owner about a new form message.
 *
 * Where it goes: the address set on the form; if none was set, the site's
 * owners. A form whose notification was switched off sends nothing.
 * How it is sent: the site's own SMTP settings when they exist, otherwise
 * Yelly's sender (YELLY_SMTP_*), so owners need no setup.
 */

import nodemailer from 'nodemailer';

import { findFormEmailNotification, getFormSubmissionId, type FormEmailNotification } from '@/lib/form-notification-utils';
import { getAllComponents } from '@/lib/repositories/componentRepository';
import { getAllPageLayerTrees, getPublishedLayers } from '@/lib/repositories/pageLayersRepository';
import { getSettingByKey } from '@/lib/repositories/settingsRepository';
import {
  extractReplyToEmail, generateEmailHtml, generateEmailText, sendFormSubmissionEmail,
  type EmailSettings, type FormSubmissionEmailData,
} from '@/lib/services/emailService';
import { isValidUUID } from '@/lib/utils';
import type { Component, Layer } from '@/types';

import { siteRoles, type Meta } from '../memberships';
import { getPlatformSupabaseAdmin } from '../supabase-server';

export interface PlatformMailer {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
}

/** Yelly's own sender, or null when it is not set up. */
export function getPlatformMailer(env: Record<string, string | undefined> = process.env): PlatformMailer | null {
  const mailer = {
    host: env.YELLY_SMTP_HOST?.trim() ?? '',
    port: Number(env.YELLY_SMTP_PORT?.trim() || 465),
    user: env.YELLY_SMTP_USER?.trim() ?? '',
    password: env.YELLY_SMTP_PASSWORD?.trim() ?? '',
    from: env.YELLY_MAIL_FROM?.trim() ?? '',
  };
  return mailer.host && mailer.user && mailer.password && mailer.from && Number.isInteger(mailer.port) ? mailer : null;
}

function* formLayers(layers: Layer[]): Generator<Layer> {
  for (const layer of layers) {
    if (layer.name === 'form' || layer.settings?.tag === 'form') yield layer;
    if (layer.children) yield* formLayers(layer.children);
  }
}

/**
 * What the form says about notifications: an address, 'off' when someone
 * switched it off, or 'default' when it was never set up.
 */
export function notificationChoice(
  pageTrees: Layer[][], components: Component[], formId: string, layerId?: string,
): FormEmailNotification | 'off' | 'default' {
  const found = findFormEmailNotification(pageTrees, components, formId, layerId);
  if (found) return found;

  const trees = [
    ...pageTrees,
    ...components.flatMap((c) => (c.variants?.length ? c.variants.map((v) => v.layers ?? []) : [c.layers ?? []])),
  ];
  const forms = trees.flatMap((layers) => [...formLayers(layers)]);
  const byLayer = layerId ? forms.filter((f) => layerId === f.id || layerId.endsWith(`-${f.id}`)) : [];
  const matches = byLayer.length ? byLayer : forms.filter((f) => getFormSubmissionId(f.settings?.id) === formId);
  // Clearing the address in the editor also stores enabled: false, and there
  // an empty address means "the owner". Off = switched off with an address set.
  return matches.some((f) => {
    const n = f.settings?.form?.email_notification;
    return n?.enabled === false && !!n.to?.trim();
  }) ? 'off' : 'default';
}

/** Emails of the people who own the site; for an agency's site without one, the agency's owners. */
export function ownerEmails(
  users: Array<{ email?: string; app_metadata?: Meta }>, tenantId: string, agencyId: string | null,
): string[] {
  const emails = (match: (meta: Meta | undefined) => boolean) =>
    users.filter((u) => u.email && match(u.app_metadata)).map((u) => u.email as string);
  const owners = emails((meta) => siteRoles(meta)[tenantId] === 'owner');
  if (owners.length || !agencyId) return owners;
  return emails((meta) => meta?.agency_id === agencyId && meta?.agency_role === 'owner');
}

async function siteOwnerEmails(tenantId: string): Promise<string[]> {
  const client = await getPlatformSupabaseAdmin();
  if (!client) return [];
  const { data: tenant } = await client.from('tenants').select('agency_id').eq('id', tenantId).maybeSingle();
  const users: Array<{ email?: string; app_metadata?: Meta }> = [];
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`Owner lookup failed: ${error.message}`);
    users.push(...data.users);
    if (data.users.length < 1000) break;
  }
  return ownerEmails(users, tenantId, tenant?.agency_id ?? null);
}

export interface FormMessage extends FormSubmissionEmailData {
  tenantId: string;
  siteHost: string;
  pageId?: string;
  layerId?: string;
  /** False once the site has used up its daily emails through Yelly's sender. */
  platformAllowed: boolean;
}

/** Runs inside the site's tenant context. Returns how the email went out, for the log. */
export async function notifyOwner(message: FormMessage): Promise<'site' | 'yelly' | 'off' | 'no-recipient' | 'no-sender' | 'limit'> {
  const pageLayers = message.pageId && isValidUUID(message.pageId) ? await getPublishedLayers(message.pageId) : null;
  const [pageTrees, components] = await Promise.all([
    pageLayers ? [pageLayers.layers || []] : getAllPageLayerTrees(true),
    getAllComponents(true),
  ]);
  const choice = notificationChoice(pageTrees, components, message.formId, message.layerId);
  if (choice === 'off') return 'off';

  const to = choice === 'default' ? (await siteOwnerEmails(message.tenantId)).join(', ') : choice.to;
  if (!to) return 'no-recipient';
  const subject = (choice !== 'default' && choice.subject) || `Új üzenet: ${message.siteHost}`;
  const data: FormSubmissionEmailData = { ...message, replyTo: extractReplyToEmail(message.payload) };

  const own = await getSettingByKey('email') as EmailSettings | null;
  if (own?.enabled && await sendFormSubmissionEmail(to, subject, data)) return 'site';

  const mailer = getPlatformMailer();
  if (!mailer) return 'no-sender';
  if (!message.platformAllowed) return 'limit';
  await nodemailer.createTransport({
    host: mailer.host,
    port: mailer.port,
    secure: mailer.port === 465,
    auth: { user: mailer.user, pass: mailer.password },
  }).sendMail({
    from: mailer.from, to, subject, replyTo: data.replyTo,
    text: generateEmailText(data), html: generateEmailHtml(data),
  });
  return 'yelly';
}
