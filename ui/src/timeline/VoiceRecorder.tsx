import React, { useEffect, useRef, useState } from 'react';
import { api, Asset } from '../api';

type Props = {
  projectId: string;
  playhead: number;
  onSaved: (asset: Asset, assets: Asset[], startTick: number) => void;
  onStart: () => void;
};

export function VoiceRecorder({ projectId, playhead, onSaved, onStart }: Props) {
  const [status, setStatus] = useState<'idle' | 'opening' | 'recording' | 'saving'>('idle');
  const [error, setError] = useState('');
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<number | null>(null);
  const mounted = useRef(true);
  const saved = useRef(onSaved);
  saved.current = onSaved;

  const release = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (recorder.current?.state === 'recording') recorder.current.stop();
      release();
    };
  }, []);

  const start = async () => {
    setError('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Microphone recording is unavailable in this browser. Import a saved audio file instead.');
      return;
    }
    setStatus('opening');
    const startTick = playhead;
    onStart();
    try {
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) { microphone.getTracks().forEach(track => track.stop()); return; }
      stream.current = microphone;
      const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error('This browser has no supported audio recording format');
      const take = new MediaRecorder(microphone, { mimeType });
      recorder.current = take;
      const chunks: Blob[] = [];
      take.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      take.onerror = () => {
        release();
        if (mounted.current) { setError('Microphone recording failed'); setStatus('idle'); }
      };
      take.onstop = async () => {
        release();
        if (!mounted.current) return;
        setStatus('saving');
        try {
          const audio = new Blob(chunks, { type: take.mimeType || mimeType });
          const result = await api<{ asset_id: string; assets: Asset[] }>(`/api/projects/${projectId}/recordings`, {
            method: 'POST', headers: { 'Content-Type': audio.type }, body: audio,
          });
          const asset = result.assets.find(item => item.asset_id === result.asset_id);
          if (!asset) throw new Error('The recorded asset could not be found');
          if (mounted.current) saved.current(asset, result.assets, startTick);
        } catch (e) {
          if (mounted.current) setError(e instanceof Error ? e.message : String(e));
        } finally {
          if (mounted.current) setStatus('idle');
        }
      };
      take.start(1000);
      setStatus('recording');
      timer.current = window.setTimeout(() => { if (take.state === 'recording') take.stop(); }, 300000);
    } catch (e) {
      release();
      if (mounted.current) { setError(e instanceof Error ? e.message : String(e)); setStatus('idle'); }
    }
  };

  return <div className="voice-recorder">
    <button className="quiet" disabled={status === 'opening' || status === 'saving'} onClick={() => {
      if (status === 'recording') recorder.current?.stop(); else void start();
    }}>{status === 'recording' ? 'Stop recording' : status === 'saving' ? 'Saving voiceover…' : status === 'opening' ? 'Opening microphone…' : 'Record voiceover'}</button>
    {status === 'recording' && <span role="status">Recording microphone (up to 5 minutes)</span>}
    {error && <span className="error-text" role="alert">{error}</span>}
  </div>;
}
