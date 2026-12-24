'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, auth, PLATFORM_ADMIN_URL } from '@/lib/api';
import { useSession } from '@/lib/session';
import { LoginScreen } from '@/components/LoginScreen';

export default function LoginPage() {
  const router = useRouter();
  const { reload } = useSession();
  const portal = 'dealer';
  const [choices, setChoices] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [signupOpen, setSignupOpen] = useState(true);

  useEffect(() => {
    api('/auth/setup-status')
      .then((s) => {
        // first run is done in the Platform Admin (create the platform owner there)
        if (s.needsSetup) window.location.href = `${PLATFORM_ADMIN_URL}/setup`;
        setSignupOpen(!!s.signup?.enabled);
      })
      .catch(() => {});
  }, [router]);

  async function submit(login: string, password: string, tenantId?: string) {
    setBusy(true);
    setError('');
    try {
      const r = await api('/auth/login', { body: { login, password, portal, tenantId } });
      auth.clear();
      auth.setToken(r.token);
      await reload();
      // the page a link in an e-mail pointed to (DealerShell), once
      const next = sessionStorage.getItem('dp_next') || '';
      sessionStorage.removeItem('dp_next');
      router.replace(next.startsWith('/dealer/') ? next : '/dealer');
    } catch (err) {
      const e2 = err as ApiError;
      if (e2.status === 409 && (e2.data as any)?.dealerships) setChoices((e2.data as any).dealerships);
      else setError(e2.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <LoginScreen
      variant="dealer"
      onSubmit={submit}
      busy={busy}
      error={error}
      choices={choices}
      signupHref={signupOpen ? '/signup' : null}
      forgotNote="Ask your dealership's account owner to reset it in Team & permissions, or contact Appalachian Growth Solutions support."
    />
  );
}
