import { AuthLayout } from './LoginScreen';

/** Sign-up, setup and other account screens: the same two panels as sign-in (components/LoginScreen.tsx). */
export function AuthCard({ title, desc, children, footer }: { title: string; desc?: string; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <AuthLayout>
      <header className="text-center">
        <h1 className="font-heading text-3xl font-extrabold tracking-tight text-zinc-900 sm:text-[2.1rem]">{title}</h1>
        {desc && <p className="mt-2 text-[15px] text-slate-500">{desc}</p>}
      </header>
      <div className="mt-9">{children}</div>
      {footer && <div className="mt-8 text-center text-sm text-slate-600">{footer}</div>}
    </AuthLayout>
  );
}
