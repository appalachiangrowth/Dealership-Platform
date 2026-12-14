'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, auth } from '@/lib/api';
import { useSession } from '@/lib/session';
import { LoginScreen } from '@/components/LoginScreen';

export default function LoginPage() {
  const router = useRouter();
  const { reload } = useSession();
  const portal = 'platform';
  const [choices, setChoices] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/auth/setup-status')
      .then((s) => {
        if (s.needsSetup) router.replace('/setup');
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
      router.replace('/platform');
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
      variant="admin"
      onSubmit={submit}
      busy={busy}
      error={error}
      choices={choices}
      forgotNote="Ask a Super Admin to reset your password in Team & permissions."
    />
  );
}
