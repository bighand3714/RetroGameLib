import { createContext, useContext } from 'react';
import type { AuthStatusPayload } from '../api/accountClient';
import type { AuthProfile } from '../api/authStorage';

export type AuthMode = 'loading' | 'accounts' | 'uninitialized' | 'legacy';

export interface AuthContextValue {
  mode: AuthMode;
  status: AuthStatusPayload | null;
  profiles: AuthProfile[];
  activeProfile: AuthProfile | null;
  hasEntered: boolean;
  switcherOpen: boolean;
  authError: string;
  login: (handle: string, password: string) => Promise<void>;
  selectProfile: (profileId: string) => void;
  logoutProfile: (profileId: string) => Promise<void>;
  removeProfile: (profileId: string) => Promise<void>;
  refreshProfiles: () => void;
  openSwitcher: () => void;
  closeSwitcher: () => void;
  retryStatus: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
