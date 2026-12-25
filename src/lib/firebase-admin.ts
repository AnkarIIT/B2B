import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getServerEnv } from '../../server/config/env.ts';

const adminApp = getApps().length
  ? getApp()
  : initializeApp({
      projectId: getServerEnv().FIREBASE_PROJECT_ID,
    });

export const adminAuth = getAuth(adminApp);
