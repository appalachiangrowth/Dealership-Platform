'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Loading } from '@/components/ui';

/** "Platform owners" became Team & permissions (Platform Admin Teams & Permissions): old links still work. */
export default function OwnersMoved() {
  const router = useRouter();
  useEffect(() => router.replace('/platform/team'), [router]);
  return <Loading />;
}
