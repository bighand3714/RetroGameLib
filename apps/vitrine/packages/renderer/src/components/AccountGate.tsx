import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../store/authContext';
import { getApiBase, resolveAdminConsoleUrl } from '../api/vitrineClient';
import { loadAuthDevice } from '../api/authStorage';
import { Icons } from './Icons';
import './AccountGate.css';

interface AccountGateProps {
  overlay?: boolean;
  onClose?: () => void;
}

const ROLE_LABEL: Record<string, string> = {
  owner: 'OWNER',
  admin: '管理员',
  member: '成员',
};

function avatarGlyph(name: string, avatar: string): string {
  if (avatar && avatar.trim()) return avatar.trim().slice(0, 2);
  const chars = [...String(name || '?').trim()];
  return (chars[0] || '?').toUpperCase();
}

export const AccountGate: React.FC<AccountGateProps> = ({ overlay = false, onClose }) => {
  const {
    mode,
    profiles,
    activeProfile,
    authError,
    login,
    selectProfile,
    removeProfile,
    closeSwitcher,
    retryStatus,
  } = useAuth();
  const [view, setView] = useState<'profiles' | 'login'>('profiles');
  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);

  const adminUrl = useMemo(() => resolveAdminConsoleUrl().replace(/\/+$/, ''), []);
  const accountCenterUrl = useMemo(() => {
    if (typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol) && !getApiBase()) {
      return `${window.location.origin}/account`;
    }
    return `${adminUrl}/account`;
  }, [adminUrl]);
  const deviceName = loadAuthDevice()?.name || '';
  const usableProfiles = profiles;

  useEffect(() => {
    if (usableProfiles.length === 0) {
      setView('login');
    }
  }, [usableProfiles.length]);

  useEffect(() => {
    if (!overlay) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [overlay, onClose]);

  const close = () => {
    closeSwitcher();
    onClose?.();
  };

  const openLogin = (prefill = '') => {
    setHandle(prefill);
    setPassword('');
    setError('');
    setView('login');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await login(handle.trim(), password);
      setPassword('');
    } catch (err) {
      setError((err as Error).message || '登录失败');
    } finally {
      setBusy(false);
    }
  };

  const handlePick = (profileId: string) => {
    const profile = profiles.find((p) => p.id === profileId);
    if (!profile) return;
    if (profile.requiresLogin) {
      openLogin(profile.handle);
      setError('此档案的登录已失效，请输入密码重新登录。');
      return;
    }
    selectProfile(profileId);
  };

  const handleRemove = async (profileId: string, name: string) => {
    if (!window.confirm(`移除「${name}」的本机档案？\n只会清除此设备上的登录会话，云端存档和游玩时间不会被删除。`)) {
      return;
    }
    try {
      await removeProfile(profileId);
    } catch (err) {
      setError((err as Error).message || '移除档案失败');
    }
  };

  if (mode === 'uninitialized') {
    return (
      <div className={`account-gate ${overlay ? 'is-overlay' : 'is-startup'}`} role="dialog" aria-modal="true" aria-label="服务器尚未初始化">
        <div className="account-gate-panel is-narrow">
          <div className="account-gate-brand">VITRINE <span>ACCOUNT</span></div>
          <h2>服务器还没有账户</h2>
          <p>
            账户由服务端创建。请先在服务器上打开账户中心，由服务器管理员创建第一个 owner 账户，然后回到这里登录。
          </p>
          <div className="account-gate-actions">
            <a className="account-gate-btn is-primary" href={accountCenterUrl} target="_blank" rel="noopener noreferrer">
              打开服务器账户中心
            </a>
            <button
              type="button"
              className="account-gate-btn"
              disabled={checking}
              onClick={async () => {
                setChecking(true);
                try {
                  await retryStatus();
                } finally {
                  setChecking(false);
                }
              }}
            >
              {checking ? '正在检查…' : '重新检查'}
            </button>
            {overlay && onClose && (
              <button type="button" className="account-gate-btn is-ghost" onClick={close}>返回</button>
            )}
          </div>
          <div className="account-gate-hint">
            命令行方式：<code>python -m server.accounts create-owner --handle 登录名 --password 密码</code>
          </div>
        </div>
      </div>
    );
  }

  if (mode !== 'accounts') return null;

  const showProfiles = view === 'profiles' && usableProfiles.length > 0;
  const currentId = activeProfile?.id || '';

  return (
    <div className={`account-gate ${overlay ? 'is-overlay' : 'is-startup'}`} role="dialog" aria-modal="true" aria-label="选择账户档案">
      <div className={`account-gate-panel ${showProfiles ? '' : 'is-narrow'}`}>
        <div className="account-gate-head">
          <div>
            <div className="account-gate-brand">VITRINE <span>ACCOUNT</span></div>
            <h2>{overlay ? '切换用户' : (showProfiles ? '谁在玩？' : '登录账户')}</h2>
          </div>
          {overlay && onClose && (
            <button type="button" className="account-gate-close" onClick={close} aria-label="关闭账户切换">
              <Icons.Close size={16} />
            </button>
          )}
        </div>

        {authError && <div className="account-gate-alert">{authError}</div>}

        {showProfiles ? (
          <>
            <div className="account-gate-device">
              本机设备：{deviceName || '当前设备'}
              {deviceName ? ' · ' : ''}账户由服务器统一管理
            </div>
            <div className="account-gate-grid">
              {profiles.map((profile) => {
                const name = profile.localName || profile.displayName || profile.handle;
                const avatar = profile.localAvatar || profile.avatar;
                const isCurrent = profile.id === currentId;
                return (
                  <div key={profile.id} className={`account-profile-card ${isCurrent ? 'is-current' : ''}`}>
                    <button
                      type="button"
                      className="account-profile-main"
                      onClick={() => handlePick(profile.id)}
                      title={profile.requiresLogin ? '登录已失效，点击重新登录' : `以 ${name} 登录`}
                    >
                      <span className="account-profile-avatar" aria-hidden="true">
                        {avatarGlyph(name, avatar)}
                      </span>
                      <span className="account-profile-name">{name}</span>
                      <span className="account-profile-handle">@{profile.handle}</span>
                      <span className={`account-profile-role role-${profile.role}`}>
                        {profile.requiresLogin ? '需重新登录' : (ROLE_LABEL[profile.role] || profile.role)}
                      </span>
                      {isCurrent && <span className="account-profile-current">当前</span>}
                    </button>
                    <button
                      type="button"
                      className="account-profile-remove"
                      onClick={() => handleRemove(profile.id, name)}
                      title="移除本机档案（不删除云端数据）"
                      aria-label={`移除 ${name} 的本机档案`}
                    >
                      <Icons.Close size={12} />
                    </button>
                  </div>
                );
              })}
              <button type="button" className="account-profile-add" onClick={() => openLogin('')}>
                <span className="account-profile-avatar is-add">
                  <Icons.Plus size={22} />
                </span>
                <span className="account-profile-name">添加用户</span>
                <span className="account-profile-handle">登录另一个账户</span>
              </button>
            </div>
            <div className="account-gate-actions">
              {overlay ? (
                <button type="button" className="account-gate-btn is-ghost" onClick={close}>
                  取消
                </button>
              ) : null}
              <a className="account-gate-link" href={accountCenterUrl} target="_blank" rel="noopener noreferrer">
                在服务器账户中心管理账户与设备 ↗
              </a>
            </div>
          </>
        ) : (
          <form className="account-gate-form" onSubmit={handleSubmit}>
            <p>
              {overlay || profiles.length > 0
                ? '使用服务器端创建的账户登录。登录后，此设备会记住这个账户的独立会话，下次可以直接切换。'
                : '这个设备还没有档案。输入服务器端创建的账户和密码开始。'}
            </p>
            <label htmlFor="account-gate-handle">登录名</label>
            <input
              id="account-gate-handle"
              autoComplete="username"
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder="服务器端创建的登录名"
              autoFocus
              required
            />
            <label htmlFor="account-gate-password">密码</label>
            <input
              id="account-gate-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="账户密码"
              required
            />
            {error && <div className="account-gate-error">{error}</div>}
            <div className="account-gate-actions">
              <button type="submit" className="account-gate-btn is-primary" disabled={busy}>
                {busy ? '正在登录…' : '登录并创建本机档案'}
              </button>
              {profiles.length > 0 && (
                <button type="button" className="account-gate-btn is-ghost" onClick={() => { setView('profiles'); setError(''); }}>
                  返回档案选择
                </button>
              )}
            </div>
            <div className="account-gate-hint">
              还没有账户？账户只能在服务器端创建。
              <a href={accountCenterUrl} target="_blank" rel="noopener noreferrer">打开账户中心 ↗</a>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
