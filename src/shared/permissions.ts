export type UserRole = 'owner' | 'admin' | 'analyst' | 'sales_rep' | 'viewer';

export type Permission =
  | 'workspace:read'
  | 'workspace:manage_settings'
  | 'workspace:manage_budget'
  | 'workspace:manage_invites'
  | 'workspace:view_audit_logs'
  | 'offerings:manage'
  | 'searches:run'
  | 'audits:generate'
  | 'outreach:log'
  | 'outreach:approve'
  | 'crm:sync'
  | 'approvals:review'
  | 'data:delete';

export const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  owner: new Set<Permission>([
    'workspace:read',
    'workspace:manage_settings',
    'workspace:manage_budget',
    'workspace:manage_invites',
    'workspace:view_audit_logs',
    'offerings:manage',
    'searches:run',
    'audits:generate',
    'outreach:log',
    'outreach:approve',
    'crm:sync',
    'approvals:review',
    'data:delete',
  ]),
  admin: new Set<Permission>([
    'workspace:read',
    'workspace:manage_settings',
    'workspace:manage_invites',
    'workspace:view_audit_logs',
    'offerings:manage',
    'searches:run',
    'audits:generate',
    'outreach:log',
    'outreach:approve',
    'crm:sync',
    'approvals:review',
  ]),
  analyst: new Set<Permission>([
    'workspace:read',
    'searches:run',
    'audits:generate',
    'outreach:log',
  ]),
  sales_rep: new Set<Permission>([
    'workspace:read',
    'outreach:log',
  ]),
  viewer: new Set<Permission>(['workspace:read']),
};

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}
