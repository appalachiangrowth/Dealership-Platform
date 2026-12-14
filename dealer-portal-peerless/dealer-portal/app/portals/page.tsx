'use client';

import { LoginScreen } from '@/components/LoginScreen';
import { DEALER_PORTAL_URL, PLATFORM_ADMIN_URL } from '@/lib/api';

/**
 * The portal router (appalachiangrowthsolutions.com / multi-portal login): the AGS sign-in design with a choice of
 * Dealership Portal or Platform Admin. Each portal keeps its own sign-in (sessions are per address).
 */
export default function PortalsPage() {
  return <LoginScreen variant="hub" portals={{ dealerUrl: DEALER_PORTAL_URL, adminUrl: PLATFORM_ADMIN_URL }} />;
}
