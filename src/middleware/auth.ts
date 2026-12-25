import type { Request, Response, NextFunction } from 'express';
import { adminAuth } from '../lib/firebase-admin.ts';
import { resolveOrBootstrapUser, type WorkspaceUser } from '../db/repository.ts';
import { hasPermission, type Permission } from '../shared/permissions.ts';
import type { AuthProviderAdapter, VerifiedIdentity } from '../shared/contracts.ts';

class FirebaseAuthAdapter implements AuthProviderAdapter {
  async verifyBearerHeader(authorizationHeader: string | undefined): Promise<VerifiedIdentity> {
    if (!authorizationHeader || !authorizationHeader.startsWith('Bearer ')) {
      throw new Error('MISSING_TOKEN');
    }
    const token = authorizationHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new Error('EMPTY_TOKEN');
    }
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email || decoded.email_verified === false) {
      throw new Error('UNVERIFIED_EMAIL');
    }
    return {
      uid: decoded.uid,
      email: decoded.email,
      displayName: typeof decoded.name === 'string' ? decoded.name : undefined,
      secondFactorUsed: Boolean(decoded.firebase?.sign_in_second_factor),
    };
  }
}

export const authAdapter: AuthProviderAdapter = new FirebaseAuthAdapter();

export interface AuthRequest extends Request {
  identity?: VerifiedIdentity;
  workspaceUser?: WorkspaceUser;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  let identity: VerifiedIdentity;
  try {
    identity = await authAdapter.verifyBearerHeader(req.headers.authorization);
  } catch (error) {
    console.error('[Auth] Token verification failed:', error instanceof Error ? error.message : 'unknown');
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  try {
    const workspaceUser = await resolveOrBootstrapUser({
      uid: identity.uid,
      email: identity.email,
      displayName: identity.displayName,
      secondFactorUsed: identity.secondFactorUsed,
      ip: req.ip,
    });

    if (!workspaceUser) {
      res.status(403).json({
        error: 'Access denied. This workspace is invite-only and your account is not approved.',
      });
      return;
    }

    req.identity = identity;
    req.workspaceUser = workspaceUser;
    next();
  } catch (error) {
    console.error('[Auth] User resolution failed:', error);
    res.status(500).json({ error: 'Unable to verify workspace membership. Please try again.' });
  }
};

export function requirePermission(permission: Permission) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    const role = req.workspaceUser?.role;
    if (!role || !hasPermission(role, permission)) {
      res.status(403).json({ error: 'You do not have permission to perform this action.' });
      return;
    }
    next();
  };
}
