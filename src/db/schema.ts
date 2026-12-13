import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Category } from '@/src/domain/categories';
import type { ConvDraft } from '@/src/domain/conversation';
import type { Extraction } from '@/src/llm/schema';

// Columnas enumeradas: `text` tipado con uniones TS (sin enums de Postgres).
export type Channel = 'whatsapp' | 'instagram' | 'messenger';
export type ConversationState =
  | 'idle'
  | 'awaiting_info'
  | 'awaiting_confirmation'
  | 'awaiting_consent'
  | 'awaiting_plate'
  | 'handoff'
  | 'paused';
export type MessageDirection = 'in' | 'out';
export type MessageKind = 'text' | 'audio' | 'image' | 'video' | 'location' | 'button' | 'echo';
export type ReportStatus = 'visible' | 'held' | 'approved' | 'resolved' | 'hidden' | 'merged';
export type OriginalConsent = 'with_name' | 'without_name' | 'no';
export type MediaKind = 'image' | 'video' | 'audio';
export type PublicationTarget = 'instagram' | 'channel';
export type PublicationFormat = 'post' | 'carousel' | 'story' | 'reel' | 'text';
export type PublicationStatus = 'queued' | 'publishing' | 'published' | 'failed';
export type PlateMatchKind = 'exact' | 'possible';

export type MessageLocation = { lat: number; lng: number; name?: string; address?: string };

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const tstz = (name: string) => timestamp(name, { withTimezone: true });

export const contacts = pgTable(
  'contacts',
  {
    id: id(),
    channel: text('channel').$type<Channel>().notNull(),
    externalId: text('external_id').notNull(),
    phone: text('phone'),
    displayName: text('display_name'),
    blocked: boolean('blocked').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique('contacts_channel_external_id_unique').on(t.channel, t.externalId)],
);

export const conversations = pgTable(
  'conversations',
  {
    id: id(),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    channel: text('channel').$type<Channel>().notNull(),
    state: text('state').$type<ConversationState>().notNull().default('idle'),
    draft: jsonb('draft').$type<ConvDraft>(),
    correctionCount: integer('correction_count').notNull().default(0),
    failedAttempts: integer('failed_attempts').notNull().default(0),
    botPausedUntil: tstz('bot_paused_until'),
    // Inicio del borrador en curso: sus mensajes son los entrantes (no botones) desde esta fecha.
    draftStartedAt: tstz('draft_started_at'),
    lastInboundAt: tstz('last_inbound_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('conversations_contact_id_idx').on(t.contactId)],
);

export const messages = pgTable(
  'messages',
  {
    id: id(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    direction: text('direction').$type<MessageDirection>().notNull(),
    externalId: text('external_id').unique(),
    kind: text('kind').$type<MessageKind>().notNull(),
    text: text('text'),
    mediaKey: text('media_key'),
    transcript: text('transcript'),
    // Cursor del runner: null = todavía no procesado.
    processedAt: tstz('processed_at'),
    location: jsonb('location').$type<MessageLocation>(),
    raw: jsonb('raw').$type<unknown>(),
    createdAt: createdAt(),
  },
  (t) => [index('messages_conversation_id_idx').on(t.conversationId)],
);

export const reports = pgTable(
  'reports',
  {
    id: id(),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id),
    category: text('category').$type<Category>().notNull(),
    subtype: text('subtype'),
    status: text('status').$type<ReportStatus>().notNull().default('visible'),
    occurredAt: tstz('occurred_at'),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    addressText: text('address_text'),
    locationConfidence: real('location_confidence'),
    summary: text('summary'),
    neutralDescription: text('neutral_description'),
    originalText: text('original_text'),
    originalConsent: text('original_consent').$type<OriginalConsent>(),
    contactPublicConsent: boolean('contact_public_consent').notNull().default(false),
    vehicle: jsonb('vehicle').$type<Extraction['vehicle']>(),
    plateNormalized: text('plate_normalized'),
    sensitive: boolean('sensitive').notNull().default(false),
    sensitiveReasons: text('sensitive_reasons').array().notNull().default([]),
    emergency: boolean('emergency').notNull().default(false),
    urgent: boolean('urgent').notNull().default(false),
    mediaApproved: boolean('media_approved').notNull().default(false),
    resolvedAt: tstz('resolved_at'),
    approvedAt: tstz('approved_at'),
    approvedBy: text('approved_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('reports_status_idx').on(t.status),
    index('reports_urgent_idx').on(t.urgent),
    index('reports_plate_normalized_idx').on(t.plateNormalized),
    index('reports_contact_id_idx').on(t.contactId),
  ],
);

export const reportMedia = pgTable(
  'report_media',
  {
    id: id(),
    reportId: uuid('report_id')
      .notNull()
      .references(() => reports.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<MediaKind>().notNull(),
    originalKey: text('original_key').notNull(),
    derivedKey: text('derived_key'),
    excluded: boolean('excluded').notNull().default(false),
    foreignWatermark: boolean('foreign_watermark').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index('report_media_report_id_idx').on(t.reportId),
    index('report_media_derived_key_idx').on(t.derivedKey),
  ],
);

export const publications = pgTable(
  'publications',
  {
    id: id(),
    reportId: uuid('report_id')
      .notNull()
      .references(() => reports.id, { onDelete: 'cascade' }),
    target: text('target').$type<PublicationTarget>().notNull(),
    format: text('format').$type<PublicationFormat>().notNull(),
    status: text('status').$type<PublicationStatus>().notNull().default('queued'),
    externalId: text('external_id'),
    // Instagram: contenedor creado (el padre en un carrusel) y link público del media publicado.
    containerId: text('container_id'),
    permalink: text('permalink'),
    caption: text('caption'),
    error: text('error'),
    publishedBy: text('published_by'),
    publishedAt: tstz('published_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('publications_report_id_idx').on(t.reportId)],
);

export const plateMatches = pgTable(
  'plate_matches',
  {
    id: id(),
    theftReportId: uuid('theft_report_id')
      .notNull()
      .references(() => reports.id, { onDelete: 'cascade' }),
    sightingReportId: uuid('sighting_report_id')
      .notNull()
      .references(() => reports.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<PlateMatchKind>().notNull(),
    notifiedAt: tstz('notified_at'),
    createdAt: createdAt(),
  },
  (t) => [unique('plate_matches_pair_unique').on(t.theftReportId, t.sightingReportId)],
);

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// Tablas de better-auth (nombres de modelo y columnas fijos: los espera el adaptador de Drizzle).
export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
  scope: text('scope'),
  password: text('password'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const rateLimit = pgTable('rateLimit', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
});

export const pushSubscriptions = pgTable('push_subscriptions', {
  id: id(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint').notNull().unique(),
  keys: jsonb('keys').$type<{ p256dh: string; auth: string }>().notNull(),
  createdAt: createdAt(),
});

export const baileysAuth = pgTable('baileys_auth', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const geocodeCache = pgTable('geocode_cache', {
  query: text('query').primaryKey(),
  result: jsonb('result').$type<unknown>().notNull(),
  createdAt: createdAt(),
});

export type Contact = typeof contacts.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Report = typeof reports.$inferSelect;
export type ReportMedia = typeof reportMedia.$inferSelect;
export type Publication = typeof publications.$inferSelect;
