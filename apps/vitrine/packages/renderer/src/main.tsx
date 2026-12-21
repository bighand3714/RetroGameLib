import React from 'react';
import ReactDOM from 'react-dom/client';
import { AuthProvider } from './store/AuthProvider';
import './styles/responsive-handheld.css';
import { initAndroidHost } from './utils/androidHost';

async function boot() {
  // Android 宿主：先把 host.hello 的状态读入本地快照，再渲染业务代码。
  // 这样 UI 和 getApiBase() 都不需要同步等原生，WebView 的 bridge 线程也不会被阻塞。
  await initAndroidHost();
  const { App } = await import('./App');
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <AuthProvider>
        <App />
      </AuthProvider>
    </React.StrictMode>
  );
}

void boot();
