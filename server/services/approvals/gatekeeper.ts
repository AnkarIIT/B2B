import {
  createApprovalRequest, getApproval, updateApproval,
} from '../../../src/db/repository.ts';
import { pushSheetSync } from '../crm/googleSheets.ts';
import { sendSafeSummary } from '../notifications/telegram.ts';

/**
 * Human-in-the-loop gatekeeper (Phase 4).
 * Nothing external happens on request alone: a pending approval must be
 * approved by a reviewer (approvals:review), which executes the action.
 */
export async function requestCrmSyncApproval(params: {
  tenantId: string; requestedBy: string; sheetId: string;
  sheetName?: string; searchRunId?: string; previewCounts: Record<string, unknown>;
}) {
  return createApprovalRequest({
    tenantId: params.tenantId, requestedBy: params.requestedBy, actionType: 'crm_sync',
    payloadSummary: {
      sheetId: params.sheetId, sheetName: params.sheetName ?? null,
      searchRunId: params.searchRunId ?? null, preview: params.previewCounts,
    },
  });
}

export async function rejectApproval(params: { tenantId: string; approvalId: string; reviewedBy: string }) {
  const approval = await getApproval(params.tenantId, params.approvalId);
  if (!approval) return null;
  if (approval.status !== 'pending') return approval;
  return updateApproval({ approvalId: params.approvalId, status: 'denied', reviewedBy: params.reviewedBy });
}

/**
 * Approve + execute a crm_sync approval. The Google bearer token (if any) is
 * used only for this execution and never stored. Returns the executed
 * approval, or { error } semantics via thrown errors for the caller to map.
 */
export async function approveAndExecuteCrmSync(params: {
  tenantId: string; approvalId: string; reviewedBy: string; bearerToken?: string | null;
}) {
  const approval = await getApproval(params.tenantId, params.approvalId);
  if (!approval) return null;
  if (approval.status === 'executed') return { approval, result: null, alreadyExecuted: true as const };
  if (approval.status !== 'pending') throw new Error(`Approval is ${approval.status}, cannot execute.`);
  if (approval.actionType !== 'crm_sync') throw new Error('Only crm_sync approvals execute through this path.');

  const payload = approval.payloadSummary as { sheetId?: string; sheetName?: string | null; searchRunId?: string | null };
  if (!payload.sheetId) throw new Error('Approval payload is missing sheetId.');

  const approved = await updateApproval({
    approvalId: params.approvalId, status: 'approved', reviewedBy: params.reviewedBy,
  });
  const result = await pushSheetSync({
    tenantId: params.tenantId, sheetId: payload.sheetId,
    sheetName: payload.sheetName ?? undefined, searchRunId: payload.searchRunId ?? undefined,
    bearerToken: params.bearerToken,
  });
  const executed = await updateApproval({
    approvalId: params.approvalId, status: 'executed', reviewedBy: params.reviewedBy,
    payloadSummary: {
      ...payload, executedAt: new Date().toISOString(),
      result: { writtenRows: result.writtenRows, creates: result.creates, updates: result.updates },
    },
  });
  await sendSafeSummary({
    eventType: 'job_completed',
    summaryText: `CRM sync executed: ${result.writtenRows} rows written (${result.creates} created, ${result.updates} updated).`,
  });
  return { approval: executed ?? approved, result, alreadyExecuted: false as const };
}
