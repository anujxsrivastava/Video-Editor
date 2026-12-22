export type TimelineAsset = {
  asset_id: string; kind: string; duration_ms?: number | null; text?: string;
  [key: string]: unknown;
};
export type TransformKeyframe = { progress: number; zoom: number; position_x: number; position_y: number };
export type TimelineClip = {
  clip_id: string; asset_id: string; track_id: string; start_tick: number;
  duration_ticks: number; source_in_ms: number | null; source_out_ms: number | null;
  playback_rate?: number;
  transition?: { transition_id: string; duration_ticks: number; [key: string]: unknown } | null;
  effects?: Array<{ effect_id: string; parameters: Record<string, unknown> }>;
  audio?: { gain_db: number; pan: number; muted: boolean; fade_in_ms: number; fade_out_ms: number };
  transform?: Record<string, unknown>;
  transform_keyframes?: TransformKeyframe[];
  [key: string]: unknown;
};
export type Timeline = {
  duration_ticks: number; time_base: { ticks_per_second: number };
  settings: { fps_num: number; fps_den: number; width: number; height: number };
  assets: TimelineAsset[]; clips: TimelineClip[]; [key: string]: unknown;
  markers: Array<{ marker_id: string; kind: string; position_tick: number; value?: number | null; label?: string | null }>;
};

export class OpError extends Error {
  constructor(message: string) { super(message); this.name = 'OpError'; }
}

const clone = <T,>(value: T): T => structuredClone(value);
const frameTicks = (tl: Timeline) => tl.time_base.ticks_per_second * tl.settings.fps_den / tl.settings.fps_num;
const ticksToMs = (tl: Timeline, ticks: number) => ticks * 1000 / tl.time_base.ticks_per_second;
const msToTicks = (tl: Timeline, ms: number) => ms * tl.time_base.ticks_per_second / 1000;

export function setPlaybackRate(tl: Timeline, clipId: string, rate: number): Timeline {
  const clip = clone(clipFor(tl, clipId));
  const asset = assetFor(tl, clip);
  if (clip.source_in_ms === null || clip.source_out_ms === null || asset.duration_ms == null) {
    throw new OpError('Playback speed requires a timed media clip');
  }
  if (!Number.isFinite(rate) || rate < 0.5 || rate > 2) throw new OpError('Speed must be between 0.5x and 2x');
  const out = clip.source_in_ms + Math.round(ticksToMs(tl, clip.duration_ticks) * rate);
  if (out > asset.duration_ms) throw new OpError('Trim the clip or choose a slower speed: the source is too short');
  clip.source_out_ms = out;
  clip.playback_rate = rate;
  return withClip(tl, clip);
}

export function snapToFrame(tl: Timeline, tick: number): number {
  const frame = frameTicks(tl);
  return Math.round(Math.round(tick / frame) * frame);
}

function assetFor(tl: Timeline, clip: TimelineClip): TimelineAsset {
  const asset = tl.assets.find(item => item.asset_id === clip.asset_id);
  if (!asset) throw new OpError(`Unknown asset '${clip.asset_id}'`);
  return asset;
}
function clipFor(tl: Timeline, clipId: string): TimelineClip {
  const clip = tl.clips.find(item => item.clip_id === clipId);
  if (!clip) throw new OpError(`Unknown clip '${clipId}'`);
  return clip;
}
function assertNoOverlap(clips: TimelineClip[], candidate: TimelineClip, ignoredId?: string): void {
  const end = candidate.start_tick + candidate.duration_ticks;
  if (clips.some(item => item.clip_id !== ignoredId && item.track_id === candidate.track_id
    && candidate.start_tick < item.start_tick + item.duration_ticks
    && end > item.start_tick)) {
    throw new OpError(`Clip '${candidate.clip_id}' overlaps another clip on track '${candidate.track_id}'`);
  }
}

function linkedCaptionIds(tl: Timeline, sourceId: string): Set<string> {
  return new Set(tl.assets.filter(asset => (asset.metadata as Record<string, unknown> | undefined)?.caption_source_clip_id === sourceId).map(asset => asset.asset_id));
}

function remapLinkedCaptions(tl: Timeline, original: TimelineClip, changed: TimelineClip, clips: TimelineClip[]): TimelineClip[] {
  const ids = linkedCaptionIds(tl, original.clip_id);
  if (!ids.size || original.source_in_ms === null || changed.source_in_ms === null || changed.source_out_ms === null) return clips;
  const oldRate = original.playback_rate ?? 1;
  const newRate = changed.playback_rate ?? 1;
  const result = clips.filter(clip => !ids.has(clip.asset_id));
  for (const caption of clips.filter(clip => ids.has(clip.asset_id))) {
    const startMs = Math.max(changed.source_in_ms, original.source_in_ms + ticksToMs(tl, caption.start_tick - original.start_tick) * oldRate);
    const endMs = Math.min(changed.source_out_ms, original.source_in_ms + ticksToMs(tl, caption.start_tick + caption.duration_ticks - original.start_tick) * oldRate);
    const start = Math.max(changed.start_tick, snapToFrame(tl, changed.start_tick + msToTicks(tl, (startMs - changed.source_in_ms) / newRate)));
    const end = Math.min(changed.start_tick + changed.duration_ticks, snapToFrame(tl, changed.start_tick + msToTicks(tl, (endMs - changed.source_in_ms) / newRate)));
    if (end <= start) continue;
    const adjusted = { ...caption, start_tick: start, duration_ticks: end - start };
    assertNoOverlap(result, adjusted);
    result.push(adjusted);
  }
  return result;
}

function withClip(tl: Timeline, changed: TimelineClip): Timeline {
  const clips = remapLinkedCaptions(tl, clipFor(tl, changed.clip_id), changed,
    tl.clips.map(item => item.clip_id === changed.clip_id ? changed : item));
  return { ...tl, clips, duration_ticks: Math.max(tl.duration_ticks, changed.start_tick + changed.duration_ticks) };
}

export function addClip(tl: Timeline, asset: TimelineAsset, trackId: string, startTick: number, newClipId: string): Timeline {
  if (tl.clips.some(item => item.clip_id === newClipId)) throw new OpError(`Clip id '${newClipId}' already exists`);
  const duration = asset.kind === 'image' || asset.kind === 'text' ? 3000 : Number(asset.duration_ms ?? 0);
  if (!Number.isFinite(duration) || duration <= 0) throw new OpError(`Asset '${asset.asset_id}' has no duration`);
  const start = Math.max(0, snapToFrame(tl, startTick));
  const clip: TimelineClip = {
    clip_id: newClipId, asset_id: asset.asset_id, track_id: trackId, start_tick: start,
    duration_ticks: Math.max(1, snapToFrame(tl, msToTicks(tl, duration))),
    source_in_ms: asset.kind === 'image' || asset.kind === 'text' ? null : 0,
    source_out_ms: asset.kind === 'image' || asset.kind === 'text' ? null : duration,
  };
  if (trackId === 'overlay' && (asset.kind === 'image' || asset.kind === 'video')) {
    clip.transform = { scale_x: 0.35, scale_y: 0.35, position_x: 0.25, position_y: 0.25, opacity: 1 };
  }
  assertNoOverlap(tl.clips, clip);
  const assets = tl.assets.some(item => item.asset_id === asset.asset_id) ? tl.assets : [...tl.assets, clone(asset)];
  return { ...tl, assets, clips: [...tl.clips.map(clone), clip], duration_ticks: Math.max(tl.duration_ticks, start + clip.duration_ticks) };
}

export function addTextClip(tl: Timeline, text: string, startTick: number, newAssetId: string, newClipId: string): Timeline {
  if (!text.trim()) throw new OpError('Text must not be empty');
  return addClip(tl, { asset_id: newAssetId, kind: 'text', text }, 'overlay', startTick, newClipId);
}

export type SpeechCaption = { start_ms: number; end_ms: number; text: string };

export function addSpeechCaptions(tl: Timeline, sourceClipId: string, captions: SpeechCaption[]): Timeline {
  const source = clipFor(tl, sourceClipId);
  if (source.source_in_ms === null) throw new OpError('Select timed speech media');
  const tracks = (tl.tracks ?? []) as Array<{track_id: string; kind: string; layer_id: string; name?: string}>;
  const visual = tracks.find(track => track.kind === 'video');
  if (!visual) throw new OpError('Timeline has no visual layer');
  const previousIds = linkedCaptionIds(tl, sourceClipId);
  const next = { ...tl, assets: tl.assets.filter(asset => !previousIds.has(asset.asset_id)),
    clips: tl.clips.filter(clip => !previousIds.has(clip.asset_id)),
    tracks: tracks.some(track => track.track_id === 'captions') ? tracks : [...tracks, { track_id: 'captions', kind: 'overlay', layer_id: visual.layer_id, name: 'Captions' }] };
  let lastEnd = source.start_tick;
  for (const [index, cue] of captions.entries()) {
    const start = Math.max(lastEnd, source.start_tick + snapToFrame(tl, msToTicks(tl, cue.start_ms)));
    const end = Math.min(source.start_tick + source.duration_ticks, source.start_tick + snapToFrame(tl, msToTicks(tl, cue.end_ms)));
    if (!cue.text.trim() || end <= start) continue;
    const assetId = `caption_${sourceClipId}_${index}`;
    const asset: TimelineAsset = { asset_id: assetId, kind: 'text', text: cue.text, metadata: {
      caption: true, caption_source_clip_id: sourceClipId,
      caption_source_in_ms: source.source_in_ms + cue.start_ms * (source.playback_rate ?? 1),
      caption_source_out_ms: source.source_in_ms + cue.end_ms * (source.playback_rate ?? 1),
      title_style: { size_pct: 0.035, color: '#FFFFFF' },
    } };
    const clip: TimelineClip = { clip_id: `clip_${assetId}`, asset_id: assetId, track_id: 'captions', start_tick: start,
      duration_ticks: end - start, source_in_ms: null, source_out_ms: null };
    assertNoOverlap(next.clips, clip);
    next.assets.push(asset);
    next.clips.push(clip);
    lastEnd = end;
  }
  return next;
}

export function moveClip(tl: Timeline, clipId: string, newStartTick: number, trackId?: string): Timeline {
  const clip = clone(clipFor(tl, clipId));
  clip.start_tick = Math.max(0, snapToFrame(tl, newStartTick));
  if (trackId !== undefined) clip.track_id = trackId;
  assertNoOverlap(tl.clips, clip, clipId);
  return withClip(tl, clip);
}

export function trimStart(tl: Timeline, clipId: string, newStartTick: number): Timeline {
  const clip = clone(clipFor(tl, clipId));
  const oldEnd = clip.start_tick + clip.duration_ticks;
  const earliest = clip.source_in_ms === null ? 0
    : Math.max(0, clip.start_tick - msToTicks(tl, clip.source_in_ms / (clip.playback_rate ?? 1)));
  const frame = frameTicks(tl);
  const minStart = snapToFrame(tl, Math.ceil((earliest - 1e-9) / frame) * frame);
  const start = Math.min(Math.max(minStart, snapToFrame(tl, newStartTick)), oldEnd - frame);
  const delta = start - clip.start_tick;
  clip.start_tick = start;
  clip.duration_ticks = oldEnd - start;
  if (clip.source_in_ms !== null) clip.source_in_ms = Math.round(clip.source_in_ms + ticksToMs(tl, delta) * (clip.playback_rate ?? 1));
  assertNoOverlap(tl.clips, clip, clipId);
  return withClip(tl, clip);
}

export function trimEnd(tl: Timeline, clipId: string, newEndTick: number): Timeline {
  const clip = clone(clipFor(tl, clipId));
  const asset = assetFor(tl, clip);
  const minDuration = frameTicks(tl);
  let duration = Math.max(minDuration, snapToFrame(tl, newEndTick) - clip.start_tick);
  if (clip.source_in_ms !== null && asset.duration_ms != null) {
    const sourceAvailable = asset.duration_ms - clip.source_in_ms;
    const rate = clip.playback_rate ?? 1;
    duration = Math.min(duration, Math.max(minDuration, snapToFrame(tl, msToTicks(tl, sourceAvailable / rate))));
    clip.source_out_ms = Math.round(Math.min(asset.duration_ms, clip.source_in_ms + ticksToMs(tl, duration) * rate));
    duration = snapToFrame(tl, msToTicks(tl, (clip.source_out_ms - clip.source_in_ms) / rate));
  }
  clip.duration_ticks = duration;
  assertNoOverlap(tl.clips, clip, clipId);
  const clips = withClip(tl, clip).clips;
  return { ...tl, clips, duration_ticks: Math.max(1000, ...clips.map(item => item.start_tick + item.duration_ticks)) };
}

export function splitAt(tl: Timeline, clipId: string, tick: number, newClipId: string): Timeline {
  if (tl.clips.some(item => item.clip_id === newClipId)) throw new OpError(`Clip id '${newClipId}' already exists`);
  const original = clone(clipFor(tl, clipId));
  const split = snapToFrame(tl, tick);
  const end = original.start_tick + original.duration_ticks;
  if (split <= original.start_tick || split >= end) throw new OpError(`Split tick ${tick} is outside clip '${clipId}'`);
  const leftDuration = split - original.start_tick;
  const right = clone(original);
  right.clip_id = newClipId;
  right.start_tick = split;
  right.duration_ticks = end - split;
  right.transition = null;
  if (original.source_in_ms !== null) {
    const splitMs = Math.round(ticksToMs(tl, leftDuration) * (original.playback_rate ?? 1));
    original.source_out_ms = (original.source_in_ms ?? 0) + splitMs;
    right.source_in_ms = original.source_out_ms;
  }
  const audio = original.audio;
  if (audio) {
    original.audio = { ...audio, fade_out_ms: 0 };
    right.audio = { ...audio, fade_in_ms: 0 };
  }
  original.duration_ticks = leftDuration;
  const linked = linkedCaptionIds(tl, clipId);
  const assets = tl.assets.map(clone);
  const clips = tl.clips.flatMap(item => {
    if (item.clip_id === clipId) return [original, right];
    if (!linked.has(item.asset_id) || item.start_tick + item.duration_ticks <= split) return [clone(item)];
    const asset = assetFor(tl, item);
    const newAssetId = `${asset.asset_id}_${newClipId}`;
    assets.push({ ...clone(asset), asset_id: newAssetId, metadata: { ...(asset.metadata as Record<string, unknown> ?? {}), caption_source_clip_id: newClipId } });
    const rightStart = Math.max(split, item.start_tick);
    const rightCaption = { ...clone(item), clip_id: `${item.clip_id}_${newClipId}`, asset_id: newAssetId,
      start_tick: rightStart, duration_ticks: item.start_tick + item.duration_ticks - rightStart };
    return item.start_tick < split ? [{ ...clone(item), duration_ticks: split - item.start_tick }, rightCaption] : [rightCaption];
  });
  return { ...tl, assets, clips };
}

export function deleteClip(tl: Timeline, clipId: string): Timeline {
  if (!tl.clips.some(item => item.clip_id === clipId)) throw new OpError(`Unknown clip '${clipId}'`);
  const linked = linkedCaptionIds(tl, clipId);
  const clips = tl.clips.filter(item => item.clip_id !== clipId && !linked.has(item.asset_id)).map(clone);
  return { ...tl, clips, duration_ticks: Math.max(1000, ...clips.map(item => item.start_tick + item.duration_ticks)) };
}
