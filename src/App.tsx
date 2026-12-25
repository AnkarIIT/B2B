import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  LayoutDashboard,
  Layers,
  ShieldCheck,
  SlidersHorizontal,
  History,
  LogOut,
  Plus,
  Check,
  Lock,
  RefreshCw,
  Users,
} from 'lucide-react';
import { auth, authFetch, logOut, signInWithGoogle } from './lib/firebase.ts';

type NavTab = 'overview' | 'markets' | 'routing' | 'crm' | 'team' | 'activity';

interface OfferingRecord {
  id: string;
  name: string;
  description: string;
  targetCategory: string;
  priceRangeLabel: string;
  targetPainPoints: string[];
  idealCustomerSignals: string[];
  isActive: boolean;
}

interface PresetRecord {
  id: string;
  name: string;
  city: string;
  region: string;
  countryCode: string;
  categoryKey: string;
  sourceAdapter: 'osm_overpass' | 'csv_import';
  isDefault: boolean;
}

interface AuditLogEntry {
  id: string;
  action: string;
  resourceType: string;
  createdAt: string;
  metadata: Record<string, unknown>;
}

interface ProviderMeta {
  id: 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'ollama';
  isImplemented: boolean;
  isConfigured: boolean;
  phaseNote: string;
}

interface DataSourceMeta {
  id: string;
  label: string;
  status: string;
  requiresBillingVerification: boolean;
}

interface WorkspaceOverview {
  user: {
    id: string;
    email: string;
    displayName: string | null;
    role: string;
    mfaVerifiedAt: string | null;
  };
  tenant: {
    id: string;
    name: string;
    plan: string;
    jurisdiction: string;
    monthlyAiBudgetMicros: number;
    dailyAiBudgetMicros: number;
    softAlertPct: number;
    paidCallsUnlocked: boolean;
    routingMode: 'auto' | 'manual';
    preferredProvider: 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'ollama';
  };
  monthlySpend: {
    spentMicros: number;
    callCount: number;
  };
  offerings: OfferingRecord[];
  searchPresets: PresetRecord[];
  recentAuditLogs: AuditLogEntry[];
  aiProviders: ProviderMeta[];
  dataSources: DataSourceMeta[];
}

interface InspectionData {
  url: string | null; finalUrl?: string; reachable: boolean; httpStatus?: number;
  latencyMs?: number; https: boolean; title?: string; metaDescription?: string;
  hasViewport: boolean; technologies: string[]; gaps: string[]; error?: string; inspectedAt: string;
}
interface AiContractData {
  summary: string; reasoning: string;
  evidence: Array<{ claim: string; sourceRef: string; sourceUrl?: string; retrievedAt: string }>;
  missing_information: string[];
  assumptions_and_uncertainty: { confidence: string; assumptions: string[]; uncertainty_notes: string[] };
}
interface OutreachData extends AiContractData {
  emailSequence: Array<{ step: number; subject: string; body: string; sendDayOffset: number }>;
  linkedinNote: string; callScript: string;
  objections: Array<{ objection: string; response: string }>;
}
interface AuditResponseData {
  business: { id: string; name: string };
  inspection: InspectionData;
  audit: AiContractData | null;
  outreach: OutreachData | null;
  aiBlocked: string | null;
  cached: boolean;
}

interface MarketOppRow {
  id: string; title: string; proposedSolution: string; difficultyLevel: string;
  estCostRange: string; estPricing: string; estMrrPotential: string; rankScore: number;
  verifiedFacts: string[]; assumptions: string[]; missingInformation: string[];
}

function formatUsdFromMicros(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

const ROADMAP_ITEMS = [
  { phase: 'Phase 0', label: 'Foundation, docs, environment validation & relational schema', state: 'Complete' },
  { phase: 'Phase 1', label: 'OSM discovery, Jaro-Winkler dedupe & deterministic lead scoring', state: 'Complete' },
  { phase: 'Phase 2', label: 'Web inspector + evidence-backed AI audits & outreach (Gemini/Ollama)', state: 'Complete' },
  { phase: 'Phase 3', label: 'Market Opportunity Discovery: gap aggregation + synthesized opportunities', state: 'Complete' },
  { phase: 'Phase 4', label: 'Google Sheets CRM sync behind human approval gatekeeper + Telegram alerts', state: 'Active' },
  { phase: 'Phase 5', label: 'Hard budget controls, security hardening & E2E validation', state: 'Complete' },
  { phase: 'Phase 6', label: 'Team access lifecycle, outreach operations & retention sweep', state: 'Complete' },
];

export default function App() {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [overview, setOverview] = useState<WorkspaceOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // New offering form state
  const [offeringName, setOfferingName] = useState('');
  const [offeringDesc, setOfferingDesc] = useState('');
  const [offeringCategory, setOfferingCategory] = useState('dental_healthcare_clinic');
  const [offeringPrice, setOfferingPrice] = useState('');
  const [savingOffering, setSavingOffering] = useState(false);

  // New search preset form state
  const [presetName, setPresetName] = useState('');
  const [presetCity, setPresetCity] = useState('');
  const [presetRegion, setPresetRegion] = useState('');
  const [presetSource, setPresetSource] = useState<'osm_overpass' | 'csv_import'>('osm_overpass');
  const [savingPreset, setSavingPreset] = useState(false);

  // Budget & AI routing form state
  const [monthlyUsd, setMonthlyUsd] = useState('0');
  const [dailyUsd, setDailyUsd] = useState('0');
  const [softAlertPct, setSoftAlertPct] = useState('80');
  const [routingMode, setRoutingMode] = useState<'auto' | 'manual'>('auto');
  const [preferredProvider, setPreferredProvider] = useState<'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'ollama'>('gemini');
  const [confirmPaidUnlock, setConfirmPaidUnlock] = useState(false);
  const [savingBudget, setSavingBudget] = useState(false);

  // Discovery state (Phase 1)
  const [discoveryCity, setDiscoveryCity] = useState('Patna');
  const [discoveryRegion, setDiscoveryRegion] = useState('Bihar');
  const [discoveryCategory, setDiscoveryCategory] = useState('hvac');
  const [runningDiscovery, setRunningDiscovery] = useState(false);
  const [leads, setLeads] = useState<Array<{
    scoreId: string;
    quickRevenueScore: number;
    longTermScore: number;
    scoreBreakdown: { quickRevenueReasons: string[]; longTermReasons: string[] };
    status: string;
    businessId?: string;
    displayName: string;
    websiteUrl?: string;
    phone?: string;
    address?: string;
    city?: string;
    category: string;
  }>>([]);

  // Phase 2 audit drawer state
  const [auditLead, setAuditLead] = useState<{ businessId: string; displayName: string } | null>(null);
  const [auditData, setAuditData] = useState<AuditResponseData | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const handleAuditLead = async (lead: { businessId?: string; displayName: string }) => {
    if (!lead.businessId) return;
    setAuditLead({ businessId: lead.businessId, displayName: lead.displayName });
    setAuditData(null);
    setAuditError(null);
    setAuditLoading(true);
    try {
      const res = await authFetch(`/api/discovery/leads/${lead.businessId}/audit`, { method: 'POST', body: '{}' });
      const data = await res.json();
      if (!res.ok) { setAuditError(data?.error || 'Audit generation failed.'); return; }
      setAuditData(data as AuditResponseData);
    } catch {
      setAuditError('Audit request failed. Please check network connection.');
    } finally {
      setAuditLoading(false);
    }
  };

  // Phase 3 market opportunity state
  const [marketCity, setMarketCity] = useState('Patna');
  const [marketRegion, setMarketRegion] = useState('Bihar');
  const [marketCategory, setMarketCategory] = useState('dental');
  const [marketRuns, setMarketRuns] = useState<Array<{ id: string; locationQuery: string; category: string; resultCount: number; createdAt: string }>>([]);
  const [selectedMarketRun, setSelectedMarketRun] = useState('');
  const [marketResult, setMarketResult] = useState<{
    searchRunId: string; category: string; locationQuery: string;
    aggregate: { total: number; inspectedCount: number; withWebsiteCount: number; flags: Array<{ key: string; label: string; count: number; pct: number; denominator: number }> };
    opportunities: MarketOppRow[]; aiBlocked: string | null; insufficientSample: boolean;
  } | null>(null);
  const [storedOpps, setStoredOpps] = useState<MarketOppRow[]>([]);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketError, setMarketError] = useState<string | null>(null);

  const loadMarketRuns = useCallback(async () => {
    try {
      const res = await authFetch('/api/market/runs');
      const data = await res.json();
      if (res.ok) setMarketRuns(data.runs || []);
    } catch { /* panel still usable for a fresh run */ }
  }, []);

  useEffect(() => { if (activeTab === 'markets') void loadMarketRuns(); }, [activeTab, loadMarketRuns]);

  const handleSelectMarketRun = async (runId: string) => {
    setSelectedMarketRun(runId);
    setMarketResult(null);
    setStoredOpps([]);
    if (!runId) return;
    try {
      const res = await authFetch(`/api/market/opportunities?searchRunId=${runId}`);
      const data = await res.json();
      if (res.ok) setStoredOpps(data.opportunities || []);
    } catch { /* ignore */ }
  };

  const handleAnalyzeMarket = async (e: FormEvent) => {
    e.preventDefault();
    setMarketLoading(true);
    setMarketError(null);
    try {
      const body = selectedMarketRun
        ? { searchRunId: selectedMarketRun }
        : { city: marketCity, region: marketRegion, countryCode: 'IN', categoryKey: marketCategory, limit: 50 };
      const res = await authFetch('/api/market/analyze', { method: 'POST', body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) { setMarketError(data?.error || 'Market analysis failed.'); return; }
      setMarketResult(data);
      setStoredOpps(data.opportunities || []);
      setSelectedMarketRun(data.searchRunId);
      void loadMarketRuns();
    } catch {
      setMarketError('Market analysis failed. Please check network connection.');
    } finally {
      setMarketLoading(false);
    }
  };

  // Phase 4 CRM sync state
  const [crmSheetId, setCrmSheetId] = useState('');
  const [crmToken, setCrmToken] = useState(''); // per-request only; never persisted
  const [crmPreview, setCrmPreview] = useState<{ creates: number; updates: number; skips: number; conflicts: number } | null>(null);
  const [crmApprovals, setCrmApprovals] = useState<Array<{ id: string; status: string; createdAt: string; payloadSummary: { sheetId?: string; preview?: { creates?: number; updates?: number } } }>>([]);
  const [crmBusy, setCrmBusy] = useState(false);
  const [crmMessage, setCrmMessage] = useState<string | null>(null);
  const [crmError, setCrmError] = useState<string | null>(null);

  const crmHeaders = useCallback((): Record<string, string> | undefined =>
    crmToken.trim() ? { 'x-google-access-token': crmToken.trim() } : undefined, [crmToken]);

  const loadCrmApprovals = useCallback(async () => {
    try {
      const res = await authFetch('/api/crm/approvals');
      const data = await res.json();
      if (res.ok) setCrmApprovals(data.approvals || []);
    } catch { /* panel still usable */ }
  }, []);

  useEffect(() => { if (activeTab === 'crm') void loadCrmApprovals(); }, [activeTab, loadCrmApprovals]);

  const crmCall = async (path: string, body?: unknown, method = 'POST'): Promise<{ ok: boolean; data: Record<string, never> }> => {
    setCrmBusy(true); setCrmError(null); setCrmMessage(null);
    try {
      const res = await authFetch(path, { method, headers: crmHeaders(), body: body ? JSON.stringify(body) : undefined });
      const data = await res.json();
      if (!res.ok) setCrmError((data as { error?: string })?.error || 'CRM request failed.');
      return { ok: res.ok, data };
    } catch {
      setCrmError('CRM request failed. Please check network connection.');
      return { ok: false, data: {} as Record<string, never> };
    } finally { setCrmBusy(false); }
  };

  const handleCrmPreview = async () => {
    const { ok, data } = await crmCall('/api/crm/sync/preview', { sheetId: crmSheetId.trim() });
    if (ok) setCrmPreview((data as unknown as { preview: typeof crmPreview }).preview);
  };
  const handleCrmRequest = async () => {
    const { ok } = await crmCall('/api/crm/sync/request', { sheetId: crmSheetId.trim() });
    if (ok) { setCrmMessage('Approval requested — nothing has been written to Google Sheets yet. A reviewer must approve & execute.'); void loadCrmApprovals(); }
  };
  const handleCrmApprove = async (parts: { id: string }) => {
    const { ok, data } = await crmCall(`/api/crm/approvals/${parts.id}/approve`, {});
    if (ok) {
      const r = (data as unknown as { result?: { writtenRows?: number } | null }).result;
      setCrmMessage(r ? `Sync executed: ${r.writtenRows ?? 0} rows written to Google Sheets.` : 'Approval already executed.');
      void loadCrmApprovals();
    }
  };
  const handleCrmReject = async (parts: { id: string }) => {
    const { ok } = await crmCall(`/api/crm/approvals/${parts.id}/reject`, {});
    if (ok) { setCrmMessage('Approval rejected — no external writes made.'); void loadCrmApprovals(); }
  };
  const handleCrmPull = async () => {
    const { ok, data } = await crmCall('/api/crm/sync/pull', { sheetId: crmSheetId.trim() });
    if (ok) {
      const r = (data as unknown as { result?: { updatedLeads?: number; conflicts?: number } }).result;
      setCrmMessage(`Pull complete: ${r?.updatedLeads ?? 0} status update(s) applied, ${r?.conflicts ?? 0} conflict(s) skipped.`);
    }
  };

  // Phase 6 team/outreach state
  const [teamUsers, setTeamUsers] = useState<Array<{ id: string; email: string; displayName?: string | null; role: string; status: string; lastLoginAt?: string | null }>>([]);
  const [invites, setInvites] = useState<Array<{ id: string; email: string; role: string; expiresAt: string; acceptedAt?: string | null }>>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('viewer');
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [teamMsg, setTeamMsg] = useState<string | null>(null);
  const [teamErr, setTeamErr] = useState<string | null>(null);
  const [followUps, setFollowUps] = useState<Array<{ id: string; businessName: string; status: string; nextFollowUpAt: string }>>([]);
  const [outBusinessId, setOutBusinessId] = useState('');
  const [outChannel, setOutChannel] = useState('email');
  const [outStatus, setOutStatus] = useState('sent');
  const [outNotes, setOutNotes] = useState('');
  const [outFollowUp, setOutFollowUp] = useState('');

  const loadTeam = useCallback(async () => {
    try {
      const [u, i, f] = await Promise.all([
        authFetch('/api/workspace/users'), authFetch('/api/workspace/invitations'), authFetch('/api/outreach/follow-ups-due'),
      ]);
      const [ud, id2, fd] = await Promise.all([u.json(), i.json(), f.json()]);
      if (u.ok) setTeamUsers(ud.users || []);
      if (i.ok) setInvites(id2.invitations || []);
      if (f.ok) setFollowUps(fd.followUps || []);
    } catch { /* owner/admin-gated endpoints may 403 for other roles */ }
  }, []);

  useEffect(() => { if (activeTab === 'team') void loadTeam(); }, [activeTab, loadTeam]);

  const handleCreateInvite = async (e: FormEvent) => {
    e.preventDefault();
    setTeamErr(null); setIssuedToken(null);
    try {
      const res = await authFetch('/api/workspace/invitations', { method: 'POST', body: JSON.stringify({ email: inviteEmail, role: inviteRole }) });
      const data = await res.json();
      if (!res.ok) { setTeamErr(data?.error || 'Could not create invitation.'); return; }
      setIssuedToken(data.token);
      setInviteEmail('');
      void loadTeam();
    } catch { setTeamErr('Invite request failed.'); }
  };

  const handleRevokeInvite = async (id: string) => {
    setTeamErr(null);
    const res = await authFetch(`/api/workspace/invitations/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) setTeamErr(data?.error || 'Revoke failed.'); else void loadTeam();
  };

  const handleUpdateUser = async (userId: string, patch: { role?: string; status?: string }) => {
    setTeamErr(null); setTeamMsg(null);
    try {
      const res = await authFetch(`/api/workspace/users/${userId}`, { method: 'PATCH', body: JSON.stringify(patch) });
      const data = await res.json();
      if (!res.ok) { setTeamErr(data?.error || 'Update failed.'); return; }
      setTeamMsg('User updated.');
      void loadTeam();
    } catch { setTeamErr('Update failed.'); }
  };

  const handleLogOutreach = async (e: FormEvent) => {
    e.preventDefault();
    setTeamErr(null); setTeamMsg(null);
    if (!outBusinessId) { setTeamErr('Run a discovery first and pick a lead.'); return; }
    try {
      const res = await authFetch(`/api/outreach/${outBusinessId}/logs`, {
        method: 'POST',
        body: JSON.stringify({
          channel: outChannel, status: outStatus, notes: outNotes,
          ...(outFollowUp ? { nextFollowUpAt: new Date(outFollowUp).toISOString() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) { setTeamErr(data?.error || 'Could not log outreach.'); return; }
      setTeamMsg('Outreach logged.');
      setOutNotes('');
      void loadTeam();
    } catch { setTeamErr('Could not log outreach.'); }
  };

  const handleRetentionSweep = async () => {
    setTeamErr(null); setTeamMsg(null);
    try {
      const res = await authFetch('/api/workspace/retention/sweep', { method: 'POST', body: JSON.stringify({ retentionDays: 365 }) });
      const data = await res.json();
      if (!res.ok) { setTeamErr(data?.error || 'Sweep failed.'); return; }
      setTeamMsg(`Retention sweep deleted ${data.deleted} expired business record(s).`);
    } catch { setTeamErr('Sweep failed.'); }
  };

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await authFetch('/api/workspace/overview');
      const data = await res.json();
      if (!res.ok) {
        setOverview(null);
        setErrorMessage(data?.error || 'Unable to load workspace.');
        return;
      }
      const typed = data as WorkspaceOverview;
      setOverview(typed);
      setMonthlyUsd((typed.tenant.monthlyAiBudgetMicros / 1_000_000).toString());
      setDailyUsd((typed.tenant.dailyAiBudgetMicros / 1_000_000).toString());
      setSoftAlertPct(String(typed.tenant.softAlertPct));
      setRoutingMode(typed.tenant.routingMode);
      setPreferredProvider(typed.tenant.preferredProvider);
      setConfirmPaidUnlock(typed.tenant.paidCallsUnlocked);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to reach workspace.');
    } finally {
      setLoading(false);
    }
  }, []);

  const handleRunDiscovery = async (e: FormEvent) => {
    e.preventDefault();
    setRunningDiscovery(true);
    setErrorMessage(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/discovery/run', {
        method: 'POST',
        body: JSON.stringify({
          city: discoveryCity,
          region: discoveryRegion,
          categoryKey: discoveryCategory,
          limit: 50,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data?.error || 'Discovery run failed.');
        return;
      }
      setLeads(data.leads || []);
      setNotice(`Discovered & Scored ${data.savedCount} leads for ${discoveryCity} (${discoveryCategory})!`);
    } catch {
      setErrorMessage('Discovery run failed. Please check network connection.');
    } finally {
      setRunningDiscovery(false);
    }
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (user) {
        void loadOverview();
      } else {
        setOverview(null);
        setErrorMessage(null);
      }
    });
    return () => unsub();
  }, [loadOverview]);

  async function handleGoogleSignIn() {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Sign-in was cancelled or failed.');
    }
  }

  async function handleSignOut() {
    setNotice(null);
    await logOut();
    setOverview(null);
  }

  async function handleAddOffering(e: FormEvent) {
    e.preventDefault();
    setSavingOffering(true);
    setNotice(null);
    setErrorMessage(null);
    try {
      const res = await authFetch('/api/workspace/offerings', {
        method: 'POST',
        body: JSON.stringify({
          name: offeringName,
          description: offeringDesc,
          targetCategory: offeringCategory,
          priceRangeLabel: offeringPrice,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data?.error || 'Could not save offering.');
        return;
      }
      setOfferingName('');
      setOfferingDesc('');
      setOfferingPrice('');
      setNotice('Offering saved to workspace.');
      await loadOverview();
    } catch {
      setErrorMessage('Could not save offering.');
    } finally {
      setSavingOffering(false);
    }
  }

  async function handleAddPreset(e: FormEvent) {
    e.preventDefault();
    setSavingPreset(true);
    setNotice(null);
    setErrorMessage(null);
    try {
      const res = await authFetch('/api/workspace/presets', {
        method: 'POST',
        body: JSON.stringify({
          name: presetName,
          city: presetCity,
          region: presetRegion,
          countryCode: 'IN',
          categoryKey: 'dental_healthcare_clinic',
          sourceAdapter: presetSource,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data?.error || 'Could not save search preset.');
        return;
      }
      setPresetName('');
      setPresetCity('');
      setPresetRegion('');
      setNotice('Search preset saved.');
      await loadOverview();
    } catch {
      setErrorMessage('Could not save search preset.');
    } finally {
      setSavingPreset(false);
    }
  }

  async function handleSaveBudget(e: FormEvent) {
    e.preventDefault();
    setSavingBudget(true);
    setNotice(null);
    setErrorMessage(null);
    const parsedMonthly = Number(monthlyUsd);
    const parsedDaily = Number(dailyUsd);
    if (Number.isNaN(parsedMonthly) || parsedMonthly < 0 || Number.isNaN(parsedDaily) || parsedDaily < 0) {
      setErrorMessage('Spend limits must be zero or positive numbers.');
      setSavingBudget(false);
      return;
    }

    try {
      const res = await authFetch('/api/workspace/budget', {
        method: 'PATCH',
        body: JSON.stringify({
          monthlyAiBudgetMicros: Math.round(parsedMonthly * 1_000_000),
          dailyAiBudgetMicros: Math.round(parsedDaily * 1_000_000),
          softAlertPct: Number(softAlertPct),
          routingMode,
          preferredProvider,
          confirmPaidUnlock: parsedMonthly > 0 ? confirmPaidUnlock : false,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data?.error || 'Could not update spend controls.');
        return;
      }
      setNotice('Spend limit and routing preferences updated.');
      await loadOverview();
    } catch {
      setErrorMessage('Could not update spend controls.');
    } finally {
      setSavingBudget(false);
    }
  }

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-600 text-sm">
        Loading workspace…
      </div>
    );
  }

  if (!firebaseUser) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 px-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
          <div className="flex items-center gap-2.5 text-slate-900 mb-6">
            <ShieldCheck className="w-5 h-5 text-blue-700 shrink-0" />
            <span className="font-semibold text-base tracking-tight">B2B Sales Intelligence</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 text-balance">
            Private, invite-only workspace
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-slate-600">
            Sign in with an approved Google account to configure target markets, clinic offerings,
            and cost-controlled intelligence settings.
          </p>
          <div className="mt-6 pt-6 border-t border-slate-100 space-y-2 text-xs text-slate-500">
            <p>Primary seed market · Patna, Bihar</p>
            <p>Default spend cap · $0.00 monthly (strict manual unlock)</p>
            <p>Jurisdiction checklist · India (DPDP Act 2023)</p>
          </div>
          {authError && (
            <div className="mt-5 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
              {authError}
            </div>
          )}
          <button
            type="button"
            onClick={handleGoogleSignIn}
            className="mt-6 w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            Sign in with Google
          </button>
        </div>
      </div>
    );
  }

  const navItems: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'markets', label: 'Offerings & Markets', icon: Layers },
    { id: 'routing', label: 'AI Routing & Caps', icon: SlidersHorizontal },
    { id: 'crm', label: 'CRM Sync', icon: RefreshCw },
    { id: 'team', label: 'Team & Outreach', icon: Users },
    { id: 'activity', label: 'Activity Log', icon: History },
  ];

  const pageTitleMap: Record<NavTab, string> = {
    overview: 'Workspace Overview',
    markets: 'Offerings & Markets',
    routing: 'AI Routing & Spend Controls',
    crm: 'Google Sheets CRM Sync',
    team: 'Team Access & Outreach',
    activity: 'Security & Activity Log',
  };

  const canManageSettings = overview?.user.role === 'owner' || overview?.user.role === 'admin';
  const isOwner = overview?.user.role === 'owner';

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Sidebar */}
      <aside className="hidden md:flex w-64 shrink-0 flex-col bg-white border-r border-slate-200">
        <div className="px-6 py-5 border-b border-slate-200">
          <div className="text-base font-semibold tracking-tight text-slate-900 whitespace-nowrap">
            Sales Intelligence
          </div>
        </div>
        <nav className="flex-1 px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setNotice(null);
                  setErrorMessage(null);
                }}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-slate-100 text-slate-900'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
        <div className="px-5 py-4 border-t border-slate-200 space-y-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-900 truncate">
              {overview?.user.displayName || firebaseUser.email}
            </div>
            <div className="text-xs text-slate-500 truncate">
              {overview ? `${overview.user.role} · invite-only` : 'Verifying access…'}
            </div>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 px-6 md:px-8 flex items-center justify-between gap-8 bg-white border-b border-slate-200 shrink-0">
          <div className="text-sm font-medium text-slate-600 whitespace-nowrap truncate">
            Workspace / <span className="text-slate-900">{pageTitleMap[activeTab]}</span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden sm:inline text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
              Cap {overview ? formatUsdFromMicros(overview.tenant.monthlyAiBudgetMicros) : '$0.00'}/mo
            </span>
            <button
              type="button"
              onClick={() => setActiveTab('routing')}
              className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Spend Controls
            </button>
          </div>
        </header>

        {/* Mobile navigation row */}
        <div className="flex md:hidden items-center gap-1 px-4 py-2 bg-white border-b border-slate-200 overflow-x-auto">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
                activeTab === item.id ? 'bg-slate-900 text-white' : 'text-slate-600'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <main className="flex-1 px-6 md:px-8 py-8 max-w-6xl w-full mx-auto space-y-8">
          {errorMessage && (
            <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800 flex items-center justify-between gap-4">
              <span>{errorMessage}</span>
              <button
                type="button"
                onClick={() => void loadOverview()}
                className="text-xs font-medium underline whitespace-nowrap cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {notice && (
            <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 flex items-center gap-2">
              <Check className="w-4 h-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {loading && !overview ? (
            <div className="space-y-4">
              <div className="h-24 rounded-xl bg-white border border-slate-200 animate-pulse" />
              <div className="h-48 rounded-xl bg-white border border-slate-200 animate-pulse" />
            </div>
          ) : overview ? (
            <>
              {activeTab === 'overview' && (
                <div className="space-y-8">
                  <section>
                    <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
                      Phase 1: Sales Intelligence & Lead Discovery
                    </h1>
                    <p className="mt-1.5 text-sm text-slate-600 max-w-2xl">
                      Live OpenStreetMap data ingestion, Jaro-Winkler deduplication, and deterministic rule-based lead scoring.
                    </p>
                  </section>

                  {/* Discovery Run Trigger Card */}
                  <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                    <h2 className="text-base font-semibold text-slate-900">Run Business Discovery & Lead Scoring</h2>
                    <form onSubmit={handleRunDiscovery} className="grid grid-cols-1 sm:grid-cols-4 gap-4 items-end">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Target City</label>
                        <input
                          type="text"
                          required
                          value={discoveryCity}
                          onChange={(e) => setDiscoveryCity(e.target.value)}
                          placeholder="e.g. Austin"
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Region / State</label>
                        <input
                          type="text"
                          value={discoveryRegion}
                          onChange={(e) => setDiscoveryRegion(e.target.value)}
                          placeholder="e.g. TX"
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                        <select
                          value={discoveryCategory}
                          onChange={(e) => setDiscoveryCategory(e.target.value)}
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                        >
                          <option value="hvac">HVAC Services</option>
                          <option value="plumbing">Plumbing</option>
                          <option value="dental">Dental Practice</option>
                          <option value="medical">Medical / Clinic</option>
                          <option value="auto_repair">Auto Repair</option>
                          <option value="legal">Legal & Law Offices</option>
                          <option value="accounting">Tax & Accounting</option>
                          <option value="restaurant">Restaurants & Cafes</option>
                          <option value="general">General Business</option>
                        </select>
                      </div>
                      <button
                        type="submit"
                        disabled={runningDiscovery}
                        className="w-full px-4 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-sm font-medium transition-colors cursor-pointer whitespace-nowrap"
                      >
                        {runningDiscovery ? 'Discovering & Scoring…' : 'Run Live Search'}
                      </button>
                    </form>
                  </section>

                  {/* Scored Prospects Table */}
                  {leads.length > 0 && (
                    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                        <h2 className="text-base font-semibold text-slate-900">Scored Leads ({leads.length})</h2>
                        <span className="text-xs font-mono text-slate-500">Sorted by Quick Revenue Score</span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500 uppercase tracking-wider">
                              <th className="px-6 py-3">Business Name</th>
                              <th className="px-6 py-3">Website / Contact</th>
                              <th className="px-6 py-3">Quick Rev Score</th>
                              <th className="px-6 py-3">Long Term Score</th>
                              <th className="px-6 py-3">Key Opportunity Factors</th>
                              <th className="px-6 py-3">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 text-sm">
                            {leads.map((lead) => (
                              <tr key={lead.scoreId} className="hover:bg-slate-50">
                                <td className="px-6 py-4">
                                  <div className="font-semibold text-slate-900">{lead.displayName}</div>
                                  <div className="text-xs text-slate-500">{lead.address || lead.city || 'Address N/A'}</div>
                                </td>
                                <td className="px-6 py-4 text-xs">
                                  {/^https?:\/\//i.test(lead.websiteUrl ?? '') ? (
                                    <a
                                      href={lead.websiteUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="text-blue-700 hover:underline block truncate max-w-[180px]"
                                    >
                                      {lead.websiteUrl}
                                    </a>
                                  ) : (
                                    <span className="text-amber-700 bg-amber-50 px-2 py-0.5 rounded font-mono">No Website</span>
                                  )}
                                  <div className="text-slate-500 mt-0.5">{lead.phone || 'No phone listed'}</div>
                                </td>
                                <td className="px-6 py-4">
                                  <span className="font-mono font-bold text-emerald-700 bg-emerald-50 px-2 py-1 rounded">
                                    {lead.quickRevenueScore}/100
                                  </span>
                                </td>
                                <td className="px-6 py-4">
                                  <span className="font-mono font-bold text-blue-700 bg-blue-50 px-2 py-1 rounded">
                                    {lead.longTermScore}/100
                                  </span>
                                </td>
                                <td className="px-6 py-4 text-xs text-slate-600 max-w-xs">
                                  <ul className="list-disc list-inside space-y-0.5">
                                    {(lead.scoreBreakdown?.quickRevenueReasons || []).slice(0, 2).map((reason, idx) => (
                                      <li key={idx} className="truncate">{reason}</li>
                                    ))}
                                  </ul>
                                </td>
                                <td className="px-6 py-4">
                                  <button
                                    type="button"
                                    disabled={!lead.businessId}
                                    onClick={() => void handleAuditLead(lead)}
                                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-700 disabled:opacity-40 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
                                  >
                                    Audit Prospect
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  )}

                  {/* Flat 4-column metric strip */}
                  <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
                    <div className="p-5">
                      <div className="text-xs text-slate-500">Monthly AI Spend</div>
                      <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                        {formatUsdFromMicros(overview.monthlySpend.spentMicros)}
                      </div>
                      <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                        {overview.monthlySpend.callCount} calls this month
                      </div>
                    </div>
                    <div className="p-5">
                      <div className="text-xs text-slate-500">Monthly Hard Cap</div>
                      <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                        {formatUsdFromMicros(overview.tenant.monthlyAiBudgetMicros)}
                      </div>
                      <div className="mt-1 text-xs text-slate-500">
                        {overview.tenant.paidCallsUnlocked ? 'Manual unlock enabled' : 'Paid calls locked'}
                      </div>
                    </div>
                    <div className="p-5">
                      <div className="text-xs text-slate-500">Search Presets</div>
                      <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                        {overview.searchPresets.length}
                      </div>
                      <div className="mt-1 text-xs text-slate-500">Patna default · OSM / CSV</div>
                    </div>
                    <div className="p-5">
                      <div className="text-xs text-slate-500">Active Offerings</div>
                      <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                        {overview.offerings.length}
                      </div>
                      <div className="mt-1 text-xs text-slate-500">Dental & private clinics</div>
                    </div>
                  </section>

                  {/* Locked Scope & Data Sources */}
                  <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-6 py-4 border-b border-slate-200">
                        <h2 className="text-base font-semibold text-slate-900">Approved Data Sources</h2>
                      </div>
                      <div className="divide-y divide-slate-100">
                        {overview.dataSources.map((src) => (
                          <div key={src.id} className="px-6 py-3.5 flex items-center justify-between gap-4">
                            <span className="text-sm font-medium text-slate-900">{src.label}</span>
                            <span className="text-xs text-slate-500 whitespace-nowrap">
                              {src.requiresBillingVerification
                                ? 'Deferred · verify ToS'
                                : 'Phase 2 ready'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-6 py-4 border-b border-slate-200">
                        <h2 className="text-base font-semibold text-slate-900">Incremental Build Roadmap</h2>
                      </div>
                      <div className="divide-y divide-slate-100">
                        {ROADMAP_ITEMS.map((item) => (
                          <div key={item.phase} className="px-6 py-3 flex items-baseline justify-between gap-4">
                            <div className="text-sm text-slate-800">
                              <span className="font-mono text-xs text-slate-500 mr-2">{item.phase}</span>
                              {item.label}
                            </div>
                            <span className="text-xs text-slate-500 whitespace-nowrap shrink-0">
                              {item.state}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </section>

                  <section className="bg-white border border-slate-200 rounded-xl p-6">
                    <h2 className="text-base font-semibold text-slate-900">Compliance & Verification Notes</h2>
                    <p className="mt-2 text-sm text-slate-600 leading-relaxed max-w-3xl">
                      Primary jurisdiction is set to India (DPDP Act 2023). Provider pricing, free-tier
                      quotas, OpenStreetMap attribution policies, Google Places caching terms, and
                      statutory obligations remain flagged for official-source verification before
                      commercial launch. Documentation is maintained in <span className="font-mono text-xs">docs/</span>.
                    </p>
                  </section>
                </div>
              )}

              {activeTab === 'markets' && (
                <div className="space-y-8">
                  <section>
                    <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
                      Offerings & Target Markets
                    </h1>
                    <p className="mt-1.5 text-sm text-slate-600">
                      Configure single-location search presets and Mode 1 offerings used for
                      deterministic scoring and evidence-backed audits.
                    </p>
                  </section>

                  {/* Phase 3: Market Opportunity Discovery (Mode 2) */}
                  <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900">Market Opportunity Discovery</h2>
                      <p className="mt-1 text-sm text-slate-600 max-w-2xl">
                        Aggregates website gaps across a category run (≥10 prospects recommended), then synthesizes
                        software opportunities with build-cost, pricing and ARR estimates. Gap statistics are
                        deterministic; money figures are model assumptions.
                      </p>
                    </div>
                    <form onSubmit={handleAnalyzeMarket} className="grid grid-cols-1 sm:grid-cols-4 gap-4 items-end">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Past Market Run</label>
                        <select value={selectedMarketRun} onChange={(e) => void handleSelectMarketRun(e.target.value)}
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white">
                          <option value="">New run below…</option>
                          {marketRuns.map((r) => (
                            <option key={r.id} value={r.id}>{r.locationQuery} · {r.category} ({r.resultCount})</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                        <input type="text" value={marketCity} onChange={(e) => { setMarketCity(e.target.value); setSelectedMarketRun(''); }}
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white" />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                        <input type="text" value={marketCategory} onChange={(e) => setMarketCategory(e.target.value)}
                          className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white" />
                      </div>
                      <button type="submit" disabled={marketLoading}
                        className="px-4 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-sm font-medium cursor-pointer whitespace-nowrap">
                        {marketLoading ? 'Analyzing…' : selectedMarketRun ? 'Re-analyze Run' : 'Analyze Market'}
                      </button>
                    </form>
                    {marketError && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">{marketError}</div>}
                    {marketResult?.insufficientSample && (
                      <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                        Sample too small ({marketResult.aggregate.total} prospects, need ≥10) — showing deterministic gaps only; no opportunities synthesized.
                      </div>
                    )}
                    {marketResult?.aiBlocked && !marketResult.insufficientSample && (
                      <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">AI synthesis unavailable: {marketResult.aiBlocked}</div>
                    )}
                    {marketResult && (
                      <div className="overflow-x-auto">
                        <p className="text-xs text-slate-500 mb-2">
                          {marketResult.locationQuery} · {marketResult.category} — {marketResult.aggregate.total} prospects, {marketResult.aggregate.inspectedCount} inspected
                        </p>
                        <table className="w-full text-left text-sm border-collapse">
                          <thead>
                            <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500 uppercase tracking-wider">
                              <th className="px-4 py-2">Gap</th><th className="px-4 py-2">Count</th><th className="px-4 py-2">Share</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {marketResult.aggregate.flags.map((f) => (
                              <tr key={f.key}>
                                <td className="px-4 py-2 text-slate-700">{f.label}</td>
                                <td className="px-4 py-2 font-mono text-xs">{f.count}/{f.denominator}</td>
                                <td className="px-4 py-2">
                                  <span className="font-mono text-xs font-bold text-slate-900">{f.pct}%</span>
                                  <span className="ml-2 inline-block h-2 rounded bg-blue-100 align-middle" style={{ width: `${Math.max(2, f.pct)}%`, maxWidth: 160 }} />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {(marketResult?.opportunities?.length ?? storedOpps.length) > 0 && (
                      <div className="space-y-4">
                        <h3 className="text-sm font-semibold text-slate-900">Opportunities</h3>
                        {(marketResult?.opportunities?.length ? marketResult.opportunities : storedOpps).map((o) => (
                          <article key={o.id} className="border border-slate-200 rounded-lg p-4 space-y-2">
                            <div className="flex items-baseline justify-between gap-4">
                              <h4 className="text-sm font-semibold text-slate-900">{o.title}</h4>
                              <span className="text-xs font-mono text-slate-500 whitespace-nowrap">rank {o.rankScore}/100 · difficulty {o.difficultyLevel}</span>
                            </div>
                            <p className="text-xs text-slate-600 leading-relaxed">{o.proposedSolution}</p>
                            <p className="text-xs font-mono text-slate-700">
                              Build {o.estCostRange} · Price {o.estPricing} · Potential {o.estMrrPotential}
                            </p>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                              <div><p className="font-semibold text-emerald-800 mb-1">Verified facts</p>
                                <ul className="list-disc list-inside text-slate-600 space-y-0.5">{o.verifiedFacts.map((v, i) => <li key={i}>{v}</li>)}</ul></div>
                              <div><p className="font-semibold text-amber-800 mb-1">Assumptions</p>
                                <ul className="list-disc list-inside text-slate-600 space-y-0.5">{o.assumptions.map((v, i) => <li key={i}>{v}</li>)}</ul></div>
                              <div><p className="font-semibold text-slate-700 mb-1">Missing info</p>
                                <ul className="list-disc list-inside text-slate-600 space-y-0.5">{o.missingInformation.map((v, i) => <li key={i}>{v}</li>)}</ul></div>
                            </div>
                          </article>
                        ))}
                      </div>
                    )}
                  </section>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                    {/* Offerings List + Form */}
                    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-6 py-4 border-b border-slate-200">
                        <h2 className="text-base font-semibold text-slate-900">Offerings Catalog</h2>
                      </div>
                      <div className="divide-y divide-slate-100">
                        {overview.offerings.map((o) => (
                          <div key={o.id} className="px-6 py-4 space-y-1.5">
                            <div className="text-sm font-semibold text-slate-900">{o.name}</div>
                            <p className="text-xs text-slate-600 leading-relaxed">{o.description}</p>
                            <div className="text-xs text-slate-500">
                              {o.targetCategory}
                              {o.priceRangeLabel ? ` · ${o.priceRangeLabel}` : ''}
                            </div>
                          </div>
                        ))}
                      </div>
                      {canManageSettings && (
                        <form onSubmit={handleAddOffering} className="p-6 border-t border-slate-200 space-y-3">
                          <div className="text-sm font-medium text-slate-900">Add Offering</div>
                          <input
                            type="text"
                            required
                            value={offeringName}
                            onChange={(e) => setOfferingName(e.target.value)}
                            placeholder="Offering name"
                            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />
                          <textarea
                            required
                            rows={2}
                            value={offeringDesc}
                            onChange={(e) => setOfferingDesc(e.target.value)}
                            placeholder="Short description of problem solved"
                            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />
                          <div className="grid grid-cols-2 gap-3">
                            <input
                              type="text"
                              required
                              value={offeringCategory}
                              onChange={(e) => setOfferingCategory(e.target.value)}
                              placeholder="Category key"
                              className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                            />
                            <input
                              type="text"
                              value={offeringPrice}
                              onChange={(e) => setOfferingPrice(e.target.value)}
                              placeholder="Price range label"
                              className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={savingOffering}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>{savingOffering ? 'Saving…' : 'Save Offering'}</span>
                          </button>
                        </form>
                      )}
                    </section>

                    {/* Search Presets List + Form */}
                    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-6 py-4 border-b border-slate-200">
                        <h2 className="text-base font-semibold text-slate-900">Single-Location Search Presets</h2>
                      </div>
                      <div className="divide-y divide-slate-100">
                        {overview.searchPresets.map((p) => (
                          <div key={p.id} className="px-6 py-4 flex items-start justify-between gap-4">
                            <div>
                              <div className="text-sm font-semibold text-slate-900">{p.name}</div>
                              <div className="mt-1 text-xs text-slate-500">
                                {p.city}, {p.region} · {p.sourceAdapter === 'osm_overpass' ? 'OpenStreetMap' : 'CSV Import'}
                              </div>
                            </div>
                            <span className="text-xs text-slate-500 whitespace-nowrap">
                              {p.isDefault ? 'Primary seed' : 'Secondary'}
                            </span>
                          </div>
                        ))}
                      </div>
                      {canManageSettings && (
                        <form onSubmit={handleAddPreset} className="p-6 border-t border-slate-200 space-y-3">
                          <div className="text-sm font-medium text-slate-900">Add Search Preset</div>
                          <input
                            type="text"
                            required
                            value={presetName}
                            onChange={(e) => setPresetName(e.target.value)}
                            placeholder="Preset label"
                            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />
                          <div className="grid grid-cols-2 gap-3">
                            <input
                              type="text"
                              required
                              value={presetCity}
                              onChange={(e) => setPresetCity(e.target.value)}
                              placeholder="City"
                              className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                            />
                            <input
                              type="text"
                              required
                              value={presetRegion}
                              onChange={(e) => setPresetRegion(e.target.value)}
                              placeholder="State / Region"
                              className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                            />
                          </div>
                          <select
                            value={presetSource}
                            onChange={(e) => setPresetSource(e.target.value as 'osm_overpass' | 'csv_import')}
                            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                          >
                            <option value="osm_overpass">OpenStreetMap (Overpass API)</option>
                            <option value="csv_import">Manual CSV Import</option>
                          </select>
                          <button
                            type="submit"
                            disabled={savingPreset}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>{savingPreset ? 'Saving…' : 'Save Preset'}</span>
                          </button>
                        </form>
                      )}
                    </section>
                  </div>
                </div>
              )}

              {activeTab === 'routing' && (
                <div className="space-y-8">
                  <section>
                    <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
                      AI Routing & Spend Controls
                    </h1>
                    <p className="mt-1.5 text-sm text-slate-600 max-w-2xl">
                      The server-side budget circuit breaker blocks every paid or unapproved AI call
                      when the monthly hard cap is $0.00. API keys stay strictly on the server.
                    </p>
                  </section>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                    <form
                      onSubmit={handleSaveBudget}
                      className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
                    >
                      <div className="flex items-center justify-between">
                        <h2 className="text-base font-semibold text-slate-900">Hard Budget Circuit Breaker</h2>
                        <Lock className="w-4 h-4 text-slate-400" />
                      </div>

                      <div className="grid grid-cols-2 gap-4">
                        <label className="space-y-1.5 block">
                          <span className="text-xs font-medium text-slate-700">Monthly Cap (USD)</span>
                          <input
                            type="number"
                            step="0.50"
                            min="0"
                            max="500"
                            disabled={!isOwner}
                            value={monthlyUsd}
                            onChange={(e) => setMonthlyUsd(e.target.value)}
                            className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-slate-300 bg-white disabled:bg-slate-50"
                          />
                        </label>
                        <label className="space-y-1.5 block">
                          <span className="text-xs font-medium text-slate-700">Daily Cap (USD)</span>
                          <input
                            type="number"
                            step="0.25"
                            min="0"
                            max="100"
                            disabled={!isOwner}
                            value={dailyUsd}
                            onChange={(e) => setDailyUsd(e.target.value)}
                            className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-slate-300 bg-white disabled:bg-slate-50"
                          />
                        </label>
                      </div>

                      <div className="grid grid-cols-2 gap-4">
                        <label className="space-y-1.5 block">
                          <span className="text-xs font-medium text-slate-700">Routing Mode</span>
                          <select
                            disabled={!isOwner}
                            value={routingMode}
                            onChange={(e) => setRoutingMode(e.target.value as 'auto' | 'manual')}
                            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white disabled:bg-slate-50"
                          >
                            <option value="auto">Automatic (task tier)</option>
                            <option value="manual">Manual pin</option>
                          </select>
                        </label>
                        <label className="space-y-1.5 block">
                          <span className="text-xs font-medium text-slate-700">Preferred Provider</span>
                          <select
                            disabled={!isOwner}
                            value={preferredProvider}
                            onChange={(e) =>
                              setPreferredProvider(
                                e.target.value as 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'ollama',
                              )
                            }
                            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white disabled:bg-slate-50"
                          >
                            <option value="gemini">Gemini</option>
                            <option value="ollama">Ollama (local, free)</option>
                            <option value="openai">OpenAI (stub)</option>
                            <option value="anthropic">Anthropic (stub)</option>
                            <option value="openrouter">OpenRouter (stub)</option>
                          </select>
                        </label>
                      </div>

                      <label className="space-y-1.5 block">
                        <span className="text-xs font-medium text-slate-700">Soft Alert Threshold (%)</span>
                        <input
                          type="number"
                          min="10"
                          max="100"
                          disabled={!isOwner}
                          value={softAlertPct}
                          onChange={(e) => setSoftAlertPct(e.target.value)}
                          className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-slate-300 bg-white disabled:bg-slate-50"
                        />
                      </label>

                      {Number(monthlyUsd) > 0 && (
                        <label className="flex items-start gap-2.5 text-xs text-slate-700">
                          <input
                            type="checkbox"
                            checked={confirmPaidUnlock}
                            onChange={(e) => setConfirmPaidUnlock(e.target.checked)}
                            className="mt-0.5 rounded border-slate-300"
                          />
                          <span>
                            I explicitly approve unlocking AI calls up to the configured monthly hard
                            cap after verifying provider pricing and data-training policies.
                          </span>
                        </label>
                      )}

                      {isOwner && (
                        <button
                          type="submit"
                          disabled={savingBudget}
                          className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                        >
                          {savingBudget ? 'Saving…' : 'Save Spend Policy'}
                        </button>
                      )}
                    </form>

                    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-6 py-4 border-b border-slate-200">
                        <h2 className="text-base font-semibold text-slate-900">Provider Adapters</h2>
                      </div>
                      <div className="divide-y divide-slate-100">
                        {overview.aiProviders.map((provider) => (
                          <div key={provider.id} className="px-6 py-4 flex items-start justify-between gap-4">
                            <div>
                              <div className="text-sm font-semibold text-slate-900 capitalize">
                                {provider.id}
                              </div>
                              <div className="mt-1 text-xs text-slate-500">{provider.phaseNote}</div>
                            </div>
                            <span className="text-xs text-slate-600 whitespace-nowrap">
                              {provider.isImplemented
                                ? provider.isConfigured
                                  ? 'Key detected'
                                  : 'Awaiting key'
                                : 'Stub only'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>
                  </div>
                </div>
              )}

              {activeTab === 'crm' && (
                <div className="space-y-6">
                  <section>
                    <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Google Sheets CRM Sync</h1>
                    <p className="mt-1.5 text-sm text-slate-600 max-w-2xl">
                      Bi-directional sync guarded by human approval: preview and request first — a reviewer
                      must approve before anything is written to the sheet. Sheet edits (Status column) poll
                      back automatically every 60s for previously approved sheets.
                    </p>
                  </section>

                  <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Google Sheet ID</label>
                        <input type="text" value={crmSheetId} onChange={(e) => setCrmSheetId(e.target.value)}
                          placeholder="e.g. 1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"
                          className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-300 bg-white" />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Google Access Token (optional, never stored)</label>
                        <input type="password" value={crmToken} onChange={(e) => setCrmToken(e.target.value)}
                          placeholder="Leave blank to use server service account"
                          className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-300 bg-white" />
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={crmBusy || !crmSheetId.trim()} onClick={() => void handleCrmPreview()}
                        className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-700 disabled:opacity-50 text-white text-sm font-medium cursor-pointer">Preview Sync</button>
                      <button type="button" disabled={crmBusy || !crmSheetId.trim()} onClick={() => void handleCrmRequest()}
                        className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-sm font-medium cursor-pointer">Request Approval</button>
                      <button type="button" disabled={crmBusy || !crmSheetId.trim()} onClick={() => void handleCrmPull()}
                        className="px-4 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-800 text-sm font-medium cursor-pointer">Pull Sheet Updates</button>
                    </div>
                    {crmError && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">{crmError}</div>}
                    {crmMessage && <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">{crmMessage}</div>}
                    {crmPreview && (
                      <p className="text-sm text-slate-700">
                        Preview: <span className="font-mono font-bold">{crmPreview.creates}</span> to create ·{' '}
                        <span className="font-mono font-bold">{crmPreview.updates}</span> to update ·{' '}
                        <span className="font-mono font-bold">{crmPreview.skips}</span> unchanged ·{' '}
                        <span className="font-mono font-bold">{crmPreview.conflicts}</span> conflict(s)
                      </p>
                    )}
                  </section>

                  <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-6 py-4 border-b border-slate-200">
                      <h2 className="text-base font-semibold text-slate-900">Sync Approvals</h2>
                    </div>
                    {crmApprovals.length === 0 ? (
                      <div className="p-8 text-sm text-slate-500">No sync approvals yet.</div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                          <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                            <tr><th className="px-6 py-3 font-medium">Requested</th><th className="px-6 py-3 font-medium">Sheet</th><th className="px-6 py-3 font-medium">Preview</th><th className="px-6 py-3 font-medium">Status</th><th className="px-6 py-3 font-medium">Action</th></tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {crmApprovals.map((a) => (
                              <tr key={a.id}>
                                <td className="px-6 py-3 font-mono text-xs text-slate-500 whitespace-nowrap">{formatDate(a.createdAt)}</td>
                                <td className="px-6 py-3 font-mono text-xs text-slate-600 max-w-[160px] truncate">{a.payloadSummary?.sheetId || '—'}</td>
                                <td className="px-6 py-3 text-xs text-slate-600 whitespace-nowrap">
                                  {a.payloadSummary?.preview ? `${a.payloadSummary.preview.creates ?? 0} create · ${a.payloadSummary.preview.updates ?? 0} update` : '—'}
                                </td>
                                <td className="px-6 py-3"><span className="px-2 py-0.5 rounded-full bg-slate-100 text-xs font-mono text-slate-700">{a.status}</span></td>
                                <td className="px-6 py-3 whitespace-nowrap">
                                  {a.status === 'pending' ? (
                                    <span className="flex gap-2">
                                      <button type="button" disabled={crmBusy} onClick={() => void handleCrmApprove(a)}
                                        className="px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer">Approve &amp; Execute</button>
                                      <button type="button" disabled={crmBusy} onClick={() => void handleCrmReject(a)}
                                        className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-medium cursor-pointer">Reject</button>
                                    </span>
                                  ) : <span className="text-xs text-slate-400">—</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                </div>
              )}

              {activeTab === 'team' && (
                <div className="space-y-6">
                  <section>
                    <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Team Access &amp; Outreach</h1>
                    <p className="mt-1.5 text-sm text-slate-600 max-w-2xl">
                      Invite teammates (they sign in with Google using the invited email), manage roles, log
                      outreach, and sweep expired records. Owner/admin only for team controls.
                    </p>
                  </section>
                  {teamErr && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">{teamErr}</div>}
                  {teamMsg && <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">{teamMsg}</div>}

                  {canManageSettings ? (
                    <>
                      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                        <h2 className="text-base font-semibold text-slate-900">Invite Teammate</h2>
                        <form onSubmit={handleCreateInvite} className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                          <input type="email" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="teammate@example.com"
                            className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white" />
                          <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value)} className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white">
                            <option value="viewer">Viewer</option><option value="sales_rep">Sales Rep</option>
                            <option value="analyst">Analyst</option><option value="admin">Admin</option>
                          </select>
                          <button type="submit" className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium cursor-pointer">Create Invite</button>
                        </form>
                        {issuedToken && (
                          <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 break-all">
                            Share this token with the invitee out-of-band (shown once): <span className="font-mono font-bold">{issuedToken}</span>
                          </div>
                        )}
                        {invites.length > 0 && (
                          <ul className="divide-y divide-slate-100 text-sm">
                            {invites.map((inv) => (
                              <li key={inv.id} className="py-2 flex items-center justify-between gap-4">
                                <span className="text-slate-700">{inv.email} · {inv.role} · expires {formatDate(inv.expiresAt)}{inv.acceptedAt ? ' · accepted' : ''}</span>
                                {!inv.acceptedAt && (
                                  <button type="button" onClick={() => void handleRevokeInvite(inv.id)} className="text-xs font-medium text-red-700 hover:underline cursor-pointer">Revoke</button>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </section>

                      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                        <div className="px-6 py-4 border-b border-slate-200"><h2 className="text-base font-semibold text-slate-900">Users</h2></div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-sm">
                            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                              <tr><th className="px-6 py-3 font-medium">Email</th><th className="px-6 py-3 font-medium">Role</th><th className="px-6 py-3 font-medium">Status</th><th className="px-6 py-3 font-medium">Last Login</th></tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {teamUsers.map((u) => (
                                <tr key={u.id}>
                                  <td className="px-6 py-3 text-slate-700">{u.email}{u.id === overview.user.id ? ' (you)' : ''}</td>
                                  <td className="px-6 py-3">
                                    <select value={u.role} disabled={u.id === overview.user.id}
                                      onChange={(e) => void handleUpdateUser(u.id, { role: e.target.value })}
                                      className="px-2 py-1 text-xs rounded-lg border border-slate-300 bg-white disabled:opacity-50">
                                      {['owner', 'admin', 'analyst', 'sales_rep', 'viewer'].map((r) => <option key={r} value={r}>{r}</option>)}
                                    </select>
                                  </td>
                                  <td className="px-6 py-3">
                                    <select value={u.status} disabled={u.id === overview.user.id}
                                      onChange={(e) => void handleUpdateUser(u.id, { status: e.target.value })}
                                      className="px-2 py-1 text-xs rounded-lg border border-slate-300 bg-white disabled:opacity-50">
                                      {['invited', 'active', 'suspended'].map((s) => <option key={s} value={s}>{s}</option>)}
                                    </select>
                                  </td>
                                  <td className="px-6 py-3 font-mono text-xs text-slate-500">{u.lastLoginAt ? formatDate(new Date(u.lastLoginAt).toISOString()) : '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </section>
                    </>
                  ) : (
                    <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-600">Team controls require owner/admin. Your role: {overview.user.role}.</div>
                  )}

                  <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                    <h2 className="text-base font-semibold text-slate-900">Log Outreach</h2>
                    <form onSubmit={handleLogOutreach} className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                      <select value={outBusinessId} onChange={(e) => setOutBusinessId(e.target.value)} className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white">
                        <option value="">Select a discovered lead…</option>
                        {leads.filter((l) => l.businessId).map((l) => <option key={l.scoreId} value={l.businessId}>{l.displayName}</option>)}
                      </select>
                      <select value={outChannel} onChange={(e) => setOutChannel(e.target.value)} className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white">
                        <option value="email">Email</option><option value="phone">Phone</option><option value="dm">DM</option><option value="in_person">In person</option>
                      </select>
                      <select value={outStatus} onChange={(e) => setOutStatus(e.target.value)} className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white">
                        <option value="drafted">Drafted</option><option value="sent">Sent</option><option value="replied">Replied</option>
                        <option value="objection">Objection</option><option value="converted">Converted</option>
                        <option value="closed_lost">Closed lost</option><option value="do_not_contact">Do not contact</option>
                      </select>
                      <input type="text" value={outNotes} onChange={(e) => setOutNotes(e.target.value)} placeholder="Notes (max 1000 chars)"
                        className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white sm:col-span-2" />
                      <div className="flex gap-2 items-center">
                        <input type="date" value={outFollowUp} onChange={(e) => setOutFollowUp(e.target.value)} aria-label="Next follow-up date"
                          className="px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white" />
                        <button type="submit" className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-700 text-white text-sm font-medium cursor-pointer whitespace-nowrap">Log</button>
                      </div>
                    </form>
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900 mb-2">Follow-ups Due ({followUps.length})</h3>
                      {followUps.length === 0 ? <p className="text-xs text-slate-500">Nothing due.</p> : (
                        <ul className="divide-y divide-slate-100 text-sm">
                          {followUps.map((f) => (
                            <li key={f.id} className="py-2 flex justify-between gap-4">
                              <span className="text-slate-700">{f.businessName} · {f.status}</span>
                              <span className="font-mono text-xs text-amber-800">{formatDate(f.nextFollowUpAt)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </section>

                  {isOwner && (
                    <section className="bg-white border border-red-200 rounded-xl p-6 space-y-3">
                      <h2 className="text-base font-semibold text-slate-900">Data Retention</h2>
                      <p className="text-sm text-slate-600">Delete business records whose retention has expired (365-day default for newly discovered prospects). This cannot be undone.</p>
                      <button type="button" onClick={() => void handleRetentionSweep()}
                        className="px-4 py-2 rounded-lg bg-red-700 hover:bg-red-800 text-white text-sm font-medium cursor-pointer">Run Retention Sweep (365d)</button>
                    </section>
                  )}
                </div>
              )}

              {activeTab === 'activity' && (
                <div className="space-y-6">
                  <section>
                    <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
                      Security & Activity Log
                    </h1>
                    <p className="mt-1.5 text-sm text-slate-600">
                      Append-only record of workspace configuration and access events. Credentials,
                      tokens, and unnecessary contact details are stripped before write.
                    </p>
                  </section>

                  <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                    {overview.recentAuditLogs.length === 0 ? (
                      <div className="p-8 text-sm text-slate-500">
                        No activity events recorded yet.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                          <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                            <tr>
                              <th className="px-6 py-3 font-medium">Action</th>
                              <th className="px-6 py-3 font-medium">Resource</th>
                              <th className="px-6 py-3 font-medium">Time</th>
                              <th className="px-6 py-3 font-medium">Details</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {overview.recentAuditLogs.map((entry) => (
                              <tr key={entry.id} className="hover:bg-slate-50">
                                <td className="px-6 py-3 font-mono text-xs text-slate-900 whitespace-nowrap">
                                  {entry.action}
                                </td>
                                <td className="px-6 py-3 text-xs text-slate-600 whitespace-nowrap">
                                  {entry.resourceType}
                                </td>
                                <td className="px-6 py-3 font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                                  {formatDate(entry.createdAt)}
                                </td>
                                <td className="px-6 py-3 font-mono text-xs text-slate-500 max-w-xs truncate">
                                  {JSON.stringify(entry.metadata)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                </div>
              )}
            </>
          ) : null}
        </main>
      </div>

      {/* Phase 2: slide-out audit drawer — inspector facts always shown; AI sections when generated */}
      {auditLead && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <button type="button" aria-label="Close audit drawer" onClick={() => setAuditLead(null)} className="absolute inset-0 bg-slate-900/40 cursor-default" />
          <aside className="relative w-full max-w-xl bg-white h-full overflow-y-auto shadow-xl p-6 space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">{auditLead.displayName}</h2>
                <p className="text-xs text-slate-500">Evidence-backed business audit{auditData?.cached ? ' · cached result' : ''}</p>
              </div>
              <button type="button" onClick={() => setAuditLead(null)} className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer">Close ✕</button>
            </div>
            {auditLoading && <p className="text-sm text-slate-500">Inspecting website and generating audit…</p>}
            {auditError && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">{auditError}</div>}
            {auditData && (
              <>
                <section className="space-y-2">
                  <h3 className="text-sm font-semibold text-slate-900">Website Inspection (deterministic)</h3>
                  <div className="text-xs text-slate-600 space-y-1">
                    <p>Reachable: <span className="font-mono">{auditData.inspection.reachable ? 'yes' : 'no'}{auditData.inspection.httpStatus ? ` · HTTP ${auditData.inspection.httpStatus}` : ''}{auditData.inspection.latencyMs != null ? ` · ${auditData.inspection.latencyMs}ms` : ''} · HTTPS: {auditData.inspection.https ? 'yes' : 'no'}</span></p>
                    {auditData.inspection.title && <p>Title: {auditData.inspection.title}</p>}
                    {auditData.inspection.metaDescription && <p>Meta: {auditData.inspection.metaDescription}</p>}
                    {auditData.inspection.error && <p className="text-red-700">{auditData.inspection.error}</p>}
                    {auditData.inspection.technologies.length > 0 && (
                      <p className="flex flex-wrap gap-1">{auditData.inspection.technologies.map((t) => (
                        <span key={t} className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-mono">{t}</span>
                      ))}</p>
                    )}
                    {auditData.inspection.gaps.length > 0 && (
                      <ul className="list-disc list-inside text-amber-800">{auditData.inspection.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul>
                    )}
                  </div>
                </section>
                {auditData.aiBlocked && !auditData.audit && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                    AI audit unavailable: {auditData.aiBlocked}
                  </div>
                )}
                {auditData.audit && (
                  <>
                    <section className="space-y-2">
                      <h3 className="text-sm font-semibold text-slate-900">Summary</h3>
                      <p className="text-sm text-slate-700 leading-relaxed">{auditData.audit.summary}</p>
                      <p className="text-xs text-slate-500 leading-relaxed">{auditData.audit.reasoning}</p>
                    </section>
                    <section className="space-y-2">
                      <h3 className="text-sm font-semibold text-slate-900">Verified Facts</h3>
                      {auditData.audit.evidence.length === 0 ? <p className="text-xs text-slate-500">None cited.</p> : (
                        <ul className="space-y-1.5 text-xs text-slate-700">
                          {auditData.audit.evidence.map((e, i) => (
                            <li key={i} className="border-l-2 border-emerald-300 pl-2">{e.claim}
                              <span className="block text-slate-400 font-mono">{e.sourceRef}{e.sourceUrl ? ` · ${e.sourceUrl}` : ''}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                    <section className="space-y-2">
                      <h3 className="text-sm font-semibold text-slate-900">Assumptions <span className="text-xs font-normal text-slate-500">(confidence: {auditData.audit.assumptions_and_uncertainty.confidence})</span></h3>
                      <ul className="list-disc list-inside text-xs text-slate-700 space-y-1">
                        {auditData.audit.assumptions_and_uncertainty.assumptions.map((a, i) => <li key={i}>{a}</li>)}
                        {auditData.audit.assumptions_and_uncertainty.uncertainty_notes.map((a, i) => <li key={`u${i}`} className="text-slate-500">{a}</li>)}
                      </ul>
                    </section>
                    <section className="space-y-2">
                      <h3 className="text-sm font-semibold text-slate-900">Missing Info</h3>
                      <ul className="list-disc list-inside text-xs text-slate-700 space-y-1">
                        {auditData.audit.missing_information.map((m, i) => <li key={i}>{m}</li>)}
                      </ul>
                    </section>
                  </>
                )}
                {auditData.outreach && (
                  <section className="space-y-3 border-t border-slate-200 pt-4">
                    <h3 className="text-sm font-semibold text-slate-900">Outreach Playbook <span className="text-xs font-normal text-slate-400">(draft — human approval required before sending)</span></h3>
                    {auditData.outreach.emailSequence.map((em) => (
                      <div key={em.step} className="space-y-1">
                        <p className="text-xs font-semibold text-slate-800">Email {em.step} · day {em.sendDayOffset}: {em.subject}</p>
                        <p className="text-xs text-slate-600 whitespace-pre-wrap">{em.body}</p>
                      </div>
                    ))}
                    <div><p className="text-xs font-semibold text-slate-800">LinkedIn note</p><p className="text-xs text-slate-600 whitespace-pre-wrap">{auditData.outreach.linkedinNote}</p></div>
                    <div><p className="text-xs font-semibold text-slate-800">Call opening</p><p className="text-xs text-slate-600 whitespace-pre-wrap">{auditData.outreach.callScript}</p></div>
                    <div>
                      <p className="text-xs font-semibold text-slate-800">Objection handling</p>
                      <ul className="text-xs text-slate-600 space-y-1">{auditData.outreach.objections.map((o, i) => (
                        <li key={i}><span className="font-medium">“{o.objection}”</span> → {o.response}</li>
                      ))}</ul>
                    </div>
                  </section>
                )}
                {auditData.outreach == null && auditData.audit && auditData.aiBlocked && (
                  <p className="text-xs text-amber-800">Outreach playbook unavailable: {auditData.aiBlocked}</p>
                )}
              </>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
