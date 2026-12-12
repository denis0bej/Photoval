// MIRROR of backend/app/schemas.py — change both in the same PR.

export type Phase = "pre" | "during" | "post";
export type RenderKind = "story" | "hype" | "recap" | "collage";
export type RenderTemplate = "cinema_recap" | "kinetic_hype";

export interface Festival {
  id: string;
  name: string;
  code: string;
  start_at: string;
  end_at: string;
  timezone: string;
  logo_url: string | null;
}

export interface PublicUrlOut {
  url: string;
  is_tunnel: boolean;
}

export interface Organizer {
  id: string;
  name: string;
  email: string;
}

export interface OrganizerSignupIn {
  name: string;
  email: string;
  password: string;
}

export interface OrganizerLoginIn {
  email: string;
  password: string;
}

export interface Member {
  id: string;
  nickname: string;
  discoverable?: boolean;
  is_official?: boolean;
  user_id?: string | null;
}

export interface JoinOut {
  token: string;
  member: Member;
  festival: Festival;
  face_vault?: string | null;
}

export interface MyFestivalOut {
  festival: Festival;
  member_id: string;
  is_current: boolean;
  joined_at: string;
}

export interface FaceOut {
  id: string;
  bbox: [number, number, number, number]; // normalized x1,y1,x2,y2
  frame_ts: number | null;
  tagged_member: Member | null;
}

export interface MediaOut {
  id: string;
  kind: "photo" | "video";
  status: string;
  phase: Phase | null;
  is_private: boolean;
  is_mine: boolean;
  is_favorited: boolean;
  like_count: number;
  uploader: Member;
  taken_at: string | null;
  w: number | null;
  h: number | null;
  duration: number | null;
  score: number | null;
  thumb_url: string | null;
  large_url: string | null;
  video_url: string | null;
}

export interface MediaDetail extends MediaOut {
  faces: FaceOut[];
}

export interface MediaPage {
  items: MediaOut[];
  next_cursor: string | null;
}

export interface UploadOut {
  items: MediaOut[];
  rejected: string[];
}

export interface FaceMatch {
  media: MediaOut;
  similarity: number;
  face_id: string;
}

export interface FaceSearchOut {
  faces_in_selfie: number;
  matches: FaceMatch[];
  /** Returned only when return_profile=true so the client can store it locally on-device. */
  face_vectors?: number[][] | null;
}

export interface FaceVectorSearchIn {
  vectors: number[][];
  consent: boolean;
}

export type ProbeTarget = "center" | "side_any" | "side_pos" | "side_neg";

export interface FaceProbeOut {
  ok: boolean;
  status: "no_face" | "too_far" | "off_center" | "adjust" | "captured";
  message: string;
  yaw?: number | null;
  side?: "pos" | "neg" | null;
  vector?: number[] | null;
}

export interface HideMeOut {
  hidden_faces: number;
}

export interface FaceDiscoverableOut {
  discoverable: boolean;
  updated_faces: number;
}

export interface RenderOut {
  id: string;
  kind: RenderKind;
  template?: RenderTemplate | null;
  status: "pending" | "running" | "done" | "failed";
  progress: number;
  url: string | null;
  error: string | null;
  created_at: string;
  track_title: string | null;
  with_me: boolean;
  by_me: boolean;
}

/** Body of POST /renders and POST /renders/plan. */
export interface RenderIn {
  kind: Exclude<RenderKind, "recap">;
  template?: RenderTemplate | null;
  track_id?: string | null; // null/undefined = Auto
  with_me?: boolean; // only photos I'm in
  by_me?: boolean; // only photos I uploaded
  media_ids?: string[] | null; // the user's ordered selection from the preview
}

export interface FestivalAssetOut {
  id: string;
  kind: "sticker" | "frame";
  url: string;
}

export interface FestivalEventIn {
  title: string;
  stage?: string | null;
  start_at: string;
  end_at: string;
}

export interface FestivalEventOut {
  id: string;
  title: string;
  stage: string | null;
  start_at: string;
  end_at: string;
}

export interface WrappedStats {
  total_memories: number;
  photos_of_me: number;
  uploads: number;
  videos: number;
  favorites: number;
  tagged_by_friends: number;
  unique_friends: number;
  peak_hour: string | null;
}

export interface WrappedCoStar {
  member: Member | null;
  shared_count: number;
  sample_thumbs: string[];
  sample_media_ids: string[];
}

export interface WrappedEventActivity {
  id: string;
  title: string;
  stage: string | null;
  start_at: string;
  end_at: string;
  is_auto: boolean;
  photo_count: number;
  vibe_tag: string;
  summary: string;
  with_friends: string[];
  photos: MediaOut[];
}

export interface WrappedOut {
  festival: Festival;
  member: Member;
  persona: string;
  persona_sub: string;
  stats: WrappedStats;
  top_friends: WrappedCoStar[];
  biggest_group_photo: MediaOut | null;
  biggest_group_faces: number;
  best_shot: MediaOut | null;
  events: WrappedEventActivity[];
  has_custom_schedule: boolean;
}

export interface RenderCandidatesOut {
  count: number;
  photos_of_me: number;
  my_uploads: number;
}

export interface PlanItem {
  media: MediaOut;
  chapter: Phase | null;
}

export interface PlanOut {
  kind: RenderKind;
  items: PlanItem[];
  track: TrackOut | null;
  seconds: number | null;
  available: number;
}

export interface FestivalCreate {
  name: string;
  code?: string;
  start_at: string;
  end_at: string;
  timezone: string;
}

export interface TrackOut {
  id: string;
  title: string;
  status: string;
  bpm: number | null;
  duration: number | null;
  preview_start: number | null;
}

export interface StatsOut {
  members: number;
  media: number;
  media_ready: number;
  faces: number;
  by_phase: Record<string, number>;
  tracks: TrackOut[];
  recaps: RenderOut[];
}
