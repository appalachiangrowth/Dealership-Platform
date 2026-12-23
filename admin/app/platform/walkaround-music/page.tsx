'use client';

import { useEffect, useRef, useState } from 'react';
import { Music, Play, Square, Star, Trash2, Upload } from 'lucide-react';
import { API_URL, api, auth } from '@/lib/api';
import { useApi } from '@/lib/useApi';
import { useToast } from '@/components/toast';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Modal, PageHeader, Table, Td } from '@/components/ui';
import { dateTime } from '@/lib/format';

type Track = { id: string; name: string; seconds: number; isDefault: boolean; createdAt: string; missing: boolean; dealers: { id: string; name: string }[] };
type Library = { tracks: Track[]; maxMb: number; dealers: { default: number; custom: number; none: number } };

const PATH = '/platform/walkaround-music';
const length = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** Background music of walkaround videos: the track library and the global default */
export default function WalkaroundMusicPage() {
  const toast = useToast();
  const { data, setData, error, reload } = useApi<Library>(PATH);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState('');
  const [failed, setFailed] = useState('');
  const [del, setDel] = useState<Track | null>(null);
  const [playing, setPlaying] = useState<{ id: string; url: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  // the sound comes with the login token, so it is played from memory
  useEffect(() => () => void (playing && URL.revokeObjectURL(playing.url)), [playing]);

  const act = async (key: string, work: () => Promise<Library>, done: string) => {
    setBusy(key);
    setFailed('');
    try {
      setData(await work());
      toast.ok(done);
      return true;
    } catch (e) {
      setFailed((e as Error).message);
      return false;
    } finally {
      setBusy('');
    }
  };

  const pick = (f?: File) => {
    if (input.current) input.current.value = '';
    if (!f || !data) return;
    setFailed('');
    if (f.size > data.maxMb * 1024 * 1024) return setFailed(`This file is too big (at most ${data.maxMb} MB).`);
    setFile(f);
    setName(f.name.replace(/\.[^.]+$/, '').replace(/[_\s]+/g, ' ').slice(0, 100));
  };

  const upload = async () => {
    if (!file) return;
    const form = new FormData();
    form.append('name', name);
    form.append('file', file);
    if (await act('upload', () => api<Library>(PATH, { form }), 'Track added.')) setFile(null);
  };

  const play = async (t: Track) => {
    if (playing?.id === t.id) return setPlaying(null);
    setBusy(`play:${t.id}`);
    setFailed('');
    try {
      const res = await fetch(`${API_URL}${PATH}/${t.id}/audio`, { headers: { Authorization: `Bearer ${auth.token()}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || 'The track could not be loaded.');
      setPlaying({ id: t.id, url: URL.createObjectURL(await res.blob()) });
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <PageHeader
        title="Walkaround music"
        desc="Quiet background music for walkaround videos on dealer websites. A dealer's voice stays clearly in front. Changes apply to videos uploaded from now on."
        actions={
          <>
            <input ref={input} type="file" accept=".mp3,.m4a,.wav,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
            <Button disabled={!data || !!busy} onClick={() => input.current?.click()}>
              <Upload className="h-4 w-4" /> Upload track
            </Button>
          </>
        }
      />

      {failed && !file && !del && (
        <div role="alert" className="mb-4">
          <ErrorBox error={failed} />
        </div>
      )}

      {error && !data ? (
        <ErrorBox error={error} retry={reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          <Card pad={false} title="Tracks">
            {!data.tracks.length ? (
              <Empty icon={<Music className="h-6 w-6" />} title="No tracks yet" desc="Upload an MP3, M4A or WAV file. The first one becomes the global default." />
            ) : (
              <Table head={['Track', 'Length', 'Used by', 'Added', '']}>
                {data.tracks.map((t) => (
                  <tr key={t.id}>
                    <Td>
                      <div className="flex flex-wrap items-center gap-2">
                        <b>{t.name}</b>
                        {t.isDefault && <Badge color="green">Global default</Badge>}
                        {t.missing && <Badge color="red">File missing on the server</Badge>}
                      </div>
                      {playing?.id === t.id && <audio src={playing.url} controls autoPlay onEnded={() => setPlaying(null)} className="mt-2 h-10 w-full min-w-[240px] max-w-md" />}
                    </Td>
                    <Td className="whitespace-nowrap tabular-nums">{length(t.seconds)}</Td>
                    <Td className="text-xs">
                      {t.isDefault && <div>{data.dealers.default === 1 ? '1 dealership on default' : `${data.dealers.default} dealerships on default`}</div>}
                      {t.dealers.length > 0 && <div>{t.dealers.map((d) => d.name).join(', ')}</div>}
                      {!t.isDefault && !t.dealers.length && '—'}
                    </Td>
                    <Td className="whitespace-nowrap text-xs">{dateTime(t.createdAt)}</Td>
                    <Td>
                      <div className="flex justify-end gap-2">
                        <Button size="sm" variant="secondary" loading={busy === `play:${t.id}`} disabled={!!busy || t.missing} onClick={() => play(t)}>
                          {playing?.id === t.id ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />} {playing?.id === t.id ? 'Stop' : 'Play'}
                        </Button>
                        {!t.isDefault && (
                          <>
                            <Button size="sm" variant="secondary" loading={busy === `default:${t.id}`} disabled={!!busy || t.missing} onClick={() => act(`default:${t.id}`, () => api<Library>(`${PATH}/${t.id}/default`, { method: 'PUT' }), `“${t.name}” is now the global default.`)}>
                              <Star className="h-3.5 w-3.5" /> Set as default
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Delete ${t.name}`}
                              title={t.dealers.length ? 'In use: change the music of its dealerships first' : 'Delete'}
                              disabled={!!busy || t.dealers.length > 0}
                              onClick={() => {
                                setFailed('');
                                setDel(t);
                              }}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </>
                        )}
                      </div>
                    </Td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
          <p className="mt-3 text-xs text-slate-500">
            To give one dealership another track, several tracks in turn or no music, open the dealership and go to Settings.
            {data.dealers.none > 0 && ` ${data.dealers.none === 1 ? '1 dealership has' : `${data.dealers.none} dealerships have`} music switched off.`}
          </p>
        </>
      )}

      <Modal
        open={!!file}
        onClose={() => busy !== 'upload' && setFile(null)}
        title="Upload track"
        footer={
          <>
            <Button variant="secondary" disabled={busy === 'upload'} onClick={() => setFile(null)}>
              Cancel
            </Button>
            <Button loading={busy === 'upload'} disabled={!name.trim()} onClick={upload}>
              Upload
            </Button>
          </>
        }
      >
        <Field label="Track name" hint={file ? `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB` : ''}>
          <Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </Field>
        <p className="mt-3 text-xs text-slate-500">Only upload music you are allowed to use on dealer websites.</p>
        {failed && (
          <p role="alert" className="mt-3 text-sm text-red-600">
            {failed}
          </p>
        )}
      </Modal>

      <Modal
        open={!!del}
        onClose={() => setDel(null)}
        title="Delete this track?"
        footer={
          <>
            <Button variant="secondary" onClick={() => setDel(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={busy === 'delete'} onClick={async () => del && (await act('delete', () => api<Library>(`${PATH}/${del.id}`, { method: 'DELETE' }), 'Track deleted.')) && setDel(null)}>
              Delete
            </Button>
          </>
        }
      >
        <p>“{del?.name}” is removed from the library. Videos already made with it keep their music.</p>
        {failed && (
          <p role="alert" className="mt-3 text-sm text-red-600">
            {failed}
          </p>
        )}
      </Modal>
    </>
  );
}
