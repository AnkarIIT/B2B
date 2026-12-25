import { describe, it, expect } from 'vitest';
import {
  CRM_COLUMNS, diffSheetRows, escapeSheetCell, leadToSheetRow, mapSheetStatus, type CrmLeadRow,
} from '../googleSheets.ts';

const lead = (over: Partial<CrmLeadRow> = {}): CrmLeadRow => ({
  businessId: 'b1', displayName: 'Austin HVAC', category: 'hvac', phone: '512-555-0199',
  websiteUrl: 'https://austinhvac.com', quickRevenueScore: 80, longTermScore: 40,
  status: 'new', topOpportunity: 'No website', lastContacted: '', doNotContact: false, ...over,
});

describe('leadToSheetRow', () => {
  it('maps to the 10 CRM columns', () => {
    const row = leadToSheetRow(lead());
    expect(row).toHaveLength(CRM_COLUMNS.length);
    expect(row[0]).toBe('b1');
    expect(row[5]).toBe('80');
    expect(row[7]).toBe('new');
  });
  it('renders Do Not Contact over lead status', () => {
    expect(leadToSheetRow(lead({ doNotContact: true, status: 'shortlisted' }))[7]).toBe('Do Not Contact');
  });
});

describe('diffSheetRows', () => {
  const desired = [leadToSheetRow(lead()), leadToSheetRow(lead({ businessId: 'b2', displayName: 'B Co' }))];
  it('detects creates, updates, skips against a headed sheet', () => {
    const existing = [[...CRM_COLUMNS], leadToSheetRow(lead({ quickRevenueScore: 10 })), leadToSheetRow(lead({ businessId: 'b3' }))];
    const d = diffSheetRows(desired, existing);
    expect(d.creates.map((r) => r[0])).toEqual(['b2']);
    expect(d.updates).toHaveLength(1);
    expect(d.updates[0].sheetRowIndex).toBe(2);
    expect(d.skips).toBe(0);
  });
  it('skips identical rows and counts duplicate IDs as conflicts', () => {
    const existing = [[...CRM_COLUMNS], desired[0], desired[0]];
    const d = diffSheetRows([desired[0]], existing);
    expect(d.skips).toBe(1);
    expect(d.conflicts).toBe(1);
    expect(d.creates).toHaveLength(0);
  });
  it('treats an empty sheet as all-creates', () => {
    const d = diffSheetRows(desired, []);
    expect(d.creates).toHaveLength(2);
  });
});

describe('escapeSheetCell (formula injection)', () => {
  it('prefixes dangerous leading characters', () => {
    expect(escapeSheetCell('=HYPERLINK("http://evil")')).toBe('\'=HYPERLINK("http://evil")');
    expect(escapeSheetCell('+1-800')).toBe("'+1-800");
    expect(escapeSheetCell('@sum(A1)')).toBe("'@sum(A1)");
    expect(leadToSheetRow(lead({ displayName: '=Evil Co' }))[1]).toBe("'=Evil Co");
  });
  it('leaves ordinary text untouched', () => {
    expect(escapeSheetCell('Austin HVAC')).toBe('Austin HVAC');
  });
});

describe('mapSheetStatus', () => {
  it('maps known sheet statuses', () => {
    expect(mapSheetStatus('Do Not Contact')).toEqual({ leadStatus: 'archived', doNotContact: true });
    expect(mapSheetStatus('Contacted')).toEqual({ leadStatus: 'shortlisted', doNotContact: false });
    expect(mapSheetStatus('New')).toEqual({ leadStatus: 'new', doNotContact: false });
  });
  it('returns undefined for unknown text', () => {
    expect(mapSheetStatus('Maybe later')).toBeUndefined();
    expect(mapSheetStatus('')).toBeUndefined();
  });
});
