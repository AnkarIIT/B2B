import crypto from 'crypto';
import { getServerEnv } from '../../config/env.ts';
import {
  applyPulledStatus, getCrmLeads, getCrmSyncStateMap, listCrmSyncTargets, upsertCrmSyncState,
} from '../../../src/db/repository.ts';

export const CRM_COLUMNS = [
  'Prospect ID', 'Business Name', 'Category', 'Phone', 'Website',
  'Quick Rev Score', 'Long Term Score', 'Status', 'Top Opportunity', 'Last Contacted',
] as const;

export interface CrmLeadRow {
  businessId: string; displayName: string; category: string;
  phone: string | null; websiteUrl: string | null;
  quickRevenueScore: number; longTermScore: number;
  status: string; topOpportunity: string; lastContacted: string; doNotContact: boolean;
}

export type SheetRow = string[];

export function hashRow(row: SheetRow): string {
  return crypto.createHash('sha256').update(row.join('')).digest('hex');
}

/** Neutralize spreadsheet formula injection: prefix leading =, +, -, @, tab, CR. */
export function escapeSheetCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export function leadToSheetRow(lead: CrmLeadRow): SheetRow {
  return [
    lead.businessId, lead.displayName, lead.category,
    lead.phone ?? '', lead.websiteUrl ?? '',
    String(lead.quickRevenueScore), String(lead.longTermScore),
    lead.doNotContact ? 'Do Not Contact' : lead.status,
    lead.topOpportunity, lead.lastContacted,
  ].map(escapeSheetCell);
}

/** Sheet status text → DB mapping for pull sync. Unknown → undefined (conflict). */
export function mapSheetStatus(text: string): { leadStatus?: 'new' | 'shortlisted' | 'archived'; doNotContact?: boolean } | undefined {
  const t = text.trim().toLowerCase();
  if (t === 'do not contact' || t === 'do_not_contact') return { leadStatus: 'archived', doNotContact: true };
  if (t === 'contacted' || t === 'shortlisted') return { leadStatus: 'shortlisted', doNotContact: false };
  if (t === 'archived') return { leadStatus: 'archived' };
  if (t === 'new') return { leadStatus: 'new', doNotContact: false };
  return undefined;
}

export interface SheetDiff {
  creates: SheetRow[];
  updates: Array<{ sheetRowIndex: number; row: SheetRow }>; // 1-based incl. header
  skips: number;
  conflicts: number;
}

/** Pure diff of desired DB rows vs existing sheet rows (row 0 = header, if present). */
export function diffSheetRows(desired: SheetRow[], existing: SheetRow[]): SheetDiff {
  const hasHeader = existing.length > 0 && existing[0]?.[0] === CRM_COLUMNS[0];
  const dataRows = hasHeader ? existing.slice(1) : existing;
  const existingById = new Map<string, { index: number; row: SheetRow }>();
  let conflicts = 0;
  dataRows.forEach((row, i) => {
    const id = (row[0] ?? '').trim();
    if (!id) return;
    if (existingById.has(id)) conflicts++; // duplicate Prospect ID in sheet
    else existingById.set(id, { index: i + (hasHeader ? 2 : 1), row });
  });

  const creates: SheetRow[] = [];
  const updates: SheetDiff['updates'] = [];
  let skips = 0;
  for (const row of desired) {
    const hit = existingById.get(row[0]);
    if (!hit) { creates.push(row); continue; }
    if (hashRow(hit.row.slice(0, CRM_COLUMNS.length)) === hashRow(row)) { skips++; continue; }
    updates.push({ sheetRowIndex: hit.index, row });
  }
  return { creates, updates, skips, conflicts };
}

// --- Auth: per-request bearer token, else service-account JWT mint (cached) ---

let cachedToken: { token: string; expiresAt: number } | null = null;

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

export async function getGoogleAccessToken(bearerToken?: string | null): Promise<string> {
  if (bearerToken) return bearerToken;
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.token;
  const env = getServerEnv();
  if (!env.GOOGLE_SERVICE_ACCOUNT_EMAIL || !env.GOOGLE_PRIVATE_KEY) {
    throw new Error('No Google credentials: set GOOGLE_SERVICE_ACCOUNT_EMAIL + GOOGLE_PRIVATE_KEY, or pass a user access token.');
  }
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify({
    iss: env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  }))}`;
  const key = env.GOOGLE_PRIVATE_KEY.includes('\\n') ? env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n') : env.GOOGLE_PRIVATE_KEY;
  const assertion = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url')}`;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: AbortSignal.timeout(15_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion,
    }),
  });
  if (!res.ok) throw new Error(`Google token exchange failed (HTTP ${res.status}).`);
  const data = await res.json() as { access_token: string; expires_in?: number };
  cachedToken = { token: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
  return cachedToken.token;
}

// --- Sheets API v4 primitives ---

const SHEETS_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

async function sheetsFetch(path: string, token: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`${SHEETS_BASE}${path}`, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Sheets API ${init?.method ?? 'GET'} failed (HTTP ${res.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`);
  }
  return res;
}

export async function readSheetRows(sheetId: string, token: string, sheetName: string): Promise<SheetRow[]> {
  const range = encodeURIComponent(`${sheetName}!A:J`);
  const res = await sheetsFetch(`/${encodeURIComponent(sheetId)}/values/${range}`, token);
  const data = await res.json() as { values?: string[][] };
  return (data.values ?? []).map((r) => r.map((c) => String(c ?? '')));
}

async function updateRange(sheetId: string, token: string, sheetName: string, rowIndex: number, row: SheetRow) {
  const range = encodeURIComponent(`${sheetName}!A${rowIndex}:J${rowIndex}`);
  await sheetsFetch(`/${encodeURIComponent(sheetId)}/values/${range}?valueInputOption=RAW`, token, {
    method: 'PUT', body: JSON.stringify({ range: `${sheetName}!A${rowIndex}:J${rowIndex}`, values: [row] }),
  });
}

async function appendRows(sheetId: string, token: string, sheetName: string, rows: SheetRow[]) {
  if (rows.length === 0) return;
  const range = encodeURIComponent(`${sheetName}!A:J`);
  await sheetsFetch(`/${encodeURIComponent(sheetId)}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, token, {
    method: 'POST', body: JSON.stringify({ values: rows }),
  });
}

// --- Sync operations (tenant-scoped; push is only called post-approval) ---

export interface CrmSyncParams {
  tenantId: string; sheetId: string; sheetName?: string;
  searchRunId?: string; bearerToken?: string | null;
}

async function desiredRows(params: CrmSyncParams): Promise<SheetRow[]> {
  const leads = await getCrmLeads(params.tenantId, params.searchRunId);
  return leads.map(leadToSheetRow);
}

export async function previewSheetSync(params: CrmSyncParams) {
  const token = await getGoogleAccessToken(params.bearerToken);
  const sheetName = params.sheetName ?? getServerEnv().GOOGLE_SHEET_NAME;
  const [desired, existing] = await Promise.all([
    desiredRows(params), readSheetRows(params.sheetId, token, sheetName),
  ]);
  const diff = diffSheetRows(desired, existing);
  return {
    sheetId: params.sheetId,
    creates: diff.creates.length, updates: diff.updates.length,
    skips: diff.skips, conflicts: diff.conflicts,
    sampleCreates: diff.creates.slice(0, 3),
  };
}

export async function pushSheetSync(params: CrmSyncParams) {
  const token = await getGoogleAccessToken(params.bearerToken);
  const sheetName = params.sheetName ?? getServerEnv().GOOGLE_SHEET_NAME;
  const [desired, existing] = await Promise.all([
    desiredRows(params), readSheetRows(params.sheetId, token, sheetName),
  ]);
  const diff = diffSheetRows(desired, existing);
  const hasHeader = existing.length > 0 && existing[0]?.[0] === CRM_COLUMNS[0];

  if (!hasHeader) {
    await appendRows(params.sheetId, token, sheetName, [[...CRM_COLUMNS], ...desired]);
  } else {
    for (const u of diff.updates) await updateRange(params.sheetId, token, sheetName, u.sheetRowIndex, u.row);
    await appendRows(params.sheetId, token, sheetName, diff.creates);
  }

  const written = hasHeader ? diff.creates.length + diff.updates.length : desired.length;
  for (const row of desired) {
    await upsertCrmSyncState({
      tenantId: params.tenantId, sheetId: params.sheetId, businessId: row[0],
      rowHash: hashRow(row), direction: 'push',
    });
  }
  return { writtenRows: written, creates: diff.creates.length, updates: diff.updates.length, skips: diff.skips, conflicts: diff.conflicts };
}

export async function pullSheetUpdates(params: CrmSyncParams) {
  const token = await getGoogleAccessToken(params.bearerToken);
  const sheetName = params.sheetName ?? getServerEnv().GOOGLE_SHEET_NAME;
  const existing = await readSheetRows(params.sheetId, token, sheetName);
  const known = await getCrmSyncStateMap(params.tenantId, params.sheetId);
  const dataRows = existing.length > 0 && existing[0]?.[0] === CRM_COLUMNS[0] ? existing.slice(1) : existing;

  let updatedLeads = 0;
  let conflicts = 0;
  const seen = new Set<string>();
  for (const row of dataRows) {
    const businessId = (row[0] ?? '').trim();
    if (!businessId) continue;
    if (seen.has(businessId)) { conflicts++; continue; }
    seen.add(businessId);
    const trimmed = row.slice(0, CRM_COLUMNS.length);
    if (known.get(businessId) === hashRow(trimmed)) continue; // unchanged since last sync
    const mapped = mapSheetStatus(trimmed[7] ?? '');
    if (!mapped) { conflicts++; continue; } // unknown status text — don't guess
    const applied = await applyPulledStatus({ tenantId: params.tenantId, businessId, ...mapped });
    if (!applied) { conflicts++; continue; }
    await upsertCrmSyncState({
      tenantId: params.tenantId, sheetId: params.sheetId, businessId,
      rowHash: hashRow(trimmed), direction: 'pull',
    });
    updatedLeads++;
  }
  return { updatedLeads, conflicts };
}

/** 60s polling for sheets with a prior approved push, when service-account creds exist. */
export function startSheetsPoller(): void {
  const tick = async () => {
    try {
      const targets = await listCrmSyncTargets();
      for (const t of targets) {
        const r = await pullSheetUpdates({ tenantId: t.tenantId, sheetId: t.externalSheetId });
        if (r.updatedLeads > 0) console.log(`[CRM] pulled ${r.updatedLeads} updates for sheet ${t.externalSheetId.slice(0, 8)}…`);
      }
    } catch (error) {
      console.error('[CRM] poll tick failed:', error instanceof Error ? error.message : 'unknown');
    }
  };
  const timer = setInterval(() => { void tick(); }, 60_000);
  timer.unref();
  console.log('[CRM] Sheets pull poller started (60s).');
}
