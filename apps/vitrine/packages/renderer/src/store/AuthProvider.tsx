import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AccountGate } from '../components/AccountGate';
import { accountClient, type AuthStatusPayload, type AccountRequestError } from '../api/accountClient';
import {
  AUTH_EXPIRED_EVENT,
  clearAuthDevice,
  deviceRegistrationPayload,
  getActiveProfileId,
  loadProfiles,
  persistLoginDevice,
  profileFromLogin,
  removeProfile as removeStoredProfile,
  setActiveProfileId,
  upsertProfile,
  updateProfile,
  type AuthProfile,
  type LoginResponse,
} from '../api/authStorage';
import { AuthContext, type AuthContextValue, type AuthMode } from './authContext';
import { isNativeHostAvailable } from '../utils/androidHost';

const STATUS_CACHE_KEY = 'vitrine_auth_status_v1';

function readCachedStatus(): AuthStatusPayload | null {
  try {
    const raw = localStorage.getItem(STATUS_CACHE_KEY);
    return raw ? (JSON.parse(raw) as AuthStatusPayload) : null;
  } catch {
    return null;
  }
}

function cacheStatus(status: AuthStatusPayload): void {
  try {
    localStorage.setItem(STATUS_CACHE_KEY, JSON.stringify(status));
  } catch {
    // ignore
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [mode, setMode] = useState<AuthMode>('loading');
  const [status, setStatus] = useState<AuthStatusPayload | null>(null);
  const [profiles, setProfiles] = useState<AuthProfile[]>(() => loadProfiles());
  const [activeId, setActiveId] = useState(() => getActiveProfileId());
  const [hasEntered, setHasEntered] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [authError, setAuthError] = useState('');

  const refreshProfiles = useCallback(() => {
    setProfiles(loadProfiles());
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const next = await accountClient.getStatus();
      setStatus(next);
      cacheStatus(next);
      setAuthError('');
      if (next.accounts_initialized) {
        const currentId = getActiveProfileId();
        const loadedProfiles = loadProfiles();
        setProfiles(loadedProfiles);
        setActiveId(currentId);
        // 自动恢复上一次选中的本机档案（主屏与副屏一致）。只有它仍然存在且会话有效才直接进入；
        // 首次使用、已退出登录、登录失效或档案被移除时，仍展示账户选择 / 登录门禁。
        const canResumeProfile = loadedProfiles.some(
          (profile) => profile.id === currentId && !profile.requiresLogin
        );
        setHasEntered(canResumeProfile);
        setSwitcherOpen(false);
        setMode('accounts');
      } else {
        setProfiles([]);
        setActiveId('');
        setHasEntered(false);
        setMode('uninitialized');
      }
    } catch (err) {
      const cached = readCachedStatus();
      if (cached?.accounts_initialized) {
        // 曾确认是账户模式但暂时连不上：仍展示缓存档案，进入后可走离线本地数据。
        setStatus(cached);
        const loadedProfiles = loadProfiles();
        const currentId = getActiveProfileId();
        setProfiles(loadedProfiles);
        setActiveId(currentId);
        const canResumeProfile = loadedProfiles.some(
          (profile) => profile.id === currentId && !profile.requiresLogin
        );
        setHasEntered(canResumeProfile);
        setSwitcherOpen(false);
        setMode('accounts');
        setAuthError('暂时无法连接服务端。可先用本机缓存档案进入离线模式，联网后需重新确认登录。');
      } else {
        if (isNativeHostAvailable()) {
          // Android 掌机端始终连服务端账号服务：连接失败时停在登录门禁并提示，不切到本机独立模式
          setStatus(null);
          setProfiles(loadProfiles());
          setActiveId(getActiveProfileId());
          setHasEntered(false);
          setSwitcherOpen(false);
          setMode('accounts');
          setAuthError('无法连接服务端账号服务。请检查网络连接，并在右下角 App 设置中确认服务端地址。');
        } else {
          // 旧服务端没有账户接口时保持兼容模式；其他网络失败也允许本地离线运行。
          setMode('legacy');
          setHasEntered(true);
        }
      }
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const activeProfile = useMemo(
    () => profiles.find((profile) => profile.id === activeId) || null,
    [profiles, activeId]
  );

  useEffect(() => {
    const onExpired = (event: Event) => {
      const detail = (event as CustomEvent<{ profileId?: string }>).detail || {};
      refreshProfiles();
      if (!detail.profileId || detail.profileId === activeId) {
        setActiveProfileId('');
        setActiveId('');
        setHasEntered(false);
        setSwitcherOpen(false);
        setAuthError('登录已失效，请重新登录这个档案。');
      }
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
  }, [activeId, refreshProfiles]);

  const login = useCallback(async (handle: string, password: string) => {
    let device = deviceRegistrationPayload();
    let response: LoginResponse;
    try {
      response = (await accountClient.login(handle, password, device)) as unknown as LoginResponse;
    } catch (err) {
      const apiError = err as AccountRequestError;
      if (apiError?.code === 'invalid_device') {
        clearAuthDevice();
        device = deviceRegistrationPayload();
        response = (await accountClient.login(handle, password, device)) as unknown as LoginResponse;
      } else {
        throw err;
      }
    }
    persistLoginDevice(response);
    const nextProfile = profileFromLogin(response);
    const existing = loadProfiles().find((profile) => profile.id === nextProfile.id);
    if (existing) {
      nextProfile.localName = existing.localName;
      nextProfile.localAvatar = existing.localAvatar;
    }
    const nextProfiles = upsertProfile(nextProfile);
    setProfiles(nextProfiles);
    setActiveProfileId(nextProfile.id);
    setActiveId(nextProfile.id);
    setHasEntered(true);
    setSwitcherOpen(false);
    setAuthError('');
  }, []);

  const selectProfile = useCallback((profileId: string) => {
    const target = loadProfiles().find((profile) => profile.id === profileId);
    if (!target || target.requiresLogin) return;
    updateProfile(profileId, { lastUsedAt: Date.now() });
    setProfiles(loadProfiles());
    setActiveProfileId(profileId);
    setActiveId(profileId);
    setHasEntered(true);
    setSwitcherOpen(false);
    setAuthError('');
  }, []);

  const revokeProfileSession = useCallback(async (profileId: string) => {
    const target = loadProfiles().find((profile) => profile.id === profileId);
    if (target?.refreshToken || target?.accessToken) {
      try {
        await accountClient.logout({
          refresh_token: target.refreshToken || undefined,
          access_token: target.accessToken || undefined,
        });
      } catch {
        // 离线时也允许清除本机会话。
      }
    }
  }, []);

  const leaveIfActive = useCallback((profileId: string) => {
    if (profileId !== activeId) return;
    setActiveProfileId('');
    setActiveId('');
    setHasEntered(false);
    setSwitcherOpen(false);
  }, [activeId]);

  const logoutProfile = useCallback(async (profileId: string) => {
    await revokeProfileSession(profileId);
    updateProfile(profileId, {
      accessToken: '',
      refreshToken: '',
      requiresLogin: true,
    });
    setProfiles(loadProfiles());
    leaveIfActive(profileId);
  }, [leaveIfActive, revokeProfileSession]);

  const removeProfile = useCallback(async (profileId: string) => {
    await revokeProfileSession(profileId);
    const next = removeStoredProfile(profileId);
    setProfiles(next);
    leaveIfActive(profileId);
  }, [leaveIfActive, revokeProfileSession]);

  const openSwitcher = useCallback(() => {
    if (mode !== 'accounts' || !hasEntered) return;
    setSwitcherOpen(true);
  }, [hasEntered, mode]);

  const closeSwitcher = useCallback(() => setSwitcherOpen(false), []);

  const value: AuthContextValue = {
    mode,
    status,
    profiles,
    activeProfile,
    hasEntered,
    switcherOpen,
    authError,
    login,
    selectProfile,
    logoutProfile,
    removeProfile,
    refreshProfiles,
    openSwitcher,
    closeSwitcher,
    retryStatus: loadStatus,
  };

  if (mode === 'loading') {
    return (
      <div className="account-gate is-startup">
        <div className="account-gate-panel is-narrow">
          <div className="account-gate-brand">VITRINE <span>ACCOUNT</span></div>
          <h2>正在连接服务器…</h2>
          <p>读取账户服务与设备信息。</p>
        </div>
      </div>
    );
  }

  const gateRequired = mode === 'uninitialized' || (mode === 'accounts' && (!hasEntered || !activeProfile));
  const isAuxRole =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('screen') === 'auxiliary';

  if (gateRequired && isAuxRole) {
    return (
      <AuthContext.Provider value={value}>
        <div className="account-gate is-startup">
          <div className="account-gate-panel is-narrow">
            <div className="account-gate-brand">VITRINE <span>DUAL</span></div>
            <h2>等待上屏账户登录</h2>
            <p>请在上屏选择或登录玩家档案，完成后下屏控制台将自动同步进入。</p>
            <button type="button" className="btn-secondary btn-sm" onClick={() => void loadStatus()}>
              重新检测登录状态
            </button>
          </div>
        </div>
      </AuthContext.Provider>
    );
  }

  return (
    <AuthContext.Provider value={value}>
      {gateRequired ? (
        <AccountGate onClose={mode === 'accounts' && hasEntered ? closeSwitcher : undefined} />
      ) : null}

      {mode === 'accounts' && hasEntered && activeProfile ? (
        <React.Fragment key={activeProfile.id}>{children}</React.Fragment>
      ) : mode === 'legacy' ? (
        <React.Fragment key="legacy">{children}</React.Fragment>
      ) : null}

      {mode === 'accounts' && hasEntered && activeProfile && switcherOpen ? (() => {
        const auxHost = typeof document !== 'undefined' ? document.getElementById('rpduo-aux-modal-host') : null;
        const overlayNode = <AccountGate overlay onClose={closeSwitcher} />;
        return auxHost ? createPortal(overlayNode, auxHost) : overlayNode;
      })() : null}
    </AuthContext.Provider>
  );
};
