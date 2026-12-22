import React from 'react';
import { EditorCatalogue } from '../api';
import { TITLE_ANIMATION_NAMES } from './AutoEditDialog';
import { setPlaybackRate, Timeline, TimelineClip, TransformKeyframe } from './ops';

type Props = { timeline: Timeline; clip: TimelineClip | null; catalogue: EditorCatalogue | null; playhead: number;
  onChange: (timeline: Timeline, historyKey?: string) => void; onCoalesceEnd?: (historyKey: string) => void };

export function Inspector({ timeline, clip, catalogue, playhead, onChange, onCoalesceEnd }: Props) {
  const [speedError, setSpeedError] = React.useState('');
  React.useEffect(() => setSpeedError(''), [clip?.clip_id]);
  if (!clip) return <aside className="inspector panel"><h2>Inspector</h2><p>Select a clip to edit its settings.</p></aside>;
  const asset = timeline.assets.find(item => item.asset_id === clip.asset_id);
  const fieldKey = (field: string) => `${clip.clip_id}:${field}`;
  const fieldBlur = (field: string) => ({ onBlur: () => onCoalesceEnd?.(fieldKey(field)) });
  const updateClip = (patch: Partial<TimelineClip>, field?: string) => onChange({ ...timeline, clips: timeline.clips.map(item => item.clip_id === clip.clip_id ? { ...item, ...patch } : item) }, field ? fieldKey(field) : undefined);
  const transition = (clip.transition ?? null) as { transition_id: string; duration_ticks: number; parameters?: Record<string, unknown> } | null;
  const effects = (clip.effects ?? []) as Array<{ effect_id: string; parameters: Record<string, unknown> }>;
  const audio = (clip.audio ?? { gain_db: 0, pan: 0, muted: false, fade_in_ms: 0, fade_out_ms: 0 }) as { gain_db: number; pan: number; muted: boolean; fade_in_ms: number; fade_out_ms: number };
  const transitionList = catalogue?.transitions.filter(item => item.renderable) ?? [];
  const setEffect = (index: number, params: Record<string, unknown>, field: string) => updateClip({ effects: effects.map((effect, i) => i === index ? { ...effect, parameters: params } : effect) }, field);
  const addEffect = (effectId: string) => {
    const data = catalogue?.effects.find(item => item.effect_id === effectId);
    if (!data) return;
    const parameters = Object.fromEntries(data.parameter_schema.map(field => [field.name, field.default ?? field.minimum ?? 0]));
    updateClip({ effects: [...effects, { effect_id: effectId, parameters }] });
  };
  const setTransition = (id: string) => {
    if (!id || id === 'cut') { updateClip({ transition: null }); return; }
    const meta = transitionList.find(item => item.transition_id === id);
    if (!meta) return;
    const parameters = Object.fromEntries(meta.parameter_schema.map(field => [field.name, field.default ?? field.minimum ?? 0]));
    updateClip({ transition: { transition_id: id, duration_ticks: meta.duration_default_ticks ?? 500, parameters } });
  };
  const changeAudio = (patch: Partial<typeof audio>, field: string) => updateClip({ audio: { ...audio, ...patch } }, field);
  const setText = (text: string) => onChange({ ...timeline, assets: timeline.assets.map(item => item.asset_id === clip.asset_id ? { ...item, text } : item) }, fieldKey('text'));
  const titleStyle = ((asset?.metadata as Record<string, unknown> | undefined)?.title_style ?? {}) as Record<string, unknown>;
  const setTitleStyle = (patch: Record<string, unknown>, field?: string) => onChange({ ...timeline, assets: timeline.assets.map(item => item.asset_id === clip.asset_id
    ? { ...item, metadata: { ...(item.metadata ?? {}), title_style: { ...titleStyle, ...patch, by: 'user' } } } : item) }, field ? fieldKey(field) : undefined);
  const setTextY = (position_y: number) => updateClip({ transform: { ...(clip.transform as object ?? {}), position_y } }, 'text-y');
  const visualOverlay = clip.track_id === 'overlay' && (asset?.kind === 'image' || asset?.kind === 'video');
  const primaryVisual = clip.track_id === 'video' && (asset?.kind === 'image' || asset?.kind === 'video');
  const changeTransform = (field: string, value: number) => updateClip({ transform: { ...(clip.transform ?? {}), [field]: value } }, field);
  const keyframes = clip.transform_keyframes ?? [];
  const setKeyframe = (index: number, field: keyof TransformKeyframe, value: number) => updateClip({
    transform_keyframes: keyframes.map((frame, i) => i === index ? { ...frame, [field]: value } : frame),
  }, `keyframe-${index}-${field}`);
  const crop = (clip.transform?.crop as { x: number; y: number; width: number; height: number } | null | undefined) ?? null;
  const addKeyframe = () => {
    const progress = Math.max(0, Math.min(1, Math.round((playhead - clip.start_tick) / clip.duration_ticks * 1000) / 1000));
    if (keyframes.some(frame => frame.progress === progress) || keyframes.length >= 16) return;
    const frame = { progress, zoom: Math.max(1, Number(clip.transform?.scale_x ?? 1)),
      position_x: Number(clip.transform?.position_x ?? 0), position_y: Number(clip.transform?.position_y ?? 0) };
    updateClip({ transform_keyframes: [...keyframes, frame].sort((a, b) => a.progress - b.progress) });
  };

  return <aside className="inspector panel">
    <h2>Inspector</h2><p className="inspector-subtitle">{asset?.kind === 'text' ? 'Text title' : asset?.kind ?? 'Clip'} · {clip.clip_id}</p>
    {asset?.kind === 'text' ? <section className="inspector-group"><h3>Text</h3>
      <label>Content<textarea value={String(asset.text ?? '')} onChange={event => setText(event.target.value)} rows={4} {...fieldBlur('text')} /></label>
      <label>Animation<select aria-label="Title animation" value={String(titleStyle.animation ?? 'fade')} onChange={event => setTitleStyle({ animation: event.target.value })}>
        {Object.entries(TITLE_ANIMATION_NAMES).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select></label>
      <label>Colour<input type="color" aria-label="Title colour" value={String(titleStyle.color ?? '#ffffff')} onChange={event => setTitleStyle({ color: event.target.value.toUpperCase() }, 'title-color')} {...fieldBlur('title-color')} /></label>
      <label>Vertical position <input type="number" min="0" max="1" step="0.01" value={Number((clip.transform as any)?.position_y ?? 0)} onChange={event => setTextY(Number(event.target.value))} {...fieldBlur('text-y')} /></label>
    </section> : null}
    {visualOverlay && <section className="inspector-group"><h3>Overlay placement</h3>
      {([{field: 'scale_x', label: 'Width', min: 0.05, max: 4, initial: 1},
        {field: 'scale_y', label: 'Height', min: 0.05, max: 4, initial: 1},
        {field: 'position_x', label: 'Horizontal position', min: -0.5, max: 0.5, initial: 0},
        {field: 'position_y', label: 'Vertical position', min: -0.5, max: 0.5, initial: 0},
        {field: 'opacity', label: 'Opacity', min: 0, max: 1, initial: 1}]).map(({field, label, min, max, initial}) =>
        <label key={field}>{label}<input type="range" min={min} max={max} step="0.01" value={Number(clip.transform?.[field] ?? initial)}
          onChange={event => changeTransform(field, Number(event.target.value))} {...fieldBlur(field)} /></label>)}
    </section>}
    {primaryVisual && <section className="inspector-group"><h3>Framing & motion</h3>
      <label>Fit<select value={String(clip.transform?.fit_mode ?? 'cover')} onChange={event => updateClip({ transform: { ...clip.transform, fit_mode: event.target.value } })}>
        <option value="cover">Fill frame</option><option value="contain_blur">Fit with blurred background</option><option value="subject_crop">Subject-centered crop</option>
      </select></label>
      {clip.transform?.fit_mode === 'subject_crop' && (['focus_x', 'focus_y'] as const).map(field =>
        <label key={field}>{field === 'focus_x' ? 'Subject horizontal' : 'Subject vertical'}<input type="range" min="0" max="1" step="0.01" value={Number(clip.transform?.[field] ?? 0.5)} onChange={event => changeTransform(field, Number(event.target.value))} {...fieldBlur(field)} /></label>)}
      <label className="check-label"><input type="checkbox" checked={!!crop} onChange={event => updateClip({ transform: { ...clip.transform, crop: event.target.checked ? { x: 0, y: 0, width: 1, height: 1 } : null } })}/> Custom source crop</label>
      {crop && ([['x', 1 - crop.width], ['y', 1 - crop.height], ['width', 1 - crop.x], ['height', 1 - crop.y]] as const).map(([field, maximum]) =>
        <label key={field}>{field}<input type="range" min={field === 'width' || field === 'height' ? 0.05 : 0} max={maximum} step="0.01" value={crop[field]}
          onChange={event => updateClip({ transform: { ...clip.transform, crop: { ...crop, [field]: Number(event.target.value) } } }, `crop-${field}`)} {...fieldBlur(`crop-${field}`)}/></label>)}
      {!keyframes.length && <><label>Zoom<input type="range" min="0.5" max="4" step="0.05" value={Number(clip.transform?.scale_x ?? 1)} onChange={event => updateClip({ transform: { ...clip.transform, scale_x: Number(event.target.value), scale_y: Number(event.target.value) } }, 'zoom')} {...fieldBlur('zoom')}/></label>
        {(['position_x', 'position_y'] as const).map(field => <label key={field}>{field === 'position_x' ? 'Horizontal position' : 'Vertical position'}<input type="range" min="-0.5" max="0.5" step="0.01" value={Number(clip.transform?.[field] ?? 0)} onChange={event => changeTransform(field, Number(event.target.value))} {...fieldBlur(field)}/></label>)}</>}
      <button className="quiet" disabled={keyframes.length >= 16} onClick={addKeyframe}>Add motion keyframe at playhead</button>
      {keyframes.map((frame, i) => <div key={frame.progress} className="effect-editor">
        <div><strong>{Math.round(frame.progress * 100)}% of clip</strong><button className="icon-button" onClick={() => updateClip({ transform_keyframes: keyframes.filter((_, index) => index !== i) })}>×</button></div>
        {(['zoom', 'position_x', 'position_y'] as const).map(field => <label key={field}>{field === 'zoom' ? 'Zoom' : field === 'position_x' ? 'Horizontal' : 'Vertical'}<input type="range" min={field === 'zoom' ? 1 : -0.5} max={field === 'zoom' ? 4 : 0.5} step="0.01" value={frame[field]} onChange={event => setKeyframe(i, field, Number(event.target.value))} {...fieldBlur(`keyframe-${i}-${field}`)} /></label>)}
      </div>)}
    </section>}
    {clip.source_in_ms !== null && clip.source_out_ms !== null && <section className="inspector-group"><h3>Playback speed</h3>
      <label>Speed<select value={clip.playback_rate ?? 1} onChange={event => {
        try { onChange(setPlaybackRate(timeline, clip.clip_id, Number(event.target.value))); setSpeedError(''); }
        catch (error) { setSpeedError(error instanceof Error ? error.message : String(error)); }
      }}>
        {[0.5, 0.75, 1, 1.25, 1.5, 2].map(rate => <option key={rate} value={rate}>{rate}x</option>)}
      </select></label>
      {speedError && <p role="alert">{speedError}</p>}
    </section>}
    {!visualOverlay && <><section className="inspector-group"><h3>Transition in</h3>
      <label>Type<select value={transition?.transition_id ?? 'cut'} onChange={event => setTransition(event.target.value)}>
        {transitionList.map(item => <option key={item.transition_id} value={item.transition_id}>{item.name}</option>)}
      </select></label>
      {transition && transition.transition_id !== 'cut' && <label>Duration (ticks)<input type="number" min="1" max="30000" value={transition.duration_ticks} onChange={event => updateClip({ transition: { ...transition, duration_ticks: Number(event.target.value) } }, 'transition-duration')} /></label>}
    </section>
    <section className="inspector-group"><div className="inspector-title"><h3>Effects</h3><select aria-label="Add effect" value="" onChange={event => addEffect(event.target.value)}><option value="">Add effect…</option>
      {catalogue?.effects.filter(item => item.renderable).map(item => <option key={item.effect_id} value={item.effect_id}>{item.name}</option>)}</select></div>
      {effects.map((effect, index) => {
        const metadata = catalogue?.effects.find(item => item.effect_id === effect.effect_id);
        return <div className="effect-editor" key={`${effect.effect_id}-${index}`}><div><strong>{metadata?.name ?? effect.effect_id}</strong><button className="icon-button" aria-label={`Remove ${effect.effect_id}`} onClick={() => updateClip({ effects: effects.filter((_, i) => i !== index) })}>×</button></div>
          {metadata?.parameter_schema.map(field => <label key={field.name}>{field.name}<input type="number" min={field.minimum ?? undefined} max={field.maximum ?? undefined} step="any" value={Number(effect.parameters[field.name] ?? 0)} onChange={event => setEffect(index, { ...effect.parameters, [field.name]: Number(event.target.value) }, `effect-${index}-${field.name}`)} {...fieldBlur(`effect-${index}-${field.name}`)} /></label>)}
        </div>;
      })}
    </section></>}
    <section className="inspector-group"><h3>Audio</h3>
      <label>Gain (dB)<input type="number" step="0.5" value={audio.gain_db} onChange={event => changeAudio({ gain_db: Number(event.target.value) }, 'audio-gain')} {...fieldBlur('audio-gain')} /></label>
      <label>Pan<input type="number" min="-1" max="1" step="0.1" value={audio.pan} onChange={event => changeAudio({ pan: Number(event.target.value) }, 'audio-pan')} {...fieldBlur('audio-pan')} /></label>
      <label>Fade in (ms)<input type="number" min="0" value={audio.fade_in_ms} onChange={event => changeAudio({ fade_in_ms: Number(event.target.value) }, 'audio-fade-in')} {...fieldBlur('audio-fade-in')} /></label>
      <label>Fade out (ms)<input type="number" min="0" value={audio.fade_out_ms} onChange={event => changeAudio({ fade_out_ms: Number(event.target.value) }, 'audio-fade-out')} {...fieldBlur('audio-fade-out')} /></label>
      <label className="check-label"><input type="checkbox" checked={audio.muted} onChange={event => changeAudio({ muted: event.target.checked }, 'audio-muted')} /> Mute this clip</label>
    </section>
  </aside>;
}
