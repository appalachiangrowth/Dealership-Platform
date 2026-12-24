'use client';

import { useEffect, useState } from 'react';
import { ImageIcon, Search } from 'lucide-react';
import { API_URL, api, mediaUrl } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { useToast } from '@/components/toast';
import { money, vehicleName } from '@/lib/format';
import { Button, ErrorBox, Field, Input, Loading, Modal, Select, Textarea } from '@/components/ui';

/** a vehicle of this dealership, as the inventory list, the vehicle editor or the picker below gives it */
export interface RecommendVehicle {
  id: string;
  title: string;
  price: unknown;
  mileage: number | null;
  stockNumber: string;
  thumbnail: string;
  /** set when the vehicle is for sale at another dealership: the recommendation goes there */
  place?: Place;
}
/** where another dealership is; its name is not shown while browsing */
export interface Place {
  city: string;
  state: string;
  phone: string;
  miles: number | null;
}
export const placeText = (p: { city: string; state: string }) => [p.city, p.state].filter(Boolean).join(', ');
export const distanceText = (miles: number | null) => (miles === null ? '' : miles < 1 ? 'less than 1 mile away' : `${miles.toLocaleString('en-US')} ${miles === 1 ? 'mile' : 'miles'} away`);
export const toRecommend = (v: any): RecommendVehicle => ({ id: v.id, title: vehicleName(v), price: v.price, mileage: v.mileage, stockNumber: v.stockNumber || '', thumbnail: v.images?.[0] || '' });

type Dealer = Place & { /** a code, not the dealership's id */ id: string };
const dealerLine = (d: Dealer) => [placeText(d) || 'Location not set', distanceText(d.miles), d.phone].filter(Boolean).join(' · ');
const MAX_NOTE = 1000;

function VehicleLine({ v }: { v: RecommendVehicle }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      <span className="flex h-11 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {v.thumbnail ? <img src={v.place && v.thumbnail.startsWith('/') ? API_URL + v.thumbnail : mediaUrl(v.thumbnail)} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="h-4 w-4 text-slate-400" />}
      </span>
      <span className="min-w-0">
        <b className="block truncate text-slate-900">{v.title}</b>
        <span className="block truncate text-xs text-slate-500">
          {[money(v.price), v.mileage ? `${v.mileage.toLocaleString('en-US')} mi` : '', v.stockNumber && `Stock #${v.stockNumber}`].filter((x) => x && x !== '—').join(' · ')}
        </span>
      </span>
    </span>
  );
}

/** "Recommend to dealer": pick the dealership, add a note, send. Without `vehicle` the vehicle is chosen here first. */
export function RecommendModal({ open, vehicle, onClose, onSent }: { open: boolean; vehicle?: RecommendVehicle | null; onClose: () => void; onSent?: () => void }) {
  if (!open) return null;
  return <Dialog key={vehicle?.id || 'pick'} vehicle={vehicle || null} onClose={onClose} onSent={onSent} />;
}

function Dialog({ vehicle, onClose, onSent }: { vehicle: RecommendVehicle | null; onClose: () => void; onSent?: () => void }) {
  const toast = useToast();
  const dealers = useApi<{ items: Dealer[] }>(vehicle?.place ? null : '/dealer/recommendations/dealers');
  const [chosen, setChosen] = useState<RecommendVehicle | null>(vehicle);
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 120);
    return () => clearTimeout(t);
  }, [q]);
  const found = useApi<{ items: RecommendVehicle[] }>(chosen ? null : `/dealer/recommendations/vehicles?q=${encodeURIComponent(term)}`);
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const place = chosen?.place;
  const ready = !!chosen && (!!place || !!to);
  const send = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await api('/dealer/recommendations', { body: { ...(place ? {} : { toDealerId: to }), vehicleId: chosen!.id, message: note } });
      toast.ok(`Recommendation for the ${r.vehicle.title} sent`);
      onSent?.();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const none = !!dealers.data && !dealers.data.items.length;
  return (
    <Modal
      open
      size="lg"
      onClose={() => !busy && onClose()}
      title={place ? 'Send a recommendation' : 'Recommend to dealer'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={send} loading={busy} disabled={!ready}>
            Send recommendation
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {chosen ? (
          <div className="flex items-center gap-3 rounded-lg border border-slate-200 p-2.5">
            <VehicleLine v={chosen} />
            {!vehicle && (
              <Button size="sm" variant="secondary" onClick={() => setChosen(null)} disabled={busy}>
                Change
              </Button>
            )}
          </div>
        ) : (
          <div>
            <Field label="Vehicle">
              <span className="relative block">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <Input type="search" autoFocus className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Year, make, model, stock number, VIN or website link" />
              </span>
            </Field>
            <div className="mt-2 max-h-60 overflow-y-auto rounded-lg border border-slate-200">
              {found.error ? (
                <div className="p-3">
                  <ErrorBox error={found.error} retry={found.reload} />
                </div>
              ) : !found.data ? (
                <Loading />
              ) : !found.data.items.length ? (
                <p className="px-3 py-6 text-center text-slate-500">{term ? 'None of your vehicles for sale matches.' : 'You have no vehicles for sale yet.'}</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {found.data.items.map((v) => (
                    <li key={v.id}>
                      <button type="button" onClick={() => setChosen(v)} className="flex w-full p-2.5 text-left hover:bg-slate-50">
                        <VehicleLine v={v} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
        {place ? (
          <p>
            Goes to the dealership {placeText(place) ? `in ${placeText(place)}` : 'that has this vehicle'}
            {place.miles !== null && ` (${distanceText(place.miles)})`}.
          </p>
        ) : dealers.error ? (
          <ErrorBox error={dealers.error} retry={dealers.reload} />
        ) : (
          <Field label="Dealership" hint={none ? 'There are no other active dealerships on the platform yet.' : undefined}>
            <Select value={to} onChange={(e) => setTo(e.target.value)} disabled={!dealers.data || none || busy}>
              <option value="">{dealers.data ? 'Choose a dealership' : 'Loading…'}</option>
              {dealers.data?.items.map((d) => (
                <option key={d.id} value={d.id}>
                  {dealerLine(d)}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Note (optional)" hint={note.length > MAX_NOTE - 100 ? `${MAX_NOTE - note.length} characters left` : undefined}>
          <Textarea value={note} maxLength={MAX_NOTE} onChange={(e) => setNote(e.target.value)} disabled={busy} placeholder={place ? 'What should they know?' : 'Why is this vehicle a good fit for them?'} />
        </Field>
        <p className="text-xs text-slate-500">They see it in their portal and get an email with your dealership name, phone and email address.</p>
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
