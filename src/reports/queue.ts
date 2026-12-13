import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '@/src/db/client';
import { plateMatches, reportMedia, reports, type PlateMatchKind, type ReportStatus } from '@/src/db/schema';
import { ACTIVE_STATUSES, APPROVED_OR_RESOLVED, PENDING_STATUSES } from '@/src/domain/report-status';

export const QUEUE_LIMIT = 50;
export const TABS = ['pendientes', 'urgentes', 'coincidencias', 'publicados'] as const;
export type QueueTab = (typeof TABS)[number];

export function parseTab(raw: string | string[] | undefined): QueueTab {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return (TABS as readonly string[]).includes(v ?? '') ? (v as QueueTab) : 'pendientes';
}

export interface QueueItem {
  id: string;
  category: string;
  subtype: string | null;
  status: ReportStatus;
  summary: string | null;
  addressText: string | null;
  plateNormalized: string | null;
  urgent: boolean;
  sensitiveReasons: string[];
  createdAt: Date;
  mediaCount: number;
}

export interface MatchItem {
  id: string;
  kind: PlateMatchKind;
  notified: boolean;
  plate: string | null;
  createdAt: Date;
  theft: { id: string; summary: string | null; addressText: string | null };
  sighting: { id: string; summary: string | null; addressText: string | null; category: string };
}

const itemColumns = {
  id: reports.id,
  category: reports.category,
  subtype: reports.subtype,
  status: reports.status,
  summary: reports.summary,
  addressText: reports.addressText,
  plateNormalized: reports.plateNormalized,
  urgent: reports.urgent,
  sensitiveReasons: reports.sensitiveReasons,
  createdAt: reports.createdAt,
  // Solo cuenta archivos no excluidos.
  mediaCount: db.$count(reportMedia, and(eq(reportMedia.reportId, reports.id), eq(reportMedia.excluded, false))),
};

/** Cada pestaña pide LIMIT + 1 filas para saber si hay más de las que se muestran. */
export async function loadQueue(tab: Exclude<QueueTab, 'coincidencias'>): Promise<{ items: QueueItem[]; more: boolean }> {
  const base = db.select(itemColumns).from(reports);
  const rows =
    tab === 'pendientes'
      ? await base.where(inArray(reports.status, PENDING_STATUSES)).orderBy(desc(reports.createdAt)).limit(QUEUE_LIMIT + 1)
      : tab === 'urgentes'
        ? await base
            .where(and(eq(reports.urgent, true), inArray(reports.status, ACTIVE_STATUSES)))
            .orderBy(desc(reports.createdAt))
            .limit(QUEUE_LIMIT + 1)
        : await base
            .where(inArray(reports.status, APPROVED_OR_RESOLVED))
            .orderBy(sql`${reports.approvedAt} desc nulls last`, desc(reports.createdAt))
            .limit(QUEUE_LIMIT + 1);
  return { items: rows.slice(0, QUEUE_LIMIT), more: rows.length > QUEUE_LIMIT };
}

export async function loadMatches(): Promise<{ items: MatchItem[]; more: boolean }> {
  const theft = alias(reports, 'theft');
  const sighting = alias(reports, 'sighting');
  const rows = await db
    .select({
      id: plateMatches.id,
      kind: plateMatches.kind,
      notifiedAt: plateMatches.notifiedAt,
      createdAt: plateMatches.createdAt,
      plate: theft.plateNormalized,
      theftId: theft.id,
      theftSummary: theft.summary,
      theftAddress: theft.addressText,
      sightingId: sighting.id,
      sightingSummary: sighting.summary,
      sightingAddress: sighting.addressText,
      sightingCategory: sighting.category,
    })
    .from(plateMatches)
    .innerJoin(theft, eq(theft.id, plateMatches.theftReportId))
    .innerJoin(sighting, eq(sighting.id, plateMatches.sightingReportId))
    .orderBy(desc(plateMatches.createdAt))
    .limit(QUEUE_LIMIT + 1);
  const items = rows.slice(0, QUEUE_LIMIT).map((r) => ({
    id: r.id,
    kind: r.kind,
    notified: !!r.notifiedAt,
    plate: r.plate,
    createdAt: r.createdAt,
    theft: { id: r.theftId, summary: r.theftSummary, addressText: r.theftAddress },
    sighting: { id: r.sightingId, summary: r.sightingSummary, addressText: r.sightingAddress, category: r.sightingCategory },
  }));
  return { items, more: rows.length > QUEUE_LIMIT };
}
