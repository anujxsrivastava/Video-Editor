import React, { useEffect, useRef, useState } from 'react';
import { api, Asset, json } from '../api';

type Voice = { name: string; culture: string };
type Props = { projectId: string; playhead: number; selectedAsset: Asset | null;
  onSaved: (asset: Asset, assets: Asset[], startTick: number) => void };

export function NarrationPanel({ projectId, playhead, selectedAsset, onSaved }: Props) {
  const [open, setOpen] = useState(false);
  const [voices, setVoices] = useState<Voice[]>([]);
  const [voice, setVoice] = useState('');
  const [script, setScript] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const saved = useRef(onSaved);
  saved.current = onSaved;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const show = async () => {
    setOpen(true);
    setError('');
    setScript(String(selectedAsset?.metadata?.narration_script ?? ''));
    try {
      const result = await api<{ voices: Voice[] }>('/api/narration/voices');
      if (!mounted.current) return;
      setVoices(result.voices);
      const previous = String(selectedAsset?.metadata?.narration_voice ?? '');
      setVoice(result.voices.some(item => item.name === previous) ? previous : result.voices[0]?.name ?? '');
      if (!result.voices.length) setError('No offline desktop voices are installed on this computer.');
    } catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : String(e)); }
  };

  const generate = async () => {
    const start = playhead;
    setBusy(true); setError('');
    try {
      const result = await api<{ asset_id: string; assets: Asset[] }>(`/api/projects/${projectId}/narration`, json('POST', { text: script, voice }));
      const asset = result.assets.find(item => item.asset_id === result.asset_id);
      if (!asset) throw new Error('Narration audio is missing');
      if (mounted.current) { saved.current(asset, result.assets, start); setOpen(false); }
    } catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : String(e)); }
    finally { if (mounted.current) setBusy(false); }
  };

  return <div className="narration-panel">
    <button className="quiet" onClick={() => void show()}>Generate narration</button>
    {open && <section className="panel inspector" role="region" aria-label="Local narration">
      <div className="section-head"><h3>Local narration</h3><button className="quiet" disabled={busy} onClick={() => setOpen(false)}>Close</button></div>
      <label>Script<textarea rows={4} maxLength={5000} value={script} disabled={busy} onChange={event => setScript(event.target.value)} /></label>
      <label>Desktop voice<select value={voice} disabled={busy} onChange={event => setVoice(event.target.value)}>
        {voices.map(item => <option key={item.name} value={item.name}>{item.name} ({item.culture})</option>)}
      </select></label>
      <button className="primary" disabled={busy || !voice || !script.trim()} onClick={() => void generate()}>{busy ? 'Generating locally…' : 'Generate and add to Voice track'}</button>
      {error && <p className="error-text" role="alert">{error}</p>}
    </section>}
  </div>;
}
