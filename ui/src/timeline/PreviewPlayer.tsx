import React, { useEffect, useRef, useState } from 'react';
import { assetProxyUrl, assetStillUrl } from '../api';
import { Timeline, TimelineClip } from './ops';
import { clipVolume, playbackSource } from './navigation';
import { planPool, poolSize, Slot, SlotLoad } from './playerSlots';

type Props = { timeline: Timeline; projectId: string; playhead: number; playing: boolean; seekSerial: number };

const DRIFT_S = 0.15;           // re-sync a playing clip that is further than this off
const PAUSED_DRIFT_S = 0.02;    // paused: show the frame under the playhead
const MAX_LEAD_S = 0.5;         // most we seek ahead to cover the seek itself
const RESYNC_COOLDOWN_MS = 600; // no second re-sync of the same player within this time

function primaryStyle(clip: TimelineClip | undefined, playhead: number): React.CSSProperties {
  if (!clip) return {};
  const transform = clip.transform ?? {};
  const frames = clip.transform_keyframes ?? [];
  let scaleX = Number(transform.scale_x ?? 1), scaleY = Number(transform.scale_y ?? 1);
  let x = Number(transform.position_x ?? 0), y = Number(transform.position_y ?? 0);
  if (frames.length) {
    const progress = Math.max(0, Math.min(1, (playhead - clip.start_tick) / clip.duration_ticks));
    const rightIndex = frames.findIndex(frame => frame.progress >= progress);
    const right = frames[rightIndex < 0 ? frames.length - 1 : rightIndex];
    const left = frames[Math.max(0, rightIndex < 0 ? frames.length - 1 : rightIndex - 1)];
    const fraction = right.progress === left.progress ? 0 : (progress - left.progress) / (right.progress - left.progress);
    scaleX = scaleY = left.zoom + (right.zoom - left.zoom) * fraction;
    x = left.position_x + (right.position_x - left.position_x) * fraction;
    y = left.position_y + (right.position_y - left.position_y) * fraction;
  }
  const clamp = (value: number, scale: number) => Math.max(-Math.abs(scale - 1) / 2, Math.min(Math.abs(scale - 1) / 2, value));
  return { transform: `translate(${100 * clamp(x, scaleX)}%, ${100 * clamp(y, scaleY)}%) scale(${scaleX}, ${scaleY})`,
    opacity: Number(transform.opacity ?? 1), objectFit: transform.fit_mode === 'contain_blur' ? 'contain' : 'cover',
    objectPosition: transform.fit_mode === 'subject_crop' ? `${100 * Number(transform.focus_x ?? 0.5)}% ${100 * Number(transform.focus_y ?? 0.5)}%` : 'center' };
}

function OverlayMedia({ timeline, clip, projectId, playhead, playing }: Props & { clip: TimelineClip }) {
  const video = useRef<HTMLVideoElement | null>(null);
  const asset = timeline.assets.find(item => item.asset_id === clip.asset_id);
  const transform = clip.transform ?? {};
  const style: React.CSSProperties = {
    width: `${100 * Number(transform.scale_x ?? 1)}%`, height: `${100 * Number(transform.scale_y ?? 1)}%`,
    left: `${100 * (0.5 + Number(transform.position_x ?? 0))}%`, top: `${100 * (0.5 + Number(transform.position_y ?? 0))}%`,
    opacity: Number(transform.opacity ?? 1),
  };
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    el.playbackRate = clip.playback_rate ?? 1;
    const expected = ((clip.source_in_ms ?? 0) + (playhead - clip.start_tick) * 1000 / timeline.time_base.ticks_per_second * el.playbackRate) / 1000;
    if (el.readyState >= 1 && !el.seeking && Math.abs(el.currentTime - expected) > (playing ? 0.15 : 0.02)) el.currentTime = expected;
    el.volume = clipVolume(timeline, clip.clip_id);
    el.muted = !playing || el.volume === 0;
    if (playing && el.paused) void el.play().catch(() => undefined);
    if (!playing && !el.paused) el.pause();
  }, [timeline, clip, playhead, playing]);
  if (asset?.kind === 'image') return <img className="preview-overlay" style={style} src={assetStillUrl(projectId, asset.asset_id)} alt="" />;
  if (asset?.kind === 'video') return <video className="preview-overlay" style={style} ref={video} src={assetProxyUrl(projectId, asset.asset_id)} playsInline />;
  if (asset?.kind === 'text') {
    const title = (asset.metadata as { title_style?: { color?: string; size_pct?: number } } | undefined)?.title_style;
    return <div className="preview-caption" style={{ left: style.left, top: `${100 * (0.8 + Number(transform.position_y ?? 0))}%`,
      color: title?.color ?? '#fff', fontSize: `${220 * (title?.size_pct ?? 0.06) * 1.7}px` }}>{asset.text}</div>;
  }
  return null;
}

/**
 * Rough timeline preview with a small pool of persistent <video> players (one per source file
 * plus a spare). Players keep their file loaded, so a cut is a visibility swap to a player that
 * was already seeked to the next clip — no reload at the cut, even when every cut changes file.
 */
export function PreviewPlayer({ timeline, projectId, playhead, playing, seekSerial }: Props) {
  const size = poolSize(timeline);
  const players = useRef<(HTMLVideoElement | null)[]>([]);
  const slots = useRef<Slot[]>([]);
  const clock = useRef(0);
  const seekLatency = useRef(0.1);
  const resyncAfter = useRef(new WeakMap<HTMLVideoElement, number>());
  const [active, setActive] = useState(0);
  const [show, setShow] = useState(false);

  while (slots.current.length < size) slots.current.push({ asset_id: null, clip_id: null, used: 0 });
  if (slots.current.length > size) slots.current.length = size;

  const load = (item: SlotLoad) => {
    const el = players.current[item.slot];
    if (!el) return;
    const slot = slots.current[item.slot];
    slot.clip_id = item.clip_id;
    if (timeline.assets.some(asset => asset.asset_id === item.asset_id && asset.kind === 'image')) {
      slot.asset_id = item.asset_id;
      el.pause();
      el.removeAttribute('src');
      el.load();
      return;
    }
    // seek once the file's metadata is in; a later load before then just changes the target
    el.dataset.seekMs = String(Math.max(0, item.source_ms));
    const seek = () => { el.currentTime = Number(el.dataset.seekMs) / 1000; };
    if (slot.asset_id !== item.asset_id) {
      slot.asset_id = item.asset_id;
      el.src = assetProxyUrl(projectId, item.asset_id);
      el.addEventListener('loadedmetadata', seek, { once: true });
    } else if (el.readyState >= 1) {
      seek();
    }
    el.pause();
  };

  // a seek by the user is followed at once
  useEffect(() => { resyncAfter.current = new WeakMap(); }, [seekSerial]);

  // Runs on every playhead change (every animation frame while playing).
  useEffect(() => {
    const plan = planPool(slots.current, timeline, playhead);
    plan.loads.forEach(load);
    clock.current += 1;
    plan.touched.forEach(i => { slots.current[i].used = clock.current; });
    if (plan.active !== active) setActive(plan.active);
    if (plan.show !== show) setShow(plan.show);
    const current = players.current[plan.active];
    players.current.forEach((el, i) => {
      if (!el || i === plan.active) return;
      el.muted = true;
      if (!el.paused) el.pause();
    });
    const source = playbackSource(timeline, 'video', playhead);
    if (!current || !source) { current?.pause(); return; }
    if (timeline.assets.some(asset => asset.asset_id === source.asset_id && asset.kind === 'image')) return;
    // the clip's own sound plays with the preview (as in the render), at its clip gain
    const volume = clipVolume(timeline, source.clip_id);
    current.volume = volume;
    current.muted = !playing || volume === 0;
    current.playbackRate = timeline.clips.find(clip => clip.clip_id === source.clip_id)?.playback_rate ?? 1;
    const expected = source.source_ms / 1000;
    const now = performance.now();
    if (current.readyState >= 1 && !current.seeking && (!playing || now >= (resyncAfter.current.get(current) ?? 0))
        && Math.abs(current.currentTime - expected) > (playing ? DRIFT_S : PAUSED_DRIFT_S)) {
      // Land where the playhead will be once the seek is done, and give it time to settle:
      // re-seeking to "now" after every slow seek would leave the picture frozen.
      const lead = playing ? Math.min(seekLatency.current, MAX_LEAD_S) : 0;
      const t0 = now;
      current.addEventListener('seeked', () => {
        const took = (performance.now() - t0) / 1000;
        seekLatency.current = 0.5 * seekLatency.current + 0.5 * took;
      }, { once: true });
      current.currentTime = expected + lead * current.playbackRate;
      if (playing) resyncAfter.current.set(current, now + RESYNC_COOLDOWN_MS);
    }
    if (playing && current.paused) void current.play().catch(() => undefined);
    if (!playing && !current.paused) current.pause();
  }, [playhead, playing, seekSerial, timeline, projectId]);

  // a different project means different files: forget what the players hold
  useEffect(() => () => { slots.current = []; }, [projectId]);

  const source = playbackSource(timeline, 'video', playhead);
  const mainStill = timeline.assets.find(asset => asset.asset_id === source?.asset_id && asset.kind === 'image');
  const mainStyle = primaryStyle(timeline.clips.find(clip => clip.clip_id === source?.clip_id), playhead);
  const overlays = timeline.clips.filter(clip => (clip.track_id === 'overlay' || clip.track_id === 'captions') && clip.start_tick <= playhead
    && playhead < clip.start_tick + clip.duration_ticks);
  const ratio = timeline.settings.width / timeline.settings.height;

  return <div className="preview-stack">
    <div className="preview-canvas" style={{ width: `min(100%, ${220 * ratio}px)`, aspectRatio: ratio }}>
    {Array.from({ length: size }, (_, slot) => <video key={slot} ref={el => { players.current[slot] = el; }}
      className={show && slot === active ? 'preview-slot active' : 'preview-slot'}
      style={slot === active ? mainStyle : undefined}
      preload="auto" muted playsInline aria-hidden={!(show && slot === active)} />)}
    {!show && <div className="preview-black" aria-label="Black gap" />}
    {mainStill && <img className="preview-main-still" style={mainStyle} src={assetStillUrl(projectId, mainStill.asset_id)} alt="" />}
    {overlays.map(clip => <OverlayMedia key={clip.clip_id} {...{ timeline, projectId, playhead, playing, seekSerial }} clip={clip} />)}
    </div>
  </div>;
}
